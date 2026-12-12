import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { maxManifest, Run, Store, uuid, validRun } from './store';
import { listZip, unpack } from './zip';

/**
 * Add the run in a shared zip to this project. Only files listed in a valid manifest are
 * unpacked, under names checked by validRun. No saved code runs until the user restores it.
 */
export async function loadShared(store: Store, zip: string): Promise<{ run: Run; existed: boolean }> {
  const file = await fs.open(zip, 'r');
  try {
    const members = await listZip(file);
    // Zipping the unzipped folder again adds a parent folder
    const found = members.flatMap(m => {
      const match = /^((?:.*\/)?saved-run\/([a-f0-9-]{36})\/)manifest\.json$/.exec(m.name);
      return match && uuid.test(match[2]) && !m.name.startsWith('__MACOSX/') ? [{ member: m, root: match[1], id: match[2] }] : [];
    });
    if (found.length !== 1) throw new Error('No saved run in this zip. Choose one made with the Share button.');
    const [{ member, root, id }] = found;
    if (member.size > maxManifest) throw new Error('Invalid run manifest.');
    const chunks: Buffer[] = [];
    await unpack(file, member, member.size, async data => chunks.push(data));
    const run: Run = JSON.parse(Buffer.concat(chunks).toString());
    if (!validRun(run, id)) throw new Error('This run needs a newer version of Colab-Style Forms, or its manifest is damaged.');
    const existing = await store.read(id).catch(() => undefined);
    if (existing) return { run: existing, existed: true };
    const files = [{ file: run.source as string, size: run.sourceBytes, sha256: undefined as string | undefined },
      ...run.outputs.map(o => ({ ...o, sha256: undefined })), ...run.items];
    const saved = await store.create(async folder => {
      for (const { file: name, size, sha256 } of files) {
        const entry = members.find(m => m.name === root + name);
        if (!entry) throw new Error('Missing ' + name + ' in this zip.');
        const hash = createHash('sha256');
        const target = await fs.open(path.join(folder, name), 'wx');
        try {
          await unpack(file, entry, size, async data => { hash.update(data); await target.writeFile(data); });
        } finally {
          await target.close();
        }
        if (sha256 && hash.digest('hex') !== sha256) throw new Error(name + ' does not match its checksum.');
      }
      return { ...run, auto: false, shared: true, notebook: run.notebook.split(/[\\/]/).pop() || 'notebook.ipynb' };
    }, id);
    return { run: saved, existed: false };
  } finally {
    await file.close();
  }
}
