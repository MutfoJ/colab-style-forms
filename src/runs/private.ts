/** Finds and masks private values in text. Mirrors SECRET_NAME and SECRET_VALUE in runtime/runs.py. */
const HIDDEN = '[hidden]';
const NAME = '(?:secret|passw|pwd|pass_?(?:phrase|code)|credential|api_?key|access_?key|private_?key|auth(?!or))';
// name = "value", name: str = "value", "name": "value" and d["name"] = "value"
const assigned = (name: string, value: string) =>
  new RegExp(`(${name}\\w*(?:["']\\]?\\s*[:=]|\\s*(?::\\s*\\w+\\s*)?=)\\s*[rbuf]{0,2})(["'])${value}\\2`, 'gi');

const RULES: [string, RegExp, string][] = [
  ['private key', /-----BEGIN [^-\n]+-----[\s\S]*?(?:-----END [^-\n]+-----|$)/g, HIDDEN],
  ['password or key', /(?:sk-|[sr]k_(?:live|test)_|hf_|gh[pousr]_|github_pat_|glpat-|xox[a-z]-|AKIA|AIza|eyJ)[\w.-]{12,}/g, HIDDEN],
  ['password in a link', /(:\/\/[^/\s:@"']*:)[^/\s@"']+(?=@)/g, `$1${HIDDEN}`],
  ['password or key', assigned(NAME, `(?!\\[hidden\\])[^"'\\n]{4,}`), `$1$2${HIDDEN}$2`],
  ['access token', assigned('token(?!i|s)', `(?!\\[hidden\\])[^"'\\s]{16,}`), `$1$2${HIDDEN}$2`],
];
const HOME = /((?:[a-z]:(?:\\{1,2}|\/)users(?:\\{1,2}|\/))|(?<![\w.~-])\/(?:users|home)\/)([^\\/"'<>:|\r\n]{1,40}(?=[\\/])|[^\\/\s"'<>:|]+)/gi;
const SHARED = /^(public|shared|default|jovyan|user|runner|[<{[$%].*)$/i;

export function hide(text: string, found?: (kind: string) => void): string {
  for (const [kind, pattern, mask] of RULES) {
    const next = text.replace(pattern, mask);
    if (next !== text) found?.(kind);
    text = next;
  }
  return text.replace(HOME, (all, start: string, name: string) => {
    if (SHARED.test(name)) return all;
    found?.('your computer user name in a folder path');
    return start + 'user';
  });
}
