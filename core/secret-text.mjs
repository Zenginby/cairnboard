// Scan a bounded prefix of each line. Long embedded data and minified text are common in Markdown.
const LINE_LIMIT = 16 * 1024;

/** @type {[string, RegExp][]} */
const FORMATS = [
  ['github_token', /^(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9]{22}_[A-Za-z0-9]{59})$/u],
  ['anthropic_key', /^sk-ant-(?:api\d{2}-)?[A-Za-z0-9_-]{80,110}$/u],
  ['openai_key', /^sk-(?:(?:proj|svcacct)-[A-Za-z0-9_-]{40,256}|[A-Za-z0-9]{48})$/u],
  ['aws_key', /^AKIA[A-Z0-9]{16}$/u],
  ['google_key', /^AIza[A-Za-z0-9_-]{35}$/u],
  ['slack_token', /^xox[aboprs]-(?:[0-9]{8,14}-){1,3}[A-Za-z0-9]{12,64}$/u],
  ['stripe_key', /^(?:sk|rk)_live_[A-Za-z0-9]{24,128}$/u],
  ['npm_token', /^npm_[A-Za-z0-9]{36}$/u],
  ['jwt', /^eyJ[A-Za-z0-9_-]{8,512}\.eyJ[A-Za-z0-9_-]{8,4096}\.[A-Za-z0-9_-]{16,512}$/u],
];
const KEY_START = /-----BEGIN (?:[A-Z0-9]{1,16} ){0,3}PRIVATE KEY(?: BLOCK)?-----/u;
const KEY_END = /-----END (?:[A-Z0-9]{1,16} ){0,3}PRIVATE KEY(?: BLOCK)?-----/u;
// Text that only names the header line is not a key; one is followed by its data, on the same line or the next.
const KEY_DATA = /^(?:\\r)?(?:\\n)?(?:[A-Za-z0-9+/]{16}|(?:Proc-Type|Version|Comment|Hash|Charset|MessageID): )/u;
// One line of a key block, or the checksum that closes a PGP block.
const KEY_LINE = /^=?[A-Za-z0-9+/]+={0,2}$/u;
// `password:`, `DB_PASSWORD=`, `client_secret:`, `aws_secret_access_key =`
const ASSIGNMENT = new RegExp('(?<![\\p{L}\\p{N}_-])(?:[a-z0-9]{1,32}_){0,4}'
  + '(password|secret|token|api[ _-]?key|ş[iİ]fre|parola)(?:_access)?(?:_key)?["\']?[ \\t]{0,32}[:=]', 'giu');
