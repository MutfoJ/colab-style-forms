/**
 * Notebook helpers shared by every feature. Everything here goes through stable VS Code
 * APIs and only ever edits cell *text* or cell *metadata*: the Jupyter extension, the kernel
 * and the outputs are left alone.
 */

import * as vscode from 'vscode';
import { settings } from './config';
import { formatParamValue, UiValue } from './core/literal';
import { FormSpec, hasForm, parseForm, ParamSpec } from './core/parser';
import { validateParamValue } from './core/validation';

export const NOTEBOOK_TYPE = 'jupyter-notebook';

export interface CellRef {
  notebook: vscode.NotebookDocument;
  cell: vscode.NotebookCell;
}

export interface FormCell extends CellRef {
  spec: FormSpec;
}

export function isFormNotebook(nb: vscode.NotebookDocument | undefined): nb is vscode.NotebookDocument {
  return !!nb && nb.notebookType === NOTEBOOK_TYPE && !nb.isClosed;
}

/** Finds the notebook cell whose text document has this URI. */
export function findCell(cellUri: vscode.Uri | string): CellRef | undefined {
  const key = cellUri.toString();
  for (const notebook of vscode.workspace.notebookDocuments) {
    if (!isFormNotebook(notebook)) {
      continue;
    }
    for (const cell of notebook.getCells()) {
      if (cell.document.uri.toString() === key) {
        return { notebook, cell };
      }
    }
  }
  return undefined;
}

/** Code cells that contain a title, markdown or params. */
export function formCells(notebook: vscode.NotebookDocument): FormCell[] {
  const out: FormCell[] = [];
  for (const cell of notebook.getCells()) {
    if (cell.kind !== vscode.NotebookCellKind.Code) {
      continue;
    }
    const spec = parseForm(cell.document.getText());
    if (hasForm(spec)) {
      out.push({ notebook, cell, spec });
    }
  }
  return out;
}

export function editorFor(notebook: vscode.NotebookDocument): vscode.NotebookEditor | undefined {
  return vscode.window.visibleNotebookEditors.find((e) => e.notebook === notebook);
}

// ---------------------------------------------------------------------------
// Which notebook the panel and outline follow
// ---------------------------------------------------------------------------

/**
 * Focusing a Forms view clears `activeNotebookEditor`, so views follow the last Jupyter
 * notebook editor that was active instead.
 */
export class NotebookTracker implements vscode.Disposable {
  private editor?: vscode.NotebookEditor;
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  private readonly subs: vscode.Disposable[];

  constructor() {
    this.track(vscode.window.activeNotebookEditor ?? vscode.window.visibleNotebookEditors.find((e) => isFormNotebook(e.notebook)));
    this.subs = [
      vscode.window.onDidChangeActiveNotebookEditor((e) => this.track(e)),
      vscode.window.onDidChangeNotebookEditorSelection((e) => this.track(e.notebookEditor)),
      vscode.window.onDidChangeVisibleNotebookEditors((editors) => {
        if (this.editor && editors.includes(this.editor)) return;
        const visibleNotebook = editors.find((e) => isFormNotebook(e.notebook));
        if (visibleNotebook === this.editor) return;
        this.editor = visibleNotebook;
        this.changed.fire();
      }),
    ];
  }

  get current(): vscode.NotebookEditor | undefined {
    return this.editor && isFormNotebook(this.editor.notebook) ? this.editor : undefined;
  }

  /** Index of the first selected cell in the tracked editor. */
  get activeIndex(): number | undefined {
    return this.current?.selections[0]?.start;
  }

  private track(editor: vscode.NotebookEditor | undefined): void {
    if (editor && isFormNotebook(editor.notebook)) {
      this.editor = editor;
      this.changed.fire();
    }
  }

  dispose(): void {
    this.subs.forEach((s) => s.dispose());
    this.changed.dispose();
  }
}

// ---------------------------------------------------------------------------
// Code visibility. Colab saves it as ipynb cell metadata `cellView: "form"`.
// ---------------------------------------------------------------------------

type Meta = { [key: string]: unknown };

/**
 * The built-in ipynb serializer keeps a cell's .ipynb `metadata` object nested under
 * `NotebookCell.metadata.metadata` (older VS Code versions used `metadata.custom.metadata`).
 */
function ipynbMetaLocation(cell: vscode.NotebookCell): { meta: Meta; legacy: boolean } {
  const m = (cell.metadata ?? {}) as Meta;
  const custom = m.custom as Meta | undefined;
  if (custom && typeof custom === 'object' && 'metadata' in custom) {
    return { meta: (custom.metadata as Meta) ?? {}, legacy: true };
  }
  return { meta: (m.metadata as Meta) ?? {}, legacy: false };
}

