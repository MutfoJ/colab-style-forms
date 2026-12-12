import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildFormContent } from '../core/formModel';
import { renderMarkdownBlock, renderMarkdownLine } from '../core/markdown';
import { parseForm } from '../core/parser';

test('basic inline markdown', () => {
  assert.equal(renderMarkdownLine('### Hyperparameters'), '<h4>Hyperparameters</h4>');
  assert.equal(
    renderMarkdownLine('**bold** and *it* and `code`'),
    '<p><strong>bold</strong> and <em>it</em> and <code>code</code></p>',
  );
  assert.equal(renderMarkdownLine('[docs](https://example.com)'), '<p><a href="https://example.com">docs</a></p>');
  assert.equal(renderMarkdownLine('snake_case_name stays'), '<p>snake_case_name stays</p>');
});

test('blocks: paragraphs, lists, quotes, rules', () => {
  assert.equal(
    renderMarkdownBlock(['Intro line', 'continues here', '', '- one', '- two', '1. first', '---', '> note']),
    '<p>Intro line continues here</p><ul><li>one</li><li>two</li></ul><ol><li>first</li></ol><hr><blockquote>note</blockquote>',
  );
});

test('HTML in markdown lines is escaped, not rendered', () => {
  const out = renderMarkdownBlock(['<img src=x onerror=alert(1)>', '<script>x</script>', '- <b>li</b>']);
  assert.ok(!out.includes('<img') && !out.includes('<script') && !out.includes('<b>'), out);
});

test('only http(s) links become anchors, and quotes cannot break out of href', () => {
  assert.ok(!renderMarkdownLine('[x](javascript:alert(1))').includes('<a'));
  const out = renderMarkdownLine('[x](https://a.com/"onmouseover="alert(1))');
  assert.ok(!out.includes('"onmouseover'), out);
});

test('form sections preserve heading levels and the order of markdown and controls', () => {
  const form = buildFormContent(parseForm([
    '# @title Setup',
    '# @markdown Before any section',
    '# @markdown # **Model**',
    '# @markdown ## Training',
    'epochs = 5  # @param {type:"integer"}',
    '# @markdown ### Advanced',
    '# @markdown #### Plain subheading',
    'seed = 42  # @param {type:"integer"}',
    '# @markdown # Data',
    'path = "data.csv"  # @param {type:"string"}',
  ].join('\n')), 'cell');

  assert.deepEqual(form.items.map((item) => item.kind === 'section' ? item.level : item.kind), [
    'markdown', 1, 2, 'param', 3, 'markdown', 'param', 1, 'param',
  ]);
  assert.deepEqual(form.items[1], { kind: 'section', level: 1, key: 'cell#section:2', html: '<strong>Model</strong>' });
  assert.deepEqual(form.items[5], { kind: 'markdown', html: '<h5>Plain subheading</h5>' });
});

test('a heading promoted to the card title keeps its fold when a sibling follows', () => {
  const form = buildFormContent(parseForm([
    '# @markdown # First',
    'x = 1  # @param',
    '# @markdown # Second',
    'y = 2  # @param',
  ].join('\n')), 'cell');
  assert.equal(form.title, 'First');
  assert.deepEqual(form.items.map((item) => item.kind), ['section', 'param', 'section', 'param']);
});