const VALUE = /^[ \t]{0,32}["'`]?(?<value>[\w.!#$%&*+/:=?@^~-]{12,256})(?![\w.!#$%&*+/:=?@^~-])/u;
const TOKEN = /[A-Za-z0-9_.-]+/gu;
const REFERENCE = /(?:^|[:=])(?=(?:[a-z][a-z0-9+.-]{0,15}:\/\/|www\.|data:|sha(?:1|256|384|512)[-:]|\$))/iu;

function allowed(value) {
  return /^(?:[0-9a-f]+|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/iu.test(value)
    || /^(?:[pcnr]-[0-9a-hjkmnp-tv-z]{6}|n-[0-9a-f]{16})$/iu.test(value)
    || /^(?:your[-_]|example[-_]|placeholder|\$|process\.env\.|[x*]+$|…$)/iu.test(value)
    || /^(?:iVBORw0KGgo|\/9j\/|R0lGOD|UklGR|PHN2Z)/u.test(value);
}

// Mask URLs, integrity attributes, environment expressions and, with `paths`, file paths as a unit. Keep any
// assignment before them.
function maskReferences(text, paths = true) {
  return text.replace(/[^\s"'`()[\]{};<>]+/gu, (word) => {
    const start = word.search(REFERENCE);
    if (start >= 0) return word.slice(0, start + Number(/[:=]/u.test(word[start]))) + ' ';
    return paths && /[/\\]/u.test(word) ? ' ' : word;
  });
}

function randomLike(value, minLength, minEntropy) {
  if (value.length < minLength || value.length > 256 || allowed(value)) return false;
  if (!/[a-z]/u.test(value) || !/[A-Z]/u.test(value) || !/[0-9]/u.test(value)) return false;
  // Names such as PBKDF2WithHmacSHA256 keep one kind of character for a while; random text keeps changing it.
  const kinds = [...value].map((char) => [/[a-z]/u, /[A-Z]/u, /[0-9]/u].findIndex((kind) => kind.test(char)));
  if (kinds.filter((kind, index) => index && kind !== kinds[index - 1]).length / value.length < 0.45) return false;
  const counts = new Map();
  for (const char of value) counts.set(char, (counts.get(char) ?? 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const fraction = count / value.length;
    entropy -= fraction * Math.log2(fraction);
  }
  return entropy >= minEntropy;
}

const assignmentKind = (name) => ({ şifre: 'password', parola: 'password', 'api key': 'api_key',
  'api-key': 'api_key', apikey: 'api_key' })[name] ?? name;

const digits = (value) => value.replace(/[^0-9]/gu, '').length;
const known = (value) => FORMATS.find(([, shape]) => shape.test(value))?.[0];

// A base64 secret can hold slashes, which otherwise mean a path.
const assignedSecret = (value) => /[/\\]/u.test(value)
  ? /^[A-Za-z0-9+/]{32,}={0,2}$/u.test(value) && digits(value) >= 4 && randomLike(value, 32, 4.3)
  : randomLike(value, 12, 3.3);

// A line of a key block without its indent or quote mark.
const bare = (value) => value.replace(/^[\s>]+/u, '').trimEnd();

/** Yield { line, target, value } for each suspected secret; the lines inside a key block have `body: true`. */
function* scan(text) {
  // '' outside a key block, then 'open', 'body' after its first data line and 'gap' after a blank line that follows.
  let block = '';
  let line = 0;
  for (let start = 0; start < text.length;) {
    const next = text.indexOf('\n', start);
    const end = next < 0 ? text.length : next;
    const prefix = text.slice(start, Math.min(end, start + LINE_LIMIT));
    start = end + 1;
    line++;
    if (block) {
      const closing = prefix.search(KEY_END);
      const value = bare(closing < 0 ? prefix : prefix.slice(0, closing));
      if (closing < 0 && !value) {
        if (block === 'body') block = 'gap';
        continue;
      }
      // A block that was never closed ends at a blank line, unless a full line of data follows it.
      if (closing < 0 && block === 'gap' && !(value.length >= 32 && KEY_LINE.test(value))) block = '';
      else if (KEY_LINE.test(value) || closing >= 0) {
        const kind = known(value);
        if (value.length > 1) yield { line, target: kind ?? 'private_key', value, body: !kind };
        block = closing < 0 ? 'body' : '';
        continue;
      }
    }
    if (prefix.length < 12 || !/[\d:=_-]|\.eyJ/u.test(prefix)) continue;
    const opening = prefix.search(KEY_START);
    const data = opening < 0 ? '' : prefix.slice(opening).replace(KEY_START, '').trim()
      || bare(text.slice(start, start + 200));
    if (KEY_DATA.test(data)) {
      const closing = prefix.search(KEY_END);
      block = closing < opening ? 'open' : '';
      yield { line, target: 'private_key', value: prefix.slice(opening, block ? undefined : closing).trimEnd() };
    }
    const assigned = new Set();
    const settings = maskReferences(prefix, false);
    for (const { 0: assignment, 1: name, index } of settings.matchAll(ASSIGNMENT)) {
      const from = index + assignment.length;
      const value = VALUE.exec(settings.slice(from, from + 291))?.groups.value;
      if (!value) continue;
      const kind = known(value) ?? (assignedSecret(value)
        ? assignmentKind(name.toLowerCase().replace('i\u0307', 'i')) : null);
      if (!kind) continue;
      assigned.add(value);
      yield { line, target: kind, value };
    }
    for (const [word] of maskReferences(prefix).matchAll(TOKEN)) {
      if (word.length < 20 || word.length > 5200) continue;
      const value = word.endsWith('.') ? word.slice(0, -1) : word;
      if (assigned.has(value)) continue;
      const kind = known(value) ?? (/^[A-Za-z0-9_-]{32,256}$/u.test(value) && digits(value) >= 4
        && randomLike(value, 32, 4.5) ? 'high_entropy_token' : null);
      if (kind) yield { line, target: kind, value };
    }
  }
}

/** Return one { line, target } per line and credential kind. Never return matched text. */
export function secretText(text) {
  const seen = new Set();
  const matches = [];
  for (const { line, target, body } of scan(text)) {
    const key = `${line}:${target}`;
    if (body || seen.has(key)) continue;
    seen.add(key);
    matches.push({ line, target });
  }
  return matches;
}

/** The text with every suspected secret replaced, for output that quotes pages. */
export function hideSecrets(text) {
  let lines;
  for (const { line, value } of scan(text)) {
    lines ??= text.split('\n');
    if (value) lines[line - 1] = lines[line - 1].replaceAll(value, '[hidden]');
  }
  return lines ? lines.join('\n') : text;
}
