import { createHash, randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Artifact, Candidate, Result, plainFile } from './store';
import { createReadStream } from 'node:fs';

export interface PriorRun { folder: string; items: Artifact[] }

// Reuse a verified local copy when a remote checkpoint has identical bytes.
// Prefer copy-on-write. A hard link would let edits to one run damage another.
async function reuse(folder: string, item: Artifact, prior?: PriorRun): Promise<boolean> {
  if (!prior || !item.sha256 || item.size < 384 * 1024) return false;
  const match = prior.items.find(i => i.sha256 === item.sha256 && i.size === item.size);
  if (!match) return false;
  checkFile(item);
  checkFile(match);
  const source = path.join(prior.folder, match.file);
  const target = path.join(folder, item.file);
  let copied = false;
  try {
    await plainFile(source, item.size);
    await fs.copyFile(source, target, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
    copied = true;
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(target)) hash.update(chunk);
    if (hash.digest('hex') === item.sha256) return true;
  } catch { /* The older run may have been deleted. Download normally. */ }
  if (copied) await fs.unlink(target);
  return false;
}

type Invoke = <T>(request: object) => Promise<T>;
export interface TransferProgress {
  cancelled(): boolean;
  report(done: number, total: number): void;
}

const initialBlock = 384 * 1024;
const maximumBlock = 1536 * 1024;

// Retry only reads and idempotent writes. Never replay a model save or restore.
function blocks(call: Invoke, progress: TransferProgress) {
  let size = initialBlock;
  let ceiling = maximumBlock;
  return async (total: number, transfer: (offset: number, length: number, invoke: Invoke) => Promise<void>,
    advance: (n: number) => void) => {
    let offset = 0;
    let failures = 0;
    do {
      if (progress.cancelled()) throw new Error('Transfer cancelled.');
      const length = Math.min(size, total - offset);
      try {
        await transfer(offset, length, call);
      } catch (e) {
        if (progress.cancelled() || ++failures > 3 || /expired|conflicting|out-of-order|changed|cancelled/i.test(String(e))) throw e;
        size = ceiling = Math.max(64 * 1024, Math.floor(size / 2));
        await new Promise(resolve => setTimeout(resolve, 150 * failures));
        continue;
      }
      failures = 0;
      offset += length;
      advance(length);
      if (length === size) size = Math.min(size * 2, ceiling);
      if (!total) break;
    } while (offset < total);
  };
}

function checkFile(item: Artifact): void {
  if (typeof item.file !== 'string' || !/^object-\d+\.[a-z0-9]+$/.test(item.file)
      || !Number.isSafeInteger(item.size) || item.size < 0) throw new Error('Invalid artifact metadata.');
}

async function download(folder: string, item: Artifact, stream: ReturnType<typeof blocks>, advance: (n: number) => void) {
  checkFile(item);
  const target = path.join(folder, item.file);
  const file = await fs.open(target, 'wx');
  const hash = createHash('sha256');
  let verified = false;
  try {
    await stream(item.size, async (offset, length, call) => {
      const encoded = await call<string>({ action: 'read', file: item.file, offset, length });
      if (typeof encoded !== 'string') throw new Error('Invalid block from kernel.');
      const data = Buffer.from(encoded, 'base64');
      if (data.length !== length) throw new Error('Incomplete block from kernel.');
      const { bytesWritten } = await file.write(data, 0, length, offset);
      if (bytesWritten !== length) throw new Error('Incomplete file write.');
      hash.update(data);
    }, advance);
    if (hash.digest('hex') !== item.sha256) throw new Error('Downloaded file failed its checksum.');
    verified = true;
  } finally {
    await file.close();
    if (!verified) await fs.unlink(target);
  }
}

async function upload(folder: string, item: Artifact, stream: ReturnType<typeof blocks>, advance: (n: number) => void): Promise<Artifact> {
  checkFile(item);
  const source = path.join(folder, item.file);
  await plainFile(source, item.size);
  const file = await fs.open(source, 'r');
  const hash = createHash('sha256');
  try {
    const buffer = Buffer.alloc(Math.min(maximumBlock, item.size));
    await stream(item.size, async (offset, length, call) => {
      const { bytesRead } = await file.read(buffer, 0, length, offset);
      if (bytesRead !== length) throw new Error('Saved file changed during upload.');
      const data = buffer.subarray(0, length);
      const received = await call<number>({ action: 'write', file: item.file, offset, data: data.toString('base64') });
      if (received !== length) throw new Error('Incomplete upload to kernel.');
      hash.update(data);
    }, advance);
    const sha256 = hash.digest('hex');
    if (item.sha256 && sha256 !== item.sha256) throw new Error('Saved file has changed since download.');
    return { ...item, sha256 };
  } finally {
    await file.close();
  }
}

/** Stream selected objects through the existing Jupyter connection, one block at a time. */
export async function remoteTransfer(
  invoke: Invoke, action: 'save' | 'restore', folder: string, items: Candidate[], progress: TransferProgress,
  prior?: PriorRun,
): Promise<Result> {
  const session = randomBytes(16).toString('hex');
  const call: Invoke = request => {
    if (progress.cancelled()) throw new Error('Transfer cancelled.');
    return invoke({ session, ...request });
  };
  let done = 0;
  const stream = blocks(call, progress);
  try {
    await call({ action: 'begin' });
    if (action === 'restore') {
      const total = items.reduce((sum, item) => sum + (item.size ?? 0), 0);
      const uploaded: Artifact[] = [];
      for (const item of items) {
        uploaded.push(await upload(folder, item as Artifact, stream, n => progress.report(done += n, total)));
      }
      return await call({ action, items: uploaded });
    }

    const result = await call<Result>({ action, items });
    const total = result.items.reduce((sum, item) => sum + item.size, 0);
    const verified: Artifact[] = [];
    for (const item of result.items) {
      try {
        if (progress.cancelled()) throw new Error('Transfer cancelled.');
        if (await reuse(folder, item, prior)) progress.report(done += item.size, total);
        else await download(folder, item, stream, n => progress.report(done += n, total));
        verified.push(item);
      } catch (error) {
        result.warnings.push(item.name + ' · ' + (error instanceof Error ? error.message : String(error)));
        if (progress.cancelled() || /expired/i.test(String(error))) break;
      }
    }
    return { ...result, items: verified };
  } finally {
    // Cleanup must run even after cancellation. A disconnected kernel may already be gone.
    await invoke({ action: 'end', session }).catch(() => undefined);
  }
}
