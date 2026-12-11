/**
 * A forgiving parser for the JavaScript-ish literals Colab uses in form annotations:
 *
 *   {type:"slider", min:1, max:100, step:1}
 *   ["adam", 'sgd', 3, True]
 *   { display-mode: "form", run: "auto" }
 *
 * Differences from JSON: unquoted keys (which may contain hyphens), single or double
 * quotes, Python/JS booleans (True/true), None/null, bare identifiers as strings and
 * trailing commas. Errors are written for humans: `Missing value for "min"`.
 */

export type LooseValue =
  | string
  | number
  | boolean
  | null
  | LooseValue[]
  | { [key: string]: LooseValue };

export class LooseParseError extends Error {
  constructor(message: string, readonly column: number) {
    super(message);
  }
}

const NUMBER_RE = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/;
const IDENT_RE = /^[A-Za-z_$][\w$-]*/;

class Cursor {
  constructor(readonly text: string, public pos = 0) {}

  skipWs(): void {
    while (this.pos < this.text.length && /\s/.test(this.text[this.pos])) {
      this.pos++;
    }
  }

  peek(): string {
    return this.text[this.pos] ?? '';
  }

  done(): boolean {
    this.skipWs();
    return this.pos >= this.text.length;
  }

  rest(): string {
    return this.text.slice(this.pos);
  }

  fail(message: string): never {
    throw new LooseParseError(message, this.pos);
  }

  /** Describes the character at the cursor for an error message. */
  describe(): string {
    const ch = this.peek();
    return ch === '' ? 'end of line' : `"${ch}"`;
  }
}

function parseString(c: Cursor): string {
  const quote = c.peek();
  c.pos++;
  let out = '';
  while (c.pos < c.text.length) {
    const ch = c.text[c.pos++];
    if (ch === quote) {
      return out;
    }
    if (ch === '\\' && c.pos < c.text.length) {
      const next = c.text[c.pos++];
      out += next === 'n' ? '\n' : next === 't' ? '\t' : next;
    } else {
      out += ch;
    }
  }
  return c.fail(`Missing closing ${quote}`);
}

function parseValue(c: Cursor): LooseValue {
  c.skipWs();
  const ch = c.peek();
  if (ch === '[') {
    return parseArray(c);
  }
  if (ch === '{') {
    return parseObject(c);
  }
  if (ch === '"' || ch === "'") {
    return parseString(c);
  }
  const num = NUMBER_RE.exec(c.rest());
  if (num) {
    c.pos += num[0].length;
    return Number(num[0]);
  }
  const ident = IDENT_RE.exec(c.rest());
  if (ident) {
    c.pos += ident[0].length;
    switch (ident[0]) {
      case 'true':
      case 'True':
        return true;
      case 'false':
      case 'False':
        return false;
      case 'null':
      case 'None':
        return null;
      default:
        return ident[0];
    }
  }
  return c.fail(`Unexpected ${c.describe()}`);
}

function parseArray(c: Cursor): LooseValue[] {
  c.pos++; // [
  const items: LooseValue[] = [];
  for (;;) {
    c.skipWs();
    if (c.peek() === ']') {
      c.pos++;
      return items;
    }
    if (c.peek() === '') {
      c.fail('Missing closing "]"');
    }
    items.push(parseValue(c));
    c.skipWs();
    if (c.peek() === ',') {
      c.pos++;
    } else if (c.peek() === '') {
      c.fail('Missing closing "]"');
    } else if (c.peek() !== ']') {
      c.fail(`Expected "," or "]" but found ${c.describe()}`);
    }
  }
}

function parseObject(c: Cursor): { [key: string]: LooseValue } {
  c.pos++; // {
  const obj: { [key: string]: LooseValue } = {};
  for (;;) {
    c.skipWs();
    if (c.peek() === '}') {
      c.pos++;
      return obj;
    }
    if (c.peek() === '') {
      c.fail('Missing closing "}"');
    }
    let key: string;
    const ch = c.peek();
    if (ch === '"' || ch === "'") {
      key = parseString(c);
    } else {
      const ident = IDENT_RE.exec(c.rest());
      if (!ident) {
        c.fail(`Expected an option name but found ${c.describe()}`);
      }
      key = ident[0];
      c.pos += key.length;
    }
    c.skipWs();
    if (c.peek() !== ':') {
      c.fail(`Expected ":" after "${key}"`);
    }
    c.pos++;
    c.skipWs();
    const next = c.peek();
    if (next === '' || next === ',' || next === '}') {
      c.fail(`Missing value for "${key}"`);
    }
    try {
      obj[key] = parseValue(c);
    } catch (e) {
      if (e instanceof LooseParseError && e.message.startsWith('Unexpected')) {
        throw new LooseParseError(`Invalid value for "${key}"`, e.column);
      }
      throw e;
    }
    c.skipWs();
    if (c.peek() === ',') {
      c.pos++;
    } else if (c.peek() === '') {
      c.fail('Missing closing "}"');
    } else if (c.peek() !== '}') {
      c.fail(`Expected "," or "}" but found ${c.describe()}`);
    }
  }
}

/** Parses zero or more whitespace-separated values, e.g. `["a","b"] {allow-input: true}`. */
export function parseLooseSequence(text: string): LooseValue[] {
  const c = new Cursor(text);
  const values: LooseValue[] = [];
  while (!c.done()) {
    values.push(parseValue(c));
  }
  return values;
}

export function isPlainObject(v: LooseValue | undefined): v is { [key: string]: LooseValue } {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** How a dropdown option is shown and compared: `"adam"` → adam, `None` → None, `[1,2]` → [1,2]. */
export function optionLabel(o: LooseValue): string {
  if (o === null) {
    return 'None';
  }
  if (typeof o === 'boolean') {
    return o ? 'True' : 'False';
  }
  return typeof o === 'object' ? JSON.stringify(o) : String(o);
}
