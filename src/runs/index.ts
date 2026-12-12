import * as vscode from 'vscode';
import type { Kernel } from '@vscode/jupyter-extension';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { isFormNotebook, NotebookTracker } from '../notebook';
import { bytes, Candidate, Run, Store, suggested, uuid } from './store';
import { activeKernel, currentKernel, Python } from './kernel';
import { Executions, snapshot } from './snapshot';
import { History } from './history';
import { shareRun } from './share';

type Notebook = vscode.NotebookDocument;
type Mode = 'manual' | 'auto' | 'stop' | 'queued' | 'partial';
interface Pending {
  failed: boolean;
  timer?: NodeJS.Timeout;
  revision: number;
}

function executing(nb: Notebook): boolean {
  return nb.getCells().some(({ executionSummary: s }) =>
    s?.executionOrder !== undefined && s.success === undefined && !s.timing);
}

function project(nb: Notebook): string {
  return vscode.workspace.getWorkspaceFolder(nb.uri)?.uri.fsPath ?? path.dirname(nb.uri.fsPath);
}

function notebookId(nb: Notebook): string | undefined {
  const id = nb.metadata.metadata?.colabFormsId;
  return typeof id === 'string' && uuid.test(id) ? id : undefined;
}

async function ensureId(nb: Notebook): Promise<string> {
  const existing = notebookId(nb);
  if (existing) return existing;
  const id = randomUUID();
  const edit = new vscode.WorkspaceEdit();
  edit.set(nb.uri, [vscode.NotebookEdit.updateNotebookMetadata({
    ...nb.metadata, metadata: { ...nb.metadata.metadata, colabFormsId: id },
  })]);
  if (!await vscode.workspace.applyEdit(edit)) throw new Error('Cannot attach the run ID. Check notebook permissions.');
  return id;
}

function message(e: unknown): string { return e instanceof Error ? e.message : String(e); }

type Choice<T> = vscode.QuickPickItem & { item?: T };

function picks<T extends Candidate>(items: T[], selected: (item: T) => boolean) {
  const choices: Choice<T>[] = [];
  for (const group of ['Models', 'Training', 'Tables', 'Arrays', 'Numbers']) {
    const groupItems = items.filter(i => i.group === group);
    if (!groupItems.length) continue;
    choices.push({ label: group, kind: vscode.QuickPickItemKind.Separator });
    for (const item of groupItems) {
      const root = item.route?.[0];
      choices.push({ label: item.name, description: [item.kind, item.format, item.size ? bytes(item.size) : ''].filter(Boolean).join(' · '),
        buttons: root ? [{ iconPath: new vscode.ThemeIcon('check-all'), tooltip: 'Select or clear all objects under ' + root }] : undefined,
        item, picked: selected(item) });
    }
  }
  return choices;
}

function choose<T extends Candidate>(choices: Choice<T>[], title: string, placeHolder: string) {
  const picker = vscode.window.createQuickPick<Choice<T>>();
  picker.title = title;
  picker.placeholder = placeHolder;
  picker.ignoreFocusOut = true;
  picker.canSelectMany = true;
  picker.matchOnDescription = true;
  picker.items = choices;
  picker.selectedItems = choices.filter(c => c.picked);
  return new Promise<readonly Choice<T>[] | undefined>(resolve => {
    picker.onDidTriggerItemButton(({ item }) => {
      const root = item.item?.route?.[0];
      if (!root) return;
      const group = choices.filter(c => c.item?.route?.[0] === root);
      const selected = new Set(picker.selectedItems);
      const clear = group.every(c => selected.has(c));
      for (const c of group) {
        if (clear) selected.delete(c);
        else selected.add(c);
      }
      picker.selectedItems = [...selected];
    });
    picker.onDidAccept(() => {
      const selected = new Set(picker.selectedItems);
      resolve(choices.filter(c => selected.has(c)));
      picker.hide();
    });
    picker.onDidHide(() => {
      resolve(undefined);
      picker.dispose();
    });
    picker.show();
  });
}

function loopFile(id: string): string { return path.join(tmpdir(), 'colab-forms-' + id + '.stop'); }

