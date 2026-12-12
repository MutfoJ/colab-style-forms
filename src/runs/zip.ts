import * as fs from 'node:fs/promises';
import { Readable } from 'node:stream';
import * as zlib from 'node:zlib';

export interface Entry {
  name: string;
  /** Contents, or the path of a file to stream from disk. */
  from: Buffer | string;
}

const LIMIT = 0xffffffff; // Larger archives need ZIP64
const crc32 = (zlib as unknown as { crc32(data: Uint8Array, value?: number): number }).crc32;

/** Streams files into a ZIP, so large models never have to fit in memory. */
export async function writeZip(target: string, entries: Entry[], signal?: AbortSignal): Promise<number> {
  const temp = target + '.part';
  const file = await fs.open(temp, 'w');
  let position = 0;
  const write = async (data: Uint8Array) => {
    if (position + data.length > LIMIT) throw new Error('This run is over 4 GB, too large for one zip. Share its folder instead.');
    await file.writeFile(data);
    position += data.length;
  };
  const now = new Date();
  const time = now.getHours() << 11 | now.getMinutes() << 5 | now.getSeconds() >> 1;
  const date = now.getFullYear() - 1980 << 9 | now.getMonth() + 1 << 5 | now.getDate();
  try {
    const directory: Buffer[] = [];
    for (const { name, from } of entries) {
      const label = Buffer.from(name);
      const offset = position;
      const header = Buffer.alloc(30);
      header.writeUInt32LE(0x04034b50, 0);
      header.writeUInt16LE(20, 4);
      header.writeUInt16LE(0x800, 6); // UTF-8 names
      header.writeUInt16LE(8, 8); // Deflate
      header.writeUInt16LE(time, 10);
      header.writeUInt16LE(date, 12);
      header.writeUInt16LE(label.length, 26);
      await write(header);
      await write(label);
      const start = position;
      const source = typeof from === 'string' ? await fs.open(from, 'r') : undefined;
      let crc = 0;
      let size = 0;
      try {
        const input = source ? source.createReadStream({ autoClose: false, highWaterMark: 1024 ** 2 }) : [from as Buffer];
        const deflate = zlib.createDeflateRaw({ level: 6 });
        const feed = (async () => {
          for await (const chunk of input as AsyncIterable<Buffer>) {
            signal?.throwIfAborted();
            crc = crc32(chunk, crc);
            size += chunk.length;
            if (!deflate.write(chunk)) await new Promise(resolve => deflate.once('drain', resolve));
          }
          deflate.end();
        })();
        feed.catch(e => deflate.destroy(e));
        for await (const chunk of deflate) await write(chunk);
        await feed;
      } finally {
        await source?.close();
      }
      if (size > LIMIT) throw new Error(name + ' is too large for a zip.');
      header.writeUInt32LE(crc, 14);
      header.writeUInt32LE(position - start, 18);
      header.writeUInt32LE(size, 22);
      await file.write(header, 0, 30, offset);
      const record = Buffer.alloc(46);
      record.writeUInt32LE(0x02014b50, 0);
      record.writeUInt16LE(20, 4);
      header.copy(record, 6, 4, 30);
      record.writeUInt32LE(offset, 42);
      directory.push(record, label);
    }
    const start = position;
    for (const data of directory) await write(data);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(position - start, 12);
    end.writeUInt32LE(start, 16);
    await write(end);
    await file.close();
    await fs.rename(temp, target);
    return position;
  } catch (e) {
    await file.close().catch(() => undefined);
    await fs.rm(temp, { force: true });
    throw e;
  }
}

export interface Member { name: string; method: number; crc: number; packed: number; size: number; offset: number }

/** Lists a ZIP. Names are only for lookup and must never be used as paths. */
export async function listZip(file: fs.FileHandle): Promise<Member[]> {
  const { size } = await file.stat();
  const read = async (length: number, position: number) => {
    const data = Buffer.alloc(length);
    if (position < 0 || (await file.read(data, 0, length, position)).bytesRead !== length) throw new Error('This zip is incomplete.');
    return data;
  };
  const tail = await read(Math.min(size, 22 + 0xffff), Math.max(0, size - 22 - 0xffff));
  const end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  if (end < 0 || end + 22 > tail.length) throw new Error('This is not a zip file, or its download is incomplete.');
  const length = tail.readUInt32LE(end + 12);
  if (length > 16 * 1024 ** 2) throw new Error('This zip is not supported.');
  const directory = await read(length, tail.readUInt32LE(end + 16));
  const members: Member[] = [];
  for (let at = 0; at + 46 <= length && directory.readUInt32LE(at) === 0x02014b50;) {
    const name = directory.readUInt16LE(at + 28);
    members.push({
      name: directory.toString('utf8', at + 46, at + 46 + name).replace(/\\/g, '/'), method: directory.readUInt16LE(at + 10),
      crc: directory.readUInt32LE(at + 16), packed: directory.readUInt32LE(at + 20), size: directory.readUInt32LE(at + 24),
      offset: directory.readUInt32LE(at + 42),
    });
    at += 46 + name + directory.readUInt16LE(at + 30) + directory.readUInt16LE(at + 32);
  }
  return members;
}

async function* slice(file: fs.FileHandle, start: number, length: number) {
  for (let done = 0; done < length;) {
    const data = Buffer.alloc(Math.min(1024 ** 2, length - done));
    const { bytesRead } = await file.read(data, 0, data.length, start + done);
    if (!bytesRead) throw new Error('This zip is incomplete.');
    done += bytesRead;
    yield data.subarray(0, bytesRead);
  }
}

/** Unpacks one file, stopping if it is larger than expected or damaged. */
export async function unpack(file: fs.FileHandle, member: Member, expected: number, write: (data: Buffer) => Promise<unknown>): Promise<void> {
  if (member.size !== expected || ![0, 8].includes(member.method)) throw new Error('Unexpected contents in this zip.');
  const header = Buffer.alloc(30);
  await file.read(header, 0, 30, member.offset);
  if (header.readUInt32LE(0) !== 0x04034b50) throw new Error('This zip is damaged.');
  const start = member.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
  let crc = 0;
  let size = 0;
  if (member.packed) {
    const input = Readable.from(slice(file, start, member.packed));
    const output = member.method ? input.pipe(zlib.createInflateRaw()) : input;
    if (output !== input) input.on('error', e => output.destroy(e));
    for await (const chunk of output as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > expected) throw new Error('This zip is damaged.');
      crc = crc32(chunk, crc);
      await write(chunk);
    }
  }
  if (size !== expected || crc !== member.crc) throw new Error('This zip is damaged. Download it again.');
}
