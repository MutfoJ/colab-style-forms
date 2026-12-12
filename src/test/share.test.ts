import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { cleanTable } from '../core/table';
import { entries, mask, readContent } from '../runs/bundle';
import { loadShared } from '../runs/load';
import { hide, hideHtml } from '../runs/private';
import { markdown } from '../runs/report';
import { Run, Store, validRun } from '../runs/store';
import { writeZip } from '../runs/zip';

const label = '<pandas.io.formats.style.Styler at 0x7cf153950410>';
const key = 'sk-' + 'a1B2'.repeat(6);

async function fixture(t: { after(fn: () => unknown): void }) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'forms-share-'));
  t.after(() => fs.rm(root, { force: true, recursive: true }));
  const store = new Store(root);
  const cells = [
    { cell_type: 'markdown', metadata: {}, source: '# Title\n\n| a | b |\n|---|---|\n| `x` | 2 |' },
    { cell_type: 'code', metadata: {}, source: 'show(a)', execution_count: 3, outputs: [] },
    { cell_type: 'code', metadata: {}, source: `OPENAI_KEY = "${key}"\nshow("</pre><script>")`, execution_count: 4, outputs: [] },
  ];
  const source = JSON.stringify({ cells, nbformat: 4, nbformat_minor: 4, metadata: {} });
  const weights = randomBytes(3 * 1024 ** 2);
  const run = await store.create(async (folder, id): Promise<Run> => {
    const text = [label, label, 'key ' + key];
    await fs.writeFile(path.join(folder, 'source.ipynb'), source);
    await fs.writeFile(path.join(folder, 'object-0.pt'), weights);
    await Promise.all(text.map((s, i) => fs.writeFile(path.join(folder, `output-${i}.txt`), s)));
    return {
      id, schema: 1, title: 'Run · today', created: new Date().toISOString(), auto: true, notebook: path.join('private folder', 'demo.ipynb'),
      notebookId: randomUUID(), source: 'source.ipynb', sourceBytes: Buffer.byteLength(source), warnings: [], versions: { python: '3.13' },
      params: [{ cell: 3, name: 'api_key', value: '"hunter22"' }],
      items: [{ name: 'net', group: 'Models', format: 'torch', kind: 'Net', size: weights.length, file: 'object-0.pt', load: 'torch.load(path)' }],
      outputs: text.map((s, i) => ({ file: `output-${i}.txt`, size: s.length, cell: i < 2 ? 2 : 3, mime: 'text/plain' })),
    };
  });
  const table = (n: number) => ({ data: { 'text/plain': [label], 'text/html': [`<table><tr><td>${n}</td></tr></table>`] } });
  await fs.mkdir(path.join(root, 'private folder'));
  const original = { cells: [cells[0], { ...cells[1], outputs: [table(11), table(22)] }, { ...cells[2], outputs: [] }] };
  await fs.writeFile(path.join(root, run.notebook), JSON.stringify(original));
  return { root, store, run, weights, original };
}

