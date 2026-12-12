/**
 * Parses Colab form annotations out of a code cell's source.
 *
 *   # @title Training config { display-mode: "form", run: "auto" }
 *   # @markdown ### Hyperparameters
 *   lr = 0.001  # @param {type:"number"}
 *   model = "resnet50"  # @param ["resnet18", "resnet50"] {allow-input: true}
 *
 * Pure TypeScript (no vscode import), so it can be unit-tested with plain Node.
 */

import { isPlainObject, LooseParseError, LooseValue, parseLooseSequence } from './loose';
import { parseMarkdownHeading } from './markdown';

export type ParamType =
  | 'string'
  | 'number'
  | 'integer'
  | 'boolean'
  | 'date'
  | 'slider'
  | 'raw'
  | 'dropdown';

/**
 * Extra UI chosen from the param's name or value, never from new syntax, so notebooks stay
 * fully Colab-compatible: `"#ff8800"` gets a color picker, `data_dir` a folder picker.
 */
export type Widget = 'color' | 'file' | 'folder';

export interface ParamSpec {
  name: string;
  /** 0-based line inside the cell. */
  line: number;
  /** Column span of the value literal: `lr = [0.001]  # @param`. End is exclusive. */
  valueStart: number;
  valueEnd: number;
  valueText: string;
  /** Column span of the `# @param ...` comment (for diagnostics). */
  annotationStart: number;
  annotationEnd: number;
  type: ParamType;
  /** Dropdown choices. */
  options?: LooseValue[];
  allowInput?: boolean;
  /** Dropdown declared with {type:"raw"}: choices are written as code, not strings. */
  rawDropdown?: boolean;
  min?: number;
  max?: number;
  step?: number;
  placeholder?: string;
  widget?: Widget;
  /** Set when the annotation could not be parsed; the param falls back to `raw`. */
  error?: string;
  /** Column of the parse error inside the line, if known. */
  errorColumn?: number;
}

export interface TitleSpec {
  text: string;
  line: number;
  /** Colab's `display-mode`: "form" hides the code, "both" shows it. */
  displayMode?: string;
  runAuto: boolean;
  options: { [key: string]: LooseValue };
}

export type FormItem =
  | { kind: 'markdown'; line: number; text: string }
  | { kind: 'param'; param: ParamSpec };

export interface FormSpec {
  title?: TitleSpec;
  /** Markdown lines and params, in source order. */
  items: FormItem[];
  params: ParamSpec[];
}

const TITLE_RE = /^\s*#\s*@title\b\s?(.*)$/;
const MARKDOWN_RE = /^\s*#\s*@markdown\b\s?(.*)$/;
const PARAM_COMMENT_RE = /^#\s*@param\b\s*/;
/** `name = value`, `obj.attr = value`, `cfg["k"] = value`, or `name: int = value`. */
const ASSIGN_RE = /^\s*([A-Za-z_][\w.]*(?:\[[^\]]*\])?)\s*(?::[^=]*)?=(?!=)\s*/;

const KNOWN_TYPES = new Set<ParamType>(['string', 'number', 'integer', 'boolean', 'date', 'slider', 'raw']);

/**
 * Index of the first `#` that is outside a string literal, or -1.
 * Handles 'single', "double" and backslash escapes on a single line.
 */
export function findCommentStart(line: string): number {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\') {
        i++;
      } else if (ch === quote) {
        quote = null;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#') {
      return i;
    }
  }
  return -1;
}

export function parseParamLine(line: string, lineNo: number): ParamSpec | undefined {
  const hash = findCommentStart(line);
  if (hash < 0) {
    return undefined;
  }
  const comment = PARAM_COMMENT_RE.exec(line.slice(hash));
  if (!comment) {
    return undefined;
  }
  const code = line.slice(0, hash);
  const assign = ASSIGN_RE.exec(code);
  if (!assign) {
    return undefined;
  }

  const valueStart = assign[0].length;
  const valueText = code.slice(valueStart).trimEnd();
  const optionsStart = hash + comment[0].length;
  const spec: ParamSpec = {
    name: assign[1],
    line: lineNo,
    valueStart,
    valueEnd: valueStart + valueText.length,
    valueText,
    annotationStart: hash,
    annotationEnd: line.trimEnd().length,
    type: 'raw',
  };

  let parts: LooseValue[];
  try {
    parts = parseLooseSequence(line.slice(optionsStart));
  } catch (e) {
    spec.type = inferType(valueText);
    spec.error = `Invalid @param options: ${(e as Error).message}`;
    if (e instanceof LooseParseError) {
      spec.errorColumn = optionsStart + e.column;
    }
    return spec;
  }

  const list = parts.find(Array.isArray);
  const opts = parts.find(isPlainObject) ?? {};
  const declared = typeof opts.type === 'string' ? opts.type : undefined;

  if (list) {
    spec.type = 'dropdown';
    spec.options = list;
    spec.allowInput = opts['allow-input'] === true;
    spec.rawDropdown = declared === 'raw';
  } else if (declared && KNOWN_TYPES.has(declared as ParamType)) {
    spec.type = declared as ParamType;
  } else {
    spec.type = inferType(valueText);
    if (declared) {
      spec.error = `Unknown @param type "${declared}" (expected one of: ${[...KNOWN_TYPES].join(', ')})`;
    }
  }

  if (typeof opts.min === 'number') spec.min = opts.min;
  if (typeof opts.max === 'number') spec.max = opts.max;
  if (typeof opts.step === 'number') spec.step = opts.step;
  if (typeof opts.placeholder === 'string') spec.placeholder = opts.placeholder;
  if (spec.type === 'slider' && spec.min !== undefined && spec.max !== undefined && spec.min > spec.max) {
    spec.error = `Slider min (${spec.min}) is greater than max (${spec.max})`;
  }
  spec.widget = detectWidget(spec);
  return spec;
}

