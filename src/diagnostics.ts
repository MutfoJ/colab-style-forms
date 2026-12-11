/**
 * Squiggles for broken annotations and out-of-range values, plus hovers that explain
 * each `# @param` / `# @title` line.
 */

import * as vscode from 'vscode';
import { settings } from './config';
import { displayValue, isExpressionValue } from './core/literal';
import { optionLabel } from './core/loose';
import { parseForm, parseParamLine, parseTitleLine, ParamSpec } from './core/parser';
import { validateParamValue } from './core/validation';
import { findCell } from './notebook';

const SOURCE = 'Colab Forms';

export class FormDiagnostics implements vscode.Disposable {
  private readonly collection = vscode.languages.createDiagnosticCollection('colabForms');

  update(doc: vscode.TextDocument): void {
    if (doc.uri.scheme !== 'vscode-notebook-cell') {
      return;
    }
    if (!settings().diagnostics || !findCell(doc.uri)) {
      this.collection.delete(doc.uri);
      return;
    }
    const diags: vscode.Diagnostic[] = [];
    for (const p of parseForm(doc.getText()).params) {
      const d = diagnosticFor(p);
      if (d) diags.push(d);
    }
    this.collection.set(doc.uri, diags);
  }

  updateNotebook(nb: vscode.NotebookDocument): void {
    nb.getCells().forEach((c) => this.update(c.document));
  }

  clearNotebook(nb: vscode.NotebookDocument): void {
    nb.getCells().forEach((c) => this.collection.delete(c.document.uri));
  }

  clearAll(): void {
    this.collection.clear();
  }

  dispose(): void {
    this.collection.dispose();
  }
}

function diagnosticFor(p: ParamSpec): vscode.Diagnostic | undefined {
  if (p.error) {
    const start = p.errorColumn !== undefined && p.errorColumn < p.annotationEnd ? p.errorColumn : p.annotationStart;
    const d = new vscode.Diagnostic(
      new vscode.Range(p.line, start, p.line, Math.max(p.annotationEnd, start + 1)),
      p.error,
      vscode.DiagnosticSeverity.Warning,
    );
    d.source = SOURCE;
    return d;
  }
  // An expression such as `2 ** 10` is valid code; only literal values are checked.
  if (isExpressionValue(p)) {
    return undefined;
  }
  const problem = validateParamValue(p, displayValue(p));
  if (!problem) {
    return undefined;
  }
  const d = new vscode.Diagnostic(
    new vscode.Range(p.line, p.valueStart, p.line, Math.max(p.valueEnd, p.valueStart + 1)),
    `${p.name}: ${problem}`,
    vscode.DiagnosticSeverity.Warning,
  );
  d.source = SOURCE;
  return d;
}

export class FormHoverProvider implements vscode.HoverProvider {
  provideHover(doc: vscode.TextDocument, pos: vscode.Position): vscode.Hover | undefined {
    const line = doc.lineAt(pos.line).text;
    const p = parseParamLine(line, pos.line);
    if (p) {
      return new vscode.Hover(paramHover(p), new vscode.Range(pos.line, 0, pos.line, line.length));
    }
    const t = pos.line < 5 ? parseTitleLine(line, pos.line) : undefined;
    if (t) {
      const md = new vscode.MarkdownString(`**Form title:** ${t.text || '(empty)'}\n\n`);
      md.appendMarkdown(
        t.displayMode === 'form'
          ? '- `display-mode: "form"`: code is hidden when the notebook opens\n'
          : '- Add `{ display-mode: "form" }` to hide the code when the notebook opens\n',
      );
      md.appendMarkdown(
        t.runAuto ? '- `run: "auto"`: the cell runs after every change\n' : '- Add `run: "auto"` to run the cell after every change\n',
      );
      return new vscode.Hover(md);
    }
    return undefined;
  }
}

function paramHover(p: ParamSpec): vscode.MarkdownString {
  const md = new vscode.MarkdownString();
  md.appendMarkdown(`**${p.name}** · \`${p.type}\`${p.widget ? ` · ${p.widget} picker` : ''}\n\n`);
  if (p.error) {
    md.appendMarkdown(`$(warning) ${p.error}\n\n`);
  }
  if (p.type === 'slider') {
    md.appendMarkdown(`Range ${p.min ?? '?'} … ${p.max ?? '?'}${p.step !== undefined ? `, step ${p.step}` : ''}\n\n`);
  }
  if (p.type === 'dropdown' && p.options) {
    md.appendMarkdown(
      `Options: ${p.options.map((o) => '`' + optionLabel(o) + '`').join(', ')}${p.allowInput ? ' (or any value)' : ''}\n\n`,
    );
  }
  md.appendMarkdown('_Edit with the CodeLens above the line, the cell bar, or the Colab Forms panel._');
  md.supportThemeIcons = true;
  return md;
}
