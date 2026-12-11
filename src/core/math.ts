/**
 * LaTeX for `# @markdown` text, rendered with KaTeX (vendored in lib/katex) to MathML.
 * MathML needs no stylesheet, fonts or inline styles, so the panel's strict
 * Content-Security-Policy stays as it is; Chromium (and so VS Code) draws it natively.
 */

import * as path from 'path';
import { escapeHtml, MathRenderer } from './markdown';

interface Katex {
  renderToString(tex: string, options: Record<string, unknown>): string;
}

let katex: Katex | null | undefined;

function load(): Katex | null {
  if (katex === undefined) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      katex = require(path.join(__dirname, '..', '..', 'lib', 'katex', 'katex.min.js')) as Katex;
    } catch {
      katex = null;
    }
  }
  return katex;
}

// The panel re-renders on every edit; formulas rarely change, so results are cached.
const cache = new Map<string, string>();

export const renderMath: MathRenderer = (tex, display) => {
  const key = `${display ? 'D' : 'I'}${tex}`;
  let html = cache.get(key);
  if (html === undefined) {
    if (cache.size > 500) cache.clear();
    html = render(tex, display);
    cache.set(key, html);
  }
  return html;
};

function render(tex: string, display: boolean): string {
  const k = load();
  if (!k) {
    return `<code class="tex">${escapeHtml(display ? `$$${tex}$$` : `$${tex}$`)}</code>`;
  }
  return k.renderToString(tex, {
    displayMode: display,
    output: 'mathml',
    throwOnError: false, // a typo shows the TeX in red instead of breaking the panel
    trust: false, // no \href, \url, \htmlClass…
    strict: 'ignore',
    maxExpand: 200,
  });
}