test('tables keep their data and scoped styles without anything that can run', () => {
  const html = `<style>#T_a td { color: red; } body { display: none; } #T_a th { background: url(x); }</style>
<script>alert(1)</script><table id="T_a" onclick="x()" style="color: red"><tr><td colspan="2">1 &lt; 2</td><td><img src=x onerror=x()>3</td></tr></table>
<button>Convert</button><a href="javascript:x()">link</a><scr<script>ipt>`;
  const clean = cleanTable(html)!;
  assert.match(clean, /#T_a td \{ color: red; \}/);
  assert.match(clean, /<table id="T_a" style="color: red"><tr><td colspan="2">1 &lt; 2<\/td><td>3<\/td>/);
  assert.doesNotMatch(clean, /<script|onclick|onerror|javascript|<img|body|url|Convert|<a/);
  assert.equal(cleanTable('<div>progress</div>'), undefined);
});

test('private values are hidden and ordinary code is left alone', () => {
  for (const [text, secret] of [
    [`x = "${key}"`, key], ['api_key = "hunter22"', 'hunter22'], ['{"password": "hunter22"}', 'hunter22'],
    ['os.environ["HF_TOKEN"] = "abcdefghijklmnop1"', 'abcdefghijklmnop1'], ['db = "postgres://me:hunter22@host/db"', 'hunter22'],
    ['password: str = "hunter22"', 'hunter22'], ['open(r"C:\\Users\\ana lopez\\data.csv")', 'ana lopez'], ['/home/ana/data', 'ana'],
    ['{"log": "api_key=\\"hunter22\\""}', 'hunter22'], ['password = """hunter22"""', 'hunter22'], ['password = "it\'s hunter22"', 'hunter22'],
    ['password = "ab\\"cd hunter22"', 'hunter22'], ['{"path": "C:\\\\Users\\\\ana\\\\x"}', 'ana'],
  ]) {
    const kinds: string[] = [];
    assert.ok(!hide(text, k => kinds.push(k)).includes(secret), text);
    assert.ok(kinds.length, text);
  }
  for (const text of ['authors = "Vasile and Wong"', 'max_tokens = 4096', 'tokenizer = "distilbert-base-uncased"', 'key = os.environ["API_KEY"]',
    'getpass("Password: ") + "x"', 'https://example.com/home/page', '/home/jovyan/work', 'api_key = "[hidden]"', 'postgres://me:[hidden]@host',
    'risk-adjusted-returns-model', 'pwd = os.getcwd()']) {
    assert.equal(hide(text, () => assert.fail(text)), text);
  }
});

test('notebook Markdown supports tables, fences and math', () => {
  const html = markdown('| a | b |\n|:--|--:|\n| `x` | $L$ |\n\n```python\n# not a <heading>\n```');
  assert.match(html, /<td><code>x<\/code><\/td><td><math|<td><code>x<\/code><\/td><td><span/);
  assert.match(html, /<pre># not a &lt;heading&gt;<\/pre>/);
});

test('a shared zip opens elsewhere with recovered tables and no private values', async t => {
  const { root, store, run, weights } = await fixture(t);
  const before = await fs.readdir(store.folder(run.id));
  const { content, found } = mask(await readContent(store, run));
  assert.ok(found.some(f => f.startsWith('Cell 3')) && found.some(f => f.startsWith('Output of cell 3')), String(found));
  const target = path.join(root, 'shared é.zip');
  assert.equal(await writeZip(target, await entries(store, content)), (await fs.stat(target)).size);

  const there = path.join(root, 'recipient');
  const copy = new Store(there);
  // Python checks every CRC, so this also proves another tool can read the archive.
  const python = process.platform === 'win32' ? 'python' : 'python3';
  execFileSync(python, ['-I', '-c', 'import sys, zipfile; z = zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; z.extractall(sys.argv[2])', target, there]);
  await fs.mkdir(path.join(there, '.colab-forms'));
  await fs.rename(path.join(there, 'saved-run'), copy.root);
  const { runs, skipped } = await copy.list();
  assert.deepEqual([runs.length, skipped, runs[0].notebook], [1, 0, 'demo.ipynb']);
  assert.deepEqual(await fs.readFile(path.join(copy.folder(run.id), 'object-0.pt')), weights);

  const page = await fs.readFile(path.join(there, 'Results.html'), 'utf8');
  const notebook = await fs.readFile(path.join(there, 'notebook.ipynb'), 'utf8');
  assert.ok(page.indexOf('<td>11</td>') > 0 && page.indexOf('<td>22</td>') > page.indexOf('<td>11</td>'));
  assert.match(notebook, /<td>11<\/td>/);
  assert.doesNotMatch(page, /<script/);
  const manifest = await fs.readFile(path.join(copy.folder(run.id), 'manifest.json'), 'utf8');
  for (const text of [page, notebook, manifest]) assert.doesNotMatch(text, /a1B2|hunter22|private folder/);
  assert.deepEqual(await fs.readdir(store.folder(run.id)), before);
});

test('tables from another execution are never used', async t => {
  const { root, store, run, original } = await fixture(t);
  original.cells[1].execution_count = 9;
  await fs.writeFile(path.join(root, run.notebook), JSON.stringify(original));
  const { outputs } = await readContent(store, run);
  const blank = { ...original.cells[1], execution_count: null };
  await fs.writeFile(path.join(root, run.notebook), JSON.stringify({ cells: [blank] }));
  assert.equal((await readContent(store, run)).outputs[0].info.mime, 'text/html');
  assert.deepEqual(outputs.map(o => o.info.mime), ['text/plain', 'text/plain', 'text/plain']);
});

test('a cancelled zip leaves nothing behind', async t => {
  const { root, store, run } = await fixture(t);
  const abort = new AbortController();
  abort.abort();
  const target = path.join(root, 'cancelled.zip');
  await assert.rejects(writeZip(target, await entries(store, await readContent(store, run)), abort.signal));
  assert.ok(!(await fs.readdir(root)).some(f => f.startsWith('cancelled')));
});

test('a shared zip loads into another project once, with every file intact', async t => {
  const { root, store, run, weights } = await fixture(t);
  const target = path.join(root, 'run.zip');
  await writeZip(target, await entries(store, await readContent(store, run)));
  const other = path.join(root, 'other');
  await fs.mkdir(other);
  const copy = new Store(other);
  const { run: loaded, existed } = await loadShared(copy, target);
  assert.deepEqual([loaded.id, loaded.shared, loaded.auto, existed], [run.id, true, false, false]);
  assert.deepEqual((await copy.list()).runs, [loaded]);
  assert.deepEqual(await fs.readFile(path.join(copy.folder(run.id), 'object-0.pt')), weights);
  assert.equal((await loadShared(copy, target)).existed, true);
  assert.equal((await readContent(copy, loaded)).outputs[0].info.mime, 'text/html');
});

test('damaged, foreign and hostile zips add nothing', async t => {
  const { root, store, run } = await fixture(t);
  const good = await entries(store, await readContent(store, run));
  const other = path.join(root, 'other');
  await fs.mkdir(other);
  const copy = new Store(other);
  const attempt = async (list: typeof good, change?: (data: Buffer) => Buffer) => {
    const target = path.join(root, 'bad.zip');
    await writeZip(target, list);
    if (change) await fs.writeFile(target, change(await fs.readFile(target)));
    await assert.rejects(loadShared(copy, target));
  };
  const manifest = good.find(e => e.name.endsWith('manifest.json'))!;
  const edited = (patch: object) => good.map(e => e === manifest
    ? { ...e, from: Buffer.from(JSON.stringify({ ...JSON.parse(manifest.from.toString()), ...patch })) } : e);
  await attempt([{ name: 'notes.txt', from: Buffer.from('hi') }]);
  await attempt(good.filter(e => !e.name.endsWith('.pt')));
  await attempt(edited({ items: [{ ...run.items[0], file: '../../evil.py' }] }));
  await attempt(edited({ items: [{ ...run.items[0], size: 10 }] }));
  await attempt(edited({ items: [{ ...run.items[0], sha256: 'a'.repeat(64) }] }));
  await attempt(good, data => { data[Math.floor(data.length / 2)] ^= 255; return data; });
  await attempt(good, data => data.subarray(0, data.length - 400));
  assert.deepEqual((await copy.list()).runs, []);
  assert.deepEqual((await fs.readdir(copy.root).catch(() => [])), []);
});

test('table styles cannot load files or use escapes to hide a property', () => {
  for (const style of ['background: u&#114;l(//evil/x)', 'background: url(//evil/x)', 'background: image-set(x)', 'position: fixed',
    'b&#97;ckground: red', 'background: \\75rl(x)', 'border-image: url(x)', 'width: expression(x)']) {
    assert.equal(cleanTable(`<table style="${style}"><tr><td>1</td></tr></table>`), '<table><tr><td>1</td></tr></table>', style);
    assert.doesNotMatch(cleanTable(`<style>#T_a { ${style} }</style><table></table>`)!, /style/, style);
  }
  const bar = 'background: linear-gradient(90deg, #d65f5f 50.0%, transparent 50.0%); width: 10em';
  assert.equal(cleanTable(`<table><td style="${bar}">1</td></table>`), `<table><td style="${bar}">1</td></table>`);
});

test('private values in coloured errors and escaped tables are hidden', async t => {
  const { store, run } = await fixture(t);
  const content = await readContent(store, run);
  const stack = '\x1b[0;32m----> 1\x1b[0m password\x1b[38;5;241m=\x1b[39m\x1b[38;5;124m"hunter22"\x1b[39m';
  content.outputs[0] = { info: { ...run.outputs[0] }, data: Buffer.from(JSON.stringify({ name: 'ValueError', message: 'api_key="hunter22"', stack })) };
  content.outputs[1] = { info: { ...run.outputs[1], file: 'output-1.html', mime: 'text/html' },
    data: Buffer.from('<table><tr><td>password=&quot;hunter22&quot;</td><td>a &amp; b</td></tr></table>') };
  content.outputs[2] = { info: run.outputs[2], data: Buffer.from(stack) };
  const masked = mask(content);
  for (const { data, info } of masked.content.outputs) {
    assert.doesNotMatch(data.toString(), /hunter22/);
    assert.equal(info.size, data.length);
  }
  assert.equal(JSON.parse(masked.content.outputs[0].data.toString()).name, 'ValueError');
  assert.match(masked.content.outputs[1].data.toString(), /<td>a &amp; b<\/td>/);
});

test('a shared manifest cannot mislabel HTML or choose a file to read', async t => {
  const { root, store, run } = await fixture(t);
  assert.ok(!validRun({ ...run, outputs: [{ ...run.outputs[0], file: 'output-0.html' }] }, run.id));
  const label = { ...run, shared: true };
  assert.equal((await readContent(store, label)).outputs[0].info.mime, 'text/plain');
  const outside = new Store(path.join(root, 'private folder'));
  await fs.cp(path.join(root, '.colab-forms'), path.join(outside.project, '.colab-forms'), { recursive: true });
  assert.equal((await readContent(outside, { ...run, notebook: '../private folder/demo.ipynb' })).outputs[0].info.mime, 'text/html');
  await fs.copyFile(path.join(root, run.notebook), path.join(root, 'demo.ipynb'));
  assert.equal((await readContent(outside, { ...run, notebook: '../demo.ipynb' })).outputs[0].info.mime, 'text/plain');
  const target = path.join(root, 'run.zip');
  const list = await entries(store, await readContent(store, run));
  const manifest = list.find(e => e.name.endsWith('manifest.json'))!;
  for (const notebook of ['\\\\evil\\share\\x.ipynb', '../../x.ipynb']) {
    manifest.from = Buffer.from(JSON.stringify({ ...JSON.parse(manifest.from.toString()), notebook }));
    await writeZip(target, list);
    const other = new Store(await fs.mkdtemp(path.join(root, 'other-')));
    assert.equal((await loadShared(other, target)).run.notebook, 'x.ipynb');
  }
});

test('printed JSON and values split across a table are hidden', async t => {
  const { store, run } = await fixture(t);
  const content = await readContent(store, run);
  const printed = { name: 'db', message: 'ok', password: 'hunter22', nested: { api_key: 'hunter22' } };
  content.outputs = [{ info: run.outputs[0], data: Buffer.from(JSON.stringify(printed)) }];
  const masked = mask(content).content.outputs[0].data.toString();
  assert.doesNotMatch(masked, /hunter22/);
  assert.equal(JSON.parse(masked).message, 'ok');

  const body = ['MIIEvQIBADANBg', 'kqhkiG9w0BAQEF', 'AASCBKcwggSjAg'];
  const [begin, end] = ['BEGIN', 'END'].map(s => `-----${s} PRIVATE KEY-----`);
  for (const key of [[begin, ...body, end].join('<br>'), [begin, ...body, end].join('</td></tr><tr><td>'), [begin, ...body].join('<br>')]) {
    const kinds: string[] = [];
    const html = hideHtml(`<table><tr><td>before &amp; <b>x</b></td></tr><tr><td>${key}</td></tr></table>`, k => kinds.push(k));
    for (const line of body) assert.ok(!html.includes(line), html);
    assert.match(html, /^<table><tr><td>before &amp; <b>x<\/b><\/td><\/tr><tr><td>\[hidden\]/);
    assert.deepEqual(kinds, ['private key']);
  }
  assert.ok(!hideHtml('<table><td>password=<b>"hunt</b>er22"</td></table>').includes('hunt'));
  const plain = '<style>\n#T_a td { color: red; }\n</style>\n<table><tr><td>1 &lt; 2</td><td>&#x27;a&#x27;</td></tr></table>';
  assert.equal(hideHtml(plain), plain);
});

test('looking for private values stays fast on large unusual outputs', () => {
  const start = Date.now();
  for (const piece of ['passw', 'password="', 'password ', 'token_', '-----BEGIN X-----', '\\\\', '://a:', '://', '/home/', '"', 'a:/users/', 'passw\\', 'ask-', 'sk-']) {
    hide(piece.repeat(Math.ceil(1e6 / piece.length)));
  }
  hideHtml('<table>' + '<tr><td>1.234</td><td>/home/ana/x</td></tr>'.repeat(10000) + '</table>');
  assert.ok(Date.now() - start < 20000, 'took ' + (Date.now() - start) + ' ms');
});

test('keys and folders right after an escape, colour code or tag are hidden', () => {
  const lower = 'sk-' + 'abcd-efgh-ijkl';
  for (const before of ['\\n', '\\t', '\\u001b[32m', '%20', 'x', 'KEY']) {
    assert.ok(!hide(`{"log": "${before}${key}"}`).includes(key), before);
  }
  for (const before of ['\\n', '\\r', ' ', '"', '_']) assert.ok(!hide(before + lower).includes(lower), before);
  assert.equal(hide(JSON.stringify({ log: 'at\n/home/ana/x\n/Users/ana/y' })), JSON.stringify({ log: 'at\n/home/user/x\n/Users/user/y' }));
  assert.ok(!hideHtml(`<table><td>key<b>${key}</b></td></table>`).includes(key));
  for (const text of ['task-text-classification', 'disk-usage-by-folder-name', 'risk-free-rate-annual']) assert.equal(hide(text), text);
});
