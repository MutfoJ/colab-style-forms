import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseLooseSequence } from '../core/loose';
import { findCommentStart, formLabel, parseForm, parseParamLine, parseTitleLine } from '../core/parser';

test('loose parser: Colab-style option objects', () => {
  assert.deepEqual(parseLooseSequence('{type:"slider", min:1, max:100, step:0.5}'), [
    { type: 'slider', min: 1, max: 100, step: 0.5 },
  ]);
  assert.deepEqual(parseLooseSequence(`["a", 'b', 3, True] {allow-input: true}`), [
    ['a', 'b', 3, true],
    { 'allow-input': true },
  ]);
  assert.deepEqual(parseLooseSequence(''), []);
});

test('comment start ignores # inside strings', () => {
  assert.equal(findCommentStart('color = "#ff0000"  # @param'), 19);
  assert.equal(findCommentStart(`s = 'a\\'#b'  # x`), 13);
  assert.equal(findCommentStart('x = 1'), -1);
});

test('typed params and value spans', () => {
  const line = 'lr = 0.001  # @param {type:"number"}';
  const p = parseParamLine(line, 3)!;
  assert.equal(p.name, 'lr');
  assert.equal(p.type, 'number');
  assert.equal(p.line, 3);
  assert.equal(line.slice(p.valueStart, p.valueEnd), '0.001');
});

test('slider options', () => {
  const p = parseParamLine('epochs = 10  # @param {type:"slider", min:1, max:100, step:1}', 0)!;
  assert.equal(p.type, 'slider');
  assert.deepEqual([p.min, p.max, p.step], [1, 100, 1]);
});

test('dropdown with allow-input and raw dropdown', () => {
  const a = parseParamLine('m = "x"  # @param ["x", "y"] {allow-input: true}', 0)!;
  assert.equal(a.type, 'dropdown');
  assert.deepEqual(a.options, ['x', 'y']);
  assert.equal(a.allowInput, true);

  const b = parseParamLine('f = np.mean  # @param ["np.mean", "np.max"] {type:"raw"}', 0)!;
  assert.equal(b.rawDropdown, true);
});

test('assignment targets: attribute, subscript, annotation, no-space marker', () => {
  assert.equal(parseParamLine('cfg["workers"] = 4  # @param {type:"integer"}', 0)!.name, 'cfg["workers"]');
  assert.equal(parseParamLine('args.lr = 1  # @param {type:"number"}', 0)!.name, 'args.lr');
  const ann = 'dropout: float = 0.1  # @param {type:"number"}';
  const p = parseParamLine(ann, 0)!;
  assert.equal(ann.slice(p.valueStart, p.valueEnd), '0.1');
  assert.equal(parseParamLine('tight = 5 #@param {type:"integer"}', 0)!.type, 'integer');
});

test('value containing # is kept whole', () => {
  const line = 'color = "#ff0000"  # @param {type:"string"}';
  const p = parseParamLine(line, 0)!;
  assert.equal(p.valueText, '"#ff0000"');
});

test('not params: comparisons, plain comments, bare markers', () => {
  assert.equal(parseParamLine('if x == 1:  # @param', 0), undefined);
  assert.equal(parseParamLine('x = 1  # just a comment', 0), undefined);
  assert.equal(parseParamLine('#@param without a space before it', 0), undefined);
});

test('malformed options give a readable error and an inferred type, not a crash', () => {
  const line = 'broken = 1  # @param {type:"slider", min:}';
  const p = parseParamLine(line, 0)!;
  assert.equal(p.type, 'integer');
  assert.equal(p.error, 'Invalid @param options: Missing value for "min"');
  assert.equal(line[p.errorColumn!], '}');
  assert.equal(line.slice(p.annotationStart, p.annotationEnd), '# @param {type:"slider", min:}');
});

test('loose parser error messages', () => {
  const msg = (t: string) => {
    try {
      parseLooseSequence(t);
      return 'no error';
    } catch (e) {
      return (e as Error).message;
    }
  };
  assert.equal(msg('{type:"slider"'), 'Missing closing "}"');
  assert.equal(msg('["a", "b"'), 'Missing closing "]"');
  assert.equal(msg('{type:"str}'), 'Missing closing "');
  assert.equal(msg('{type "x"}'), 'Expected ":" after "type"');
  assert.equal(msg('{min: @}'), 'Invalid value for "min"');
  assert.equal(msg('{a:1,}'), 'no error'); // trailing comma is fine
});

test('unknown type and inverted slider range are reported', () => {
  assert.match(parseParamLine('c = "#fff"  # @param {type:"color"}', 0)!.error!, /Unknown @param type "color"/);
  assert.match(parseParamLine('s = 1  # @param {type:"slider", min:5, max:1}', 0)!.error!, /min \(5\) is greater than max \(1\)/);
});

test('widgets are detected from names and values only', () => {
  const w = (line: string) => parseParamLine(line, 0)!.widget;
  assert.equal(w('line_color = "#6366f1"  # @param {type:"string"}'), 'color');
  assert.equal(w('bg = "#abc"  # @param {type:"string"}'), 'color');
  assert.equal(w('data_dir = "data"  # @param {type:"string"}'), 'folder');
  assert.equal(w('cfg["out_folder"] = "x"  # @param {type:"string"}'), 'folder');
  assert.equal(w('labels_path = "a.csv"  # @param {type:"string"}'), 'file');
  assert.equal(w('tag = "#release"  # @param {type:"string"}'), undefined);
  assert.equal(w('dir_count = 3  # @param {type:"integer"}'), undefined);
});

test('form label falls back to the first markdown heading', () => {
  assert.equal(formLabel(parseForm('# @markdown ### Quick **knobs**\nx = 1  # @param')), 'Quick knobs');
  assert.equal(formLabel(parseForm('x = 1  # @param')), undefined);
});

test('missing type is inferred from the value', () => {
  assert.equal(parseParamLine('a = True  # @param', 0)!.type, 'boolean');
  assert.equal(parseParamLine('a = 3  # @param', 0)!.type, 'integer');
  assert.equal(parseParamLine('a = 3.5  # @param', 0)!.type, 'number');
  assert.equal(parseParamLine('a = "s"  # @param', 0)!.type, 'string');
  assert.equal(parseParamLine('a = foo()  # @param', 0)!.type, 'raw');
});

test('title options', () => {
  const t = parseTitleLine('# @title Training config { display-mode: "form", run: "auto" }', 0)!;
  assert.equal(t.text, 'Training config');
  assert.equal(t.displayMode, 'form');
  assert.equal(t.runAuto, true);
  assert.equal(parseTitleLine('#@title Just text', 0)!.text, 'Just text');
  assert.equal(parseTitleLine('# @title Uses {braces} in text', 0)!.text, 'Uses {braces} in text');
});

test('full cell keeps source order of markdown and params', () => {
  const spec = parseForm(
    [
      '# @title Demo',
      '# @markdown ### Section',
      'a = 1  # @param {type:"integer"}',
      '# @markdown note',
      'b = "x"  # @param ["x", "y"]',
      'print(a, b)',
    ].join('\r\n'),
  );
  assert.equal(spec.title!.text, 'Demo');
  assert.deepEqual(
    spec.items.map((i) => (i.kind === 'param' ? i.param.name : i.text)),
    ['### Section', 'a', 'note', 'b'],
  );
  assert.equal(spec.params[1].line, 4);
});
