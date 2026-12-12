/**
 * Keeps the tables in a cell's HTML output and drops everything else. Tags are rebuilt from
 * an allowlist and no other angle bracket survives, so the result can't run scripts.
 */
const TAGS = new Set(('table thead tbody tfoot tr th td caption colgroup col span br hr b i em strong sub sup code pre small '
  + 'p ul ol li h1 h2 h3 h4 h5 h6').split(' '));
const ELEMENTS = /<(script|button|svg|select|textarea|noscript|template|iframe|object|title)\b[\s\S]*?<\/\1\s*>/gi;
const UNSAFE_CSS = /url|expression|image|position|content|[@\\<>]/i;

function attributes(text: string): string {
  let out = '';
  for (const m of text.matchAll(/([a-z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) {
    const name = m[1].toLowerCase();
    const value = m[2] ?? m[3] ?? m[4];
    const safe = name === 'id' ? /^T_[\w-]+$/.test(value)
      : name === 'class' ? /^[\w\s-]+$/.test(value)
        : name === 'colspan' || name === 'rowspan' ? /^\d{1,4}$/.test(value)
          : name === 'style' && !UNSAFE_CSS.test(value) && !value.includes('"');
    if (safe) out += ` ${name}="${value}"`;
  }
  return out;
}

/** pandas prefixes its rules with the table's own ID. Others could restyle the rest of the page. */
function scoped(css: string): string {
  return [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selectors, rules]) => !UNSAFE_CSS.test(selectors + rules)
      && selectors.split(',').every(s => /^\s*#T_[\w-]+[\w\s#.:()-]*$/.test(s)))
    .map(([rule]) => rule.trim()).join('\n');
}

export function cleanTable(html: string): string | undefined {
  if (!/<table[\s>]/i.test(html)) return;
  const styles: string[] = [];
  const body = html.replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi, (_, css: string) => {
      styles.push(scoped(css));
      return '';
    })
    .replace(ELEMENTS, '')
    .replace(/<(\/?)([a-z][a-z0-9]*)\b((?:"[^"]*"|'[^']*'|[^'"<>])*)>|<\/?[a-z!][^<>]*>|[<>]/gi, (all, close = '', tag?: string, attrs = '') => {
      if (all.length === 1) return all === '<' ? '&lt;' : '&gt;';
      const name = tag?.toLowerCase();
      if (!name || !TAGS.has(name)) return '';
      return `<${close}${name}${close ? '' : attributes(attrs)}>`;
    });
  const css = styles.filter(Boolean).join('\n');
  return (css && `<style>\n${css}\n</style>\n`) + body.trim();
}

/** Runs saved before 0.5.0 kept only this label for a styled table. */
export const tableLabel = (text: string) => /^<[\w.]*\bStyler (?:object )?at 0x[0-9a-f]+>$/i.test(text.trim());
