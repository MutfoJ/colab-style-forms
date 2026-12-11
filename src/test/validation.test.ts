import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isExpressionValue } from '../core/literal';
import { parseParamLine } from '../core/parser';
import { validateParamValue } from '../core/validation';

const param = (line: string) => parseParamLine(line, 0)!;
const check = (line: string, value: string | number | boolean) => validateParamValue(param(line), value);

test('numbers and integers', () => {
  assert.equal(check('a = 1.0  # @param {type:"number"}', 2.5), undefined);
  assert.equal(check('a = 1.0  # @param {type:"number"}', NaN), 'Enter a number');
  assert.equal(check('a = 1.0  # @param {type:"number"}', 'abc'), 'Enter a number');
  assert.equal(check('a = 1  # @param {type:"integer"}', 3), undefined);
  assert.equal(check('a = 1  # @param {type:"integer"}', 3.7), 'Enter a whole number');
  assert.equal(check('a = 1  # @param {type:"integer"}', '1_000'), undefined);
});

test('slider range and step, with floating-point tolerance', () => {
  const s = 'a = 0.5  # @param {type:"slider", min:0, max:1, step:0.1}';
  assert.equal(check(s, 0.3), undefined); // 0.3 / 0.1 is not exactly 3 in floating point
  assert.equal(check(s, 1), undefined);
  assert.equal(check(s, 1.5), 'Must be ≤ 1');
  assert.equal(check(s, -0.1), 'Must be ≥ 0');
  assert.match(check(s, 0.35)!, /step of 0.1/);
  assert.equal(check('a = 5  # @param {type:"slider", min:5, max:50, step:5}', 20), undefined);
  assert.match(check('a = 5  # @param {type:"slider", min:5, max:50, step:5}', 22)!, /e\.g\. 20/);
});

test('dates', () => {
  const d = 'd = "2026-01-01"  # @param {type:"date"}';
  assert.equal(check(d, '2026-02-28'), undefined);
  assert.equal(check(d, '2024-02-29'), undefined); // leap year
  assert.equal(check(d, '2026-02-30'), 'Not a real calendar date');
  assert.equal(check(d, '31/01/2026'), 'Use the format YYYY-MM-DD');
  assert.equal(check(d, ''), undefined);
});

test('dropdowns', () => {
  assert.equal(check('m = "a"  # @param ["a", "b"]', 'b'), undefined);
  assert.equal(check('m = "a"  # @param ["a", "b"]', 'c'), 'Choose one of: a, b');
  assert.equal(check('m = "a"  # @param ["a", "b"] {allow-input: true}', 'c'), undefined);
  assert.equal(check('n = 32  # @param [16, 32, 64]', 64), undefined);
  assert.equal(check('f = True  # @param [True, False]', true), undefined);
  assert.equal(check('f = None  # @param [None, "x"]', 'None'), undefined);
});

test('raw and boolean', () => {
  assert.equal(check('x = [1]  # @param {type:"raw"}', '  '), 'Enter a Python expression');
  assert.equal(check('b = True  # @param {type:"boolean"}', false), undefined);
});

test('expressions are recognised, raw values are not expressions', () => {
  assert.equal(isExpressionValue(param('n = 2 ** 12  # @param {type:"integer"}')), true);
  assert.equal(isExpressionValue(param('n = 4096  # @param {type:"integer"}')), false);
  assert.equal(isExpressionValue(param('f = np.mean  # @param ["np.mean", "np.max"] {type:"raw"}')), false);
  assert.equal(isExpressionValue(param('x = [1, 2]  # @param {type:"raw"}')), false);
});
