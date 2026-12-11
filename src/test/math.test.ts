import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildFormContent } from '../core/formModel';
import { renderMarkdownBlock, renderMarkdownLine } from '../core/markdown';
import { renderMath } from '../core/math';
import { parseForm } from '../core/parser';

// A fake renderer makes the delimiters easy to check.
const fake = { math: (tex: string, display: boolean) => `[${display ? 'D' : 'I'}:${tex}]` };

test('math delimiters', () => {
  assert.equal(renderMarkdownLine('Set $x=2$ now', fake), '<p>Set [I:x=2] now</p>');
  assert.equal(renderMarkdownLine('$$E = mc^2$$', fake), '<p><span class="math-block">[D:E = mc^2]</span></p>');
  assert.equal(renderMarkdownLine('\\(a+b\\) and \\[c\\]', fake), '<p>[I:a+b] and <span class="math-block">[D:c]</span></p>');
  assert.equal(renderMarkdownLine('### Loss $\\mathcal{L}$', fake), '<h4>Loss [I:\\mathcal{L}]</h4>');
});

test('dollars that are not math stay text', () => {
  assert.equal(renderMarkdownLine('costs $5 and $10', fake), '<p>costs $5 and $10</p>');
  assert.equal(renderMarkdownLine('a \\$ sign and $ x $', fake), '<p>a $ sign and $ x $</p>');
  assert.equal(renderMarkdownLine('`$x$` is code', fake), '<p><code>$x$</code> is code</p>');
  // Without a renderer nothing changes.
  assert.equal(renderMarkdownLine('Set $x=2$'), '<p>Set $x=2$</p>');
});

test('math is not touched by markdown or html escaping', () => {
  assert.equal(renderMarkdownLine('$a_1 * b_2 < c$', fake), '<p>[I:a_1 * b_2 < c]</p>');
  // Display math over several # @markdown lines.
  assert.equal(renderMarkdownBlock(['$$', '\\sum_i x_i', '$$'], fake), '<p><span class="math-block">[D:\\sum_i x_i]</span></p>');
});

test('KaTeX renders MathML and refuses links', () => {
  const html = renderMath('\\frac{1}{\\gamma}', false);
  assert.match(html, /^<span class="katex"><math/);
  assert.doesNotMatch(html, /<script|style=|href=/);
  const link = renderMath('\\href{javascript:alert(1)}{x}', false);
  assert.doesNotMatch(link, /href="|javascript:alert\(1\)<\/a>/);
  // A typo never throws.
  assert.match(renderMath('\\frac{1}{', false), /katex-error/);
});

test('form content: title-only cells and heading de-duplication', () => {
  const titleOnly = buildFormContent(parseForm('# @title Imports\nimport os'), 'cell');
  assert.equal(titleOnly.titleOnly, true);
  assert.equal(titleOnly.title, 'Imports');
  assert.deepEqual(titleOnly.items, []);

  const headed = buildFormContent(parseForm('# @markdown ### Knobs\n# @markdown Some text\nx = 1  # @param {type:"integer"}'), 'cell');
  assert.equal(headed.titleOnly, false);
  assert.equal(headed.title, 'Knobs');
  assert.deepEqual(headed.items.map((i) => i.kind), ['markdown', 'param']);
  assert.doesNotMatch((headed.items[0] as { html: string }).html, /Knobs/);
});
