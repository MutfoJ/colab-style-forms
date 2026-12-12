import * as vscode from 'vscode';
import { randomUUID } from 'node:crypto';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { plainFile, references, Run, Store } from './store';
import { openCopy } from './snapshot';
import { cleanTable } from '../core/table';
import { chooseShared, shareRun } from './share';

interface Actions {
  save(): Promise<void>;
  auto(): Promise<void>;
  loop(): Promise<void>;
  restore(run: Run): Promise<void>;
  state(): { notebook?: string; notebookId?: string; auto: boolean; queued?: boolean };
}

export class History implements vscode.Disposable {
  private panel?: vscode.WebviewPanel;
  private generation = 0;
  private runs: Run[] = [];

  constructor(private readonly extension: vscode.Uri, readonly store: Store, private readonly actions: Actions) {}

  show(): void {
    if (this.panel) {
      this.panel.reveal();
      void this.refresh();
      return;
    }
    const media = vscode.Uri.joinPath(this.extension, 'media');
    const panel = this.panel = vscode.window.createWebviewPanel('colabForms.history', 'Saved Runs',
      vscode.ViewColumn.Beside, { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [media] });
    panel.iconPath = vscode.Uri.joinPath(media, 'icon.png');
    panel.onDidDispose(() => { this.panel = undefined; this.runs = []; });
    const web = panel.webview;
    web.onDidReceiveMessage(async m => {
      try {
        await this.handle(m);
      } catch (e) {
        void vscode.window.showErrorMessage('Saved Runs · ' + (e instanceof Error ? e.message : String(e)));
      }
    });
    const uri = (file: string) => web.asWebviewUri(vscode.Uri.joinPath(media, file));
    const nonce = randomUUID();
    web.html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src ${web.cspSource}; font-src ${web.cspSource}; img-src data:; form-action 'none'; base-uri 'none'">
<link rel="stylesheet" href="${uri('codicons/codicon.css')}">
<link rel="stylesheet" href="${uri('history.css')}"></head>
<body><header><div class="line"><h1>Saved Runs</h1><button id="refresh" title="Refresh" aria-label="Refresh"><i class="codicon codicon-refresh"></i></button>
<button id="save" class="primary"><i class="codicon codicon-save"></i><span>Save run</span></button></div>
<div class="line context"><span id="notebook"></span><button id="auto" role="switch" aria-checked="false" title="Keep the latest three automatic model checkpoints"><span class="switch"></span>Auto-save models</button></div>
<div class="line filters"><input type="search" id="search" aria-label="Search saved runs" placeholder="Search runs, models, parameters…">
<select id="scope" aria-label="Filter by notebook"><option value="this">This notebook</option><option value="all">All notebooks</option></select></div>
</header><main><div class="line"><span id="total" role="status"></span>
<button id="load" title="Add a run from a zip someone shared with you"><i class="codicon codicon-cloud-download"></i>Load shared run</button>
<button id="paths" title="Copy every matching run and manifest path for an AI assistant"><i class="codicon codicon-copy"></i>Copy paths</button>
<button id="loop" title="Copy a Python loop with Save &amp; Stop support"><i class="codicon codicon-code"></i>Loop template</button></div>
<section id="runs"></section></main>
<script nonce="${nonce}" src="${uri('history.js')}"></script></body></html>`;
  }

  update(): void {
    void this.panel?.webview.postMessage({ type: 'state', ...this.actions.state() });
  }

  async refresh(): Promise<void> {
    if (!this.panel) return;
    const generation = ++this.generation;
    try {
      const { runs, skipped } = await this.store.list();
      if (generation !== this.generation) return;
      this.runs = runs;
      void this.panel?.webview.postMessage({ type: 'runs', runs, skipped, ...this.actions.state() });
    } catch (e) {
      void vscode.window.showWarningMessage('Could not read Saved Runs · ' + String(e));
    }
  }

  private async handle(m: { type: string; id: string; file: string; ids?: string[] }): Promise<void> {
    switch (m.type) {
      case 'refresh': return this.refresh();
      case 'save': return this.actions.save();
      case 'auto': return this.actions.auto();
      case 'loop': return this.actions.loop();
      case 'load': {
        const loaded = await chooseShared(this.store);
        if (!loaded) return;
        await this.refresh();
        const { run, existed } = loaded;
        void this.panel?.webview.postMessage({ type: 'reveal', id: run.id });
        const canRestore = run.items.length && this.actions.state().notebook;
        const choice = await vscode.window.showInformationMessage((existed ? 'Already in Saved Runs: ' : 'Loaded ') + run.title + '. '
          + (canRestore ? 'Restore its models and data into your notebook?' : 'Open a copy to see the notebook and its outputs.'),
          ...(canRestore ? ['Restore', 'Open Copy'] : ['Open Copy']));
        if (choice === 'Restore') return this.actions.restore(run);
        if (choice === 'Open Copy') return openCopy(this.store.folder(run.id), run);
        return;
      }
      case 'paths': {
        if (!Array.isArray(m.ids)) return;
        const ids = new Set(m.ids);
        const matching = this.runs.filter(run => ids.has(run.id));
        if (!matching.length) return;
        await vscode.env.clipboard.writeText(references(this.store, matching));
        void this.panel?.webview.postMessage({ type: 'copied', count: matching.length });
        return;
      }
    }
    if (!this.runs.some(run => run.id === m.id)) return;
    const run = await this.store.read(m.id);
    const folder = this.store.folder(m.id);
    switch (m.type) {
      case 'restore': return this.actions.restore(run);
      case 'open': return openCopy(folder, run);
      case 'share': return shareRun(this.store, run);
      case 'copy':
        await vscode.env.clipboard.writeText(path.join(folder, 'manifest.json'));
        vscode.window.setStatusBarMessage('$(check) Copied manifest path', 3000);
        break;
      case 'folder':
        await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(path.join(folder, 'manifest.json')));
        break;
      case 'preview': {
        const output = run.outputs.find(o => o.file === m.file);
        if (!output) return;
        const file = path.join(folder, output.file);
        await plainFile(file, 8 * 1024 ** 2);
        const data = await fs.readFile(file);
        const value = output.mime === 'text/plain' ? data.subarray(0, 4096).toString()
          : output.mime === 'text/html' ? cleanTable(data.toString()) ?? ''
          : 'data:' + output.mime + ';base64,' + data.toString('base64');
        void this.panel?.webview.postMessage({ type: 'preview', id: run.id, file: output.file, mime: output.mime, value });
        break;
      }
      case 'rename': {
        const title = await vscode.window.showInputBox({ title: run.auto ? 'Name and keep this checkpoint' : 'Rename run',
          value: run.title, validateInput: s => s.trim() && s.length <= 100 ? undefined : 'Enter a name up to 100 characters.' });
        if (title) {
          await this.store.rename(run.id, title.trim());
          await this.refresh();
        }
        break;
      }
      case 'delete':
        if (await vscode.window.showWarningMessage('Move “' + run.title + '” and all files in its run folder to the trash?',
          { modal: true, detail: folder }, 'Move to Trash')) {
          await vscode.workspace.fs.delete(vscode.Uri.file(folder), { recursive: true, useTrash: true });
          await this.refresh();
        }
    }
  }

  dispose(): void { this.panel?.dispose(); }
}
