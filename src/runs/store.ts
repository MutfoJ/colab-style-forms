import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

export interface Candidate {
  name: string;
  route?: [string, ...[string, string | number][]];
  layout?: string[];
  /** False when only the weights and source could be saved, so restoring needs the setup cell. */
  auto?: boolean;
  group: string;
  format: string;
  kind: string;
  size?: number;
}
export interface Artifact extends Candidate {
  file: string;
  architecture?: string;
  sha256?: string;
  load: string;
  size: number;
}
export interface Result {
  items: Artifact[];
  warnings: string[];
  versions: Record<string, string>;
}
export interface Output {
  file: string;
  size: number;
  cell: number;
  mime: string;
}
export interface Run extends Result {
  schema: 1;
  id: string;
  notebookId: string;
  notebook: string;
  title: string;
  created: string;
  auto: boolean;
  /** Loaded from a zip someone sent. */
  shared?: boolean;
  source: 'source.ipynb';
  sourceBytes: number;
  params: { cell: number; name: string; value: string }[];
  outputs: Output[];
}
export const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const extensions: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'text/html': 'html', 'text/plain': 'txt' };
export const maxManifest = 4 * 1024 * 1024;

export function bytes(n: number): string {
  if (n < 1024) return n + ' B';
  if (n < 1024 ** 2) return Math.ceil(n / 1024) + ' KB';
  if (n < 1024 ** 3) return (n / 1024 ** 2).toFixed(1) + ' MB';
  return (n / 1024 ** 3).toFixed(1) + ' GB';
}

export function suggested(item: Candidate): boolean {
  return item.group === 'Models' || item.group === 'Training';
}

/** An index for a chat message. Leave code and parameter values on disk. */
export function references(store: Store, runs: Run[]): string {
  const line = (s: string) => s.replace(/[\r\n\t]+/g, ' ');
  return runs.map(run => {
    const objects = run.items.map(i => line(i.name) + ' (' + line(i.kind) + ')').join(', ');
    const description = [run.notebook, run.title, run.created, objects, run.outputs.length + (run.outputs.length === 1 ? ' output' : ' outputs'),
      run.warnings.length ? 'Check warnings' : ''].filter(Boolean).map(line).join(' · ');
    return description + '\n' + path.join(store.folder(run.id), 'manifest.json');
  }).join('\n\n');
}

export function validRun(run: Run, id: string): boolean {
  const size = (n: number) => Number.isSafeInteger(n) && n >= 0;
  const string = (s: string) => typeof s === 'string';
  return run?.schema === 1 && uuid.test(id) && run.id === id && string(run.notebookId) && uuid.test(run.notebookId)
    && run.source === 'source.ipynb' && size(run.sourceBytes) && run.sourceBytes <= 64 * 1024 ** 2 && typeof run.auto === 'boolean'
    && string(run.created) && Number.isFinite(Date.parse(run.created)) && string(run.title) && string(run.notebook)
    && Array.isArray(run.warnings) && run.warnings.every(string)
    && Array.isArray(run.params) && run.params.every(p => p && size(p.cell) && string(p.name) && string(p.value))
    && Array.isArray(run.items) && run.items.every(a => a && string(a.file) && /^object-\d+\.[a-z0-9]+$/.test(a.file)
      && (a.sha256 === undefined || (string(a.sha256) && /^[a-f0-9]{64}$/.test(a.sha256)))
      && size(a.size) && string(a.kind) && string(a.group) && string(a.format) && string(a.name))
    && Array.isArray(run.outputs) && run.outputs.every(o => o && string(o.file) && /^output-\d+\.(png|jpg|html|txt)$/.test(o.file)
      && size(o.size) && size(o.cell) && o.cell > 0 && Object.hasOwn(extensions, o.mime)
      && o.file.endsWith('.' + extensions[o.mime]));
}

export async function plainFile(file: string, limit: number): Promise<void> {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.size > limit) throw new Error('Missing, linked or oversized run file.');
}

async function directory(folder: string, create = false): Promise<void> {
  if (create) {
    await fs.mkdir(folder).catch(e => { if (e.code !== 'EEXIST') throw e; });
  }
  if (!(await fs.lstat(folder)).isDirectory()) throw new Error('Run folders must be ordinary directories.');
}

/** Every write is staged next to the destination. Readers only see committed runs. */
export class Store {
  readonly root: string;
  private readonly cache = new Map<string, { stamp: string; run: Run }>();
  constructor(readonly project: string) {
    this.root = path.join(project, '.colab-forms', 'runs');
  }

