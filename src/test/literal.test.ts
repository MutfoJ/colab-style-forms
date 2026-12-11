import assert from 'node:assert/strict';
import { test } from 'node:test';
import { displayValue, formatParamValue, formatPythonString, parsePythonLiteral } from '../core/literal';
import { parseParamLine } from '../core/parser';

const param = (line: string) => parseParamLine(line, 0)!;

test('python literals are read for display', () => {
  assert.deepEqual(parsePythonLiteral('True'), { kind: 'boolean', value: true });
  assert.deepEqual(parsePythonLiteral('1_000'), { kind: 'number', value: 1000 });
  assert.deepEqual(parsePythonLiteral(`'it\\'s'`), { kind: 'string', value: "it's", quote: "'" });
  assert.equal(parsePythonLiteral('f"{x}"').kind, 'raw');
  assert.equal(parsePythonLiteral('"a" + "b"').kind, 'raw');
});

test('string escaping round-trips', () => {
  for (const s of ['plain', `it's "quoted"`, 'back\\slash', 'line\nbreak', '#hash']) {
    const lit = formatPythonString(s);
    const back = parsePythonLiteral(lit);
    assert.equal(back.kind, 'string');
    assert.equal((back as { value: string }).value, s, `round trip of ${JSON.stringify(s)} via ${lit}`);
  }
});

test('formatting keeps the original quote style', () => {
  assert.equal(formatParamValue(param(`name = 'world'  # @param {type:"string"}`), 'there'), `'there'`);
  assert.equal(formatParamValue(param(`name = "world"  # @param {type:"string"}`), 'there'), `"there"`);
});

test('formatting by type', () => {
  assert.equal(formatParamValue(param('a = True  # @param {type:"boolean"}'), false), 'False');
  assert.equal(formatParamValue(param('a = 1  # @param {type:"integer"}'), 7.9), '7');
  assert.equal(formatParamValue(param('a = 1.0  # @param {type:"number"}'), 0.00001), '0.00001');
  assert.equal(formatParamValue(param('a = 1  # @param {type:"slider", min:0, max:1, step:0.1}'), 0.3), '0.3');
  assert.equal(formatParamValue(param('a = 1  # @param {type:"slider", min:0, max:10}'), 4), '4');
  assert.equal(formatParamValue(param('a = [1]  # @param {type:"raw"}'), '[1, 2]'), '[1, 2]');
  assert.equal(formatParamValue(param('a = 32  # @param [16, 32, 64]'), 64), '64');
  assert.equal(formatParamValue(param('a = "x"  # @param ["x", "y"]'), 'y'), '"y"');
  assert.equal(formatParamValue(param('f = np.mean  # @param ["np.mean", "np.max"] {type:"raw"}'), 'np.max'), 'np.max');
});

test('display values', () => {
  assert.equal(displayValue(param('a = "#ff0000"  # @param {type:"string"}')), '#ff0000');
  assert.equal(displayValue(param('a = 0.5  # @param {type:"number"}')), 0.5);
  assert.equal(displayValue(param('a = False  # @param {type:"boolean"}')), false);
});
