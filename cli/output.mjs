import { stripHidden, oneLine } from '../core/text.mjs';
import { CairnError } from '../core/errors.mjs';
import { keyBetween } from '../core/position.mjs';
import { markerBytes, wrapUntrusted } from '../core/untrusted.mjs';
import { acceptanceItems } from '../core/frontmatter.mjs';

export const actorPattern = /^[a-z0-9][a-z0-9._-]{0,31}$/u;

export function clean(value, { raw = false } = {}) {
  if (typeof value === 'string') return raw ? value : stripHidden(value).text;
  if (Array.isArray(value)) return value.map((item) => clean(item, { raw }));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .map(([key, item]) => [clean(key, { raw }), clean(item, { raw })]));
  return value;
}

function iso(value) {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4}-\d{2}-\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/u.exec(value);
  if (!match) return false;
  const [year, month, day] = match[1].split('-').map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return year > 0 && day >= 1 && day <= (days[month - 1] ?? 0);
}

function position(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z][a-zA-Z0-9]+$/u.test(value)) return false;
  try { keyBetween(value, null); return true; } catch { return false; }
}

function count(value) {
  return value && Number.isSafeInteger(value.done) && Number.isSafeInteger(value.total)
    && value.done >= 0 && value.total >= value.done;
}

const dateFields = ['created', 'updated', 'claimed', 'lease', 'done', 'date', 'sourceDate', 'valid_from', 'valid_until', 'deletedAt'];
const kinds = {
  note: ['note', 'concept', 'tool', 'query', 'overview'], research: ['source', 'review', 'analysis'],
  project: ['project'], journal: ['journal'],
};

function valid(field, value, type, columns) {
  if (dateFields.includes(field)) return iso(value);
  switch (field) {
    case 'status': return ['active', 'paused', 'archived'].includes(value);
    case 'tone': return Number.isInteger(value) && value >= 1 && value <= 8;
    case 'column': return typeof value === 'string' && columns.some((column) => (column.key ?? column) === value);
    case 'position': return position(value);
    case 'priority': return ['urgent', 'important', 'low'].includes(value);
    case 'pinned': return typeof value === 'boolean';
    case 'kind': return (kinds[type] ?? []).includes(value);
    case 'assignee': return typeof value === 'string' && actorPattern.test(value);
    case 'evidence': return type === 'project' && value === 'required';
    default: return false;
  }
}

export function bounded(text, maxBytes, warnings) {
  if (Buffer.byteLength(text) <= maxBytes) return text;
  warnings.push('truncated');
  let bytes = 0, end = 0;
  for (const char of text) {
    bytes += Buffer.byteLength(char);
    if (bytes > maxBytes) break;
    end += char.length;
  }
  return text.slice(0, end);
}

const OUTSIDE_TYPES = new Set(['research', 'raw']);

/** Outside text marked as data (#46): escaped, cut so the marker fits within `maxBytes`, then wrapped. */
export function outsideText(value, source, { raw = false, maxBytes = 65536, warnings = [] } = {}) {
  return wrapUntrusted(clean(value, { raw }), source, (escaped) =>
    bounded(escaped, Math.max(0, maxBytes - markerBytes(source)), warnings));
}

export function toJson(entity,
  { raw = false, maxBytes = 65536, columns = [], warnings = [], markOutside = true } = {}) {
  const outside = markOutside && OUTSIDE_TYPES.has(entity.type);
  const meta = {}, content = {};
  for (const [field, value] of Object.entries(entity.data ?? {})) {
    // Only actual bodies and excerpts may populate these output fields.
    if (outside && ['body', 'snippet', 'title'].includes(clean(field, { raw }))) continue;
    if (field === 'id' || field === 'title') continue;
    if (valid(field, value, entity.type, columns)) meta[field] = value;
    else Object.defineProperty(content, field, { value, enumerable: true, configurable: true, writable: true });
  }
  // The classifier's kind wins over an unrecognised raw value (a page with `tur: pano` is a note of kind note).
  if (entity.kind !== undefined && entity.kind !== null && !Object.hasOwn(meta, 'kind')
    && valid('kind', entity.kind, entity.type, columns)) meta.kind = entity.kind;
  if (count(entity.acceptance)) meta.acceptance = { done: entity.acceptance.done, total: entity.acceptance.total };
  const items = entity.acceptanceItems ?? (typeof entity.body === 'string' && entity.type === 'card'
    ? acceptanceItems(entity.body) : null);
  if (items && meta.acceptance) {
    meta.acceptance.items = items.map((item, index) => ({ n: index + 1, checked: item.checked,
      evidence: item.evidence === null ? null : clean(item.evidence, { raw }) }));
  }
  content.title = outside ? oneLine(entity.title) : entity.title ?? '';
  // Raw sources and research records are outside content (#46): their text is marked as data for the agent, and the
  // byte limit leaves room for the marker. The web interface renders the stored text itself and turns this off.
  const source = outside ? clean(entity.path ?? entity.ref ?? '', { raw }) : '';
  const text = (value) => (outside ? outsideText(value, source, { raw, maxBytes, warnings })
    : bounded(clean(value, { raw }), maxBytes, warnings));
  if (typeof entity.body === 'string') content.body = text(entity.body);
  if (typeof entity.snippet === 'string') content.snippet = text(entity.snippet);
  // A cleaned selector would point at no file; fall back to the stable id, or say the selector needs --raw.
  let ref = entity.ref ?? null;
  if (!raw && typeof ref === 'string' && stripHidden(ref).removed) {
    warnings.push('hidden_in_path');
    if (entity.id) ref = entity.id;
  }
  return clean({ id: entity.id ?? null, type: entity.type, ref, path: entity.path ?? null,
    revision: entity.revision ?? null, meta, content }, { raw });
}

