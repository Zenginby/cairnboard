import { createHash } from 'node:crypto';
import { dirname } from 'node:path';
import * as fs from './fsx.mjs';
import { CairnError } from './errors.mjs';
import { newId, normalizeId, isNoteKey, slugify, uniqueName, pathKey } from './ids.mjs';
import { checkedPath, safeRelative } from './paths.mjs';
import { parseFile, setFields, replaceBody } from './frontmatter.mjs';
import { classify, readCanonical, physicalPatch, destination, isRawPath } from './schema.mjs';
import { extract } from './extract.mjs';
import { foldTr, oneLine, stripHidden } from './text.mjs';
import { dayOf, localDate, validateDate } from './dates.mjs';
import { cardTopic, findTopic, readTopics, unknownTopic } from './topic-names.mjs';
import { claimLive } from './claim.mjs';

import { ensureFresh, rows, rowsWithDuplicates, findById } from './index.mjs';
import { readFile, revision, write } from './store.mjs';
import { retryWhileLocked, withLock } from './lock.mjs';
import { keyBetween } from './position.mjs';
import { assertRules, checkPage, ruleWarnings } from './check.mjs';

/** @typedef {{ type: string, kind: string|null, id: string|null, ref: string, path: string,
 * revision: string, title: string, data: object, acceptance: { done: number, total: number }, warnings: string[] }} Summary */
/** @typedef {Summary & { body: string }} Entity */

const prefixes = { project: 'p', note: 'n', research: 'r', card: 'c' };
export { dayOf, localDate, validateDate };
const invalid = (message, hint) => new CairnError('validation', message, hint ? { hint } : {});
const missing = (ref, type = '') => new CairnError('not_found',
  type === 'project' ? 'Project was not found. Enter a project id or name.' : 'Entity was not found.',
  typeof ref === 'string' && ref ? { ref } : {});

// Only a valid, unexpired lease protects a claim (5 minutes of clock tolerance, see claim.mjs). A finished card or a
// hand-typed `assignee:` without a lease protects nothing, so it can never lock other actors out for good.
export function liveClaim(ctx, data) {
  const { assignee, lease } = data ?? {};
  if (typeof assignee !== 'string' || !assignee.trim() || !claimLive(data, ctx.clock.now().getTime())) return null;
  return { assignee, lease };
}

// Every card write by another actor must respect a live claim, whichever command it comes through.
export function requireCardOwner(ctx, data) {
  const claim = liveClaim(ctx, data);
  const colon = typeof ctx.actor === 'string' ? ctx.actor.indexOf(':') : -1;
  if (claim && claim.assignee !== ctx.actor?.slice(colon + 1)) {
    throw new CairnError('claimed', 'Card is claimed by another actor.', { current: claim });
  }
}

export function validatePriority(priority) {
  if (!['urgent', 'important', 'low'].includes(priority)) {
    throw invalid('Invalid card priority.', 'Use urgent, important or low.');
  }
}

// An invalid list is omitted as a whole: dropping its first item would change the recommendation.
export function waitingChoices(needs, value) {
  if (typeof needs !== 'string' || !stripHidden(needs).text.trim()
    || !Array.isArray(value) || value.length < 1 || value.length > 5) return [];
  const choices = [];
  for (const line of value) {
    if (typeof line !== 'string' || oneLine(line) !== line || stripHidden(line).removed
      || !line.trim() || line.trim().length > 200 || choices.includes(line.trim())) return [];
    choices.push(line.trim());
  }
  return choices;
}