export function isFormOnly(cell: vscode.NotebookCell): boolean {
  const { meta } = ipynbMetaLocation(cell);
  if (meta.cellView === 'form') {
    return true;
  }
  if (meta.cellView === 'code') {
    return false;
  }
  return parseForm(cell.document.getText()).title?.displayMode === 'form';
}

function cellViewEdit(cell: vscode.NotebookCell, formOnly: boolean): vscode.NotebookEdit {
  const { meta, legacy } = ipynbMetaLocation(cell);
  const next: Meta = { ...meta };
  if (formOnly) {
    next.cellView = 'form';
  } else if (parseForm(cell.document.getText()).title?.displayMode === 'form') {
    next.cellView = 'code'; // explicit, so the title's display-mode doesn't hide it again on reopen
  } else {
    delete next.cellView;
  }
  const current = (cell.metadata ?? {}) as Meta;
  const newCellMeta: Meta = legacy
    ? { ...current, custom: { ...(current.custom as Meta), metadata: next } }
    : { ...current, metadata: next };
  return vscode.NotebookEdit.updateCellMetadata(cell.index, newCellMeta);
}

/**
 * Collapses or expands the code of the given cells with VS Code's built-in commands.
 * They act on the selection, so the cells are selected first and the selection restored.
 */
export async function setInputCollapsed(
  editor: vscode.NotebookEditor,
  indices: number[],
  collapsed: boolean,
): Promise<void> {
  if (indices.length === 0) {
    return;
  }
  const previous = editor.selections;
  editor.selections = indices.map((i) => new vscode.NotebookRange(i, i + 1));
  try {
    await vscode.commands.executeCommand(
      collapsed ? 'notebook.cell.collapseCellInput' : 'notebook.cell.expandCellInput',
      { ranges: indices.map((i) => ({ start: i, end: i + 1 })), document: editor.notebook.uri },
    );
  } finally {
    editor.selections = previous;
  }
}

/** Hides or shows the code of several cells: saves `cellView` and collapses in the editor. */
export async function setCodeHidden(
  notebook: vscode.NotebookDocument,
  cells: vscode.NotebookCell[],
  hidden: boolean,
): Promise<void> {
  const changing = cells.filter((c) => isFormOnly(c) !== hidden);
  if (changing.length) {
    const edit = new vscode.WorkspaceEdit();
    edit.set(notebook.uri, changing.map((c) => cellViewEdit(c, hidden)));
    await vscode.workspace.applyEdit(edit);
  }
  const editor = editorFor(notebook);
  if (editor) {
    await setInputCollapsed(editor, cells.map((c) => c.index), hidden);
  }
}

export function toggleFormOnly(ref: CellRef): Promise<void> {
  return setCodeHidden(ref.notebook, [ref.cell], !isFormOnly(ref.cell));
}

/**
 * Records that a hidden cell's code is visible again, without touching the editor.
 * VS Code doesn't tell extensions when a cell is expanded with its own controls, but a
 * click or keystroke inside the code proves it is visible, so the saved state follows.
 */
export async function recordCodeVisible(ref: CellRef): Promise<void> {
  if (!isFormOnly(ref.cell)) {
    return;
  }
  const edit = new vscode.WorkspaceEdit();
  edit.set(ref.notebook.uri, [cellViewEdit(ref.cell, false)]);
  await vscode.workspace.applyEdit(edit);
}

/** Collapses every form-only cell of a notebook (used when a notebook opens). */
export async function applyFormOnlyState(editor: vscode.NotebookEditor): Promise<void> {
  const indices = formCells(editor.notebook)
    .filter((f) => isFormOnly(f.cell))
    .map((f) => f.cell.index);
  await setInputCollapsed(editor, indices, true);
}

// ---------------------------------------------------------------------------
// Running and revealing
// ---------------------------------------------------------------------------

export async function runCells(notebook: vscode.NotebookDocument, indices: number[]): Promise<void> {
  if (indices.length === 0) {
    return;
  }
  await vscode.commands.executeCommand('notebook.cell.execute', {
    ranges: indices.map((i) => ({ start: i, end: i + 1 })),
    document: notebook.uri,
  });
}

export function runCell(ref: CellRef): Promise<void> {
  return runCells(ref.notebook, [ref.cell.index]);
}

