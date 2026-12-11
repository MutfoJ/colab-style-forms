/**
 * Reading and writing the Python literal on the left of a `# @param` comment.
 * Reading turns the source text into a value the UI can show.
 * Writing turns a UI value back into source text that Python (and Colab) accept.
 */

import type { ParamSpec } from './parser';

export type PyValue =
  | { kind: 'string'; value: string; quote: '"' | "'" }
  | { kind: 'number'; value: number }
  | { kind: 'boolean'; value: boolean }
  | { kind: 'none' }
  | { kind: 'raw'; text: string };

/** A value coming from a UI control (checkbox, slider, text box, dropdown). */
export type UiValue = string | number | boolean;

const NUMBER_RE = /^[-+]?(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][-+]?\d+)?$/;

export function parsePythonLiteral(text: string): PyValue {
  const t = text.trim();
  if (t === 'True' || t === 'False') {
    return { kind: 'boolean', value: t === 'True' };
  }
  if (t === 'None') {
    return { kind: 'none' };
  }
  if (NUMBER_RE.test(t)) {
    return { kind: 'number', value: Number(t.replace(/_/g, '')) };
  }
  // Only plain (unprefixed) single-line strings count as strings. f/r/b-strings stay raw.
  const q = t[0];
  if ((q === '"' || q === "'") && t.length >= 2 && t.endsWith(q) && !t.startsWith(q.repeat(3))) {
    const inner = t.slice(1, -1);
    if (!hasUnescaped(inner, q)) {
      return { kind: 'string', value: unescapePython(inner), quote: q };
    }
  }
  return { kind: 'raw', text: t };
}

function hasUnescaped(s: string, quote: string): boolean {
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\') {
      i++;
    } else if (s[i] === quote) {
      return true;
    }
  }
  return false;
}

function unescapePython(s: string): string {
  return s.replace(/\\(.)/g, (_, ch: string) => {
    switch (ch) {
      case 'n':
        return '\n';
      case 't':
        return '\t';
      case 'r':
        return '\r';
      case '0':
        return '\0';
      default:
        return ch; // \\ \" \' and anything unknown
    }
  });
}

export function formatPythonString(value: string, quote: '"' | "'" = '"'): string {
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')
    .split(quote)
    .join('\\' + quote);
  return quote + escaped + quote;
}

/** Turns a JS number into a Python literal. Python accepts JS's number formatting (1e-05, 0.001, 3). */
export function formatPythonNumber(n: number, integer = false): string {
  if (!Number.isFinite(n)) {
    return n > 0 ? "float('inf')" : n < 0 ? "float('-inf')" : "float('nan')";
  }
  return integer ? String(Math.trunc(n)) : String(n);
}

/**
 * True when a typed param holds an expression (`size = 2 ** 12  # @param {type:"integer"}`)
 * instead of a literal. Such values are valid code: show them as text and don't validate them.
 * Raw params and raw dropdowns always hold code, so they never count as expressions.
 */
export function isExpressionValue(p: ParamSpec): boolean {
  return p.type !== 'raw' && !p.rawDropdown && parsePythonLiteral(p.valueText).kind === 'raw';
}

/** The value a UI control should show for a param's current source text. */
export function displayValue(p: ParamSpec): UiValue {
  const v = parsePythonLiteral(p.valueText);
  switch (v.kind) {
    case 'string':
      return v.value;
    case 'number':
      return v.value;
    case 'boolean':
      return v.value;
    case 'none':
      return 'None';
    case 'raw':
      return v.text;
  }
}

/** Converts what the user typed into an input box into the value type the param expects. */
export function coerceTextInput(p: ParamSpec, text: string): UiValue {
  switch (p.type) {
    case 'boolean':
      return /^(true|1|yes|on)$/i.test(text.trim());
    case 'number':
    case 'integer':
    case 'slider':
      return text.trim() === '' ? NaN : Number(text.trim());
    default:
      return text;
  }
}

/**
 * Turns a UI value into the source text that replaces the param's current literal.
 * Keeps the original quote style for strings, so the diff stays minimal.
 */
export function formatParamValue(p: ParamSpec, value: UiValue): string {
  const current = parsePythonLiteral(p.valueText);
  const quote = current.kind === 'string' ? current.quote : '"';

  switch (p.type) {
    case 'boolean':
      return value === true || value === 'True' || value === 'true' ? 'True' : 'False';
    case 'integer':
      return formatPythonNumber(Number(value), true);
    case 'number':
      return formatPythonNumber(Number(value));
    case 'slider': {
      const integerStep = p.step === undefined || Number.isInteger(p.step);
      return formatPythonNumber(Number(value), integerStep && Number.isInteger(Number(value)));
    }
    case 'raw':
      return String(value);
    case 'dropdown': {
      if (p.rawDropdown) {
        return String(value);
      }
      // Options that are numbers/booleans are written as Python literals; everything else as strings.
      if (typeof value === 'number') {
        return formatPythonNumber(value);
      }
      if (typeof value === 'boolean') {
        return value ? 'True' : 'False';
      }
      return formatPythonString(value, quote);
    }
    case 'string':
    case 'date':
    default:
      return formatPythonString(String(value), quote);
  }
}
