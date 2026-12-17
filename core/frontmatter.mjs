import { isAlias, isMap, isScalar, parseAllDocuments, parseDocument, Scalar, stringify, visit } from 'yaml';
import { CairnError } from './errors.mjs';

function* lines(text, start = 0) {
  let number = 1;
  while (start < text.length) {
    const newline = text.indexOf('\n', start);
    const end = newline < 0 ? text.length : newline + 1;
    const content = text.slice(start, newline < 0 ? end : newline).replace(/\r$/, '');
    yield { start, end, content, number };
    start = end;
    number++;
  }
}

// Aliases can make a cyclic object (`&x [*x]`) or one that expands exponentially when serialised
// (`a1: [*a0, *a0]`, `a2: [*a1, *a1]`, …) while staying tiny in memory. Both are rejected by their expanded size.
const MAX_EXPANDED = 10000;

function expandedSize(value, path = new Set(), sizes = new Map()) {
  if (value === null || typeof value !== 'object') return 1;
  if (sizes.has(value)) return sizes.get(value);
  if (path.has(value)) return Infinity;
  path.add(value);
  let size = 1;
  for (const item of Object.values(value)) {
    size += expandedSize(item, path, sizes);
    if (size > MAX_EXPANDED) break;
  }
  path.delete(value);
  sizes.set(value, size);
  return size;
}

function inspectFile(text) {
  const bom = text.startsWith('\uFEFF');
  const offset = bom ? 1 : 0;
  const file = {
    bom, eol: text.match(/\r?\n/)?.[0] ?? '\n', hasFrontmatter: false,
    data: null, error: null, editable: false, yamlStart: offset, yamlEnd: offset,
    bodyStart: offset, body: text.slice(offset),
  };
  const opening = text.slice(offset).match(/^---[\t ]*(?:\r?\n|$)/);
  if (!opening) return { file, doc: null };
  file.hasFrontmatter = true;
  file.yamlStart = offset + opening[0].length;
  let closing;
  for (const line of lines(text, file.yamlStart)) {
    if (/^---[\t ]*$/.test(line.content)) {
      closing = line;
      break;
    }
  }
  file.yamlEnd = closing?.start ?? text.length;
  file.bodyStart = closing?.end ?? text.length;
  file.body = text.slice(file.bodyStart);
  if (!closing) {
    file.error = 'Unclosed frontmatter.';
    return { file, doc: null };
  }
  try {
    const yaml = text.slice(file.yamlStart, file.yamlEnd);
    const doc = parseDocument(yaml, { keepSourceTokens: true, logLevel: 'error' });
    let multiple = false;
    if (doc.errors.some((error) => error.code === 'MULTIPLE_DOCS')) {
      const docs = parseAllDocuments(yaml, { logLevel: 'error' });
      multiple = docs.length > 1 && docs.every((part) => part.errors.length === 0);
    }
    const errors = doc.errors.filter((error) => !multiple || error.code !== 'MULTIPLE_DOCS');
    if (errors.length) throw new Error(errors.map((error) => error.message).join('\n'));
    const data = doc.toJS();
    let aliased = false;
    visit(doc, { Alias: () => { aliased = true; return visit.BREAK; } });
    if (aliased && expandedSize(data) > MAX_EXPANDED) throw new Error('Frontmatter aliases refer to themselves or expand past 10,000 values.');
    file.data = doc.contents === null ? {} : data !== null && typeof data === 'object' ? data : null;
    file.editable = (doc.contents === null || (isMap(doc.contents) && !doc.contents.flow)) && !multiple;
    visit(doc, (_key, node) => {
      if (isAlias(node) || (node && typeof node === 'object'
        && (('anchor' in node && node.anchor) || ('tag' in node && node.tag)))) file.editable = false;
    });
    return { file, doc };
  } catch (error) {
    file.error = error.message;
    file.editable = false;
    return { file, doc: null };
  }
}

export function parseFile(text) {
  return inspectFile(text).file;
}

function encode(value) {
  try {
    const result = stringify(value, (_key, item) => {
      if (typeof item !== 'string' || !/[\r\n]/.test(item)) return item;
      const node = new Scalar(item);
      node.type = 'QUOTE_DOUBLE';
      return node;
    }, {
      collectionStyle: 'flow', flowCollectionPadding: false, lineWidth: 0,
      blockQuote: false, singleQuote: false, doubleQuotedAsJSON: true,
      aliasDuplicateObjects: false,
    }).replace(/\n$/, '');
    if (/[\r\n]/.test(result)) throw new Error('Value must fit on one YAML line.');
    return result;
  } catch {
    throw new CairnError('validation', 'Value cannot be written as single-line YAML.');
  }
}

const lineStart = (text, offset) => text.lastIndexOf('\n', offset - 1) + 1;