export class Runs implements vscode.Disposable {
  private readonly python: Python;
  private history?: History;
  private target?: Notebook;
  private readonly nextAuto = new WeakMap<Notebook, number>();
  private readonly busy = new Set<Notebook>();
  private readonly restoring = new Set<Notebook>();
  private readonly timers = new Map<Notebook, NodeJS.Timeout>();
  private readonly stopping = new Map<Notebook, string>();
  private readonly pending = new Map<Notebook, Pending>();
  private readonly executed: Executions = new WeakMap();
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  private readonly subs: vscode.Disposable[];

  constructor(private readonly context: vscode.ExtensionContext, private readonly tracker: NotebookTracker) {
    this.python = new Python(context.extensionUri);
    this.subs = [
      vscode.commands.registerCommand('colabForms.saveRun', () => this.command(nb => this.requestSave(nb))),
      vscode.commands.registerCommand('colabForms.history', () => this.command(nb => this.show(nb))),
      vscode.commands.registerCommand('colabForms.stop', () => this.command(nb => this.stop(nb))),
      // Revealing History can hide its notebook behind the tab. Only an explicit
      // notebook selection should switch the destination of a restore.
      vscode.window.onDidChangeActiveNotebookEditor(editor => {
        const nb = editor?.notebook;
        if (isFormNotebook(nb) && nb.uri.scheme === 'file' && this.history?.store.project === project(nb)) {
          this.target = nb;
          this.history.update();
        }
      }),
      vscode.workspace.onDidChangeNotebookDocument(e => this.observe(e)),
      vscode.workspace.onDidCloseNotebookDocument(nb => this.cleanup(nb)),
    ];
  }

  private async command(fn: (nb: Notebook) => void | Promise<void>): Promise<void> {
    try {
      const nb = this.tracker.current?.notebook;
      if (!nb) throw new Error('Open a Jupyter notebook first.');
      if (!vscode.workspace.isTrusted || nb.uri.scheme !== 'file') throw new Error('Use a saved local notebook in a trusted workspace.');
      await fn(nb);
    } catch (e) {
      void vscode.window.showErrorMessage('Saved Runs · ' + message(e));
    }
  }

  private key(nb: Notebook): string { return 'auto:' + nb.uri.toString(); }

  private enabled(nb: Notebook): boolean {
    const id = notebookId(nb);
    return !!id && this.context.workspaceState.get(this.key(nb)) === id;
  }

  status(nb: Notebook) {
    return { auto: this.enabled(nb), queued: this.pending.has(nb), restoring: this.restoring.has(nb),
      stopping: this.stopping.has(nb), canStop: !!this.runningLoop(nb) };
  }

  private show(nb: Notebook): void {
    const root = project(nb);
    this.target = nb;
    if (this.history?.store.project !== root) {
      this.history?.dispose();
      const withNotebook = async (fn: (nb: Notebook) => Promise<void>) => {
        const doc = this.target;
        if (!doc || doc.isClosed || project(doc) !== root || !vscode.workspace.isTrusted) {
          throw new Error('Select a notebook in this project.');
        }
        return fn(doc);
      };
      this.history = new History(this.context.extensionUri, new Store(root), {
        save: () => withNotebook(doc => this.requestSave(doc)),
        auto: () => withNotebook(doc => this.toggle(doc)),
        loop: () => withNotebook(doc => this.loop(doc)),
        restore: run => withNotebook(doc => this.restore(doc, run)),
        state: () => {
          const doc = this.target;
          return doc && project(doc) === root
            ? { notebook: path.basename(doc.uri.fsPath), notebookId: notebookId(doc), auto: this.enabled(doc), queued: this.pending.has(doc) }
            : { auto: false };
        },
      });
    }
    this.history.show();
  }

  private async toggle(nb: Notebook): Promise<void> {
    const enable = !this.enabled(nb);
    if (enable && !await vscode.window.showInformationMessage('Auto-save models for ' + path.basename(nb.uri.fsPath) + '?', {
      modal: true, detail: 'After successful cells, inspect the connected Python kernel and keep the latest three automatic runs with detected models, training state, code, parameters and outputs. Remote objects will download over Jupyter. Files in .colab-forms/runs may contain sensitive data or sync with your folder. Large models can take time and disk space.',
    }, 'Enable Auto-save')) return;
    await this.context.workspaceState.update(this.key(nb), enable ? await ensureId(nb) : undefined);
    this.cancelTimer(nb);
    this.history?.update();
    this.changed.fire();
  }

