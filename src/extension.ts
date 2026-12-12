import * as vscode from 'vscode';
import { ParamCodeLensProvider } from './codeLens';
import { registerCommands, setExtensionId } from './commands';
import { SECTION, settings } from './config';
import { FormDiagnostics, FormHoverProvider } from './diagnostics';
import { ExecutionTracker } from './execution';
import { FormPanel } from './formPanel';
import { applyFormOnlyState, findCell, formCells, isFormNotebook, isFormOnly, NOTEBOOK_TYPE, NotebookTracker, recordCodeVisible, setInputCollapsed } from './notebook';
import { FormOutlineProvider, FormSymbolProvider } from './outline';
import { FormStatusBarProvider } from './statusBar';
import { Runs } from './runs';

const DEMO_OPENED_KEY = 'demoOpened';

export function activate(context: vscode.ExtensionContext): void {
  setExtensionId(context.extension.id);

  const tracker = new NotebookTracker();
  const executions = new ExecutionTracker();
  const codeLens = new ParamCodeLensProvider();
  const statusBar = new FormStatusBarProvider();
  const diagnostics = new FormDiagnostics();
  const runs = new Runs(context, tracker);
  const panel = new FormPanel(context.extensionUri, tracker, executions, runs);
  const outline = new FormOutlineProvider(tracker, executions);
  const outlineView = vscode.window.createTreeView('colabForms.outline', {
    treeDataProvider: outline,
    showCollapseAll: true,
  });

  const openDemo = async () => {
    await context.globalState.update(DEMO_OPENED_KEY, true);
    const sample = vscode.Uri.joinPath(context.extensionUri, 'samples', 'showcase.ipynb');
    const copy = vscode.Uri.joinPath(context.globalStorageUri, 'Colab Forms Showcase 0.4.ipynb');
    await vscode.workspace.fs.createDirectory(context.globalStorageUri);
    try {
      await vscode.workspace.fs.copy(sample, copy, { overwrite: false });
    } catch (error) {
      if (!(error instanceof vscode.FileSystemError && error.code === 'FileExists')) throw error;
    }

    // Desktop profiles expose local globalStorage through vscode-userdata.
    // Use its real file URI so Jupyter and Saved Runs share the notebook path.
    const notebook = await vscode.workspace.openNotebookDocument(
      copy.scheme === 'vscode-userdata' ? vscode.Uri.file(copy.fsPath) : copy,
    );
    const waveCell = formCells(notebook).find(({ spec }) => spec.title?.text.includes('Live wave explorer'))?.cell;
    const editor = await vscode.window.showNotebookDocument(notebook, { preview: false });
    if (waveCell) {
      const range = new vscode.NotebookRange(waveCell.index, waveCell.index + 1);
      if (settings().autoCollapse && isFormOnly(waveCell)) {
        await setInputCollapsed(editor, [waveCell.index], true);
      }
      editor.selections = [range];
      editor.revealRange(range, vscode.NotebookEditorRevealType.InCenter);
    }
    await panel.show(waveCell?.document.uri.toString());
  };

  const cellSelector: vscode.DocumentSelector = { notebookType: NOTEBOOK_TYPE, language: 'python' };

  // Views that show the whole notebook refresh together, debounced.
  let viewTimer: ReturnType<typeof setTimeout> | undefined;
  const refreshViews = () => {
    if (viewTimer) clearTimeout(viewTimer);
    viewTimer = setTimeout(() => {
      outline.refresh();
      panel.refresh();
    }, 120);
  };

  // Keeps the outline's selection on the selected cell, like the panel does.
  const revealInOutline = () => {
    const index = tracker.activeIndex;
    if (!outlineView.visible || index === undefined) return;
    setTimeout(() => {
      const node = outline.nodeForIndex(index);
      if (node) void outlineView.reveal(node, { select: true, focus: false, expand: false });
    }, 200);
  };

  // Notebooks whose form-only cells were already collapsed in this window.
  const collapsedOnce = new Set<string>();
  const autoCollapse = (editors: readonly vscode.NotebookEditor[]) => {
    for (const editor of editors) {
      const key = editor.notebook.uri.toString();
      if (isFormNotebook(editor.notebook) && !collapsedOnce.has(key)) {
        collapsedOnce.add(key);
        diagnostics.updateNotebook(editor.notebook);
        if (settings().autoCollapse) void applyFormOnlyState(editor);
      }
    }
  };

  context.subscriptions.push(
    tracker,
    runs,
    runs.onDidChange(refreshViews),
    executions,
    executions.onDidChange(() => refreshViews()),
    diagnostics,
    outlineView,
    panel,
    vscode.languages.registerCodeLensProvider(cellSelector, codeLens),
    vscode.languages.registerHoverProvider(cellSelector, new FormHoverProvider()),
    vscode.languages.registerDocumentSymbolProvider(cellSelector, new FormSymbolProvider(), { label: 'Colab Forms' }),
    vscode.notebooks.registerNotebookCellStatusBarItemProvider(NOTEBOOK_TYPE, statusBar),
    vscode.window.registerWebviewViewProvider(FormPanel.viewId, panel, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.window.registerWebviewPanelSerializer(FormPanel.editorId, {
      deserializeWebviewPanel: async (editorPanel) => panel.resolveEditorPanel(editorPanel),
    }),
    vscode.commands.registerCommand('colabForms.openBeside', () => panel.showBeside()),
    vscode.commands.registerCommand('colabForms.openDemo', openDemo),
    ...registerCommands(tracker, {
      showForm: (cellUri) => void panel.show(cellUri),
      panelCommand: (name) => panel.command(name),
    }),

    tracker.onDidChange(() => {
      refreshViews();
      revealInOutline();
    }),
    vscode.workspace.onDidChangeNotebookDocument((e) => {
      if (!isFormNotebook(e.notebook)) return;
      statusBar.refresh();
      refreshViews();
    }),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.uri.scheme === 'vscode-notebook-cell') diagnostics.update(e.document);
    }),
    // A click or keystroke in a hidden cell's code means it was expanded with VS Code's own
    // controls (which extensions can't observe), so the saved state and the panel follow.
    vscode.window.onDidChangeTextEditorSelection((e) => {
      const user =
        e.kind === vscode.TextEditorSelectionChangeKind.Mouse || e.kind === vscode.TextEditorSelectionChangeKind.Keyboard;
      if (!user || e.textEditor.document.uri.scheme !== 'vscode-notebook-cell' || !settings().autoCollapse) return;
      const ref = findCell(e.textEditor.document.uri);
      if (ref && isFormOnly(ref.cell)) void recordCodeVisible(ref);
    }),
    vscode.workspace.onDidOpenNotebookDocument((nb) => isFormNotebook(nb) && diagnostics.updateNotebook(nb)),
    vscode.workspace.onDidCloseNotebookDocument((nb) => {
      collapsedOnce.delete(nb.uri.toString());
      diagnostics.clearNotebook(nb);
      refreshViews();
    }),
    vscode.window.onDidChangeVisibleNotebookEditors(autoCollapse),
    outlineView.onDidChangeVisibility(() => revealInOutline()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration(SECTION)) return;
      codeLens.refresh();
      statusBar.refresh();
      refreshViews();
      if (e.affectsConfiguration(`${SECTION}.diagnostics`)) {
        diagnostics.clearAll();
        vscode.workspace.notebookDocuments.filter(isFormNotebook).forEach((nb) => diagnostics.updateNotebook(nb));
      }
    }),
  );

  vscode.workspace.notebookDocuments.filter(isFormNotebook).forEach((nb) => diagnostics.updateNotebook(nb));
  autoCollapse(vscode.window.visibleNotebookEditors);

  if (context.extensionMode === vscode.ExtensionMode.Production && !context.globalState.get(DEMO_OPENED_KEY)) {
    const openOnFirstRun = () => {
      if (!vscode.window.state.focused) return;
      onFocus.dispose();
      if (context.globalState.get(DEMO_OPENED_KEY)) return;

      const openOnInstall = vscode.workspace.getConfiguration('workbench.welcomePage.walkthroughs')
        .get<boolean>('openOnInstall', true);
      if (openOnInstall) {
        void openDemo().then(
          () => vscode.window.showInformationMessage('Colab Forms demo is open. Select a Python kernel to redraw the wave.'),
          () => vscode.window.showWarningMessage('Colab Forms could not open the demo. Try Colab Forms: See Demo from the Command Palette.'),
        );
      }
    };
    const onFocus = vscode.window.onDidChangeWindowState(openOnFirstRun);
    context.subscriptions.push(onFocus);
    openOnFirstRun();
  }
}

export function deactivate(): void {}
