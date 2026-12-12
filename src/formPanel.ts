/**
 * Forms for the whole notebook, in the sidebar or an editor tab.
 * Two-way sync: editing the code updates the panel, editing the panel rewrites the code.
 * The panel follows the selected cell, and focusing a card reveals its cell.
 */

import * as vscode from 'vscode';
import { PanelSettings, settings } from './config';
import { buildFormContent, ItemModel } from './core/formModel';
import { coerceTextInput, UiValue } from './core/literal';
import { ExecutionTracker } from './execution';
import { Runs } from './runs';
import { renderMath } from './core/math';
import { parseForm } from './core/parser';
import {
  execInfo,
  ExecInfo,
  findCell,
  formCells,
  isFormOnly,
  NotebookTracker,
  revealCell,
  revealParamInCode,
  runAll,
  runCell,
  runCells,
  setCodeHidden,
  setParamValue,
  toggleFormOnly,
} from './notebook';

interface CellModel {
  uri: string;
  index: number;
  title: string;
  hasTitle: boolean;
  runAuto: boolean;
  titleOnly: boolean;
  formOnly: boolean;
  exec?: ExecInfo;
  /** Milliseconds the cell had been running when this model was sent; absent when idle. */
  runningFor?: number;
  items: ItemModel[];
}

interface PanelModel {
  notebook?: string;
  notebookName?: string;
  runs?: ReturnType<Runs['status']>;
  cells: CellModel[];
  activeUri?: string;
  scrollTo?: string;
  settings: PanelSettings;
}

type Incoming =
  | { type: 'ready' }
  | { type: 'set'; uri: string; line: number; name: string; value?: UiValue; text?: string }
  | { type: 'browse'; uri: string; line: number; name: string; kind: 'file' | 'folder' }
  | { type: 'reveal'; uri: string; focus?: boolean; line?: number }
  | { type: 'revealParam'; uri: string; line: number; name: string }
  | { type: 'run' | 'toggleCode'; uri: string }
  | { type: 'interrupt'; uri: string; order: number }
  | { type: 'runForms' | 'runAll' | 'hideAll' | 'showAll' | 'insertField'; notebook: string }
  | { type: 'saveRun' | 'history' | 'stop'; notebook: string }
  | { type: 'openSettings' | 'toggleDensity' };