function pairStart(yaml, pair) {
  const explicit = pair.srcToken.start.find((token) => token.type === 'explicit-key-ind');
  return lineStart(yaml, explicit?.offset ?? pair.key.range[0]);
}

function keyName(key) {
  if (isScalar(key)) return key.value === null ? '' : String(key.value);
  return stringify(key, { collectionStyle: 'flow', lineWidth: 0 }).replace(/\n$/, '');
}

export function setFields(text, patch) {
  const { file, doc } = inspectFile(text);
  if (file.error) throw new CairnError('validation', file.error);
  if (file.hasFrontmatter && !file.editable) {
    throw new CairnError('unsupported_frontmatter', 'Frontmatter is not an editable block mapping.');
  }
  const entries = Object.entries(patch);
  if (!file.hasFrontmatter) {
    const added = entries.filter(([, value]) => value !== undefined)
      .map(([key, value]) => `${encode(key)}: ${encode(value)}${file.eol}`).join('');
    if (!added) return text;
    return text.slice(0, file.bodyStart) + `---${file.eol}${added}---${file.eol}` + file.body;
  }
  const yaml = text.slice(file.yamlStart, file.yamlEnd);
  // Editable frontmatter was checked above: its contents are a block mapping or null.
  const contents = /** @type {import('yaml').YAMLMap.Parsed|null} */ (doc.contents);
  const pairs = contents?.items ?? [];
  const indent = ' '.repeat(doc.contents?.srcToken.indent ?? 0);
  const edits = [];
  let added = '';
  for (const [key, value] of entries) {
    const index = pairs.findIndex((pair) => keyName(pair.key) === key);
    if (index < 0) {
      if (value !== undefined) added += `${indent}${encode(key)}: ${encode(value)}${file.eol}`;
      continue;
    }
    const pair = pairs[index];
    const start = pairStart(yaml, pair);
    const end = index + 1 < pairs.length ? pairStart(yaml, pairs[index + 1]) : yaml.length;
    let edit = { start, end, value: '' };
    if (value !== undefined) {
      const encoded = encode(value);
      const node = pair.value;
      const colon = pair.srcToken.sep.find((token) => token.type === 'map-value-ind');
      const inline = isScalar(node) && lineStart(yaml, node.range[0]) === start
        && !/[\r\n]/.test(yaml.slice(pair.key.range[0], node.range[1]))
        && !['BLOCK_LITERAL', 'BLOCK_FOLDED'].includes(node.type);
      if (inline && node.range[0] !== node.range[1]) {
        edit = { start: node.range[0], end: node.range[1], value: encoded };
      } else if (inline && colon) {
        edit = { start: colon.offset + 1, end: colon.offset + 1, value: ` ${encoded}` };
      } else {
        // Replacing a whole pair deliberately drops comments inside its old block.
        const rawKey = yaml.slice(pair.key.range[0], pair.key.range[1]);
        const writtenKey = isScalar(pair.key) && !/[\r\n]/.test(rawKey) && rawKey
          ? rawKey : encode(key);
        edit.value = `${indent}${writtenKey}: ${encoded}${file.eol}`;
      }
    }
    edits.push({ ...edit, start: file.yamlStart + edit.start, end: file.yamlStart + edit.end });
  }
  if (added) {
    if (doc.directives.docEnd) {
      throw new CairnError('unsupported_frontmatter', 'Cannot append fields after a YAML document end marker.');
    }
    edits.push({ start: file.yamlEnd, end: file.yamlEnd, value: added });
  }
  edits.sort((a, b) => b.start - a.start);
  for (const edit of edits) text = text.slice(0, edit.start) + edit.value + text.slice(edit.end);
  return text;
}

function* markdownLines(text, start = 0) {
  let fence = null;
  for (const line of lines(text, start)) {
    const marker = line.content.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length
        && /^[\t ]*$/.test(marker[2])) fence = null;
      continue;
    }
    if (marker && (marker[1][0] === '~' || !marker[2].includes('`'))) {
      fence = marker[1];
      continue;
    }
    yield line;
  }
}