// Validate only a new list, so a malformed hand-edited field cannot block unrelated card writes.
export function cardChoicePatch(current, patch) {
  if (patch.multiChoice && (!Array.isArray(patch.choices) || patch.choices.length < 2)) {
    throw invalid('Multiple selection requires at least two new choices.');
  }
  if (patch.choices !== undefined) {
    const needs = Object.hasOwn(patch, 'needs') ? patch.needs : current.needs;
    const choices = waitingChoices(needs, patch.choices);
    if (!choices.length) {
      throw invalid('Card choices require a question and 1 to 5 unique plain lines of at most 200 characters.');
    }
    return { choices, ...(patch.multiChoice ? { multiChoice: true }
      : Object.hasOwn(current, 'multiChoice') ? { multiChoice: undefined } : {}) };
  }
  if (Object.hasOwn(current, 'choices') && Object.hasOwn(patch, 'needs')
    && (patch.needs === undefined || patch.needs !== current.needs)) {
    return { choices: undefined, multiChoice: undefined };
  }
  return {};
}

export const projectRefs = (project) =>
  new Set([project.id, `@${project.path.slice(0, -3)}`, `@${project.path}`].filter((ref) => ref !== null));

function cardProject(ctx, ref) {
  return list(ctx, 'project').find((project) => projectRefs(project).has(ref));
}

function sameProject(ctx, before, after) {
  if (before === after) return true;
  if (!before || !after) return false;
  const project = cardProject(ctx, before);
  return !!project && projectRefs(project).has(after);
}

export function cardTopicPatch(ctx, current, patch) {
  const changes = {}, warnings = [];
  if (Object.hasOwn(patch, 'topic')) {
    if (!cardTopic([], patch.topic)) changes.topic = undefined;
    else {
      const ref = Object.hasOwn(patch, 'project') ? patch.project : current.project;
      if (!ref) {
        throw new CairnError('validation', 'A topic requires a project.', { reason: 'topic_no_project' });
      }
      const project = cardProject(ctx, ref);
      if (!project) throw missing(ref, 'project');
      const topics = readTopics(resolve(ctx, 'project', `@${project.path}`).data.topics);
      const topic = findTopic(topics, patch.topic);
      if (!topic) throw unknownTopic(topics, patch.topic);
      changes.topic = topic.key;
    }
  } else if (Object.hasOwn(patch, 'project') && cardTopic([], current.topic)
    && !sameProject(ctx, current.project, patch.project)) {
    changes.topic = undefined;
    warnings.push('topic_removed');
  }
  return { changes, warnings };
}

// Only a patch is checked here: a page of another type may already carry its own `category` key.
function rejectForeignCategory(type, patch) {
  if (type !== 'research' && patch.category !== undefined) throw invalid('Only a research record has a category.');
}

export function validate(type, fields) {
  if (typeof fields.title !== 'string' || !fields.title.trim()) throw invalid('Title is required.');
  if (type === 'project') {
    if (fields.status !== undefined && !['active', 'paused', 'archived'].includes(fields.status)) {
      throw invalid('Invalid project status.', 'Use active, paused or archived.');
    }
    if (fields.tone !== undefined && (!Number.isInteger(fields.tone) || fields.tone < 1 || fields.tone > 8)) throw invalid('Invalid project tone.');
    if (fields.kind !== undefined && fields.kind !== 'project') throw invalid('Invalid project kind.');
  }
  if (type === 'note') {
    if (!['note', 'concept', 'tool', 'query', 'overview'].includes(fields.kind)) throw invalid('Invalid note kind.');
    if (fields.pinned !== undefined && typeof fields.pinned !== 'boolean') throw invalid('Invalid pinned value.');
  }
  if (type === 'research') {
    if (!['source', 'review', 'analysis'].includes(fields.kind)) {
      throw invalid('Invalid research kind.', 'Use source, review or analysis.');
    }
    if (fields.date !== undefined) validateDate(fields.date);
    const category = fields.category;
    if (category !== undefined && (typeof category !== 'string' || !category.trim() || oneLine(category) !== category
      || category.length > 100)) throw invalid('Research category must be one line of at most 100 characters.');
  }
  if (type === 'card' && fields.priority !== undefined) validatePriority(fields.priority);
  if (type === 'card') {
    for (const field of ['now', 'next', 'needs']) {
      const value = fields[field];
      if (value !== undefined && (typeof value !== 'string' || !value.trim() || /[\r\n]/u.test(value)
        || value.length > 500)) throw invalid(`Card ${field} must be one line of at most 500 characters.`);
    }
  }
  for (const field of ['valid_from', 'valid_until']) {
    if (fields[field] !== undefined) validateDate(fields[field]);
  }
}