export class FormPanel implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewId = 'colabForms.form';
  static readonly editorId = 'colabForms.editor';

  private view?: vscode.WebviewView;
  private editorPanel?: vscode.WebviewPanel;
  private pendingScroll?: string;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly tracker: NotebookTracker,
    private readonly executions: ExecutionTracker,
    private readonly runs: Runs,
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    this.initializeWebview(view.webview);
    view.onDidChangeVisibility(() => view.visible && this.refresh());
    view.onDidDispose(() => (this.view = undefined));
  }

  showBeside(): void {
    if (this.editorPanel) {
      this.editorPanel.reveal();
      return;
    }
    if (!this.tracker.current) {
      void vscode.window.showInformationMessage('Colab Forms: open a Jupyter notebook first.');
      return;
    }
    this.resolveEditorPanel(vscode.window.createWebviewPanel(
      FormPanel.editorId, 'Colab Forms', vscode.ViewColumn.Beside, { retainContextWhenHidden: true },
    ));
  }

  resolveEditorPanel(panel: vscode.WebviewPanel): void {
    this.editorPanel = panel;
    panel.iconPath = vscode.Uri.joinPath(this.extensionUri, 'media', 'icon.png');
    this.initializeWebview(panel.webview);
    panel.onDidChangeViewState(() => panel.visible && this.refresh());
    panel.onDidDispose(() => {
      if (this.editorPanel === panel) this.editorPanel = undefined;
    });
  }

  private initializeWebview(webview: vscode.Webview): void {
    const media = vscode.Uri.joinPath(this.extensionUri, 'media');
    webview.options = { enableScripts: true, enableCommandUris: false, localResourceRoots: [media] };
    webview.onDidReceiveMessage((message: Incoming) => void this.onMessage(message, webview));
    webview.html = this.html(webview, media);
  }

  async show(cellUri?: string): Promise<void> {
    this.pendingScroll = cellUri;
    await vscode.commands.executeCommand(`${FormPanel.viewId}.focus`);
    this.refresh();
  }

  command(name: 'foldAll' | 'unfoldAll' | 'focusFilter'): void {
    void this.view?.webview.postMessage({ type: 'command', name });
  }

  /** Debounced: typing in a cell fires many change events. */
  scheduleRefresh(delay = 100): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.refresh(), delay);
  }

  refresh(): void {
    const sidebar = this.view?.visible ? this.view.webview : undefined;
    const editor = this.editorPanel?.visible ? this.editorPanel.webview : undefined;
    if (!sidebar && !editor) {
      return;
    }
    const model = this.buildModel();
    if (editor) void editor.postMessage({ type: 'render', model });
    if (sidebar) {
      void sidebar.postMessage({ type: 'render', model: { ...model, scrollTo: this.pendingScroll } });
      this.pendingScroll = undefined;
    }
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.editorPanel?.dispose();
  }

  private buildModel(): PanelModel {
    const editor = this.tracker.current;
    const panelSettings = settings().panel;
    if (!editor) {
      return { cells: [], settings: panelSettings };
    }
    const nb = editor.notebook;
    const active = this.tracker.activeIndex;
    let activeUri: string | undefined;

    const cells: CellModel[] = formCells(nb).map(({ cell, spec }) => {
      const uri = cell.document.uri.toString();
      if (cell.index === active) activeUri = uri;
      const content = buildFormContent(spec, uri, { math: renderMath });
      return {
        uri,
        index: cell.index,
        title: content.title ?? `Cell ${cell.index + 1}`,
        hasTitle: content.hasTitle,
        runAuto: content.runAuto,
        titleOnly: content.titleOnly,
        items: content.items,
        formOnly: isFormOnly(cell),
        exec: execInfo(cell),
        runningFor: this.executions.elapsed(cell),
      };
    });

    return {
      notebook: nb.uri.toString(),
      runs: this.runs.status(nb),
      notebookName: decodeURIComponent(nb.uri.path.split('/').pop() ?? ''),
      cells,
      activeUri,
      settings: panelSettings,
    };
  }

  private async onMessage(m: Incoming, source: vscode.Webview): Promise<void> {
    const editor = this.tracker.current;
    const nb = 'notebook' in m
      ? vscode.workspace.notebookDocuments.find((notebook) => notebook.uri.toString() === m.notebook)
      : undefined;
    switch (m.type) {
      case 'ready':
        this.refresh();
        return;
      case 'saveRun':
      case 'history':
      case 'stop':
        if (nb && nb === editor?.notebook) await vscode.commands.executeCommand('colabForms.' + m.type);
        return;
      case 'runForms':
        if (nb && !this.runs.status(nb).restoring) await runCells(nb, formCells(nb).map((f) => f.cell.index));
        return;
      case 'runAll':
        if (nb && !this.runs.status(nb).restoring) await runAll(nb);
        return;
      case 'hideAll':
      case 'showAll':
        if (nb) await setCodeHidden(nb, formCells(nb).map((f) => f.cell), m.type === 'hideAll');
        return;
      case 'insertField': {
        const index = this.tracker.activeIndex;
        if (!editor || editor.notebook !== nb || index === undefined || index >= editor.notebook.cellCount) return;
        const cell = editor.notebook.cellAt(index);
        if (cell.kind !== vscode.NotebookCellKind.Code) {
          void vscode.window.showInformationMessage('Colab Forms: select a notebook code cell first.');
          return;
        }
        if (vscode.window.activeTextEditor?.document !== cell.document) {
          await vscode.window.showTextDocument(cell.document, { viewColumn: editor.viewColumn });
        }
        await vscode.commands.executeCommand('colabForms.insertField');
        return;
      }
      case 'openSettings':
        await vscode.commands.executeCommand('colabForms.openSettings');
        return;
      case 'toggleDensity':
        await vscode.commands.executeCommand('colabForms.panel.toggleDensity');
        return;
    }

    const ref = findCell(m.uri);
    if (!ref) return;
    switch (m.type) {
      case 'set': {
        const param = parseForm(ref.cell.document.getText()).params.find((p) => p.line === m.line);
        const value = m.text !== undefined && param ? coerceTextInput(param, m.text) : m.value;
        if (value === undefined) return;
        const result = await setParamValue(m.uri, m.line, m.name, value);
        void source.postMessage({ type: 'error', key: `${m.uri}#${m.line}`, message: result.ok ? '' : result.error });
        break;
      }
      case 'browse':
        await vscode.commands.executeCommand('colabForms.browsePath', m.uri, m.line, m.name, m.kind);
        break;
      case 'run':
        if (!this.runs.status(ref.notebook).restoring && this.executions.elapsed(ref.cell) === undefined) await runCell(ref);
        break;
      case 'interrupt':
        // A click can arrive after this execution finished or the next one started.
        if (ref.cell.executionSummary?.executionOrder !== m.order || this.executions.elapsed(ref.cell) === undefined) return;
        try {
          await vscode.commands.executeCommand('notebook.cell.cancelExecution', {
            document: ref.notebook.uri, ranges: [{ start: ref.cell.index, end: ref.cell.index + 1 }],
          });
        } catch (e) {
          void vscode.window.showWarningMessage('Could not interrupt the cell. ' + String(e));
        }
        break;
      case 'reveal':
        await revealCell(ref, { preserveFocus: !m.focus, line: m.line });
        break;
      case 'revealParam':
        await revealParamInCode(ref, m.line, m.name);
        return;
      case 'toggleCode':
        await toggleFormOnly(ref);
        break;
    }
    this.scheduleRefresh();
  }

  private html(webview: vscode.Webview, media: vscode.Uri): string {
    const nonce = Array.from({ length: 32 }, () => Math.floor(Math.random() * 36).toString(36)).join('');
    const css = webview.asWebviewUri(vscode.Uri.joinPath(media, 'panel.css'));
    const icons = webview.asWebviewUri(vscode.Uri.joinPath(media, 'codicons', 'codicon.css'));
    const js = webview.asWebviewUri(vscode.Uri.joinPath(media, 'panel.js'));
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; style-src ${webview.cspSource}; font-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${icons}">
  <link rel="stylesheet" href="${css}">
</head>
<body>
  <div id="app"><p class="empty">Open a Jupyter notebook with <code># @param</code> cells.</p></div>
  <script nonce="${nonce}" src="${js}"></script>
</body>
</html>`;
  }
}