  private async check(create = false): Promise<void> {
    const parent = path.dirname(this.root);
    await directory(parent, create);
    if (create) {
      await fs.writeFile(path.join(parent, '.gitignore'), 'runs/\n', { flag: 'wx' })
        .catch(e => { if (e.code !== 'EEXIST') throw e; });
    }
    await directory(this.root, create);
  }

  folder(id: string): string {
    if (!uuid.test(id)) throw new Error('Invalid run ID.');
    return path.join(this.root, id);
  }

  async read(id: string): Promise<Run> {
    await this.check();
    return this.readManifest(id, false);
  }

  private async readManifest(id: string, cached: boolean): Promise<Run> {
    const folder = this.folder(id);
    await directory(folder);
    const file = path.join(folder, 'manifest.json');
    const stat = await fs.lstat(file, { bigint: true });
    if (!stat.isFile() || stat.size > maxManifest) throw new Error('Invalid run manifest.');
    const stamp = [stat.ino, stat.mtimeNs, stat.ctimeNs, stat.size].join('/');
    const entry = this.cache.get(id);
    if (cached && entry?.stamp === stamp) return entry.run;
    const run = JSON.parse(await fs.readFile(file, 'utf8'));
    if (!validRun(run, id)) throw new Error('Invalid run manifest.');
    if (cached) this.cache.set(id, { stamp, run });
    return run;
  }

  async list(): Promise<{ runs: Run[]; skipped: number }> {
    const runs: Run[] = [];
    let skipped = 0;
    try {
      await this.check();
    } catch (e: any) {
      if (e.code === 'ENOENT') return { runs, skipped };
      throw e;
    }
    const ids = (await fs.readdir(this.root)).filter(id => uuid.test(id));
    const live = new Set(ids);
    for (const id of this.cache.keys()) if (!live.has(id)) this.cache.delete(id);
    for (let i = 0; i < ids.length; i += 8) {
      await Promise.all(ids.slice(i, i + 8).map(async id => {
        try { runs.push(await this.readManifest(id, true)); } catch { this.cache.delete(id); skipped++; }
      }));
    }
    return { runs: runs.sort((a, b) => b.created.localeCompare(a.created)), skipped };
  }

  async create(build: (folder: string, id: string) => Promise<Run>, id: string = randomUUID()): Promise<Run> {
    await this.check(true);
    const temp = path.join(this.root, '.saving-' + randomUUID());
    await fs.mkdir(temp);
    try {
      const run = await build(temp, id);
      if (run.id !== id) throw new Error('Run ID changed during save.');
      for (const entry of [...run.outputs, ...run.items, { file: run.source, size: run.sourceBytes }]) {
        if (path.basename(entry.file) !== entry.file) throw new Error('Invalid run filename.');
        const stat = await fs.lstat(path.join(temp, entry.file));
        if (!stat.isFile() || stat.size !== entry.size) throw new Error('Incomplete file ' + entry.file);
      }
      await this.manifest(temp, run);
      await fs.rename(temp, this.folder(id));
      return run;
    } catch (e) {
      await fs.rm(temp, { recursive: true, force: true }).catch(() => undefined);
      throw e;
    }
  }

  async rename(id: string, title: string): Promise<void> {
    const run = await this.read(id);
    await this.manifest(this.folder(id), { ...run, title, auto: false });
  }

  private async manifest(folder: string, run: Run): Promise<void> {
    const json = JSON.stringify(run, null, 2);
    if (!validRun(run, run.id) || Buffer.byteLength(json) > maxManifest) throw new Error('Invalid or oversized run manifest.');
    const temp = path.join(folder, randomUUID() + '.tmp');
    await fs.writeFile(temp, json, { flag: 'wx' });
    await fs.rename(temp, path.join(folder, 'manifest.json'));
  }

  // Only prune auto IDs this installation recorded. Leave user-added files alone.
  async prune(id: string, notebookId: string): Promise<void> {
    const run = await this.read(id);
    if (!run.auto || run.notebookId !== notebookId) return;
    const folder = this.folder(id);
    const expected = new Set([run.source, 'manifest.json', ...run.items.map(a => a.file), ...run.outputs.map(o => o.file)]);
    const contents = await fs.readdir(folder, { withFileTypes: true });
    if (contents.some(f => !f.isFile() || !expected.has(f.name))) return;
    for (const f of contents) await fs.unlink(path.join(folder, f.name));
    await fs.rmdir(folder);
  }
}
