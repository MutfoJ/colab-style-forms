/**
 * The bar under each form cell. When the code is hidden it doubles as a compact inline form,
 * like Colab: one clickable chip per param ("epochs: 10", "◉ use_amp").
 */

import * as vscode from 'vscode';
import { settings } from './config';
import { displayValue } from './core/literal';
import { formLabel, hasForm, parseForm, ParamSpec } from './core/parser';
import { isFormOnly } from './notebook';

export class FormStatusBarProvider implements vscode.NotebookCellStatusBarItemProvider {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeCellStatusBarItems = this.changed.event;

  refresh(): void {
    this.changed.fire();
  }

  provideCellStatusBarItems(cell: vscode.NotebookCell): vscode.NotebookCellStatusBarItem[] {
    if (cell.kind !== vscode.NotebookCellKind.Code) {
      return [];
    }
    const spec = parseForm(cell.document.getText());
    if (!hasForm(spec)) {
      return [];
    }
    const cfg = settings();
    const uri = cell.document.uri.toString();
    const formOnly = isFormOnly(cell);
    const Left = vscode.NotebookCellStatusBarAlignment.Left;
    const Right = vscode.NotebookCellStatusBarAlignment.Right;
    const items: vscode.NotebookCellStatusBarItem[] = [];

    const n = spec.params.length;
    const showChips = n > 0 && (cfg.chipMode === 'always' || (cfg.chipMode === 'whenCodeHidden' && formOnly));
    const main = new vscode.NotebookCellStatusBarItem(
      `$(symbol-parameter) ${formLabel(spec) ?? 'Form'}${n && !showChips ? ` · ${n} param${n === 1 ? '' : 's'}` : ''}`,
      Left,
    );
    main.tooltip = 'Open this form in the Colab Forms panel';
    main.command = { title: 'Show form', command: 'colabForms.showForm', arguments: [uri] };
    items.push(main);

    if (showChips) {
      const shown = spec.params.slice(0, cfg.chipMax);
      for (const p of shown) {
        const chip = new vscode.NotebookCellStatusBarItem(chipText(p), Left);
        chip.tooltip = p.error ?? `${p.name} (${p.type}) · click to edit`;
        chip.command = { title: 'Edit', command: 'colabForms.editParam', arguments: [uri, p.line, p.name] };
        items.push(chip);
      }
      if (n > shown.length) {
        const more = new vscode.NotebookCellStatusBarItem(`+${n - shown.length} more`, Left);
        more.tooltip = 'Show all parameters in the Colab Forms panel';
        more.command = { title: 'Show form', command: 'colabForms.showForm', arguments: [uri] };
        items.push(more);
      }
    }

    const toggle = new vscode.NotebookCellStatusBarItem(formOnly ? '$(eye-closed) Show code' : '$(eye) Hide code', Right);
    toggle.tooltip = formOnly
      ? 'Code is hidden. Click to show it (saved in the .ipynb, like Colab)'
      : 'Code is visible. Click to hide it and keep only the form (saved as cellView: "form", like Colab)';
    toggle.command = { title: 'Toggle', command: 'colabForms.toggleFormView', arguments: [uri] };
    items.push(toggle);

    return items;
  }
}

function short(s: string, max = 22): string {
  const t = s.replace(/\s+/g, ' ');
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

function chipText(p: ParamSpec): string {
  if (p.error) {
    return `$(warning) ${p.name}`;
  }
  const v = displayValue(p);
  if (p.type === 'boolean') {
    return `${v === true ? '$(pass-filled)' : '$(circle-large-outline)'} ${p.name}`;
  }
  return `${p.name}: ${short(String(v))}`;
}