function refPath(ref) {
  return safeRelative(`${ref.slice(1).replace(/\.md$/iu, '')}.md`).replace(/\\/gu, '/');
}

function duplicate(ctx, id) {
  return id !== null && findById(ctx, id).length > 1;
}

function summary(ctx, item, rev, duplicated = duplicate(ctx, item.id)) {
  return {
    type: item.type, kind: item.kind ?? null, id: item.id, ref: item.ref, path: item.path,
    revision: rev, title: item.title, data: item.data, acceptance: item.acceptance,
    warnings: duplicated ? ['duplicate_id'] : [],
  };
}

function fromText(ctx, type, path, text, ref) {
  const item = extract(ctx.schema, path, text);
  if (!item || item.type !== type) throw missing(ref);
  return { ...summary(ctx, item, revision(text)), body: item.body };
}

export function resolve(ctx, type, ref) {
  const notFound = () => missing(ref, type);
  if (typeof ref !== 'string') throw notFound();
  ensureFresh(ctx);
  let path, file;
  if (type === 'note' && isNoteKey(ref)) {
    const matches = rows(ctx, 'note').filter((row) => row.id === null && row.ref === ref);
    if (matches.length === 1) path = matches[0].path;
  } else if (ref.startsWith('@')) path = refPath(ref);
  else {
    const id = normalizeId(ref);
    path = (id ? findById(ctx, id) : []).find((path) => {
      const candidate = readFile(ctx, path);
      if (!candidate || classify(ctx.schema, path, parseFile(candidate.text).data).entity !== type) return false;
      file = candidate;
      return true;
    });
    if (!path && type === 'project') {
      const name = foldTr(ref);
      const matches = list(ctx, 'project').filter((item) => [item.title, ...(Array.isArray(item.data.aliases) ? item.data.aliases : [])]
        .some((value) => typeof value === 'string' && foldTr(value) === name));
      if (matches.length > 1) throw new CairnError('validation',
        `Ambiguous project name. Matching projects: ${matches.map((item) => item.id ?? item.ref).join(', ')}. Use a project id.`);
      path = matches[0]?.path;
    }
  }
  if (!path) throw notFound();
  file ??= readFile(ctx, path);
  if (!file) throw notFound();
  return fromText(ctx, type, path, file.text, ref);
}

// Omitting type returns all entity summaries from one index snapshot.
export function list(ctx, type, filters = {}) {
  const kind = type === 'note' && !filters.all ? filters.kind ?? 'note' : undefined;
  // One pass over every row (or one SQL duplicate check when filtered) finds duplicate ids without a query per entity.
  const { rows: items, duplicates } = rowsWithDuplicates(ctx, type, { kind });
  return items.map((item) => summary(ctx, item, item.revision, item.id !== null && duplicates.has(item.id)));
}

function freshId(ctx, type) {
  let id;
  do { id = newId(prefixes[type]); } while (findById(ctx, id).length);
  return id;
}

function checkOverview(ctx, type, kind, path) {
  if (type === 'note' && kind === 'overview' && rows(ctx, 'note', { kind: 'overview' }).some((item) => item.path !== path)) {
    throw invalid('Only one overview page is allowed.');
  }
}

