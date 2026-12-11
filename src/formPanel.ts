/**
 * Side-panel form for the whole notebook: every form cell as a Colab-style card.
 * Two-way sync: editing the code updates the panel, editing the panel rewrites the code.
 * The panel follows the selected cell, and focusing a card reveals its cell.
 */

import * as vscode from 'vscode';
import { PanelSettings, settings } from './config';
import { buildFormContent, ItemModel } from './core/formModel';
import { coerceTextInput, UiValue } from './core/literal';
import { ExecutionTracker } from './execution';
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
  | { type: 'runForms' | 'runAll' | 'hideAll' | 'showAll' | 'insertField' | 'openSettings' };

export class FormPanel implements vscode.WebviewViewProvider {
  static readonly viewId = 'colabForms.form';

  private view?: vscode.WebviewView;
  private pendingScroll?: string;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly tracker: NotebookTracker,
    private readonly executions: ExecutionTracker,
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    const media = vscode.Uri.joinPath(this.extensionUri, 'media');
    view.webview.options = { enableScripts: true, enableCommandUris: false, localResourceRoots: [media] };
    view.webview.html = this.html(view.webview, media);
    view.webview.onDidReceiveMessage((m: Incoming) => void this.onMessage(m));
    view.onDidChangeVisibility(() => view.visible && this.refresh());
    view.onDidDispose(() => (this.view = undefined));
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
    if (!this.view?.visible) {
      return;
    }
    const model = this.buildModel();
    model.scrollTo = this.pendingScroll;
    this.pendingScroll = undefined;
    void this.view.webview.postMessage({ type: 'render', model });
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
      notebookName: decodeURIComponent(nb.uri.path.split('/').pop() ?? ''),
      cells,
      activeUri,
      settings: panelSettings,
    };
  }

  private async onMessage(m: Incoming): Promise<void> {
    const nb = this.tracker.current?.notebook;
    switch (m.type) {
      case 'ready':
        this.refresh();
        return;
      case 'runForms':
        if (nb) await runCells(nb, formCells(nb).map((f) => f.cell.index));
        return;
      case 'runAll':
        if (nb) await runAll(nb);
        return;
      case 'hideAll':
      case 'showAll':
        if (nb) await setCodeHidden(nb, formCells(nb).map((f) => f.cell), m.type === 'hideAll');
        return;
      case 'insertField':
        await vscode.commands.executeCommand('colabForms.insertField');
        return;
      case 'openSettings':
        await vscode.commands.executeCommand('colabForms.openSettings');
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
        void this.view?.webview.postMessage({ type: 'error', key: `${m.uri}#${m.line}`, message: result.ok ? '' : result.error });
        break;
      }
      case 'browse':
        await vscode.commands.executeCommand('colabForms.browsePath', m.uri, m.line, m.name, m.kind);
        break;
      case 'run':
        await runCell(ref);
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