export async function runAll(notebook: vscode.NotebookDocument): Promise<void> {
  if (!editorFor(notebook)) {
    await vscode.window.showNotebookDocument(notebook);
  }
  await vscode.commands.executeCommand('notebook.execute', notebook.uri);
}

export async function revealCell(
  ref: CellRef,
  options: { preserveFocus?: boolean; line?: number } = {},
): Promise<void> {
  if (options.line !== undefined && !options.preserveFocus) {
    // Opens the cell's editor with the cursor on the param line.
    const pos = new vscode.Position(options.line, 0);
    await vscode.window.showTextDocument(ref.cell.document, { selection: new vscode.Range(pos, pos) });
    return;
  }
  const editor =
    editorFor(ref.notebook) ??
    (await vscode.window.showNotebookDocument(ref.notebook, { preserveFocus: options.preserveFocus }));
  const range = new vscode.NotebookRange(ref.cell.index, ref.cell.index + 1);
  editor.selections = [range];
  editor.revealRange(range, vscode.NotebookEditorRevealType.InCenterIfOutsideViewport);
}

let lineFlash: vscode.TextEditorDecorationType | undefined;

/**
 * "Show in code": shows the cell's code if it is hidden, puts the cursor on the param,
 * selects its name and briefly highlights the line, so it is easy to spot.
 */
export async function revealParamInCode(ref: CellRef, line: number, name: string): Promise<void> {
  if (isFormOnly(ref.cell)) {
    await setCodeHidden(ref.notebook, [ref.cell], false);
  }
  const param = findParam(ref, line, name);
  const lineNo = Math.min(param?.line ?? line, ref.cell.document.lineCount - 1);
  const text = ref.cell.document.lineAt(lineNo).text;
  const col = text.indexOf(name);
  const range =
    col >= 0 ? new vscode.Range(lineNo, col, lineNo, col + name.length) : new vscode.Range(lineNo, 0, lineNo, 0);
  const editor = await vscode.window.showTextDocument(ref.cell.document, { selection: range, preserveFocus: false });
  editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);

  lineFlash ??= vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new vscode.ThemeColor('editor.rangeHighlightBackground'),
    overviewRulerColor: new vscode.ThemeColor('editorOverviewRuler.rangeHighlightForeground'),
  });
  const flash = lineFlash;
  editor.setDecorations(flash, [new vscode.Range(lineNo, 0, lineNo, 0)]);
  setTimeout(() => editor.setDecorations(flash, []), 1600);
}

export interface ExecInfo {
  order?: number;
  success?: boolean;
  /** Milliseconds. */
  duration?: number;
}

export function execInfo(cell: vscode.NotebookCell): ExecInfo | undefined {
  const s = cell.executionSummary;
  if (!s) {
    return undefined;
  }
  return {
    order: s.executionOrder,
    success: s.success,
    duration: s.timing ? s.timing.endTime - s.timing.startTime : undefined,
  };
}

// ---------------------------------------------------------------------------
// Writing a param value back into the cell source
// ---------------------------------------------------------------------------

export type SetResult = { ok: true } | { ok: false; error: string };

/** Re-parses the cell, so a stale line number from the UI can't overwrite the wrong text. */
export function findParam(ref: CellRef, line: number, name: string): ParamSpec | undefined {
  const params = parseForm(ref.cell.document.getText()).params;
  return params.find((p) => p.line === line && p.name === name) ?? params.find((p) => p.name === name);
}

export async function setParamValue(
  cellUri: vscode.Uri | string,
  line: number,
  name: string,
  value: UiValue,
): Promise<SetResult> {
  const ref = findCell(cellUri);
  if (!ref) {
    return { ok: false, error: 'Cell not found (was the notebook closed?)' };
  }
  const param = findParam(ref, line, name);
  if (!param) {
    return { ok: false, error: `Parameter "${name}" no longer exists in this cell` };
  }
  const problem = validateParamValue(param, value);
  if (problem) {
    return { ok: false, error: problem };
  }

  const text = formatParamValue(param, value);
  if (text === param.valueText) {
    return { ok: true };
  }
  const edit = new vscode.WorkspaceEdit();
  edit.replace(
    ref.cell.document.uri,
    new vscode.Range(param.line, param.valueStart, param.line, param.valueEnd),
    text,
  );
  if (!(await vscode.workspace.applyEdit(edit))) {
    return { ok: false, error: 'VS Code rejected the edit' };
  }

  if (parseForm(ref.cell.document.getText()).title?.runAuto && settings().respectRunAuto) {
    await runCell(ref);
  }
  return { ok: true };
}