export function directoryLock(ctx, folder, opts, fn) {
  if (opts.dryRun === true || ctx.mode === 'dry-run') return fn();
  if (ctx.mode !== 'write') throw new CairnError('internal', 'Mutations require write mode.');
  const name = 'd-' + createHash('sha1').update(pathKey(folder)).digest('hex').slice(0, 16);
  // Contending creators must choose their names after the previous creator has committed.
  return retryWhileLocked((state) => withLock(ctx, name, () => { state.entered = true; return fn(); }));
}

export function names(ctx, folder) {
  try {
    return fs.readdirSync(folder === '.' ? ctx.root : checkedPath(ctx.root, folder))
      .filter((name) => /\.md$/iu.test(name)).map((name) => name.slice(0, -3));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return [];
  }
}

export function create(ctx, type, fields, body = '', opts = {}) {
  if (!Object.hasOwn(prefixes, type)) throw invalid('Unsupported entity type.');
  if (typeof body !== 'string') throw invalid('Body must be text.');
  return directoryLock(ctx, createFolder(ctx, type, fields), opts, () => {
    const { path, text, entity, warnings, data } = draft(ctx, type, fields, body);
    const result = write(ctx, { ...opts, path, target: data.id, op: `${type}.create`, expectAbsent: true, apply: () => text });
    return { ...result, warnings: [...result.warnings, ...warnings], entity };
  });
}

/** The folder a new entity of this type and kind lands in; `create` and `draft` callers lock it while choosing names. */
export function createFolder(ctx, type, fields) {
  const kind = fields.kind ?? (type === 'note' ? 'note' : type === 'research' ? 'source' : null);
  return dirname(destination(ctx.schema, type, kind, slugify(fields.title)));
}

/**
 * A new entity's file without writing it: `{ path, text, entity, warnings, data }`. Callers hold the directory lock
 * (`directoryLock(ctx, createFolder(...))`) so the chosen name stays free until their write.
 */
export function draft(ctx, type, fields, body = '') {
  if (!Object.hasOwn(prefixes, type)) throw invalid('Unsupported entity type.');
  if (typeof body !== 'string') throw invalid('Body must be text.');
  rejectForeignCategory(type, fields);
  const kind = fields.kind ?? (type === 'note' ? 'note' : type === 'research' ? 'source' : null);
  const slug = slugify(fields.title);
  const initial = destination(ctx.schema, type, kind, slug);
  const folder = dirname(initial);
  ensureFresh(ctx);
  const now = ctx.clock.now().toISOString();
  const defaults = type === 'project' ? { status: 'active', tone: rows(ctx, 'project').length % 8 + 1 }
    : type === 'note' ? { kind: 'note', pinned: false, tags: [] }
    : type === 'card' ? { column: ctx.config.columns[0].key, position: keyBetween(null, null), tags: [] }
    : { kind: 'source', date: localDate(ctx) };
  const data = { ...defaults, ...fields, ...(type === 'card' ? cardChoicePatch({}, fields) : {}),
    id: freshId(ctx, type), created: now, updated: now };
  if (type === 'card') Object.assign(data, cardTopicPatch(ctx, {}, fields).changes);
  validate(type, data);
  checkOverview(ctx, type, data.kind);
  const fixed = type === 'note' && /\.md$/iu.test(ctx.schema.kindFolders[data.kind] ?? '');
  const path = fixed ? initial : destination(ctx.schema, type, data.kind, uniqueName(names(ctx, folder), slug));
  if (isRawPath(ctx.schema, path)) throw invalid('Raw sources cannot be entities.');
  if (fixed && readFile(ctx, path)) throw invalid('The page already exists.');
  const text = replaceBody(setFields('', physicalPatch(ctx.schema, {}, data)), body);
  const { body: ignored, ...entity } = fromText(ctx, type, path, text);
  const warnings = enforce(ctx, type, path, text);
  return { path, text, entity, warnings, data };
}

// Notes and research obey the write rules (wiki spec §10): an `error` rule refuses the write, a `warn` rule is reported.
function enforce(ctx, type, path, text) {
  if (type !== 'note' && type !== 'research') return [];
  const { errors, warnings } = checkPage(ctx, { path, text, lenient: true });
  assertRules(errors);
  return ruleWarnings(warnings);
}

