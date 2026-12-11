/**
 * Which cells are running right now, and since when.
 *
 * The stable API has no "execution started" event, but the cell's execution summary
 * changes in a recognisable way: a run first clears the summary, the kernel then stamps
 * the execution order when the cell actually starts, and success + timing arrive when it
 * ends. "Has an order, no result yet" therefore means running. (Clearing outputs also
 * clears the order, so it is never mistaken for a run.)
 */

import * as vscode from 'vscode';

function looksRunning(s: vscode.NotebookCellExecutionSummary | undefined): boolean {
  return !!s && s.executionOrder !== undefined && s.success === undefined && s.timing === undefined;
}

export class ExecutionTracker implements vscode.Disposable {
  /** cell URI → { order seen when the run was detected, start time (ms) } */
  private readonly running = new Map<string, { order?: number; since: number }>();
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  private readonly subs: vscode.Disposable[];

  constructor() {
    this.subs = [
      vscode.workspace.onDidChangeNotebookDocument((e) => {
        let dirty = false;
        for (const change of e.cellChanges) {
          const s = change.executionSummary;
          if (!s) continue;
          const key = change.cell.document.uri.toString();
          const known = this.running.get(key);
          if (looksRunning(s)) {
            // A new order means the kernel just started this cell (it may have been queued).
            if (!known || known.order !== s.executionOrder) {
              this.running.set(key, { order: s.executionOrder, since: Date.now() });
              dirty = true;
            }
          } else if (known) {
            this.running.delete(key);
            dirty = true;
          }
        }
        if (dirty) this.changed.fire();
      }),
      vscode.workspace.onDidCloseNotebookDocument((nb) => {
        const before = this.running.size;
        for (const cell of nb.getCells()) this.running.delete(cell.document.uri.toString());
        if (this.running.size !== before) this.changed.fire();
      }),
    ];
  }

  /** Milliseconds the cell has been running, or undefined when it isn't running. */
  elapsed(cell: vscode.NotebookCell): number | undefined {
    const key = cell.document.uri.toString();
    const entry = this.running.get(key);
    if (!entry) return undefined;
    if (!looksRunning(cell.executionSummary)) {
      this.running.delete(key); // self-healing if an event was missed
      return undefined;
    }
    return Date.now() - entry.since;
  }

  dispose(): void {
    this.subs.forEach((s) => s.dispose());
    this.changed.dispose();
  }
}
