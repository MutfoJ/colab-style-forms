/**
 * Clickable controls above each `# @param` line, and Run / Panel / Hide above `# @title`.
 * CodeLens on a notebook cell editor is plain stable API: the cell is a TextDocument.
 */

import * as vscode from 'vscode';
import { settings } from './config';
import { displayValue } from './core/literal';
import { parseForm, ParamSpec } from './core/parser';

export class ParamCodeLensProvider implements vscode.CodeLensProvider {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.changed.event;

  refresh(): void {
    this.changed.fire();
  }

  provideCodeLenses(doc: vscode.TextDocument): vscode.CodeLens[] {
    const mode = settings().codeLensMode;
    if (mode === 'off') {
      return [];
    }
    const spec = parseForm(doc.getText());
    const uri = doc.uri.toString();
    const lenses: vscode.CodeLens[] = [];

    // Header actions sit on the @title line, or on the first form line when there is no title.
    const firstItem = spec.items[0];
    const headerLine =
      spec.title?.line ?? (firstItem ? (firstItem.kind === 'markdown' ? firstItem.line : firstItem.param.line) : undefined);
    if (headerLine !== undefined && (spec.title || mode === 'title')) {
      const at = new vscode.Range(headerLine, 0, headerLine, 0);
      lenses.push(
        new vscode.CodeLens(at, { title: '$(play) Run', command: 'colabForms.runCell', arguments: [uri] }),
        new vscode.CodeLens(at, { title: '$(layout-sidebar-right) Panel', command: 'colabForms.showForm', arguments: [uri] }),
        new vscode.CodeLens(at, { title: '$(eye) Hide code', tooltip: 'Hide the code and keep only the form', command: 'colabForms.toggleFormView', arguments: [uri] }),
      );
    }

    if (mode === 'params') {
      for (const p of spec.params) {
        lenses.push(
          new vscode.CodeLens(new vscode.Range(p.line, 0, p.line, 0), {
            title: lensTitle(p),
            tooltip: p.error ?? `Edit ${p.name} (${p.type})`,
            command: 'colabForms.editParam',
            arguments: [uri, p.line, p.name],
          }),
        );
      }
    }
    return lenses;
  }
}

function short(v: unknown, max = 40): string {
  const s = String(v).replace(/\s+/g, ' ');
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

function lensTitle(p: ParamSpec): string {
  if (p.error) {
    return `$(warning) ${p.name}: ${short(p.error, 70)}`;
  }
  const v = displayValue(p);
  switch (p.type) {
    case 'boolean':
      return `${v === true ? '$(pass-filled)' : '$(circle-large-outline)'} ${p.name}`;
    case 'dropdown':
      return `$(chevron-down) ${p.name}: ${short(v)}`;
    case 'slider':
      return `$(settings) ${p.name}: ${v}   [${p.min ?? '?'} … ${p.max ?? '?'}]`;
    case 'date':
      return `$(calendar) ${p.name}: ${short(v)}`;
    case 'raw':
      return `$(code) ${p.name}: ${short(v)}`;
    default:
      if (p.widget === 'color') return `$(symbol-color) ${p.name}: ${short(v)}`;
      if (p.widget === 'file') return `$(file) ${p.name}: ${short(v)}`;
      if (p.widget === 'folder') return `$(folder) ${p.name}: ${short(v)}`;
      return `$(edit) ${p.name}: ${short(v)}`;
  }
}