function writable(ctx, entity) {
  if (isRawPath(ctx.schema, entity.path)) throw invalid('Raw sources cannot be entities.');
  if (duplicate(ctx, entity.id)) throw new CairnError('duplicate_id', 'Entity id is duplicated.');
}

function checkRawRef(ctx, ref) {
  if (typeof ref === 'string' && ref.startsWith('@') && isRawPath(ctx.schema, refPath(ref))) {
    throw invalid('Raw sources cannot be entities.');
  }
}

function checkPatch(type, patch) {
  if (Object.hasOwn(patch, 'id') || Object.hasOwn(patch, 'created')) throw invalid('Id and creation time are fixed.');
  rejectForeignCategory(type, patch);
}

export function update(ctx, type, ref, patch, opts = {}) {
  checkPatch(type, patch);
  checkRawRef(ctx, ref);
  const entity = resolve(ctx, type, ref);
  writable(ctx, entity);
  const { body, derive, ...options } = opts;
  if (body !== undefined && typeof body !== 'string') throw invalid('Body must be text.');
  let warnings = [], preview;
  const apply = (state) => (text) => {
    state.entered = true;
    if (text === null) throw missing(ref);
    const current = fromText(ctx, type, entity.path, text, ref);
    writable(ctx, current);
    if (type === 'card') requireCardOwner(ctx, current.data);
    const file = parseFile(text);
    const data = readCanonical(ctx.schema, file.data);
    if (type !== 'note' && current.id === null && Object.hasOwn(data, 'id')) {
      throw invalid('Invalid entity id; repair it before updating.');
    }
    const fields = derive ? { ...patch, ...derive(data) } : patch;
    if (derive) checkPatch(type, fields);
    const topic = type === 'card' ? cardTopicPatch(ctx, data, fields) : null;
    const changes = { ...fields, ...(type === 'card' ? cardChoicePatch(data, fields) : {}), ...topic?.changes,
      ...(type !== 'note' && current.id === null ? { id: freshId(ctx, type) } : {}),
      updated: ctx.clock.now().toISOString() };
    const kind = current.kind ?? (type === 'research' ? 'source' : undefined);
    const merged = { ...data, title: current.title, ...(kind === undefined ? {} : { kind }), ...changes };
    validate(type, merged);
    checkOverview(ctx, type, merged.kind, entity.path);
    let updated = setFields(text, physicalPatch(ctx.schema, file.data, changes));
    if (body !== undefined) updated = replaceBody(updated, body);
    warnings = enforce(ctx, type, entity.path, updated);
    // A derived patch is only known inside apply, so keep the resulting text for dry-run summaries.
    if (derive) preview = updated;
    if (topic) warnings.push(...topic.warnings);
    return updated;
  };
  const attempt = (state) => write(ctx, {
    ...options, path: entity.path, target: entity.ref, op: `${type}.update`, apply: apply(state),
  });
  const result = derive ? retryWhileLocked(attempt) : attempt({ entered: false });
  if (derive && result.dryRun) result.entity = fromText(ctx, type, entity.path, preview, ref);
  return { ...result, warnings: [...result.warnings, ...warnings] };
}

export function remove(ctx, type, ref, opts = {}) {
  checkRawRef(ctx, ref);
  const entity = resolve(ctx, type, ref);
  writable(ctx, entity);
  return write(ctx, { ...opts, path: entity.path, target: entity.ref, op: `${type}.delete`, apply: (text) => {
    if (text === null) throw missing(ref);
    const current = fromText(ctx, type, entity.path, text, ref);
    writable(ctx, current);
    if (type === 'card') requireCardOwner(ctx, current.data);
    physicalPatch(ctx.schema, parseFile(text).data, {});
    return null;
  } });
}
