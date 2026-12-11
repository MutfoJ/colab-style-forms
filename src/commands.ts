/** Commands behind the CodeLens, cell bar, outline, toolbars and panel. */

import * as path from 'path';
import * as vscode from 'vscode';
import { SECTION, settings } from './config';
import { coerceTextInput, displayValue, UiValue } from './core/literal';
import { optionLabel } from './core/loose';
import type { ParamSpec } from './core/parser';
import { validateParamValue } from './core/validation';
import { insertFormField } from './insertField';
import {
  CellRef,
  findCell,
  findParam,
  formCells,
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

/**
 * Commands are called with a cell URI string (our CodeLens/status bar/panel), a tree node
 * with a `uri`, or a NotebookCell (the `notebook/cell/title` menu). With none of these,
 * the selected cell of the active notebook is used.
 */
export function resolveCellArg(arg: unknown): CellRef | undefined {
  if (typeof arg === 'string') {
    return findCell(arg);
  }
  const obj = arg as { uri?: unknown; document?: vscode.TextDocument; notebook?: vscode.NotebookDocument } | undefined;
  if (typeof obj?.uri === 'string') {
    return findCell(obj.uri);
  }
  if (obj?.document?.uri && obj.notebook) {
    return { notebook: obj.notebook, cell: obj as unknown as vscode.NotebookCell };
  }
  const editor = vscode.window.activeNotebookEditor;
  const sel = editor?.selections[0];
  if (editor && sel && !sel.isEmpty) {
    return { notebook: editor.notebook, cell: editor.notebook.cellAt(sel.start) };
  }
  return undefined;
}

/** The notebook a toolbar command applies to: the argument's, else the tracked one. */
function resolveNotebook(arg: unknown, tracker: NotebookTracker): vscode.NotebookDocument | undefined {
  const fromArg = arg as { notebookEditor?: { notebookUri?: vscode.Uri } } | vscode.Uri | undefined;
  const uri = fromArg instanceof vscode.Uri ? fromArg : fromArg?.notebookEditor?.notebookUri;
  if (uri) {
    const nb = vscode.workspace.notebookDocuments.find((d) => d.uri.toString() === uri.toString());
    if (nb) return nb;
  }
  return vscode.window.activeNotebookEditor?.notebook ?? tracker.current?.notebook;
}

// ---------------------------------------------------------------------------
// Quick editing (CodeLens, cell bar chips, outline)
// ---------------------------------------------------------------------------

async function askDropdown(p: ParamSpec): Promise<UiValue | undefined> {
  const current = optionLabel(displayValue(p));
  type Item = vscode.QuickPickItem & { value?: UiValue; other?: boolean };
  const items: Item[] = (p.options ?? []).map((o) => ({
    label: optionLabel(o),
    description: optionLabel(o) === current ? '$(check) current' : undefined,
    value: typeof o === 'object' || o === null ? optionLabel(o) : o,
  }));
  if (p.allowInput) {
    items.push({ label: '$(edit) Other value…', other: true, alwaysShow: true });
  }
  const picked = await vscode.window.showQuickPick(items, { title: p.name, placeHolder: `Current: ${current}` });
  if (!picked) {
    return undefined;
  }
  return picked.other ? askText(p, current) : picked.value;
}

async function askText(p: ParamSpec, initial: string): Promise<UiValue | undefined> {
  const hint =
    p.type === 'slider'
      ? `Number from ${p.min ?? '?'} to ${p.max ?? '?'}${p.step !== undefined ? `, step ${p.step}` : ''}`
      : p.type === 'date'
        ? 'Date as YYYY-MM-DD'
        : p.type === 'raw'
          ? 'Python expression (written as-is)'
          : p.widget === 'color'
            ? 'Color such as #ff8800'
            : `${p.type} value`;
  const text = await vscode.window.showInputBox({
    title: p.name,
    value: initial,
    prompt: hint,
    placeHolder: p.placeholder,
    validateInput: (t) => validateParamValue(p, coerceTextInput(p, t)),
  });
  return text === undefined ? undefined : coerceTextInput(p, text);
}

async function browsePath(uri: string, line: number, name: string, kind: 'file' | 'folder'): Promise<void> {
  const ref = findCell(uri);
  if (!ref) return;
  const base = ref.notebook.uri.scheme === 'file' ? vscode.Uri.joinPath(ref.notebook.uri, '..') : undefined;
  const picked = await vscode.window.showOpenDialog({
    canSelectFiles: kind === 'file',
    canSelectFolders: kind === 'folder',
    canSelectMany: false,
    defaultUri: base,
    openLabel: `Use this ${kind}`,
  });
  if (!picked?.[0]) return;
  let value = picked[0].fsPath;
  if (base) {
    const rel = path.relative(base.fsPath, value);
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
      value = rel === '' ? '.' : rel; // relative to the notebook, so the notebook stays portable
    }
  }
  const result = await setParamValue(uri, line, name, value.split(path.sep).join('/'));
  if (!result.ok) vscode.window.showWarningMessage(`Colab Forms: ${result.error}`);
}

