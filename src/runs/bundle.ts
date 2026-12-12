import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { cleanTable, tableLabel } from '../core/table';
import { Output, plainFile, Run, Store } from './store';
import { hide, hideHtml, plainText } from './private';
import { report } from './report';
import { Entry } from './zip';

export interface Cell { cell_type: string; metadata: Record<string, any>; source: string; execution_count?: number | null }
export interface Content {
  run: Run;
  cells: Cell[];
  outputs: { info: Output; data: Buffer }[];
}

const joined = (s: unknown) => Array.isArray(s) ? s.join('') : String(s ?? '');

/** Read a run. Nothing on disk changes. */
export async function readContent(store: Store, run: Run): Promise<Content> {
  const folder = store.folder(run.id);
  const read = async (file: string, limit: number) => {
    await plainFile(path.join(folder, file), limit);
    return fs.readFile(path.join(folder, file));
  };
  const notebook = JSON.parse((await read(run.source, 64 * 1024 ** 2)).toString());
  const cells: Cell[] = notebook.cells.map((c: any) => ({ ...c, metadata: c.metadata ?? {}, source: joined(c.source) }));
  const outputs: Content['outputs'] = [];
  for (const info of run.outputs) {
    let data = await read(info.file, 64 * 1024 ** 2);
    if (info.mime === 'text/html') data = Buffer.from(cleanTable(data.toString()) ?? '');
    outputs.push({ info, data });
  }
  const original = path.resolve(store.project, run.notebook);
  const inside = path.relative(store.project, original);
  // A shared manifest must not choose which file or network path is read.
  if (!run.shared && !path.isAbsolute(inside) && inside.split(path.sep)[0] !== '..'
    && outputs.some(o => o.info.mime === 'text/plain' && tableLabel(o.data.toString()))) {
    await recover(original, cells, outputs).catch(() => undefined);
  }
  return { run, cells, outputs };
}

/**
 * Take lost tables from the notebook if it still shows the same execution. Python reuses
 * addresses, so the label only counts together with the code, execution number and order.
 */
async function recover(file: string, cells: Cell[], outputs: Content['outputs']): Promise<void> {
  await plainFile(file, 256 * 1024 ** 2);
  const key = (source: string, count: unknown, label: string) => JSON.stringify([source, count ?? null, label.trim()]);
  const tables = new Map<string, string[]>();
  for (const cell of JSON.parse(await fs.readFile(file, 'utf8')).cells) {
    for (const output of cell.outputs ?? []) {
      const label = joined(output.data?.['text/plain']);
      const table = tableLabel(label) && cleanTable(joined(output.data['text/html']));
      if (!table) continue;
      const id = key(joined(cell.source), cell.execution_count, label);
      tables.set(id, [...tables.get(id) ?? [], table]);
    }
  }
  for (const output of outputs) {
    const cell = cells[output.info.cell - 1];
    const label = output.data.toString();
    if (!cell || output.info.mime !== 'text/plain' || !tableLabel(label)) continue;
    // A rerun writes a new number, so a blank one is still the same execution.
    const table = (tables.get(key(cell.source, cell.execution_count, label)) ?? tables.get(key(cell.source, null, label)))?.shift();
    if (!table) continue;
    output.data = Buffer.from(table);
    output.info = { ...output.info, mime: 'text/html', file: output.info.file.replace(/txt$/, 'html'), size: output.data.length };
  }
}

/** Errors are JSON, where escaped quotes would hide a password from the patterns. */
function maskError(value: string, clean: (s: string) => string): string | undefined {
  if (!value.startsWith('{')) return;
  try {
    const walk = (v: any): any => typeof v === 'string' ? clean(v) : Array.isArray(v) ? v.map(walk)
      : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v;
    const error = JSON.parse(value);
    return typeof error.name === 'string' && typeof error.message === 'string' ? JSON.stringify(walk(error)) : undefined;
  } catch {
    return;
  }
}

