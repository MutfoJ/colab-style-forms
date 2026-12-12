/**
 * Keeps the tables in a cell's HTML output and drops everything else. Tags are rebuilt from
 * an allowlist and no other angle bracket survives, so the result can't run scripts.
 */
const TAGS = new Set(('table thead tbody tfoot tr th td caption colgroup col span br hr b i em strong sub sup code pre small '
  + 'p ul ol li h1 h2 h3 h4 h5 h6').split(' '));
const ELEMENTS = /<(script|button|svg|select|textarea|noscript|template|iframe|object|title)\b[\s\S]*?<\/\1\s*>/gi;
// Only plain appearance. Nothing here can load a file or cover other parts of the page.
const PROPERTY = /^(?:color|background(?:-color)?|text-[a-z-]+|font(?:-[a-z-]+)?|border(?:-[a-z-]+)?|padding(?:-[a-z]+)?|(?:min-|max-)?(?:width|height)|vertical-align|white-space|caption-side|line-height|letter-spacing|opacity|display)$/;
const FUNCTION = /^(?:rgba?|hsla?|linear-gradient|calc)$/;

function declarations(css: string): string {
  return css.split(';').flatMap(rule => {
    const m = /^\s*([a-z-]+)\s*:\s*([\w\s#%.,()+-]+(?:!important)?)\s*$/i.exec(rule);
    return m && PROPERTY.test(m[1].toLowerCase()) && [...m[2].matchAll(/([\w-]*)\s*\(/g)].every(f => FUNCTION.test(f[1].toLowerCase()))
      ? [m[1] + ': ' + m[2].trim()] : [];
  }).join('; ');
}

function attributes(text: string): string {
  let out = '';
  for (const m of text.matchAll(/([a-z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) {
    const name = m[1].toLowerCase();
    const value = m[2] ?? m[3] ?? m[4];
    if (name === 'style') {
      const css = declarations(value);
      if (css) out += ` style="${css}"`;
      continue;
    }
    const safe = name === 'id' ? /^T_[\w-]+$/.test(value)
      : name === 'class' ? /^[\w\s-]+$/.test(value)
        : (name === 'colspan' || name === 'rowspan') && /^\d{1,4}$/.test(value);
    if (safe) out += ` ${name}="${value}"`;
  }
  return out;
}

/** pandas prefixes its rules with the table's own ID. Others could restyle the rest of the page. */
function scoped(css: string): string {
  return [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selectors]) => selectors.split(',').every(s => /^\s*#T_[\w-]+[\w\s#.:()-]*$/.test(s)))
    .flatMap(([, selectors, rules]) => {
      const css = declarations(rules);
      return css ? [`${selectors.trim()} { ${css}; }`] : [];
    }).join('\n');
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