async function editParam(arg: unknown, lineArg?: number, nameArg?: string): Promise<void> {
  // From a tree node: { uri, line, name }; from CodeLens/chips: (uri, line, name).
  const node = arg as { uri?: string; line?: number; name?: string };
  const uri = typeof arg === 'string' ? arg : node?.uri;
  const line = typeof arg === 'string' ? lineArg : node?.line;
  const name = typeof arg === 'string' ? nameArg : node?.name;
  if (!uri || line === undefined || !name) return;

  const ref = findCell(uri);
  const p = ref && findParam(ref, line, name);
  if (!p) return;

  if (p.widget === 'file' || p.widget === 'folder') {
    const choice = await vscode.window.showQuickPick([`$(${p.widget}) Browse…`, '$(edit) Type a path'], { title: p.name });
    if (!choice) return;
    if (choice.includes('Browse')) return browsePath(uri, p.line, p.name, p.widget);
  }

  let value: UiValue | undefined;
  switch (p.type) {
    case 'boolean':
      value = displayValue(p) !== true; // one click toggles, like a checkbox
      break;
    case 'dropdown':
      value = await askDropdown(p);
      break;
    case 'raw':
      value = await askText(p, p.valueText);
      break;
    default:
      value = await askText(p, String(displayValue(p)));
  }
  if (value === undefined) return;
  const result = await setParamValue(uri, p.line, p.name, value);
  if (!result.ok) vscode.window.showWarningMessage(`Colab Forms: ${result.error}`);
}

// ---------------------------------------------------------------------------

export interface CommandHooks {
  showForm(cellUri?: string): void;
  panelCommand(name: 'foldAll' | 'unfoldAll' | 'focusFilter'): void;
}

export function registerCommands(tracker: NotebookTracker, hooks: CommandHooks): vscode.Disposable[] {
  const reg = vscode.commands.registerCommand;
  const withNotebook = (fn: (nb: vscode.NotebookDocument) => Thenable<unknown> | unknown) => async (arg?: unknown) => {
    const nb = resolveNotebook(arg, tracker);
    if (nb) {
      await fn(nb);
    } else {
      vscode.window.showInformationMessage('Colab Forms: open a Jupyter notebook first.');
    }
  };

  return [
    reg('colabForms.editParam', editParam),
    reg('colabForms.browsePath', browsePath),
    reg('colabForms.insertField', insertFormField),

    reg('colabForms.toggleFormView', async (arg?: unknown) => {
      const ref = resolveCellArg(arg);
      if (ref) await toggleFormOnly(ref);
    }),
    reg('colabForms.hideCode', async (arg?: unknown) => {
      const ref = resolveCellArg(arg);
      if (ref) await setCodeHidden(ref.notebook, [ref.cell], true);
    }),
    reg('colabForms.showCode', async (arg?: unknown) => {
      const ref = resolveCellArg(arg);
      if (ref) await setCodeHidden(ref.notebook, [ref.cell], false);
    }),
    reg('colabForms.runCell', async (arg?: unknown) => {
      const ref = resolveCellArg(arg);
      if (ref) await runCell(ref);
    }),
    reg('colabForms.revealCell', async (arg?: unknown) => {
      const ref = resolveCellArg(arg);
      if (ref) await revealCell(ref);
    }),
    reg('colabForms.revealParam', async (uri: string, line: number, name?: string) => {
      const ref = findCell(uri);
      if (!ref) return;
      if (name) await revealParamInCode(ref, line, name);
      else await revealCell(ref, { line });
    }),

    reg('colabForms.hideAllCode', withNotebook((nb) => setCodeHidden(nb, formCells(nb).map((f) => f.cell), true))),
    reg('colabForms.showAllCode', withNotebook((nb) => setCodeHidden(nb, formCells(nb).map((f) => f.cell), false))),
    reg('colabForms.runAllForms', withNotebook((nb) => runCells(nb, formCells(nb).map((f) => f.cell.index)))),
    reg('colabForms.runAll', withNotebook((nb) => runAll(nb))),

    reg('colabForms.showForm', (arg?: unknown) => hooks.showForm(resolveCellArg(arg)?.cell.document.uri.toString())),
    reg('colabForms.panel.foldAll', () => hooks.panelCommand('foldAll')),
    reg('colabForms.panel.unfoldAll', () => hooks.panelCommand('unfoldAll')),
    reg('colabForms.panel.filter', () => hooks.panelCommand('focusFilter')),
    reg('colabForms.panel.toggleDensity', async () => {
      const next = settings().panel.density === 'compact' ? 'comfortable' : 'compact';
      await vscode.workspace.getConfiguration(SECTION).update('panel.density', next, vscode.ConfigurationTarget.Global);
    }),
    reg('colabForms.openSettings', () =>
      vscode.commands.executeCommand('workbench.action.openSettings', `@ext:${extensionId()}`),
    ),
  ];
}

let cachedId: string | undefined;
export function setExtensionId(id: string): void {
  cachedId = id;
}
function extensionId(): string {
  return cachedId ?? SECTION;
}
