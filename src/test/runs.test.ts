import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { references, Run, Store, suggested, validRun } from '../runs/store';

const notebookId = randomUUID();
async function build(folder: string, id: string): Promise<Run> {
  await fs.writeFile(path.join(folder, 'source.ipynb'), '{}');
  return {
    id, schema: 1, title: 'Run', created: new Date().toISOString(), auto: true, notebook: 'demo.ipynb',
    notebookId, source: 'source.ipynb', sourceBytes: 2, params: [], items: [], outputs: [], warnings: [], versions: {},
  };
}

async function fixture(t: TestContext) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'forms-test-'));
  t.after(() => fs.rm(root, { force: true, recursive: true }));
  return new Store(root);
}

test('discovery ignores incomplete runs and malformed manifests', async t => {
  const store = await fixture(t);
  assert.deepEqual(await store.list(), { runs: [], skipped: 0 });
  const first = await store.create(build);
  const second = await store.create(async (folder, id) => {
    assert.deepEqual((await store.list()).runs, [first]);
    return build(folder, id);
  });
  await fs.writeFile(path.join(store.folder(second.id), 'manifest.json'), '{');
  assert.deepEqual(await store.list(), { runs: [first], skipped: 1 });
  assert.match(await fs.readFile(path.join(store.root, '..', '.gitignore'), 'utf8'), /runs/);
});

test('failed and truncated saves leave no visible or temporary run', async t => {
  const store = await fixture(t);
  await assert.rejects(store.create(async () => { throw new Error('disk full'); }), /disk full/);
  await assert.rejects(store.create(async (folder, id) => ({ ...await build(folder, id), sourceBytes: 55 })), /Incomplete/);
  assert.deepEqual(await fs.readdir(store.root), []);
});

test('history reuses unchanged manifests and invalidates renamed or deleted runs', async t => {
  const store = await fixture(t);
  const run = await store.create(build);
  const first = (await store.list()).runs[0];
  assert.equal((await store.list()).runs[0], first);
  await store.rename(run.id, 'new name');
  assert.equal((await store.list()).runs[0].title, 'new name');
  await fs.unlink(path.join(store.folder(run.id), 'manifest.json'));
  assert.deepEqual(await store.list(), { runs: [], skipped: 1 });
});

test('auto pruning respects ownership, renamed checkpoints and additional files', async t => {
  const store = await fixture(t);
  const saved = await store.create(build);
  await store.rename(saved.id, 'baseline');
  await store.prune(saved.id, notebookId);
  assert.equal((await store.read(saved.id)).title, 'baseline');
  const next = await store.create(build);
  await store.prune(next.id, randomUUID());
  await fs.writeFile(path.join(store.folder(next.id), 'notes.txt'), 'Keep');
  await store.prune(next.id, notebookId);
  const old = await store.create(build);
  await store.prune(old.id, notebookId);
  assert.deepEqual((await store.list()).runs.map(r => r.id).sort(), [saved.id, next.id].sort());
});

test('invalid paths and linked files cannot be opened through a run', async t => {
  const store = await fixture(t);
  const run = await store.create(build);
  assert.throws(() => store.folder('../elsewhere'));
  assert.ok(!validRun({ ...run, outputs: [{ file: '../plot.png', size: 2, cell: 1, mime: 'image/png' }] }, run.id));
  assert.ok(!validRun({ ...run, notebookId: '../../test' }, run.id));
  await fs.symlink(store.folder(run.id), store.folder(randomUUID()), 'junction');
  assert.equal((await store.list()).skipped, 1);
});

test('manifests accept older runs and validate optional transfer checksums', async t => {
  const store = await fixture(t);
  const run = await store.create(build);
  const item = { file: 'object-0.json', size: 2, name: 'epoch', format: 'json', kind: 'int', group: 'Numbers', load: '' };
  assert.ok(validRun({ ...run, items: [item] }, run.id));
  assert.ok(validRun({ ...run, items: [{ ...item, sha256: 'a'.repeat(64) }] }, run.id));
  assert.ok(!validRun({ ...run, items: [{ ...item, sha256: 'invalid' }] }, run.id));
});

test('only models and training state are selected by default', () => {
  for (const group of ['Models', 'Training', 'Tables', 'Numbers', 'Arrays']) {
    assert.equal(suggested({ name: 'model', format: 'npy', group, kind: 'test' }), ['Training', 'Models'].includes(group));
  }
});

test('AI references include every matching manifest across pages and omit form values', async t => {
  const store = await fixture(t);
  const saved = await store.create(build);
  const list = Array.from({ length: 44 }, (_, i) => ({
    ...saved, id: randomUUID(), notebook: 'notebook-' + i + '.ipynb',
    params: [{ cell: 1, name: 'token', value: 'secret' }],
  }));
  const copied = references(store, list);
  assert.equal(copied.split('manifest.json').length - 1, 44);
  assert.ok(copied.includes(path.join(store.folder(list[43].id), 'manifest.json')));
  assert.ok(!copied.includes('secret'));
  assert.ok(!references(store, [list[0]]).includes(list[1].notebook));
});
