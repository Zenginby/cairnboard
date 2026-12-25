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
const ASSIGNMENT = /(?<![\p{L}\p{N}_-])(password|secret|token|api[ _-]key|ş[iİ]fre|parola)["']?[ \t]{0,32}[:=]/giu;
const VALUE = /^[ \t]{0,32}["'`]?(?<value>[\w.!#$%&*+/:=?@^~-]{12,256})(?![\w.!#$%&*+/:=?@^~-])/u;
const TOKEN = /[A-Za-z0-9_.-]+/gu;
const REFERENCE = /(?:^|[:=])(?=(?:[a-z][a-z0-9+.-]{0,15}:\/\/|www\.|data:|sha(?:1|256|384|512)[-:]|\$))/iu;

function allowed(value) {
  return /^(?:[0-9a-f]+|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/iu.test(value)
    || /^(?:[pcnr]-[0-9a-hjkmnp-tv-z]{6}|n-[0-9a-f]{16})$/iu.test(value)
    || /^(?:your[-_]|example[-_]|placeholder|\$|process\.env\.|[x*]+$|…$)/iu.test(value)
    || /^(?:iVBORw0KGgo|\/9j\/|R0lGOD|UklGR|PHN2Z)/u.test(value);
}

// Mask URLs, file paths, integrity attributes and environment expressions as a unit. Keep any assignment before them.
function maskReferences(text) {
  return text.replace(/[^\s"'`()[\]{};<>]+/gu, (word) => {
    const start = word.search(REFERENCE);
    if (start >= 0) return word.slice(0, start + Number(/[:=]/u.test(word[start]))) + ' ';
    return /[/\\]/u.test(word) ? ' ' : word;
  });
}

function randomLike(value, minLength, minEntropy) {
  if (value.length < minLength || value.length > 256 || allowed(value)) return false;
  if (!/[a-z]/u.test(value) || !/[A-Z]/u.test(value) || !/[0-9]/u.test(value)) return false;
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
  'api-key': 'api_key', api_key: 'api_key' })[name] ?? name;

/** The text with the long words of reported lines hidden, for summaries that quote pages. */
export function hideSecrets(text) {
  const lines = new Set(secretText(text).map(({ line }) => line));
  return lines.size ? text.split('\n').map((value, index) =>
    lines.has(index + 1) ? value.replace(/\S{12,}/gu, '[hidden]') : value).join('\n') : text;
}

/** Return one { line, target } per line and credential kind. Never return matched text. */
export function secretText(text) {
  const matches = [];
  let inKey = false;
  let line = 0;
  for (let start = 0; start < text.length;) {
    const next = text.indexOf('\n', start);
    const end = next < 0 ? text.length : next;
    const prefix = text.slice(start, Math.min(end, start + LINE_LIMIT));
    start = end + 1;
    line++;
    if (inKey && KEY_END.test(prefix)) {
      inKey = false;
      continue;
    }
    if (inKey && /^[A-Za-z0-9+/]{32,80}={0,2}$/u.test(prefix.trim())) continue;
    if (prefix.length < 12 || !/[\d:=_-]|\.eyJ/u.test(prefix)) continue;
    const kinds = new Set();
    const inline = maskReferences(prefix);
    if (KEY_START.test(inline)) {
      kinds.add('private_key');
      inKey = !KEY_END.test(inline);
    }
    const assigned = new Set();
    for (const { 0: assignment, 1: name, index } of inline.matchAll(ASSIGNMENT)) {
      const start = index + assignment.length;
      const value = VALUE.exec(inline.slice(start, start + 291))?.groups.value;
      if (!value) continue;
      const kind = FORMATS.find(([, shape]) => shape.test(value))?.[0];
      if (kind) kinds.add(kind);
      else if (randomLike(value, 12, 3.3)) {
        kinds.add(assignmentKind(name.toLowerCase().replace('i\u0307', 'i')));
        assigned.add(value);
      }
    }
    for (const [word] of inline.matchAll(TOKEN)) {
      if (word.length < 20 || word.length > 5200) continue;
      const value = word.endsWith('.') ? word.slice(0, -1) : word;
      const kind = FORMATS.find(([, shape]) => shape.test(value))?.[0];
      if (kind) kinds.add(kind);
      else if (!assigned.has(value) && /^[A-Za-z0-9_-]{32,256}$/u.test(value)
        && /[0-9].*[0-9].*[0-9].*[0-9]/u.test(value) && randomLike(value, 32, 4.5)) {
        kinds.add('high_entropy_token');
      }
    }
    for (const target of kinds) matches.push({ line, target });
  }
  return matches;
}
