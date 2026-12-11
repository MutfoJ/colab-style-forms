/**
 * "Insert Form Field…": a small wizard like Colab's "Add a form field" dialog.
 * Writes plain Colab syntax at the cursor of the active notebook cell.
 */

import * as vscode from 'vscode';
import { formatPythonNumber, formatPythonString } from './core/literal';
import { parseForm } from './core/parser';
import { findCell, setCodeHidden } from './notebook';

type Kind = 'string' | 'number' | 'integer' | 'slider' | 'boolean' | 'date' | 'dropdown' | 'raw' | 'title' | 'markdown';

/** `kind` is taken by QuickPickItem (separators), so the field type lives in `field`. */
type KindItem = vscode.QuickPickItem & { field?: Kind };

const SEPARATOR = vscode.QuickPickItemKind.Separator;

const KINDS: KindItem[] = [
  { label: 'Parameters', kind: SEPARATOR },
  { label: '$(symbol-string) Text', description: '{type:"string"}', field: 'string' },
  { label: '$(symbol-number) Number', description: '{type:"number"}', field: 'number' },
  { label: '$(symbol-number) Integer', description: '{type:"integer"}', field: 'integer' },
  { label: '$(settings) Slider', description: '{type:"slider", min, max, step}', field: 'slider' },
  { label: '$(pass-filled) Checkbox', description: '{type:"boolean"}', field: 'boolean' },
  { label: '$(calendar) Date', description: '{type:"date"}', field: 'date' },
  { label: '$(symbol-enum) Dropdown', description: '["a", "b"]', field: 'dropdown' },
  { label: '$(code) Python expression', description: '{type:"raw"}', field: 'raw' },
  { label: 'Layout', kind: SEPARATOR },
  { label: '$(symbol-namespace) Form title', description: '# @title', field: 'title' },
  { label: '$(markdown) Markdown text', description: '# @markdown', field: 'markdown' },
];

const IDENT_RE = /^[A-Za-z_][\w.]*(\[[^\]]+\])?$/;

async function ask(prompt: string, value = '', validate?: (v: string) => string | undefined): Promise<string | undefined> {
  return vscode.window.showInputBox({ prompt, value, validateInput: validate, ignoreFocusOut: true });
}

function numberList(text: string): number[] | undefined {
  const nums = text.split(/[,\s]+/).filter(Boolean).map(Number);
  return nums.length && nums.every(Number.isFinite) ? nums : undefined;
}