  private async requestSave(nb: Notebook): Promise<void> {
    if (this.pending.has(nb)) {
      this.clearQueue(nb);
      vscode.window.setStatusBarMessage('Queued save cancelled', 3000);
      return;
    }
    if (this.stopping.has(nb)) throw new Error('Save & Stop is already waiting for this epoch.');
    if (this.busy.has(nb)) throw new Error('Another save or restore is in progress.');
    const running = executing(nb);
    const kernel = running ? undefined : await currentKernel(nb).catch(() => undefined);
    if (!running && !executing(nb) && kernel?.status !== 'busy' && kernel?.status !== 'starting') return this.save(nb, 'manual');
    if (nb.isClosed || this.pending.has(nb)) return;
    this.cancelTimer(nb);
    const pending = { failed: false, revision: 0 };
    this.pending.set(nb, pending);
    this.changed.fire();
    this.history?.update();
    this.waitForIdle(nb, pending);
    void vscode.window.showInformationMessage(
      'Save queued for ' + path.basename(nb.uri.fsPath) + '. Keep the notebook open. Saves every object found when execution ends.',
      'Cancel queued save',
    ).then(choice => {
      if (choice && this.pending.get(nb) === pending) this.clearQueue(nb);
    });
  }

  // Debounce Run All bursts. Also check the kernel for work outside the visible cells.
  private waitForIdle(nb: Notebook, pending: Pending): void {
    clearTimeout(pending.timer);
    const revision = ++pending.revision;
    pending.timer = setTimeout(async () => {
      if (nb.isClosed || !vscode.workspace.isTrusted) return this.clearQueue(nb);
      const kernel = await currentKernel(nb).catch(() => undefined);
      if (this.pending.get(nb) !== pending || pending.revision !== revision) return;
      if (executing(nb) || kernel?.status === 'busy' || kernel?.status === 'starting' || this.busy.has(nb)) {
        return this.waitForIdle(nb, pending);
      }
      this.clearQueue(nb);
      try {
        await this.save(nb, pending.failed ? 'partial' : 'queued');
      } catch (e) {
        void vscode.window.showErrorMessage('Queued save failed · ' + message(e));
      }
    }, executing(nb) ? 5000 : 1500);
  }

  private clearQueue(nb: Notebook): void {
    clearTimeout(this.pending.get(nb)?.timer);
    if (this.pending.delete(nb)) {
      this.changed.fire();
      this.history?.update();
    }
  }

  private async save(nb: Notebook, mode: Mode): Promise<void> {
    if (this.busy.has(nb)) {
      if (mode === 'auto') { this.schedule(nb); return; }
      throw new Error('Another save or restore is in progress.');
    }
    this.busy.add(nb);
    try {
      await this.capture(nb, mode);
    } finally {
      this.busy.delete(nb);
    }
  }