export function compact(entity, opts = {}) {
  const item = toJson(entity, opts);
  const assignee = item.meta.assignee ?? (typeof item.content.assignee === 'string' ? item.content.assignee : '-');
  const fields = entity.type === 'card' ? [item.ref, opts.column ?? item.meta.column ?? '-', item.meta.priority ?? '-',
    assignee, `${item.meta.acceptance?.done ?? 0}/${item.meta.acceptance?.total ?? 0}`, item.content.title]
    : [item.content.title || item.ref || item.content.snippet || '',
      ...(entity.type === 'research' && typeof item.content.category === 'string' ? [item.content.category] : [])];
  return fields.map((value) => oneLine(clean(String(value), opts))).join('\t');
}

const ENTITY_TYPES = new Set(['card', 'project', 'note', 'research']);
const isEntity = (item) => item && typeof item === 'object' && ENTITY_TYPES.has(item.type)
  && typeof (item.ref ?? item.id) === 'string';

/** Rows of cells as left-aligned columns separated by two spaces; the last cell is never padded. */
export function table(rows, indent = '') {
  const widths = [];
  for (const row of rows) row.slice(0, -1).forEach((cell, i) => { widths[i] = Math.max(widths[i] ?? 0, cell.length); });
  return rows.map((row) => indent + row.map((cell, i) => (i < row.length - 1 ? cell.padEnd(widths[i]) : cell))
    .join('  ').trimEnd());
}

/** One row per card, project, note or research item: ref, the card's column, title and the short extras. */
export function entityRow(item) {
  const ref = oneLine(item.ref ?? item.id);
  const title = oneLine(item.content?.title || item.content?.snippet || '');
  if (item.type !== 'card') {
    const category = item.type === 'research' && typeof item.content?.category === 'string'
      ? [oneLine(item.content.category)] : [];
    return [ref, title, ...category];
  }
  const extras = [item.meta?.priority, item.meta?.assignee && `@${item.meta.assignee}`,
    item.meta?.acceptance?.total ? `${item.meta.acceptance.done}/${item.meta.acceptance.total}` : null]
    .filter(Boolean).map((value) => oneLine(String(value)));
  return [ref, oneLine(item.meta?.column ?? '-'), [title, ...extras].join('  ')];
}

// Meta fields a person reads on one line; ordering keys and colours are left to --json.
const HIDDEN_META = new Set(['position', 'tone', 'created']);
const isScalar = (value) => ['string', 'number', 'boolean'].includes(typeof value);
// A timestamp reads as date and minute with its zone; "Z" becomes UTC.
function readableTime(value) {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/u.exec(value);
  if (!match) return value;
  const zone = match[3] === 'Z' ? ' UTC' : match[3] ? ` ${match[3]}` : '';
  return `${match[1]} ${match[2]}${zone}`;
}
// Lists of words read as "a, b"; lists of records (backlinks) as their count; empty ones are left out.
function readableMeta(value) {
  if (value === null || value === undefined || value === false || value === '') return null;
  if (Array.isArray(value)) {
    if (value.length === 0) return null;
    return value.every(isScalar) ? value.map(String).join(', ') : String(value.length);
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value).filter(([, item]) => isScalar(item));
    return entries.length ? entries.map(([key, item]) => `${key} ${item}`).join(', ') : null;
  }
  return typeof value === 'string' ? readableTime(value) : String(value);
}
function metaLine(data) {
  const parts = [oneLine(String(data.ref ?? data.id ?? data.path ?? ''))].filter(Boolean);
  for (const [field, value] of Object.entries(data.meta ?? {})) {
    if (HIDDEN_META.has(field)) continue;
    if (field === 'acceptance') {
      if (value?.total) parts.push(`acceptance: ${value.done}/${value.total}`);
      continue;
    }
    const text = readableMeta(value);
    if (text !== null) parts.push(`${field}: ${oneLine(text)}`);
  }
  return parts.join('  ');
}

