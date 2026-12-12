import type { Jupyter, Kernel } from '@vscode/jupyter-extension';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { Candidate, Result } from './store';

export async function currentKernel(nb: vscode.NotebookDocument): Promise<Kernel | undefined> {
  const extension = vscode.extensions.getExtension<Jupyter>('ms-toolsai.jupyter');
  if (!vscode.workspace.isTrusted || !extension?.isActive || nb.isClosed) return;
  return extension.exports.kernels?.getKernel(nb.uri);
}

export async function activeKernel(nb: vscode.NotebookDocument): Promise<Kernel> {
  const kernel = await currentKernel(nb);
  if (!kernel || !/^python/i.test(kernel.language)) throw new Error('Run a Python cell first.');
  if (kernel.status !== 'idle') throw new Error('Wait for the Python kernel to finish.');
  return kernel;
}

/** Only small JSON descriptions cross the kernel channel. Models go directly to disk. */
export class Python {
  private source?: string;
  constructor(private readonly extension: vscode.Uri) {}

  async scan(kernel: Kernel): Promise<Candidate[]> {
    return this.invoke(kernel, { action: 'scan' });
  }

  async transfer(kernel: Kernel, action: 'save' | 'restore', folder: string, items: Candidate[]): Promise<Result> {
    const marker = action === 'save' ? randomUUID() : 'manifest.json';
    const probe = path.join(folder, marker);
    if (action === 'save') await fs.writeFile(probe, '', { flag: 'wx' });
    try {
      return await this.invoke(kernel, { action, items, folder, marker });
    } finally {
      if (action === 'save') await fs.unlink(probe);
    }
  }

  private async invoke<T>(kernel: Kernel, request: object): Promise<T> {
    this.source ??= await fs.readFile(path.join(this.extension.fsPath, 'runtime', 'runs.py'), 'utf8');
    const marker = randomUUID();
    const literal = JSON.stringify(JSON.stringify(request));
    const code = `exec(${JSON.stringify(this.source)}, {"namespace": globals(), "marker": "${marker}", "request": __import__("json").loads(${literal})})`;
    const token = new vscode.CancellationTokenSource();
    let output = '';
    try {
      for await (const chunk of kernel.executeCode(code, token.token)) {
        for (const item of chunk.items) {
          if (item.mime.includes('stdout') || item.mime === 'text/plain') {
            output += Buffer.from(item.data).toString();
            if (output.length > 4_000_000) throw new Error('Too many variables in this session.');
          }
        }
      }
    } finally {
      token.dispose();
    }
    const parts = output.split(marker);
    if (parts.length < 3) throw new Error('No reply from Python. Check Jupyter kernel access.');
    const result = JSON.parse(parts[1]);
    if (result.error) throw new Error(result.error);
    return result;
  }
}