  private async capture(nb: Notebook, mode: Mode): Promise<void> {
    const auto = mode === 'auto';
    const queued = mode === 'queued' || mode === 'partial';
    const store = new Store(project(nb));
    let kernel: Kernel | undefined;
    let items: Candidate[] = [];
    let discoveryWarnings: string[] = [];
    let offline = '';
    try {
      kernel = await activeKernel(nb);
      ({ items, warnings: discoveryWarnings } = await this.python.scan(kernel));
    } catch (e) {
      if (auto) throw e;
      offline = message(e);
    }
    if (auto && !items.some(i => i.group === 'Models')) return;
    let includeOutputs = true;
    if (mode === 'manual' || queued) {
      const previous = this.context.workspaceState.get<Record<string, boolean>>('picks:' + notebookId(nb));
      const key = (i: Candidate) => i.format + ':' + i.name;
      const choices = picks(items, i => queued || (previous?.[key(i)] ?? suggested(i))); // Nobody is there to choose, so keep everything
      choices.unshift({ label: 'Notebook', kind: vscode.QuickPickItemKind.Separator },
        { label: 'Plots and text outputs', description: 'PNG, JPEG, text', picked: queued || (previous?.outputs ?? true) });
      const picked = queued ? choices.filter(c => c.picked) : await choose(choices,
        'Save run · ' + path.basename(nb.uri.fsPath) + ' · Code and parameters included',
        offline ? 'Snapshot only · ' + offline : discoveryWarnings[0] ?? (items.some(i => i.route)
          ? 'Use the double check on a nested item to select its whole group. Enter to save.'
          : 'Select items and press Enter to save in .colab-forms/runs'));
      if (!picked) return;
      includeOutputs = picked.some(p => !p.item);
      const selected = picked.flatMap(p => p.item ? [p.item] : []);
      const id = await ensureId(nb);
      const prefs = Object.fromEntries(items.map(i => [key(i), selected.includes(i)]));
      if (!queued) await this.context.workspaceState.update('picks:' + id, { ...previous, ...prefs, outputs: includeOutputs });
      items = selected;
    } else {
      items = items.filter(suggested);
    }
    const id = notebookId(nb);
    if (nb.isClosed || (auto && !this.enabled(nb))) return;
    if (!id) throw new Error('The notebook ID was lost. Save the notebook and try again.');
    if (items.length && kernel?.status !== 'idle') throw new Error('Kernel changed. Wait for execution to finish and try again.');
    const snap = snapshot(nb, this.executed, includeOutputs);
    snap.warnings.push(...discoveryWarnings);
    if (mode === 'partial') snap.warnings.unshift('Execution failed or stopped. Saved the available state, which may be incomplete.');
    if (mode !== 'manual' && offline) snap.warnings.unshift('Notebook snapshot only. ' + offline);
    const created = new Date();
    const rollingKey = 'rolling:' + store.project + ':' + id;
    const last = this.context.workspaceState.get<string[]>(rollingKey)?.[0];
    const previous = last && kernel ? await store.read(last).catch(() => undefined) : undefined;
    const prior = previous?.notebookId === id ? { folder: store.folder(previous.id), items: previous.items } : undefined;
    const run = await vscode.window.withProgress({
      location: auto ? vscode.ProgressLocation.Window : vscode.ProgressLocation.Notification,
      title: auto ? 'Auto-saving models…' : 'Saving run…',
    }, () => store.create(async (folder, runId) => {
      const empty = { items: [], warnings: [], versions: {} };
      const result = items.length && kernel ? await this.python.save(kernel, folder, items, prior).catch(e => {
        if (auto) throw e;
        // Preserve the snapshot even if a kernel exits or lacks access to local storage.
        return { ...empty, warnings: ['Notebook snapshot only. ' + message(e)] };
      }) : empty;
      if (auto && result.items.length !== items.length) {
        throw new Error(result.warnings[0] ?? 'Incomplete model checkpoint.');
      }
      if (mode === 'stop' && !result.items.some(i => i.group === 'Models')) {
        result.warnings.push('No supported model saved. Only the listed objects can be restored.');
      }
      await snap.write(folder);
      return {
        schema: 1, id: runId, notebookId: id, notebook: path.relative(store.project, nb.uri.fsPath),
        title: (auto ? 'Auto-save' : mode === 'partial' || (queued && offline) || result.items.length < items.length ? 'Partial run'
          : mode === 'stop' ? 'Checkpoint' : 'Run') + ' · ' + created.toLocaleString(),
        created: created.toISOString(), auto, source: 'source.ipynb', sourceBytes: snap.sourceBytes,
        params: snap.params, outputs: snap.outputs, ...result, warnings: [...result.warnings, ...snap.warnings],
      };
    }));
    if (auto) {
      // Coalesce rapid reruns, especially sliders used alongside large models.
      const large = run.items.reduce((sum, item) => sum + item.size, 0) > 32 * 1024 ** 2;
      this.nextAuto.set(nb, Date.now() + (large ? 60000 : 10000));
      const rolling = [run.id, ...this.context.workspaceState.get<string[]>(rollingKey, [])];
      await this.context.workspaceState.update(rollingKey, rolling.slice(0, 3));
      for (const old of rolling.slice(3)) await store.prune(old, id).catch(() => undefined);
    }
    await this.history?.refresh();
    if (run.warnings.length || !auto) {
      const count = (n: number, noun: string) => n + ' ' + noun + (n === 1 ? '' : 's');
      const text = 'Saved notebook' + (run.items.length ? ', ' + count(run.items.length, 'object') : '')
        + (run.outputs.length ? ' and ' + count(run.outputs.length, 'output') : '') + '. '
        + (run.warnings[0] ?? (mode === 'stop' ? 'Restore the checkpoint and rerun the loop to continue.' : ''));
      const notify = run.warnings.length ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
      void notify(text, 'History', 'Share', 'Copy path').then(choice => {
        if (choice === 'History' && !nb.isClosed) this.show(nb);
        if (choice === 'Share') shareRun(store, run).catch(e => void vscode.window.showErrorMessage('Share run · ' + message(e)));
        if (choice === 'Copy path') void vscode.env.clipboard.writeText(path.join(store.folder(run.id), 'manifest.json'));
      });
    } else vscode.window.setStatusBarMessage('$(check) Auto-saved ' + run.items.length + ' objects', 4000);
  }