export function human(data) {
  if (data && Array.isArray(data.items)) {
    // Cards, projects, notes and research read as a small table; other items keep their one-line form.
    const lines = data.items.map((item) => (isEntity(item) ? null : typeof item === 'string' ? item
      : oneLine(item.content?.title || item.content?.text || item.ref || (item.type === 'doc' ? '' : item.path)
        || JSON.stringify(item))
        + (item.type === 'doc' ? `\t${oneLine(String(item.meta?.project ?? ''))}\t${oneLine(item.path ?? '')}` : '')));
    const entities = data.items.filter(isEntity);
    const rows = table(entities.map((item) => entityRow(item)));
    let next = 0;
    return lines.map((line) => line ?? rows[next++]).join('\n');
  }
  if (data?.content) {
    // A card's one-line status fields, each on its own labelled line, before the body.
    const statusFields = data.type === 'card' ? ['now', 'next', 'needs', 'topic']
      : data.type === 'research' ? ['category'] : [];
    const status = statusFields.filter((field) => field === 'topic'
      ? isScalar(data.content[field]) : typeof data.content[field] === 'string')
      .map((field) => `${field}: ${oneLine(String(data.content[field]))}`);
    if (data.topic && data.cards) {
      const { key, label } = data.topic;
      status.push(`topic: ${key} (${oneLine(label)}) · ${data.cards.open} open, ${data.cards.done} done`);
    }
    const meta = metaLine(data);
    return [oneLine(data.content.title ?? ''), ...(meta ? [meta] : []), ...status,
      data.content.body ?? data.content.snippet ?? ''].join('\n');
  }
  return typeof data === 'string' ? data : JSON.stringify(data, null, 2);
}

/** `cairn board`: each column with its count, then one row per card. */
export function boardHuman(data) {
  if (!Array.isArray(data?.columns)) return human(data);
  return data.columns.flatMap((column) => {
    const cards = column.cards ?? [];
    const count = column.total > cards.length ? `${cards.length} of ${column.total}` : String(cards.length);
    // The column heading already names the column, so card rows leave it out.
    const rows = cards.map((card) => (typeof card === 'string' ? [card] : entityRow(card).filter((_, i) => i !== 1)));
    return [`${oneLine(column.label ?? column.key)} (${count})`, ...(rows.length ? table(rows, '  ') : ['  -'])];
  }).join('\n');
}

/** `cairn status`: the data folder and its counts. */
export function statusHuman(data) {
  if (!data?.counts) return human(data);
  const { projects, notes, research, cards } = data.counts;
  return [`Data: ${oneLine(String(data.dataDir))}${data.ephemeral ? ' (temporary)' : ''}`,
    `Projects: ${projects}  Notes: ${notes}  Research: ${research}`,
    `Cards: ${Object.entries(cards ?? {}).map(([key, value]) => `${oneLine(key)} ${value}`).join(', ') || '-'}`,
  ].join('\n');
}

export function okEnvelope(data, warnings = [], opts = {}) {
  return clean({ v: 1, ok: true, data, warnings: [...new Set(warnings)] }, opts);
}

export function errorEnvelope(error, warnings = [], opts = {}, hint = null) {
  const known = error instanceof CairnError;
  const code = known ? error.code : 'internal';
  const message = oneLine(clean(known ? error.message : 'An internal error occurred.'));
  const current = known ? error.details.current : undefined;
  const rules = known ? error.details.rules : undefined;
  return { v: 1, ok: false, error: { code, message, ...(hint ? { hint } : {}),
    ...(current === undefined ? {} : { current: clean(current, opts) }),
    ...(rules === undefined ? {} : { rules: clean(rules, opts) }) }, warnings: [...new Set(warnings)] };
}

/** `cairn init`: where the data folder is, its language and its board columns. */
export function initHuman(data, { dryRun = false } = {}) {
  if (!data?.config) return human(data);
  const columns = (data.config.columns ?? []).map((column) => oneLine(column.label ?? column.key ?? String(column)));
  return [`${dryRun ? 'Would initialize' : 'Initialized'} ${oneLine(String(data.path))}`,
    `Language: ${oneLine(String(data.config.language ?? '-'))}`, `Columns: ${columns.join(', ') || '-'}`].join('\n');
}

/** A labelled section with its count and one indented row per entity, or `  -` when it is empty. */
function section(label, items, mark = () => null) {
  // `--compact` items are already one tab-separated line each, with every field cleaned: print them as they are,
  // since table() would trim the tab before an empty last field.
  if (items.length && items.every((item) => typeof item === 'string')) {
    return [`${label} (${items.length})`, ...items.map((item) => `  ${item}`)];
  }
  const rows = items.filter((item) => typeof item !== 'string').map((item) => {
    const row = entityRow({ ...item, ref: item.ref ?? item.id ?? item.path ?? '' });
    const extra = mark(item);
    return extra ? [...row.slice(0, -1), `${row.at(-1)}  ${extra}`] : row;
  });
  return [`${label} (${items.length})`, ...(rows.length ? table(rows, '  ') : ['  -'])];
}

