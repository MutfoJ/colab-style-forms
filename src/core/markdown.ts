/**
 * Safe Markdown for `# @markdown` lines: headings, paragraphs, lists, quotes, rules,
 * bold, italic, inline code, http(s) links and (with a renderer) LaTeX math.
 * All input is HTML-escaped first; only the tags added below, and the renderer's own
 * output for math, can appear in the result.
 */

/** Renders TeX to HTML. `display` is true for `$$…$$` and `\[…\]`. */
export type MathRenderer = (tex: string, display: boolean) => string;

export interface MarkdownOptions {
  /** Without a renderer, `$…$` is left as plain text. */
  math?: MathRenderer;
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function parseMarkdownHeading(text: string): { level: number; text: string } | undefined {
  const heading = /^(#{1,6})\s+(.+)$/.exec(text.trim());
  if (heading) return { level: heading[1].length, text: heading[2] };
}

// Code spans and math are cut out first and put back last, so `*`, `_` and `<` inside
// them are never treated as Markdown or HTML. The markers can't occur in source text.
const SLOT = '\u0000';
const SLOT_RE = /\u0000(\d+)\u0000/g;

export function renderMarkdownInline(text: string, opts: MarkdownOptions = {}): string {
  const slots: string[] = [];
  const keep = (html: string) => `${SLOT}${slots.push(html) - 1}${SLOT}`;

  let s = text.replace(/`([^`]+)`/g, (_, code: string) => keep(`<code>${escapeHtml(code)}</code>`));
  if (opts.math) {
    const math = opts.math;
    const render = (tex: string, display: boolean) =>
      // A span (styled as a block): a <div> inside <p> would make the HTML parser split the paragraph.
      keep(display ? `<span class="math-block">${math(tex.trim(), true)}</span>` : math(tex, false));
    s = s
      .replace(/\\\$/g, () => keep('$')) // \$ is a literal dollar sign
      .replace(/\$\$([\s\S]+?)\$\$/g, (_, tex: string) => render(tex, true))
      .replace(/\\\[([\s\S]+?)\\\]/g, (_, tex: string) => render(tex, true))
      .replace(/\\\(([\s\S]+?)\\\)/g, (_, tex: string) => render(tex.trim(), false))
      // $…$ like Pandoc: no space just inside the dollars and no digit right after the
      // closing one, so "costs $5 and $10" stays text.
      .replace(/\$(?=\S)([^$]*?\S)\$(?!\d)/g, (_, tex: string) => render(tex, false));
  }

  return escapeHtml(s)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_]+)__/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*([^*]+)\*/g, '$1<em>$2</em>')
    .replace(/(^|[^_\w])_([^_]+)_(?!\w)/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>')
    .replace(SLOT_RE, (_, i: string) => slots[Number(i)]);
}

/** Renders consecutive `# @markdown` lines as one block. */
export function renderMarkdownBlock(lines: string[], opts: MarkdownOptions = {}): string {
  const out: string[] = [];
  let paragraph: string[] = [];
  let list: { tag: 'ul' | 'ol'; items: string[] } | undefined;

  const flush = () => {
    if (paragraph.length) {
      // Joined before inline rendering, so bold or $$ math may span several lines.
      out.push(`<p>${renderMarkdownInline(paragraph.join(' '), opts)}</p>`);
      paragraph = [];
    }
    if (list) {
      out.push(`<${list.tag}>${list.items.map((i) => `<li>${renderMarkdownInline(i, opts)}</li>`).join('')}</${list.tag}>`);
      list = undefined;
    }
  };

  for (const raw of lines) {
    const line = raw.trim();
    const heading = parseMarkdownHeading(line);
    let m: RegExpExecArray | null;
    if (line === '') {
      flush();
    } else if (heading) {
      flush();
      const level = Math.min(heading.level + 1, 6);
      out.push(`<h${level}>${renderMarkdownInline(heading.text, opts)}</h${level}>`);
    } else if (/^(-{3,}|\*{3,}|_{3,})$/.test(line)) {
      flush();
      out.push('<hr>');
    } else if ((m = /^[-*+]\s+(.*)$/.exec(line)) || (m = /^\d+[.)]\s+(.*)$/.exec(line))) {
      const tag = /^\d/.test(line) ? 'ol' : 'ul';
      if (paragraph.length || (list && list.tag !== tag)) {
        flush();
      }
      list ??= { tag, items: [] };
      list.items.push(m[1]);
    } else if ((m = /^>\s?(.*)$/.exec(line))) {
      flush();
      out.push(`<blockquote>${renderMarkdownInline(m[1], opts)}</blockquote>`);
    } else {
      if (list) {
        flush();
      }
      paragraph.push(line);
    }
  }
  flush();
  return out.join('');
}

/** Single line convenience wrapper. */
export function renderMarkdownLine(text: string, opts: MarkdownOptions = {}): string {
  return renderMarkdownBlock([text], opts);
}