/** Mask private values in everything readable. `found` receives each place and kind once. */
export function mask(content: Content): { content: Content; found: string[] } {
  const found = new Set<string>();
  const text = (value: string, where: string) => hide(value, kind => found.add(where + ': ' + kind));
  const deep = (value: any, where: string): any => typeof value === 'string' ? text(value, where)
    : Array.isArray(value) ? value.map(v => deep(v, where))
      : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, deep(v, where)])) : value;
  const { run } = content;
  const cells = content.cells.map((c, i) => ({ ...c, source: text(c.source, 'Cell ' + (i + 1)), metadata: deep(c.metadata, 'Cell ' + (i + 1)) }));
  const outputs = content.outputs.map(({ info, data }) => {
    if (!info.mime.startsWith('text/')) return { info, data };
    const where = 'Output of cell ' + info.cell;
    const value = data.toString();
    const masked = Buffer.from(info.mime === 'text/html' ? hideHtml(value, kind => found.add(where + ': ' + kind))
      : maskError(value, s => text(plainText(s), where)) ?? text(plainText(value), where));
    return { info: { ...info, size: masked.length }, data: masked };
  });
  return {
    found: [...found],
    content: {
      cells, outputs, run: {
        ...run,
        title: text(run.title, 'Run name'),
        warnings: deep(run.warnings, 'Run details'),
        items: run.items.map(i => ({ ...deep(i, 'Run details'), file: i.file })),
        params: run.params.map(p => {
          const start = p.name + ' = ';
          const value = text(start + p.value, 'Cell ' + p.cell);
          return value.startsWith(start) ? { ...p, value: value.slice(start.length) } : p;
        }),
      },
    },
  };
}

/** A standard notebook with its outputs, for Jupyter, Colab and VS Code. */
function notebook({ run, cells, outputs }: Content): string {
  const all = cells.map(c => c.cell_type === 'code' ? { ...c, outputs: [] as object[] } : { ...c });
  for (const { info, data } of outputs) {
    const list = (all[info.cell - 1] as { outputs?: object[] } | undefined)?.outputs;
    if (!list) continue;
    list.push(info.mime === 'text/plain' ? { output_type: 'stream', name: 'stdout', text: data.toString() }
      : { output_type: 'display_data', metadata: {}, data: { [info.mime]: data.toString(info.mime === 'text/html' ? 'utf8' : 'base64') } });
  }
  return JSON.stringify({
    cells: all, nbformat: 4, nbformat_minor: 4,
    metadata: { colabFormsId: run.notebookId, kernelspec: { name: 'python3', display_name: 'Python 3', language: 'python' }, language_info: { name: 'python' } },
  }, null, 1);
}

/** The files to share. The saved-run folder keeps its layout, so the extension can read it. */
export async function entries(store: Store, content: Content): Promise<Entry[]> {
  const source = Buffer.from(JSON.stringify({ cells: content.cells.map(c => c.cell_type === 'code' ? { ...c, outputs: [] } : c),
    nbformat: 4, nbformat_minor: 4, metadata: { language_info: { name: 'python' } } }, null, 1));
  // The project's folder names stay private
  const run: Run = { ...content.run, notebook: path.basename(content.run.notebook), sourceBytes: source.length, auto: false, outputs: content.outputs.map(o => o.info) };
  const folder = store.folder(run.id);
  const numbers = new Map<string, string>();
  for (const item of run.items) {
    const file = path.join(folder, item.file);
    await plainFile(file, Number.MAX_SAFE_INTEGER);
    if ((await fs.stat(file)).size !== item.size) throw new Error(item.name + ' is incomplete. Save the run again.');
    if (item.group === 'Numbers' && item.format === 'json' && item.size < 4096) numbers.set(item.file, hide(await fs.readFile(file, 'utf8')));
  }
  const root = 'saved-run/' + run.id + '/';
  return [
    { name: 'Results.html', from: Buffer.from(report({ ...content, run }, numbers, root)) },
    { name: 'notebook.ipynb', from: Buffer.from(notebook(content)) },
    { name: root + 'manifest.json', from: Buffer.from(JSON.stringify(run, null, 2)) },
    { name: root + run.source, from: source },
    ...content.outputs.map(o => ({ name: root + o.info.file, from: o.data })),
    ...run.items.map(i => ({ name: root + i.file, from: path.join(folder, i.file) })),
  ];
}
