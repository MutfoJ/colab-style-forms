import { escapeHtml } from '../core/markdown';

/** Finds and masks private values in text. Extends SECRET_NAME and SECRET_VALUE in runtime/runs.py. */
const HIDDEN = '[hidden]';
const NAME = '(?:secret|passw|pwd|pass_?(?:phrase|code)|credential|api_?key|access_?key|private_?key|auth(?!or))';
// name = "value", name: str = "value", "name": "value" and d["name"] = "value", also with the
// escaped quotes of JSON inside a string. The value ends at the same kind of quote.
const assigned = (name: string, character: string, length: number) => new RegExp(
  `${name}\\w{0,64}(?:\\\\{0,8}["']\\]?\\s{0,40}[:=]|\\s{0,40}(?::\\s{0,40}\\w{1,40}\\s{0,40})?=)\\s{0,40}[rbuf]{0,2}(?<q>\\\\{0,8}(?:"""|'''|["']))`
  + `(?!\\[hidden\\])(?<secret>(?:(?!\\k<q>)(?:\\\\.|${character})){${length},8192})\\k<q>`, 'gid');

// Lengths are limited so that no output, however odd, can make a search crawl.
// Each pattern marks the private part as `secret`. A letter before a match can be an escape such
// as \n in printed JSON. Inside a word like risk-adjusted, sk- needs the long run of a real key.
const RULES: [string, RegExp][] = [
  ['private key', /(?<secret>-----BEGIN [^-\n]+-----[\s\S]*?(?:-----END [^-\n]+-----|$))/gd],
  ['password or key', /(?<secret>(?:(?<![A-Za-z0-9])sk-|(?<=\\[nrtbf])sk-|sk-(?=[\w.-]{0,64}?\w{16})|[sr]k_(?:live|test)_|hf_|gh[pousr]_|github_pat_|glpat-|xox[a-z]-|AKIA|AIza|eyJ)[\w.-]{12,})/gd],
  ['password in a link', /:\/\/[^/\s:@"']{0,256}:(?!\[hidden\])(?<secret>[^/\s@"']{1,1024})@/gd],
  ['password or key', assigned(NAME, '[^\\n\\\\]', 4)],
  ['access token', assigned('token(?!i|s)', '[^\\s\\\\]', 16)],
];
const HOME = /(?:[a-z]:(?:\\{1,4}|\/)users(?:\\{1,4}|\/)|(?:(?<![\w.~-])|(?<=\\[nrtbf]))\/(?:users|home)\/)(?<secret>[^\\/"'<>:|\r\n]{1,40}(?=[\\/])|[^\\/\s"'<>:|]+)/gid;
const SHARED = /^(public|shared|default|jovyan|user|runner|[<{[$%].*)$/i;

interface Range { start: number; end: number; label: string }

function ranges(text: string, found?: (kind: string) => void): Range[] {
  const all: Range[] = [];
  const add = (kind: string, pattern: RegExp, label: string) => {
    for (const match of text.matchAll(pattern)) {
      if (label !== HIDDEN && SHARED.test(match.groups!.secret)) continue;
      const [start, end] = match.indices!.groups!.secret;
      all.push({ start, end, label });
      found?.(kind);
    }
  };
  for (const [kind, pattern] of RULES) add(kind, pattern, HIDDEN);
  add('your computer user name in a folder path', HOME, 'user');
  const merged: Range[] = [];
  for (const range of all.sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (!last || range.start >= last.end) merged.push({ ...range });
    else {
      last.end = Math.max(last.end, range.end);
      if (range.label === HIDDEN) last.label = HIDDEN;
    }
  }
  return merged;
}

/** Mask the ranges in text[from, to). A range over several pieces is labelled in its first one. */
function apply(text: string, from: number, to: number, list: Range[]): string {
  let out = '';
  let at = from;
  for (const { start, end, label } of list) {
    if (end <= from || start >= to) continue;
    out += text.slice(at, Math.max(at, start)) + (start >= from ? label : '');
    at = Math.min(end, to);
  }
  return out + text.slice(at, to);
}

export function hide(text: string, found?: (kind: string) => void): string {
  return apply(text, 0, text.length, ranges(text, found));
}

/** Terminal colours can split a name from its value, so remove them before looking. */
export function plainText(text: string): string {
  return text.replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\))/g, '');
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (text: string) => text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(amp|lt|gt|quot|apos|nbsp));?/gi, (all, hex, dec, name) => {
  if (name) return ENTITIES[name.toLowerCase()];
  const code = parseInt(hex ?? dec, hex ? 16 : 10);
  return code <= 0x10ffff ? String.fromCodePoint(code) : all;
});

/**
 * Mask sanitized HTML as the reader sees it. The text is checked as a whole, since a value can
 * continue across formatting, line breaks or rows. Unchanged text keeps its markup.
 */
export function hideHtml(html: string, found?: (kind: string) => void): string {
  const parts = html.split(/(<style>[\s\S]*?<\/style>|<[^>]*>)/);
  let text = '';
  const pieces = parts.map((part, i) => {
    const start = text.length;
    if (i % 2) text += /^<\/?(?:b|i|em|strong|span|sub|sup|code|small)\b/i.test(part) ? '' : '\n';
    else text += decode(part);
    return { start, end: text.length };
  });
  const list = ranges(text, found);
  return parts.map((part, i) => {
    const { start, end } = pieces[i];
    return i % 2 || !list.some(r => r.end > start && r.start < end) ? part : escapeHtml(apply(text, start, end, list));
  }).join('');
}
