import { createHash, randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Artifact, Candidate, Result, plainFile } from './store';

type Invoke = <T>(request: object) => Promise<T>;
export interface TransferProgress {
  cancelled(): boolean;
  report(done: number, total: number): void;
}

// Keep each encoded block under the normal size of a Jupyter stream message.
const block = 384 * 1024;

function checkFile(item: Artifact): void {
  if (typeof item.file !== 'string' || !/^object-\d+\.[a-z0-9]+$/.test(item.file)
      || !Number.isSafeInteger(item.size) || item.size < 0) throw new Error('Invalid artifact metadata.');
}

async function download(folder: string, item: Artifact, call: Invoke, advance: (n: number) => void) {
  checkFile(item);
  const target = path.join(folder, item.file);
  const file = await fs.open(target, 'wx');
  const hash = createHash('sha256');
  let verified = false;
  try {
    for (let offset = 0; offset < item.size;) {
      const length = Math.min(block, item.size - offset);
      const encoded = await call<string>({ action: 'read', file: item.file, offset, length });
      if (typeof encoded !== 'string') throw new Error('Invalid block from kernel.');
      const data = Buffer.from(encoded, 'base64');
      if (data.length !== length) throw new Error('Incomplete block from kernel.');
      await file.writeFile(data);
      hash.update(data);
      offset += length;
      advance(length);
    }
    if (hash.digest('hex') !== item.sha256) throw new Error('Downloaded file failed its checksum.');
    verified = true;
  } finally {
    await file.close();
    if (!verified) await fs.unlink(target);
  }
}

async function upload(folder: string, item: Artifact, call: Invoke, advance: (n: number) => void): Promise<Artifact> {
  checkFile(item);
  const source = path.join(folder, item.file);
  await plainFile(source, item.size);
  const file = await fs.open(source, 'r');
  const hash = createHash('sha256');
  try {
    const buffer = Buffer.alloc(Math.min(block, item.size));
    let offset = 0;
    do {
      const length = Math.min(block, item.size - offset);
      const { bytesRead } = await file.read(buffer, 0, length, offset);
      if (bytesRead !== length) throw new Error('Saved file changed during upload.');
      const data = buffer.subarray(0, length);
      hash.update(data);
      const received = await call<number>({ action: 'write', file: item.file, offset, data: data.toString('base64') });
      if (received !== length) throw new Error('Incomplete upload to kernel.');
      offset += length;
      advance(length);
    } while (offset < item.size);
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
): Promise<Result> {
  const session = randomBytes(16).toString('hex');
  const call: Invoke = request => {
    if (progress.cancelled()) throw new Error('Transfer cancelled.');
    return invoke({ session, ...request });
  };
  let done = 0;
  try {
    await call({ action: 'begin' });
    if (action === 'restore') {
      const total = items.reduce((sum, item) => sum + (item.size ?? 0), 0);
      const uploaded: Artifact[] = [];
      for (const item of items) {
        uploaded.push(await upload(folder, item as Artifact, call, n => progress.report(done += n, total)));
      }
      return await call({ action, items: uploaded });
    }

    const result = await call<Result>({ action, items });
    const total = result.items.reduce((sum, item) => sum + item.size, 0);
    const verified: Artifact[] = [];
    for (const item of result.items) {
      try {
        await download(folder, item, call, n => progress.report(done += n, total));
        verified.push(item);
      } catch (error) {
        result.warnings.push(item.name + ' · ' + (error instanceof Error ? error.message : String(error)));
        if (progress.cancelled()) break;
      }
    }
    return { ...result, items: verified };
  } finally {
    // Cleanup must run even after cancellation. A disconnected kernel may already be gone.
    await invoke({ action: 'end', session }).catch(() => undefined);
  }
}