  private async restore(nb: Notebook, run: Run): Promise<void> {
    if (this.busy.has(nb)) throw new Error('Another save or restore is in progress.');
    this.busy.add(nb);
    try {
      const kernel = await activeKernel(nb);
      const choices = await choose(picks(run.items, () => true), 'Restore into ' + path.basename(nb.uri.fsPath),
        run.items.some(i => i.auto === false || ['torch', 'optimizer', 'scheduler'].includes(i.format) && !i.layout)
          ? 'Optimizers and a few models need their setup cell run first.' : 'Select objects and press Enter');
      const items = choices?.flatMap(c => c.item ? [c.item] : []);
      if (!items?.length) return;
      const folder = new Store(project(nb)).folder(run.id);
      const upload = !await this.python.canReadRun(kernel, folder);
      const transfer = upload ? 'Upload ' + bytes(items.reduce((sum, i) => sum + i.size, 0))
        + ' of selected files to the connected Python kernel over Jupyter.\n\n' : '';
      const warning = items.some(i => i.format === 'joblib' || i.format === 'model')
        ? 'Saved models include their Python code, which can run when restored. ' : '';
      const nested = items.some(i => i.route)
        ? 'Missing containers become plain namespaces, dictionaries or lists. Run setup first to keep custom methods.\n\n' : '';
      const randomness = items.some(i => i.format === 'rng')
        ? 'Random generator state will reset the saved global random streams in this kernel.\n\n' : '';
      if (!await vscode.window.showWarningMessage('Restore into ' + path.basename(nb.uri.fsPath) + '?', {
        modal: true, detail: (run.shared ? 'Someone shared this run with you. Only continue if you trust them.\n\n' : '') + transfer + nested + randomness + warning + 'Only load trusted files. Matching variables will be replaced or updated in place.\n\n' +
          items.slice(0, 12).map(i => i.name).join(', ') + (items.length > 12 ? ' and ' + (items.length - 12) + ' more' : '') + '\n' + run.title,
      }, upload ? 'Upload and Restore' : 'Restore')) return;
      if (nb.isClosed || kernel.status !== 'idle') throw new Error('Kernel unavailable. Please try again.');
      this.restoring.add(nb);
      this.changed.fire();
      const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Restoring run…' },
        () => this.python.restore(kernel, folder, items, upload));
      this.restoring.delete(nb);
      this.changed.fire();
      const text = 'Restored ' + result.items.length + ' of ' + items.length + ' objects. ';
      if (result.warnings.length) {
        void vscode.window.showWarningMessage(text + 'Check the following items.', { modal: true, detail: result.warnings.join('\n') });
      } else {
        void vscode.window.showInformationMessage(text + (items.some(i => i.name === 'next_epoch')
          ? 'Rerun the loop cell to continue from next_epoch.' : result.items.length <= 6 ? result.items.map(i => i.name).join(', ') : ''));
      }
    } finally {
      if (this.restoring.delete(nb)) this.changed.fire();
      this.busy.delete(nb);
    }
  }

  private observe(e: vscode.NotebookDocumentChangeEvent): void {
    const nb = e.notebook;
    if (!isFormNotebook(nb) || !vscode.workspace.isTrusted || nb.uri.scheme !== 'file') return;
    if (e.metadata && this.target === nb) this.history?.update();
    for (const { cell, executionSummary: s } of e.cellChanges) {
      const pending = this.pending.get(nb);
      if (pending && s) {
        if (s.success === false) pending.failed = true;
        this.waitForIdle(nb, pending);
      }
      if (!s || s.executionOrder === undefined) continue;
      if (s.success === undefined && !s.timing) {
        this.executed.set(cell, { source: cell.document.getText(), order: s.executionOrder });
        this.cancelTimer(nb);
      } else if (s.success !== undefined) {
        const marker = this.stopping.get(nb);
        if (marker && this.executed.get(cell)?.source.includes(path.basename(marker))) {
          this.clearStop(nb);
          void this.save(nb, s.success ? 'stop' : 'partial').catch(err => void vscode.window.showErrorMessage(message(err)));
        } else if (!pending && s.success && this.enabled(nb)) this.schedule(nb);
        else this.cancelTimer(nb);
      }
    }
  }

  private schedule(nb: Notebook): void {
    this.cancelTimer(nb);
    this.timers.set(nb, setTimeout(async () => {
      this.timers.delete(nb);
      if (nb.isClosed || !this.enabled(nb) || !vscode.workspace.isTrusted) return;
      try {
        await this.save(nb, 'auto');
      } catch (e) {
        await this.context.workspaceState.update(this.key(nb), undefined);
        this.history?.update();
        this.changed.fire();
        void vscode.window.showWarningMessage('Model auto-save paused · ' + message(e));
      }
    }, Math.max(2500, (this.nextAuto.get(nb) ?? 0) - Date.now())));
  }

  private cancelTimer(nb: Notebook): void {
    clearTimeout(this.timers.get(nb));
    this.timers.delete(nb);
  }

  private async loop(nb: Notebook): Promise<void> {
    const id = await ensureId(nb);
    const file = path.basename(loopFile(id));
    await vscode.env.clipboard.writeText([
      'from pathlib import Path', 'from tempfile import gettempdir', 'from time import time',
      '_stop = Path(gettempdir()) / "' + file + '"', '_started = time()',
      'for epoch in range(globals().get("next_epoch", 0), epochs):',
      '    train_one_epoch()  # Replace with your training step',
      '    next_epoch = epoch + 1',
      '    if _stop.exists() and _stop.stat().st_mtime >= _started:',
      '        break',
    ].join('\n'));
    void vscode.window.showInformationMessage('Loop copied. Paste into its own cell, replace train_one_epoch(), then use Save & Stop during training. Set next_epoch = 0 for a fresh run.');
  }

  private runningLoop(nb: Notebook): vscode.NotebookCell | undefined {
    const id = notebookId(nb);
    if (!id) return;
    const marker = path.basename(loopFile(id));
    return nb.getCells().find(cell => cell.executionSummary?.executionOrder !== undefined &&
      cell.executionSummary.success === undefined && !cell.executionSummary.timing &&
      this.executed.get(cell)?.source.includes(marker));
  }

  private async stop(nb: Notebook): Promise<void> {
    const id = notebookId(nb);
    if (!id || !this.runningLoop(nb)) throw new Error('Use the loop template in Saved Runs for epoch checkpoints.');
    if (this.stopping.has(nb)) return;
    const file = loopFile(id);
    this.stopping.set(nb, file);
    try {
      await fs.writeFile(file, '', { flag: 'wx' });
      this.clearQueue(nb);
      this.changed.fire();
    } catch (e) {
      this.stopping.delete(nb);
      throw e;
    }
  }

  private clearStop(nb: Notebook): void {
    const file = this.stopping.get(nb);
    if (file) {
      this.stopping.delete(nb);
      void fs.unlink(file).catch(() => undefined);
      this.changed.fire();
    }
  }

  private cleanup(nb: Notebook): void {
    this.clearQueue(nb);
    if (this.target === nb) {
      this.target = undefined;
      this.history?.update();
    }
    this.cancelTimer(nb);
    this.clearStop(nb);
  }

  dispose(): void {
    this.subs.forEach(s => s.dispose());
    this.pending.forEach(p => clearTimeout(p.timer));
    this.pending.clear();
    this.timers.forEach(t => clearTimeout(t));
    this.stopping.forEach((_, nb) => this.clearStop(nb));
    this.history?.dispose();
    this.changed.dispose();
  }
}
