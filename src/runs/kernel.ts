import type { Jupyter, Kernel } from '@vscode/jupyter-extension';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { Artifact, bytes, Candidate, Result } from './store';
import { PriorRun, remoteTransfer } from './remote';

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

/** Prefer direct disk access. Kernels on another machine use the Jupyter channel. */
export class Python {
  private source?: string;
  constructor(private readonly extension: vscode.Uri) {}

  async scan(kernel: Kernel): Promise<{ items: Candidate[]; warnings: string[] }> {
    return this.invoke(kernel, { action: 'scan' });
  }

  canReadRun(kernel: Kernel, folder: string): Promise<boolean> {
    return this.invoke(kernel, { action: 'probe', folder, marker: 'manifest.json' });
  }

  async save(kernel: Kernel, folder: string, items: Candidate[], prior?: PriorRun): Promise<Result> {
    const marker = randomUUID();
    const probe = path.join(folder, marker);
    await fs.writeFile(probe, '', { flag: 'wx' });
    try {
      if (await this.invoke(kernel, { action: 'probe', folder, marker })) {
        return await this.invoke(kernel, { action: 'save', items, folder, marker });
      }
      return await this.remote(kernel, 'save', folder, items, prior);
    } finally {
      await fs.unlink(probe);
    }
  }

  restore(kernel: Kernel, folder: string, items: Artifact[], upload: boolean): Promise<Result> {
    // Never switch from a direct restore to an upload after the user confirmed.
    return upload ? this.remote(kernel, 'restore', folder, items)
      : this.invoke(kernel, { action: 'restore', items, folder, marker: 'manifest.json' });
  }

  private remote(kernel: Kernel, action: 'save' | 'restore', folder: string, items: Candidate[], prior?: PriorRun): Promise<Result> {
    const title = action === 'save' ? 'Downloading objects from Python' : 'Uploading objects to Python';
    return Promise.resolve(vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification, title, cancellable: true,
    }, (progress, token) => {
      let previous = 0;
      return remoteTransfer(request => this.invoke(kernel, request), action, folder, items, {
        cancelled: () => token.isCancellationRequested,
        report: (done, total) => {
          const percent = Math.floor(done * 100 / Math.max(1, total));
          if (percent > previous) {
            progress.report({ increment: percent - previous, message: bytes(done) + ' / ' + bytes(total) });
            previous = percent;
          }
        },
      }, prior);
    }));
  }

  private async invoke<T>(kernel: Kernel, request: object): Promise<T> {
    this.source ??= await fs.readFile(path.join(this.extension.fsPath, 'runtime', 'runs.py'), 'utf8');
    const marker = randomUUID();
    const literal = JSON.stringify(JSON.stringify(request));
    const { session, action } = request as { session?: string; action?: string };
    const args = `__import__("json").loads(${literal})`;
    // The transfer owns a short-lived Python helper. A restarted kernel loses that
    // helper, so subsequent blocks cannot accidentally continue in a new session.
    const code = session && action !== 'begin'
      ? `(lambda ns: getattr(ns.get(${JSON.stringify('_colab_forms_' + session)}), "dispatch", `
        + `lambda *_: print('${marker}{"error":"Transfer expired. Reconnect the kernel and try again."}${marker}'))`
        + `(${args}, ns, "${marker}"))(getattr(getattr(__import__("sys").modules.get("IPython"), "get_ipython", lambda: None)(), "user_ns", globals()))`
      : `exec(${JSON.stringify(this.source)}, {"namespace": globals(), "marker": "${marker}", "request": ${args}})`;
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
    if (parts.length < 3) throw new Error('No complete reply from Python. Check the connection and Jupyter kernel access.');
    const result = JSON.parse(parts[1]);
    if (result.error) throw new Error(result.error);
    return result;
  }
}
