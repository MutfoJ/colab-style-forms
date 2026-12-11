import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderMarkdownBlock, renderMarkdownLine } from '../core/markdown';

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