/** Builds the source line for a param field, or undefined if the user cancelled. */
async function buildParamLine(kind: Kind): Promise<string | undefined> {
  const name = await ask('Variable name', '', (v) => (IDENT_RE.test(v.trim()) ? undefined : 'Enter a Python name, e.g. learning_rate'));
  if (!name) return undefined;
  const n = name.trim();

  switch (kind) {
    case 'string': {
      const v = await ask('Default text');
      return v === undefined ? undefined : `${n} = ${formatPythonString(v)}  # @param {type:"string"}`;
    }
    case 'number':
    case 'integer': {
      const v = await ask('Default value', kind === 'integer' ? '0' : '0.0', (s) =>
        Number.isFinite(Number(s)) && s.trim() !== '' && (kind === 'number' || Number.isInteger(Number(s))) ? undefined : 'Enter a number',
      );
      return v === undefined ? undefined : `${n} = ${formatPythonNumber(Number(v), kind === 'integer')}  # @param {type:"${kind}"}`;
    }
    case 'slider': {
      const range = await ask('Slider as: min, max, step', '0, 100, 1', (s) => {
        const nums = numberList(s);
        if (!nums || nums.length !== 3) return 'Enter three numbers: min, max, step';
        if (nums[0] >= nums[1]) return 'min must be smaller than max';
        return nums[2] > 0 ? undefined : 'step must be positive';
      });
      const nums = range && numberList(range);
      if (!nums) return undefined;
      const [min, max, step] = nums;
      return `${n} = ${formatPythonNumber(min)}  # @param {type:"slider", min:${min}, max:${max}, step:${step}}`;
    }
    case 'boolean': {
      const v = await vscode.window.showQuickPick(['True', 'False'], { placeHolder: 'Default value' });
      return v && `${n} = ${v}  # @param {type:"boolean"}`;
    }
    case 'date': {
      const today = new Date().toISOString().slice(0, 10);
      const v = await ask('Default date (YYYY-MM-DD)', today, (s) => (/^\d{4}-\d{2}-\d{2}$/.test(s) ? undefined : 'Use YYYY-MM-DD'));
      return v === undefined ? undefined : `${n} = "${v}"  # @param {type:"date"}`;
    }
    case 'dropdown': {
      const v = await ask('Options, comma-separated', 'option_a, option_b, option_c');
      if (!v) return undefined;
      const opts = v.split(',').map((s) => s.trim()).filter(Boolean);
      const numeric = opts.every((o) => Number.isFinite(Number(o)));
      const allow = await vscode.window.showQuickPick(['Only these options', 'Also allow custom values'], { placeHolder: 'Allow custom values?' });
      if (!allow) return undefined;
      const list = `[${opts.map((o) => (numeric ? o : JSON.stringify(o))).join(', ')}]`;
      const first = numeric ? opts[0] : formatPythonString(opts[0]);
      return `${n} = ${first}  # @param ${list}${allow.startsWith('Also') ? ' {allow-input: true}' : ''}`;
    }
    case 'raw': {
      const v = await ask('Python expression', 'None', (s) => (s.trim() ? undefined : 'Enter an expression'));
      return v === undefined ? undefined : `${n} = ${v}  # @param {type:"raw"}`;
    }
    default:
      return undefined;
  }
}

export async function insertFormField(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.document.uri.scheme !== 'vscode-notebook-cell') {
    vscode.window.showInformationMessage('Colab Forms: click inside a notebook code cell first, then run "Insert Form Field…" again.');
    return;
  }
  const doc = editor.document;
  const picked = await vscode.window.showQuickPick(KINDS, { placeHolder: 'Which form field?', matchOnDescription: true });
  if (!picked?.field) return;

  if (picked.field === 'title') {
    const text = await ask('Form title', 'My form');
    if (text === undefined) return;
    // Hidden code is saved like Colab's "Hide code" button (cell metadata), so the title
    // line stays clean; only run: "auto" has to live in the code.
    const mode = await vscode.window.showQuickPick(
      [
        { label: '$(eye) Code visible', description: 'Plain title', opts: '', hide: false },
        { label: '$(eye-closed) Code hidden', description: 'Only the title and the form show', opts: '', hide: true },
        { label: '$(zap) Code visible, re-run on every change', description: 'run: "auto"', opts: ' { run: "auto" }', hide: false },
        { label: '$(zap) Code hidden, re-run on every change', description: 'run: "auto"', opts: ' { run: "auto" }', hide: true },
      ],
      { placeHolder: 'How should this form behave?' },
    );
    if (!mode) return;
    const line = `# @title ${text}${mode.opts}`;
    const existing = parseForm(doc.getText()).title;
    await editor.edit((b) =>
      existing ? b.replace(doc.lineAt(existing.line).range, line) : b.insert(new vscode.Position(0, 0), line + '\n'),
    );
    const ref = findCell(doc.uri);
    if (ref) await setCodeHidden(ref.notebook, [ref.cell], mode.hide);
    return;
  }

  let text: string | undefined;
  if (picked.field === 'markdown') {
    const md = await ask('Markdown text (e.g. ### Section, **bold**)', '### ');
    text = md === undefined ? undefined : `# @markdown ${md}`;
  } else {
    text = await buildParamLine(picked.field);
  }
  if (!text) return;

  const current = doc.lineAt(editor.selection.active.line);
  const indent = current.text.slice(0, current.firstNonWhitespaceCharacterIndex);
  await editor.edit((b) => {
    if (current.isEmptyOrWhitespace) {
      b.replace(current.range, indent + text);
    } else {
      b.insert(current.range.end, '\n' + indent + text);
    }
  });
}