function findSection(text, heading, bodyStart = 0) {
  let start = null;
  for (const line of markdownLines(text, bodyStart)) {
    // No lazy capture: a long run of spaces inside the heading would make the match quadratic.
    const prefix = line.content.match(/^##[\t ]+/);
    if (!prefix) continue;
    if (start !== null) return [start, line.start];
    let end = line.content.length;
    while (end > prefix[0].length && (line.content[end - 1] === ' ' || line.content[end - 1] === '\t')) end -= 1;
    if (line.content.slice(prefix[0].length, end) === heading) start = line.start;
  }
  return start === null ? null : [start, text.length];
}

// A section includes its heading line, up to (but excluding) the next level-two heading.
export function sectionRange(text, heading) {
  return findSection(text, heading, parseFile(text).bodyStart);
}

export function appendToSection(text, heading, addedLines) {
  if (!addedLines.length) return text;
  const file = parseFile(text);
  const range = sectionRange(text, heading);
  const added = addedLines.join(file.eol).replace(/\r?\n/g, file.eol) + file.eol;
  if (range) {
    const end = range[1];
    const separator = text[end - 1] === '\n' ? '' : file.eol;
    return text.slice(0, end) + separator + added + text.slice(end);
  }
  const separator = !file.body ? (file.hasFrontmatter && !text.endsWith('\n') ? file.eol : '')
    : /\r?\n\r?\n$/.test(text) ? ''
    : text.endsWith('\n') ? file.eol : file.eol + file.eol;
  return text + separator + `## ${heading}${file.eol}${file.eol}` + added;
}

export function replaceBody(text, body) {
  return text.slice(0, parseFile(text).bodyStart) + body;
}

// An Acceptance item may carry one evidence line below its text, indented deeper: `  - Evidence: <ref>` (#142).
const EVIDENCE_LINE = /^([\t ]+)- Evidence:[\t ]+(\S(?:.*\S)?)[\t ]*$/u;
const BLOCK_START = /^(?:(?:[-+*]|\d{1,9}[.)]|#{1,6})(?:[\t ]|$)|>|<[!?])/u;
const THEMATIC_BREAK = /^(?:(?:-[\t ]*){3,}|(?:\*[\t ]*){3,}|(?:_[\t ]*){3,})$/u;

function acceptanceEntries(body) {
  const range = findSection(body, 'Acceptance');
  if (!range) return [];
  const items = [];
  let last = null, previousLine = 0;
  for (const line of markdownLines(body)) {
    if (line.start < range[0] || line.start >= range[1]) continue;
    const previous = line.number === previousLine + 1 ? last : null;
    previousLine = line.number;
    last = null;
    const evidence = line.content.match(EVIDENCE_LINE);
    if (evidence && previous && evidence[1].length > previous.indent.length) {
      Object.assign(previous, { evidence: evidence[2], evidenceLine: line.number,
        evidenceStart: line.start, evidenceEnd: line.end });
      continue;
    }
    const match = line.content.match(/^(([\t ]*)- \[)([ xX])\](?:[\t ]+(.*))?$/);
    if (!match) {
      // CommonMark permits lazy continuation lines without the list item's indentation.
      const continuation = previous && line.content.replace(/^[\t ]+/u, '');
      if (continuation && !BLOCK_START.test(continuation) && !THEMATIC_BREAK.test(continuation)) {
        previous.end = line.end;
        last = previous;
      }
      continue;
    }
    const item = {
      line: line.number, checked: match[3].toLowerCase() === 'x', text: match[4] ?? '', evidence: null,
      offset: line.start + match[1].length, end: line.end, indent: match[2],
    };
    items.push(item);
    last = item;
  }
  return items;
}

export function acceptanceItems(body) {
  return acceptanceEntries(body).map(({ line, checked, text, evidence, evidenceLine }) => ({ line, checked, text,
    evidence, ...(evidenceLine === undefined ? {} : { evidenceLine }) }));
}

export function acceptanceCounts(body) {
  const items = acceptanceEntries(body);
  return { done: items.filter((item) => item.checked).length, total: items.length };
}

/**
 * Checks or unchecks Acceptance item `n`. With `evidence`, the item's evidence line is written or replaced;
 * without it an existing line stays, so unchecking keeps the reference.
 */
export function setAcceptance(text, n, checked, evidence = undefined) {
  const file = parseFile(text);
  const item = Number.isInteger(n) && n >= 1 ? acceptanceEntries(file.body)[n - 1] : null;
  if (!item) throw new CairnError('validation', 'Acceptance item is out of range.');
  const offset = file.bodyStart + item.offset;
  const ticked = text.slice(0, offset) + (checked ? 'x' : ' ') + text.slice(offset + 1);
  if (evidence === undefined) return ticked;
  const line = `${item.indent}  - Evidence: ${evidence}`;
  if (item.evidenceStart !== undefined) {
    const start = file.bodyStart + item.evidenceStart, end = file.bodyStart + item.evidenceEnd;
    const eol = ticked.slice(start, end).match(/\r?\n$/u)?.[0] ?? '';
    return ticked.slice(0, start) + line + eol + ticked.slice(end);
  }
  const at = file.bodyStart + item.end;
  const ending = ticked.slice(0, at).match(/\r?\n$/u);
  return ending ? ticked.slice(0, at) + line + ending[0] + ticked.slice(at)
    : ticked.slice(0, at) + (ticked.slice(0, at).match(/\r?\n(?=[^\n]*$)/u)?.[0] ?? file.eol) + line + ticked.slice(at);
}
