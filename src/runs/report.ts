import * as path from 'node:path';
import { escapeHtml as esc, parseMarkdownHeading, renderMarkdownBlock, renderMarkdownInline } from '../core/markdown';
import { renderMath } from '../core/math';
import { formLabel, parseForm } from '../core/parser';
import { cleanTable, tableLabel } from '../core/table';
import { bytes } from './store';
import type { Content } from './bundle';
import { plainText } from './private';

const opts = { math: renderMath };

/** Notebook Markdown: adds code fences and tables to the form renderer. */
export function markdown(source: string): string {
  const out: string[] = [];
  let plain: string[] = [];
  const flush = () => { out.push(renderMarkdownBlock(plain, opts)); plain = []; };
  const lines = source.split(/\r?\n/);
  const row = (line: string) => line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(c => renderMarkdownInline(c.trim().replace(/\\\|/g, '|'), opts));
  for (let i = 0; i < lines.length; i++) {
    const fence = /^\s*(```+|~~~+)/.exec(lines[i]);
    if (fence) {
      flush();
      const code: string[] = [];
      while (++i < lines.length && !lines[i].trim().startsWith(fence[1])) code.push(lines[i]);
      out.push(`<pre>${esc(code.join('\n'))}</pre>`);
    } else if (lines[i].includes('|') && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(lines[i + 1] ?? '') && lines[i + 1].includes('|')) {
      flush();
      const head = row(lines[i++]);
      const body: string[][] = [];
      while (lines[i + 1]?.includes('|')) body.push(row(lines[++i]));
      out.push(`<div class="scroll"><table class="text"><thead><tr>${head.map(c => `<th>${c}</th>`).join('')}</tr></thead><tbody>${
        body.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
    } else plain.push(lines[i]);
  }
  flush();
  return out.join('');
}

/** Terminal text without colour codes. Progress bars keep only their last state. */
function terminal(text: string): string {
  return plainText(text).split('\n').map(l => l.replace(/\r+$/, '').split('\r').pop()).join('\n').trimEnd();
}

/** An error as VS Code stores it. Printed JSON with other fields is ordinary text. */
export function savedError(text: string): Record<string, string> | undefined {
  if (!text.startsWith('{')) return;
  try {
    const error = JSON.parse(text);
    if ('name' in error && 'message' in error && Object.entries(error).every(([k, v]) =>
      ['name', 'message', 'stack'].includes(k) && typeof v === 'string')) return error;
  } catch { /* Ordinary text */ }
}

function output({ info, data }: Content['outputs'][number]): string {
  if (info.mime.startsWith('image/')) return `<img alt="Plot from cell ${info.cell}" src="data:${info.mime};base64,${data.toString('base64')}">`;
  const text = data.toString();
  if (info.mime === 'text/html') return `<div class="scroll">${cleanTable(text) ?? ''}</div>`;
  if (tableLabel(text)) return '<p class="muted">A styled table was shown here. This run was saved before tables were kept.</p>';
  const error = savedError(text);
  if (error) return `<pre class="error">${esc(terminal(error.stack || error.name + ': ' + error.message))}</pre>`;
  const shown = terminal(text);
  return shown && `<pre>${esc(shown)}</pre>`;
}

const style = `
:root { color-scheme: light; --line: #e2e5ea; --soft: #f5f6f8; --muted: #5d6673; --link: #2f5bd0; }
* { box-sizing: border-box; }
body { margin: 0 auto; max-width: 900px; padding: 40px 24px 80px; font: 16px/1.6 system-ui, "Segoe UI", sans-serif; color: #1d232b; background: #fff; overflow-wrap: break-word; }
h1 { font-size: 1.9em; line-height: 1.2; margin: 0 0 6px; } h2 { font-size: 1.45em; margin: 1.8em 0 .5em; line-height: 1.25; } h3 { font-size: 1.15em; margin: 1.5em 0 .4em; } h4, h5, h6 { margin: 1.2em 0 .3em; }
a { color: var(--link); } .muted { color: var(--muted); font-size: .92em; margin: 0; }
nav, .use { background: var(--soft); border-radius: 10px; padding: 16px 20px; margin: 24px 0; }
nav ul { margin: 6px 0 0; padding: 0; list-style: none; columns: 2 300px; } nav .sub { padding-left: 1em; font-size: .94em; }
pre, code { font-family: Consolas, Menlo, monospace; font-size: .88em; } code { background: var(--soft); padding: .1em .3em; border-radius: 4px; }
pre { background: var(--soft); padding: 12px 14px; border-radius: 8px; overflow: auto; white-space: pre-wrap; max-height: 480px; } .error { background: #fdf0ef; }
img { display: block; max-width: 100%; margin: 14px 0; } blockquote { margin: 1em 0; padding-left: 1em; border-left: 3px solid var(--line); color: var(--muted); }
details { margin: 10px 0; border: 1px solid var(--line); border-radius: 8px; } summary { cursor: pointer; padding: 7px 12px; color: var(--muted); font-size: .92em; } details > :not(summary) { margin: 0 12px 12px; } details pre { white-space: pre; }
.scroll { overflow-x: auto; margin: 14px 0; } table { border-collapse: collapse; font-size: .92em; } th, td { padding: 5px 12px; border-bottom: 1px solid var(--line); text-align: right; vertical-align: top; } caption { text-align: left; font-weight: 600; padding-bottom: 8px; }
.text th, .text td { text-align: left; } .params { display: flex; flex-wrap: wrap; gap: 6px; margin: 10px 0; }
@media print { details:not([open]), nav { display: none; } pre { max-height: none; } }`;

/** One page with no scripts or external files. It opens in any browser, even offline. */
export function report({ run, cells, outputs }: Content, numbers: Map<string, string>, root: string): string {
  const named = !/^(Auto-save|Checkpoint|Partial run|Run) · /.test(run.title);
  const contents: string[] = [];
  const sections = cells.map((cell, index) => {
    const number = index + 1;
    const id = 'cell-' + number;
    if (cell.cell_type !== 'code') {
      let fenced = false;
      for (const line of cell.source.split('\n')) {
        if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
        const heading = fenced ? undefined : parseMarkdownHeading(line);
        if (heading && heading.level <= 2 && /^#/.test(line)) {
          contents.push(`<li${heading.level === 2 ? ' class="sub"' : ''}><a href="#${id}">${renderMarkdownInline(heading.text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1'), opts)}</a></li>`);
        }
      }
      return `<section id="${id}">${markdown(cell.source)}</section>`;
    }
    const shown = outputs.filter(o => o.info.cell === number).map(output).join('');
    if (!cell.source.trim() && !shown) return '';
    const first = cell.source.split('\n').find(l => l.trim() && !/^\s*(#\s*@|%%)/.test(l)) ?? '';
    const label = formLabel(parseForm(cell.source)) ?? first.trim().slice(0, 80);
    const params = run.params.filter(p => p.cell === number);
    return `<section id="${id}"><details><summary>Code · ${esc(label) || 'cell ' + number}</summary><pre>${esc(cell.source)}</pre></details>${
      params.length ? `<div class="params">${params.map(p => `<code>${esc(p.name)} = ${esc(p.value)}</code>`).join('')}</div>` : ''}${shown}</section>`;
  });
  const groups = [...new Set(run.items.map(i => i.group))].map(group => {
    const items = run.items.filter(i => i.group === group);
    const rows = items.map(i => `<tr><td><code>${esc(i.name)}</code></td><td>${esc(numbers.get(i.file) ?? i.kind)}</td><td><a href="${esc(root + i.file)}">${esc(i.file)}</a></td><td>${bytes(i.size)}</td></tr>`).join('');
    const loads = [...new Set(items.map(i => i.load).filter(Boolean))];
    return `<details${group === 'Models' ? ' open' : ''}><summary>${esc(group)} · ${items.length}</summary><div class="scroll"><table class="text"><thead><tr><th>Name</th><th>${
      group === 'Numbers' ? 'Value' : 'Type'}</th><th>File</th><th>Size</th></tr></thead><tbody>${rows}</tbody></table></div>${
      loads.length && group !== 'Numbers' ? `<div><p class="muted">How to load</p><ul>${loads.slice(0, 6).map(l => `<li>${esc(l)}</li>`).join('')}</ul></div>` : ''}</details>`;
  });
  const versions = Object.entries(run.versions ?? {}).map(([k, v]) => esc(k + ' ' + v)).join(', ');
  const title = esc(named ? run.title : path.basename(run.notebook, '.ipynb'));
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
<title>${title}</title><style>${style}</style></head>
<body><header><h1>${title}</h1><p class="muted">${esc(path.basename(run.notebook))} · Saved ${esc(run.created.slice(0, 10))}${versions && ' · ' + versions}</p></header>
<div class="use"><strong>In this zip</strong><ul>
<li><code>Results.html</code>: this page, with every saved plot and output.</li>
<li><code>notebook.ipynb</code>: the notebook with its outputs, for Jupyter, Google Colab or VS Code.</li>
${run.items.length ? '<li><code>saved-run</code>: the trained models and data <a href="#saved">listed below</a>. Unzip everything first so the links work.</li>' : ''}</ul></div>
${run.warnings.length ? `<details><summary>Notes from saving · ${run.warnings.length}</summary><ul>${run.warnings.map(w => `<li>${esc(w)}</li>`).join('')}</ul></details>` : ''}
${contents.length > 2 ? `<nav><strong>Contents</strong><ul>${contents.join('')}</ul></nav>` : ''}
<main>${sections.join('\n')}</main>
${run.items.length ? `<section id="saved"><h2>Saved models and data</h2>${groups.join('')}
<h3>Restore them in VS Code</h3><p>With the <a href="https://marketplace.visualstudio.com/items?itemName=DFV.colab-style-forms">Colab-Style Forms</a> extension, open the notebook, then Saved Runs. Click <strong>Load shared run</strong>, choose this zip and click Restore. Only restore files from people you trust, since saved models can contain code.</p></section>` : ''}
</body></html>`;
}
