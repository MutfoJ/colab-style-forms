/**
 * Navigation. A "Form Outline" tree (form cells → params) that follows the selected cell,
 * like Colab's table of contents of @title cells. Plus document symbols, so form titles
 * also show in breadcrumbs and the built-in Outline.
 */

import * as vscode from 'vscode';
import { displayValue } from './core/literal';
import { formLabel, parseForm, ParamSpec } from './core/parser';
import { ExecutionTracker } from './execution';
import { execInfo, formCells, isFormOnly, NotebookTracker } from './notebook';

export interface CellNode {
  kind: 'cell';
  uri: string;
  index: number;
  label: string;
  formOnly: boolean;
  runAuto: boolean;
  success?: boolean;
  running: boolean;
  params: ParamNode[];
}

export interface ParamNode {
  kind: 'param';
  parent: CellNode;
  uri: string;
  line: number;
  name: string;
  spec: ParamSpec;
}

type Node = CellNode | ParamNode;

export class FormOutlineProvider implements vscode.TreeDataProvider<Node> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private byUri = new Map<string, CellNode>();
  private roots: CellNode[] = [];

  constructor(
    private readonly tracker: NotebookTracker,
    private readonly executions: ExecutionTracker,
  ) {}

  refresh(): void {
    this.changed.fire();
  }

  private build(): CellNode[] {
    const editor = this.tracker.current;
    this.byUri = new Map();
    this.roots = editor
      ? formCells(editor.notebook).map(({ cell, spec }) => {
          const node: CellNode = {
            kind: 'cell',
            uri: cell.document.uri.toString(),
            index: cell.index,
            label: formLabel(spec) ?? `Cell ${cell.index + 1}`,
            formOnly: isFormOnly(cell),
            runAuto: spec.title?.runAuto ?? false,
            success: execInfo(cell)?.success,
            running: this.executions.elapsed(cell) !== undefined,
            params: [],
          };
          node.params = spec.params.map((p) => ({
            kind: 'param',
            parent: node,
            uri: node.uri,
            line: p.line,
            name: p.name,
            spec: p,
          }));
          this.byUri.set(node.uri, node);
          return node;
        })
      : [];
    return this.roots;
  }

  /** The node of the cell at this index in the tracked notebook, for reveal(). */
  nodeForIndex(index: number): CellNode | undefined {
    return this.roots.find((n) => n.index === index);
  }

  getChildren(el?: Node): Node[] {
    if (!el) {
      return this.build();
    }
    return el.kind === 'cell' ? el.params : [];
  }

  getParent(el: Node): Node | undefined {
    return el.kind === 'param' ? el.parent : undefined;
  }

  getTreeItem(el: Node): vscode.TreeItem {
    if (el.kind === 'cell') {
      const item = new vscode.TreeItem(
        el.label,
        el.params.length ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None,
      );
      item.id = el.uri;
      const bits = [el.params.length ? `${el.params.length} param${el.params.length === 1 ? '' : 's'}` : 'code only'];
      if (el.running) bits.unshift('running…');
      if (el.formOnly) bits.push('code hidden');
      if (el.runAuto) bits.push('auto-run');
      item.description = bits.join(' · ');
      item.iconPath = el.running
        ? new vscode.ThemeIcon('loading~spin', new vscode.ThemeColor('charts.blue'))
        : el.success === true
          ? new vscode.ThemeIcon('pass-filled', new vscode.ThemeColor('testing.iconPassed'))
          : el.success === false
            ? new vscode.ThemeIcon('error', new vscode.ThemeColor('testing.iconFailed'))
            : new vscode.ThemeIcon('symbol-namespace', new vscode.ThemeColor('symbolIcon.namespaceForeground'));
      item.tooltip = `Cell ${el.index + 1}: ${el.label}`;
      item.contextValue = el.formOnly ? 'formCell.hidden' : 'formCell';
      item.command = { title: 'Go to cell', command: 'colabForms.revealCell', arguments: [el.uri] };
      return item;
    }

    const p = el.spec;
    const item = new vscode.TreeItem(el.name, vscode.TreeItemCollapsibleState.None);
    item.id = `${el.uri}#${el.line}`;
    const v = String(displayValue(p)).replace(/\s+/g, ' ');
    item.description = p.type === 'boolean' ? (v === 'true' ? 'on' : 'off') : v.length > 40 ? v.slice(0, 39) + '…' : v;
    item.iconPath = paramIcon(p);
    item.tooltip = new vscode.MarkdownString(`**${p.name}** · \`${p.type}\`${p.error ? `\n\n⚠ ${p.error}` : ''}`);
    item.contextValue = 'formParam';
    item.command = { title: 'Show in code', command: 'colabForms.revealParam', arguments: [el.uri, el.line, el.name] };
    return item;
  }
}

function paramIcon(p: ParamSpec): vscode.ThemeIcon {
  if (p.error) return new vscode.ThemeIcon('warning', new vscode.ThemeColor('problemsWarningIcon.foreground'));
  const icon = (id: string, color: string) => new vscode.ThemeIcon(id, new vscode.ThemeColor(color));
  if (p.widget === 'color') return icon('symbol-color', 'symbolIcon.colorForeground');
  if (p.widget === 'file') return icon('file', 'symbolIcon.fileForeground');
  if (p.widget === 'folder') return icon('folder', 'symbolIcon.folderForeground');
  switch (p.type) {
    case 'boolean':
      return icon('symbol-boolean', 'symbolIcon.booleanForeground');
    case 'number':
    case 'integer':
      return icon('symbol-number', 'symbolIcon.numberForeground');
    case 'slider':
      return icon('settings', 'symbolIcon.numberForeground');
    case 'dropdown':
      return icon('symbol-enum', 'symbolIcon.enumeratorForeground');
    case 'date':
      return icon('calendar', 'symbolIcon.eventForeground');
    case 'raw':
      return icon('symbol-variable', 'symbolIcon.variableForeground');
    default:
      return icon('symbol-string', 'symbolIcon.stringForeground');
  }
}

/** Form titles and `# @markdown ### headings` as symbols (breadcrumbs, Outline, Ctrl+Shift+O). */
export class FormSymbolProvider implements vscode.DocumentSymbolProvider {
  provideDocumentSymbols(doc: vscode.TextDocument): vscode.DocumentSymbol[] {
    const spec = parseForm(doc.getText());
    if (!spec.title || doc.lineCount === 0) {
      return [];
    }
    const lineRange = (n: number) => new vscode.Range(n, 0, n, doc.lineAt(n).text.length);
    const last = doc.lineCount - 1;
    const symbol = new vscode.DocumentSymbol(
      spec.title.text || 'Form',
      'form',
      vscode.SymbolKind.Module,
      new vscode.Range(0, 0, last, doc.lineAt(last).text.length),
      lineRange(spec.title.line),
    );
    for (const item of spec.items) {
      const h = item.kind === 'markdown' ? /^#{1,6}\s+(.*)$/.exec(item.text.trim()) : null;
      if (h && item.kind === 'markdown') {
        symbol.children.push(
          new vscode.DocumentSymbol(h[1].replace(/[*_`]/g, ''), '', vscode.SymbolKind.String, lineRange(item.line), lineRange(item.line)),
        );
      }
    }
    return [symbol];
  }
}
