import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { test, TestContext } from 'node:test';
import { remoteTransfer } from '../runs/remote';
import { Artifact } from '../runs/store';

const data = Buffer.alloc(945_125, 137);
const item: Artifact = {
  name: 'model', group: 'Models', format: 'torch', file: 'object-0.pt', kind: 'Linear', load: '',
  size: data.length, sha256: createHash('sha256').update(data).digest('hex'),
};

async function fixture(t: TestContext) {
  const folder = await fs.mkdtemp(path.join(tmpdir(), 'forms-remote-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const events: string[] = [];
  const uploaded: Buffer[] = [];
  const progress = { cancelled: () => false, report: (n: number) => { events.push('progress ' + n); } };
  const invoke = async <T>(r: any): Promise<T> => {
    events.push(r.action);
    switch (r.action) {
      case 'read': return data.subarray(r.offset, r.offset + r.length).toString('base64') as T;
      case 'write': {
        const part = Buffer.from(r.data, 'base64');
        uploaded.push(part);
        return part.length as T;
      }
      case 'save': case 'restore': return { items: [item], warnings: [], versions: {} } as T;
      default: return true as T;
    }
  };
  return { folder, events, progress, uploaded, invoke };
}

test('remote save and restore use bounded blocks and close both sessions', async t => {
  const { folder, events, progress, uploaded, invoke } = await fixture(t);
  const saved = await remoteTransfer(invoke, 'save', folder, [item], progress);
  assert.deepEqual(saved.items, [item]);
  assert.equal(events.at(-1), 'end');
  assert.ok(events.includes('progress ' + data.length));
  await remoteTransfer(invoke, 'restore', folder, saved.items, progress);
  assert.ok(uploaded.length > 1);
  assert.deepEqual(Buffer.concat(uploaded), data);
  assert.deepEqual(events.slice(-2), ['restore', 'end']);
});

test('bad checksum removes incomplete downloads and blocks restore', async t => {
  const { folder, events, progress, invoke } = await fixture(t);
  const bad = { ...item, sha256: '0'.repeat(64) };
  const corrupt = async <T>(r: any): Promise<T> =>
    r.action === 'save' ? { items: [bad], warnings: [], versions: {} } as T : invoke<T>(r);
  const saved = await remoteTransfer(corrupt, 'save', folder, [bad], progress);
  assert.deepEqual(saved.items, []);
  assert.match(saved.warnings[0], /checksum/);
  assert.deepEqual(await fs.readdir(folder), []);
  await fs.writeFile(path.join(folder, item.file), data);
  await assert.rejects(remoteTransfer(invoke, 'restore', folder, [bad], progress), /changed/);
  assert.equal(events.at(-1), 'end');
  assert.ok(!events.includes('restore'));
});

test('cancelled downloads clean up and reject unexpected upload paths', async t => {
  const { folder, events, progress, invoke } = await fixture(t);
  progress.cancelled = () => events.includes('read');
  const saved = await remoteTransfer(invoke, 'save', folder, [item], progress);
  assert.equal(saved.items.length, 0);
  assert.deepEqual(await fs.readdir(folder), []);
  assert.equal(events.at(-1), 'end');
  progress.cancelled = () => false;
  await assert.rejects(remoteTransfer(invoke, 'restore', folder, [{ ...item, file: '../escape' } as Artifact], progress), /Invalid/);
  assert.ok(!events.includes('write'));
});

test('a dropped reply resumes from the same offset with smaller blocks', async t => {
  const { folder, progress, invoke } = await fixture(t);
  const reads: { offset: number; length: number }[] = [];
  const interrupted = async <T>(r: any): Promise<T> => {
    if (r.action === 'read') {
      reads.push(r);
      if (reads.length === 2) throw new Error('Dropped reply');
    }
    return invoke<T>(r);
  };
  const result = await remoteTransfer(interrupted, 'save', folder, [item], progress);
  assert.deepEqual(result.warnings, []);
  assert.equal(reads[2].offset, reads[1].offset);
  assert.ok(reads[2].length < reads[1].length);
  assert.deepEqual(await fs.readFile(path.join(folder, item.file)), data);
});

test('kernel restart ends the transfer without retrying state changes', async t => {
  const { folder, progress, invoke, events } = await fixture(t);
  let count = 0;
  const restarted = async <T>(r: any): Promise<T> => {
    if (r.action === 'read' && ++count > 1) throw new Error('Transfer expired.');
    return invoke<T>(r);
  };
  const result = await remoteTransfer(restarted, 'save', folder, [item], progress);
  assert.equal(count, 2);
  assert.match(result.warnings[0], /expired/);
  assert.equal(events.at(-1), 'end');
  assert.deepEqual(await fs.readdir(folder), []);
});

test('checkpoint reuse verifies copies and falls back when a prior run changed', async t => {
  const { folder, progress, invoke, events } = await fixture(t);
  const prior = { folder: path.join(folder, 'older'), items: [item] };
  await fs.mkdir(prior.folder);
  const older = path.join(prior.folder, item.file);
  const current = path.join(folder, item.file);
  await fs.writeFile(older, data);
  await remoteTransfer(invoke, 'save', folder, [item], progress, prior);
  assert.ok(!events.includes('read'));
  await fs.writeFile(older, Buffer.alloc(data.length));
  assert.deepEqual(await fs.readFile(current), data);
  await fs.unlink(current);
  await remoteTransfer(invoke, 'save', folder, [item], progress, prior);
  assert.ok(events.includes('read'));
  assert.deepEqual(await fs.readFile(current), data);
});

test('a clean 16 MiB transfer ramps up and verifies the whole file', async t => {
  const { folder, progress, invoke } = await fixture(t);
  const large = Buffer.alloc(16 * 1024 * 1024, 17);
  const artifact = { ...item, size: large.length, sha256: createHash('sha256').update(large).digest('hex') };
  let count = 0;
  const fast = async <T>(r: any): Promise<T> => {
    if (r.action === 'save') return { items: [artifact], warnings: [], versions: {} } as T;
    if (r.action === 'read') {
      count++;
      return large.subarray(r.offset, r.offset + r.length).toString('base64') as T;
    }
    return invoke<T>(r);
  };
  const result = await remoteTransfer(fast, 'save', folder, [item], progress);
  assert.deepEqual(result.warnings, []);
  assert.equal(count, 12);
});