/** Colab requires a type, but a bare `# @param` is common enough to infer one from the value. */
function inferType(valueText: string): ParamType {
  const t = valueText.trim();
  if (t === 'True' || t === 'False') return 'boolean';
  if (/^[-+]?\d+$/.test(t)) return 'integer';
  if (/^[-+]?(?:\d+\.\d*|\.\d+|\d+)(?:[eE][-+]?\d+)?$/.test(t)) return 'number';
  if (/^(["']).*\1$/.test(t)) return 'string';
  return 'raw';
}

const COLOR_VALUE_RE = /^(["'])#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})\1$/;

function detectWidget(p: ParamSpec): Widget | undefined {
  if (p.type !== 'string') {
    return undefined;
  }
  // Last identifier of `cfg["out_dir"]` or `args.out_dir`.
  const name = (/(\w+)\W*$/.exec(p.name)?.[1] ?? p.name).toLowerCase();
  if (COLOR_VALUE_RE.test(p.valueText.trim()) || /(^|_)colou?r$/.test(name)) return 'color';
  if (/(^|_)(dir|folder|directory)$/.test(name)) return 'folder';
  if (/(^|_)(path|file|filename|filepath)$/.test(name)) return 'file';
  return undefined;
}

export function parseTitleLine(line: string, lineNo: number): TitleSpec | undefined {
  const m = TITLE_RE.exec(line);
  if (!m) {
    return undefined;
  }
  let text = m[1].trim();
  let options: { [key: string]: LooseValue } = {};
  // Trailing `{ ... }` holds options, e.g. { display-mode: "form", run: "auto" }.
  const brace = text.lastIndexOf('{');
  if (brace >= 0 && text.endsWith('}')) {
    try {
      const parsed = parseLooseSequence(text.slice(brace));
      if (parsed.length === 1 && isPlainObject(parsed[0])) {
        options = parsed[0];
        text = text.slice(0, brace).trim();
      }
    } catch {
      // Not an options object, so keep it as part of the title text.
    }
  }
  return {
    text,
    line: lineNo,
    displayMode: typeof options['display-mode'] === 'string' ? options['display-mode'] : undefined,
    runAuto: options.run === 'auto',
    options,
  };
}

export function parseForm(source: string): FormSpec {
  const lines = source.split(/\r?\n/);
  const spec: FormSpec = { items: [], params: [] };

  lines.forEach((line, i) => {
    if (!spec.title) {
      const title = parseTitleLine(line, i);
      if (title) {
        spec.title = title;
        return;
      }
    }
    const md = MARKDOWN_RE.exec(line);
    if (md) {
      spec.items.push({ kind: 'markdown', line: i, text: md[1] });
      return;
    }
    const param = parseParamLine(line, i);
    if (param) {
      spec.items.push({ kind: 'param', param });
      spec.params.push(param);
    }
  });

  return spec;
}

export function hasForm(spec: FormSpec): boolean {
  return spec.title !== undefined || spec.items.length > 0;
}

/**
 * Title for UI: the `@title` text, else the first markdown heading (with its line, so a
 * panel can avoid showing that heading twice), else undefined.
 */
export function formHeading(spec: FormSpec): { text: string; markdownLine?: number } | undefined {
  if (spec.title?.text) {
    return { text: spec.title.text };
  }
  for (const item of spec.items) {
    if (item.kind === 'markdown') {
      const heading = parseMarkdownHeading(item.text);
      if (heading) return { text: heading.text.replace(/[*_`]/g, ''), markdownLine: item.line };
    }
  }
  return undefined;
}

export function formLabel(spec: FormSpec): string | undefined {
  return formHeading(spec)?.text;
}
