import * as vscode from 'vscode';
import * as fs from 'node:fs/promises';
import { homedir } from 'node:os';
import * as path from 'node:path';
import { entries, mask, readContent } from './bundle';
import { bytes, Run, Store } from './store';
import { loadShared } from './load';
import { writeZip } from './zip';

let lastFolder: string | undefined;
async function downloads(): Promise<string> {
  const folder = path.join(homedir(), 'Downloads');
  return fs.stat(folder).then(s => s.isDirectory() ? folder : homedir(), () => homedir());
}

/** Save one zip with the results page, notebook, models and data. Nothing is uploaded. */
export async function shareRun(store: Store, run: Run): Promise<void> {
  let content = await readContent(store, run);
  const { content: masked, found } = mask(content);
  if (found.length) {
    const hideThem = 'Hide and Continue';
    const choice = await vscode.window.showWarningMessage('This run may contain private values', {
      modal: true,
      detail: found.slice(0, 10).join('\n') + (found.length > 10 ? '\nand ' + (found.length - 10) + ' more' : '')
        + '\n\nHide them in the shared copy? Your saved run stays the same. Plots, models and data files are shared as they are.',
    }, hideThem, 'Share As Is');
    if (!choice) return;
    if (choice === hideThem) content = masked;
  }
  lastFolder ??= await downloads();
  const custom = /^(Auto-save|Checkpoint|Partial run|Run) · /.test(run.title) ? '' : ' ' + content.run.title;
  const name = (path.basename(run.notebook, '.ipynb') + custom).replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ').trim().slice(0, 80);
  const target = await vscode.window.showSaveDialog({
    title: 'Share run · Includes code, outputs and saved objects', saveLabel: 'Create Zip',
    defaultUri: vscode.Uri.file(path.join(lastFolder, name + ' ' + run.created.slice(0, 10) + '.zip')), filters: { 'Zip file': ['zip'] },
  });
  if (!target) return;
  if (target.scheme !== 'file') throw new Error('Choose a folder on this computer.');
  lastFolder = path.dirname(target.fsPath);
  const abort = new AbortController();
  const size = await vscode.window.withProgress({
    location: vscode.ProgressLocation.Notification, title: 'Creating ' + path.basename(target.fsPath) + '…', cancellable: true,
  }, async (_, token) => {
    token.onCancellationRequested(() => abort.abort());
    try {
      return await writeZip(target.fsPath, await entries(store, content), abort.signal);
    } catch (e) {
      if (!abort.signal.aborted) throw e;
    }
  });
  if (size === undefined) return;
  void vscode.window.showInformationMessage('Ready to send: ' + path.basename(target.fsPath) + ' (' + bytes(size)
    + '). They can unzip it and open Results.html in any browser.', 'Show in Folder').then(choice => {
    if (choice) void vscode.commands.executeCommand('revealFileInOS', target);
  });
}

/** Pick a shared zip and add its run to this project. */
export async function chooseShared(store: Store) {
  const picked = await vscode.window.showOpenDialog({
    title: 'Load shared run', openLabel: 'Load', filters: { 'Zip file': ['zip'] },
    defaultUri: vscode.Uri.file(lastFolder ??= await downloads()),
  });
  if (!picked) return;
  return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Loading shared run…' },
    () => loadShared(store, picked[0].fsPath));
}