/** `cairn home`: pinned items, open cards, projects (the featured one marked), recent notes and today's journal. */
export function homeHuman(data) {
  if (!data || !Array.isArray(data.openCards)) return human(data);
  const list = (value) => (Array.isArray(value)
    ? value.filter((item) => typeof item === 'string' || (item && typeof item === 'object')) : []);
  const journal = data.journal?.content;
  const journalTitle = typeof data.journal === 'string' ? oneLine(data.journal)
    : journal ? oneLine(journal.title || journal.snippet || journal.body?.split('\n')[0] || '') : '';
  return [
    ...section('Pinned', list(data.pinned)),
    ...section('Open cards', list(data.openCards)),
    ...section('Projects', list(data.projects),
      (item) => (data.featuredProject && item.id === data.featuredProject ? 'featured' : null)),
    ...section('Recent notes', list(data.recentNotes)),
    `Journal: ${journalTitle || '-'}`,
  ].join('\n');
}

const plural = (count, word) => `${count} ${word}${count === 1 || word === 'info' ? '' : 's'}`;

const LINK_FINDINGS = new Set(['broken_link', 'ambiguous_link', 'superseded_link']);

/** `cairn wiki lint`: one row per finding (place, severity, code, detail), then the counts. */
export function lintHuman(data) {
  if (!data || !Array.isArray(data.findings)) return human(data);
  const rows = data.findings.map((item) => {
    const place = `${oneLine(String(item.path ?? ''))}${Number.isSafeInteger(item.line) ? `:${item.line}` : ''}`;
    const excerpt = typeof item.content?.excerpt === 'string' ? item.content.excerpt : '';
    // A link finding's excerpt is the link itself, which the target already names.
    const detail = [typeof item.target === 'string' ? item.target : '',
      Array.isArray(item.candidates) && item.candidates.length ? `(${item.candidates.map(String).join(', ')})` : '',
      LINK_FINDINGS.has(item.code) && typeof item.target === 'string' ? '' : excerpt,
      typeof item.hint === 'string' ? item.hint : '']
      .filter(Boolean).map((value) => oneLine(value)).join('  ');
    return [place, oneLine(String(item.severity ?? '')), oneLine(String(item.code ?? '')), detail];
  });
  const counts = data.counts ?? {};
  const total = [plural(counts.error ?? 0, 'error'), plural(counts.warn ?? 0, 'warning'),
    plural(counts.info ?? 0, 'info')].join(', ');
  return [...(rows.length ? table(rows) : ['No findings.']), total].join('\n');
}

/** `cairn wiki check`: one row per broken rule (severity, rule, line and detail), then the counts. */
export function checkHuman(data) {
  if (!data || !Array.isArray(data.errors) || !Array.isArray(data.warnings)) return human(data);
  const row = (severity) => (item) => {
    const target = typeof item.content?.target === 'string' ? `  ${item.content.target}` : '';
    const line = Number.isSafeInteger(item.line) ? `line ${item.line}: ` : '';
    const kind = typeof item.target === 'string' ? `${item.target}. ` : '';
    return [severity, oneLine(String(item.rule ?? '')), oneLine(`${line}${kind}${item.detail ?? ''}${target}`)];
  };
  const rows = [...data.errors.map(row('error')), ...data.warnings.map(row('warn'))];
  const total = `${plural(data.errors.length, 'error')}, ${plural(data.warnings.length, 'warning')}`;
  return [...(rows.length ? table(rows) : ['No problems found.']), total].join('\n');
}

/** `cairn open`: the address that was opened. */
export function openHuman(data) {
  return typeof data?.url === 'string' ? `Opened ${oneLine(data.url)}` : 'Opened the web interface';
}

/** `cairn mentions --link`: which line was (or would be) linked, its new revision and any rule warnings. */
export function linkHuman(data, location) {
  if (!data || typeof data.path !== 'string') return human(data);
  const where = oneLine(typeof location === 'string' && location ? location : data.path);
  const warnings = Array.isArray(data.warnings) ? data.warnings.map((item) => oneLine(String(item))) : [];
  return [data.dryRun ? `Would link the mention at ${where}` : `Linked the mention at ${where}`,
    ...(typeof data.revision === 'string' ? [`Revision: ${oneLine(data.revision)}`] : []),
    ...(warnings.length ? [`Warnings: ${warnings.join(', ')}`] : [])].join('\n');
}
