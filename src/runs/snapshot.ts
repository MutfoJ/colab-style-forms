import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { parseForm } from '../core/parser';
import { Output, Run, plainFile } from './store';

export type Executions = WeakMap<vscode.NotebookCell, { source: string; order: number }>;

export function snapshot(nb: vscode.NotebookDocument, executed: Executions, includeOutputs: boolean) {
  const params: Run['params'] = [];
  const outputs: { info: Output; data: Uint8Array }[] = [];
  const warnings: string[] = [];
  let total = 0;
  let skipped = 0;
  const cells = nb.getCells().map(cell => {
    const source = cell.document.getText();
    if (cell.kind === vscode.NotebookCellKind.Markup) return { cell_type: 'markdown', metadata: {}, source };
    const number = cell.index + 1;
    const metadata: Record<string, unknown> = {};
    if (cell.metadata.metadata?.cellView) metadata.cellView = cell.metadata.metadata.cellView;
    const last = executed.get(cell);
    if (last && last.order === cell.executionSummary?.executionOrder && last.source !== source) {
      metadata.lastExecutedSource = last.source;
      warnings.push('Cell ' + number + ' changed since execution. Its previous source is in cell metadata.');
    }
    for (const p of parseForm(source).params) params.push({ cell: number, name: p.name, value: p.valueText });
    if (includeOutputs) {
      for (const output of cell.outputs) {
        const image = output.items.find(i => ['image/png', 'image/jpeg'].includes(i.mime));
        const items = image ? [image] : output.items.filter(i =>
          i.mime === 'text/plain' || i.mime === 'application/vnd.code.notebook.error' || /\.(stdout|stderr)$/.test(i.mime));
        if (!items.length) skipped++;
        for (const item of items) {
          const size = item.data.byteLength;
          if (outputs.length >= 1000 || total + size > 64 * 1024 ** 2) {
            skipped++;
            continue;
          }
          total += size;
          const ext = image ? image.mime === 'image/png' ? 'png' : 'jpg' : 'txt';
          const info = { file: 'output-' + outputs.length + '.' + ext, size, cell: number, mime: image?.mime ?? 'text/plain' };
          outputs.push({ info, data: item.data });
        }
      }
    }
    return { cell_type: 'code', metadata, source, execution_count: cell.executionSummary?.executionOrder ?? null, outputs: [] };
  });
  if (skipped) warnings.push(skipped + ' unsupported or oversized outputs skipped (64 MB / 1,000 items per run).');
  const source = JSON.stringify({ cells, nbformat: 4, nbformat_minor: 4,
    metadata: { language_info: { name: 'python' } } }, null, 1);
  if (Buffer.byteLength(source) > 64 * 1024 ** 2) throw new Error('Notebook source exceeds the 64 MB snapshot limit.');
  return {
    params, warnings, sourceBytes: Buffer.byteLength(source), outputs: outputs.map(o => o.info),
    async write(folder: string) {
      await fs.writeFile(path.join(folder, 'source.ipynb'), source, { flag: 'wx' });
      for (const { info, data } of outputs) await fs.writeFile(path.join(folder, info.file), data, { flag: 'wx' });
    },
  };
}

/** Open a disposable working copy so the run on disk remains intact. */
export async function openCopy(folder: string, run: Run): Promise<void> {
  const file = path.join(folder, run.source);
  await plainFile(file, 64 * 1024 ** 2);
  const source = JSON.parse(await fs.readFile(file, 'utf8'));
  const cells = source.cells.map((c: any) => {
    const code = c.cell_type === 'code';
    const cell = new vscode.NotebookCellData(code ? vscode.NotebookCellKind.Code : vscode.NotebookCellKind.Markup,
      c.source, code ? 'python' : 'markdown');
    cell.metadata = { metadata: { cellView: c.metadata?.cellView } };
    cell.outputs = [];
    return cell;
  });
  let remaining = 64 * 1024 ** 2;
  for (const output of run.outputs) {
    const file = path.join(folder, output.file);
    await plainFile(file, remaining);
    const data = await fs.readFile(file);
    remaining -= data.length;
    cells[output.cell - 1].outputs.push(new vscode.NotebookCellOutput([new vscode.NotebookCellOutputItem(data, output.mime)]));
  }
  const doc = await vscode.workspace.openNotebookDocument('jupyter-notebook', new vscode.NotebookData(cells));
  await vscode.window.showNotebookDocument(doc, { preview: false });
}
