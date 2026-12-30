import { CairnError } from './errors.mjs';
import * as entity from './entity.mjs';
import { cardTopic, NO_TOPIC, readTopics } from './topic-names.mjs';
import { retryWhileLocked } from './lock.mjs';
import { parseFile, setFields, appendToSection, setAcceptance, acceptanceCounts, acceptanceItems }
  from './frontmatter.mjs';
import { physicalPatch } from './schema.mjs';
import { extract } from './extract.mjs';
import { ensureFresh, findById } from './index.mjs';
import { newId } from './ids.mjs';
import { keyBetween } from './position.mjs';
import { oneLine, stripHidden } from './text.mjs';
import { linkTarget } from './links.mjs';
import { revision, write } from './store.mjs';

const invalid = (message) => new CairnError('validation', message);
const position = (card) => card.data.position ?? 'a0';
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;

/** The first visible column with the role; a hidden one only when no other has it. */
export function columnFor(config, role) {
  const matching = config.columns.filter((column) => column.role === role);
  const column = matching.find((item) => item.hidden !== true) ?? matching[0];
  if (!column) throw new CairnError('no_role_column', 'No column has the requested role.');
  return column;
}

export function cardAttentionTag(card) {
  const tags = (Array.isArray(card.data.tags) ? card.data.tags : [card.data.tags])
    .filter((tag) => typeof tag === 'string').map((tag) => tag.toLowerCase());
  return tags.includes('failed') ? 'failed' : tags.includes('waiting') ? 'waiting' : null;
}

export function effectiveColumn(config, card) {
  const column = config.columns.find((column) => column.key === card.data.column);
  return { ...(column ?? config.columns[0]), warnings: column ? [] : ['unknown_column'] };
}

/** The hidden column finished cards are archived to: the first hidden done column, else the first hidden one. */
export function archiveColumn(config) {
  const hidden = config.columns.filter((column) => column.hidden === true);
  return hidden.find((column) => column.role === 'done') ?? hidden[0] ?? null;
}

/** Names the keys to use, so a role (`todo`) or a label (`In progress`) can be corrected in one step. */
export function unknownColumn(config) {
  return new CairnError('validation', 'Unknown card column.',
    { hint: `Columns: ${config.columns.map(({ key, role }) => `${key} (${role})`).join(', ')}.` });
}

function knownColumn(ctx, key) {
  const column = ctx.config.columns.find((column) => column.key === key);
  if (!column) throw unknownColumn(ctx.config);
  return column;
}

/**
 * @param {*} ctx
 * @param {{ project?: string, topic?: string, column?: string, columnRole?: string, assignee?: string,
 *   unassigned?: boolean, priority?: string, tag?: string, includeDone?: boolean }} [filters]
 * @param {Array<*>} [items]
 */
export function listCards(ctx, { project, topic, column, columnRole, assignee, unassigned,
  priority, tag, includeDone = false } = {}, items) {
  const projectEntity = project === undefined ? null : entity.resolve(ctx, 'project', project);
  if (topic !== undefined && !projectEntity) throw invalid('A topic filter requires a project.');
  const topics = topic === undefined ? null : readTopics(projectEntity.data.topics);
  const projectRefs = projectEntity && entity.projectRefs(projectEntity);
  return (items ?? entity.list(ctx, 'card')).map((card) => ({ ...card,
    warnings: [...card.warnings, ...effectiveColumn(ctx.config, card).warnings],
  })).filter((card) => {
    const effective = effectiveColumn(ctx.config, card);
    return (project === undefined || projectRefs.has(card.data.project))
      && (!topics || (!effective.hidden && (cardTopic(topics, card.data.topic)?.key ?? NO_TOPIC) === topic))
      && (column === undefined || effective.key === column)
      && (columnRole === undefined || effective.role === columnRole)
      && (includeDone || effective.role !== 'done')
      && (assignee === undefined || card.data.assignee === assignee)
      && (!unassigned || !card.data.assignee)
      && (priority === undefined || card.data.priority === priority)
      && (tag === undefined || (Array.isArray(card.data.tags) && card.data.tags.includes(tag)));
  }).sort((a, b) => compare(position(a), position(b)) || compare(a.path, b.path));
}

function actorName(ctx) {
  const colon = typeof ctx.actor === 'string' ? ctx.actor.indexOf(':') : -1;
  if (colon < 1 || colon === ctx.actor.length - 1) throw new CairnError('actor_required', 'A write actor is required.');
  return ctx.actor.slice(colon + 1);
}

// Another actor's live claim protects the card; releasing it first must not bypass `claim --steal`.
const requireOwner = (ctx, current) => entity.requireCardOwner(ctx, current.data);

function between(previous, next) {
  try {
    return keyBetween(previous ? position(previous) : null, next ? position(next) : null);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    throw invalid('Card positions do not define an ordered interval.');
  }
}

// Position between the given neighbours of `cards` (one column, in order); with neither, at the end.
/**
 * @param {*} ctx
 * @param {Array<*>} cards
 * @param {{ before?: string, after?: string }} [place]
 * @param {string | null} [selfPath]
 */
function placeIn(ctx, cards, { before, after } = {}, selfPath = null) {
  const bound = (ref) => {
    if (ref === undefined) return null;
    const card = entity.resolve(ctx, 'card', ref);
    if (card.path === selfPath) throw invalid('A card cannot be positioned relative to itself.');
    const index = cards.findIndex((item) => item.path === card.path);
    if (index === -1) throw invalid('Position reference is not in the target column.');
    return index;
  };
  const beforeIndex = bound(before), afterIndex = bound(after);
  if (beforeIndex !== null && afterIndex !== null && afterIndex >= beforeIndex) {
    throw invalid('Position references are reversed.');
  }
  // With both references, take the gap right after `after`: it lies inside the interval and holds no other card.
  const previous = afterIndex !== null ? cards[afterIndex]
    : beforeIndex !== null ? cards[beforeIndex - 1] : cards.at(-1);
  const next = afterIndex !== null ? cards[afterIndex + 1] ?? null : beforeIndex !== null ? cards[beforeIndex] : null;
  return between(previous, next);
}

export function addCard(ctx, fields, body = '', opts = {}, place = {}) {
  actorName(ctx);
  const column = knownColumn(ctx, fields.column ?? ctx.config.columns[0].key);
  const cards = listCards(ctx, { column: column.key, includeDone: true });
  const position = placeIn(ctx, cards, place);
  return entity.create(ctx, 'card', { ...fields, column: column.key, position }, body, opts);
}

function writable(ctx, card) {
  ensureFresh(ctx);
  if (card.id !== null && findById(ctx, card.id).length > 1) {
    throw new CairnError('duplicate_id', 'Entity id is duplicated.');
  }
}

function summary(ctx, path, text, ref) {
  const item = extract(ctx.schema, path, text);
  if (!item || item.type !== 'card') {
    throw new CairnError('not_found', 'Card was not found.', typeof ref === 'string' && ref ? { ref } : {});
  }
  const { body, error, ...card } = item;
  return { ...card, revision: revision(text), warnings: effectiveColumn(ctx.config, card).warnings };
}

function mutate(ctx, ref, op, change, opts, retryClaim = false, owned = false) {
  actorName(ctx);
  const initial = entity.resolve(ctx, 'card', ref);
  writable(ctx, initial);
  // Wait only for acquisition: the loser must inspect the winner's committed owner under the file lock.
  const attempt = (state) => {
    let card, warnings = [];
    const extra = {};
    const result = write(ctx, { ...opts, path: initial.path, target: initial.ref, op, extra, apply: (text) => {
      state.entered = true;
      if (text === null) {
        throw new CairnError('not_found', 'Card was not found.', typeof ref === 'string' && ref ? { ref } : {});
      }
      const current = summary(ctx, initial.path, text, ref);
      writable(ctx, current);
      if (owned) requireOwner(ctx, current);
      const decision = change(text, current);
      const patch = { ...decision.patch, updated: ctx.clock.now().toISOString() };
      if (current.id === null) {
        do { patch.id = newId('c'); } while (findById(ctx, patch.id).length);
      }
      entity.validate('card', { ...current.data, title: current.title, ...patch });
      const after = setFields(decision.text ?? text, physicalPatch(ctx.schema, parseFile(text).data, patch));
      card = summary(ctx, initial.path, after);
      warnings = [...card.warnings, ...(decision.warnings ?? [])];
      Object.assign(extra, decision.extra);
      return after;
    } });
    return { ...result, entity: card, warnings };
  };
  return retryClaim ? retryWhileLocked(attempt) : attempt({ entered: false });
}

export function moveCard(ctx, ref, { column, before, after }, opts = {}) {
  return mutate(ctx, ref, 'card.move', (text, current) => {
    knownColumn(ctx, column);
    const cards = listCards(ctx, { column, includeDone: true }).filter((card) => card.path !== current.path);
    return { patch: { column, position: placeIn(ctx, cards, { before, after }, current.path) },
      extra: { from: effectiveColumn(ctx.config, current).key, to: column } };
  }, opts, false, true);
}

export function claimCard(ctx, ref, { renew = false, steal = false } = {}, opts = {}) {
  const name = actorName(ctx);
  return mutate(ctx, ref, 'card.claim', (text, current) => {
    const column = columnFor(ctx.config, 'doing');
    const now = ctx.clock.now();
    const { assignee, lease } = current.data;
    const live = entity.liveClaim(ctx, current.data);
    if (renew ? assignee !== name : live && live.assignee !== name && !steal) {
      throw new CairnError('claimed', 'Card is already claimed.', { current: { assignee: assignee ?? null, lease: lease ?? null } });
    }
    // `claimed` marks when the agent took the job: a renewal or a repeat claim by the live holder keeps it, so the
    // agent board's time spent covers the whole job.
    const keep = (renew || live?.assignee === name) && typeof current.data.claimed === 'string';
    const claimed = keep ? current.data.claimed : now.toISOString();
    now.setTime(now.getTime() + (ctx.config.leaseMinutes ?? 120) * 60 * 1000);
    return { patch: { assignee: name, claimed, lease: now.toISOString(), column: column.key } };
  }, opts, true);
}

export function releaseCard(ctx, ref, opts = {}) {
  return mutate(ctx, ref, 'card.release', () => ({ patch: { assignee: undefined, claimed: undefined, lease: undefined } }), opts, false, true);
}

export const timerComment = (text) => /^Pomodoro: \d+ (?:min focus|dk odak)$/u.test(text);

/** @param {*} ctx @param {string} ref @param {string} text
 * @param {import('./store.mjs').MutationOptions & { answer?: boolean }} [opts] */
export function commentCard(ctx, ref, text, { answer = false, ...opts } = {}) {
  const name = actorName(ctx);
  if (typeof text !== 'string' || !text.trim()) throw invalid('Comment must be text.');
  const line = oneLine(text);
  return mutate(ctx, ref, 'card.comment', (current, card) => ({
    text: appendToSection(current, 'Comments', [`- ${ctx.clock.now().toISOString()} ${name}: ${line}`]),
    ...(Object.hasOwn(card.data, 'choices') && ctx.actor === 'web:owner' && (answer || !timerComment(line))
      ? { patch: { choices: undefined, multiChoice: undefined } } : {}),
  }), opts);
}

const EVIDENCE_MAX = 1000;
const EVIDENCE_TYPES = ['card', 'note', 'research', 'journal', 'project'];
const WIKI_EVIDENCE = /^\[\[[^[\]\r\n]*\]\]$/u;
export const EVIDENCE_HINT = 'Evidence must be an http(s) URL, a [[wiki link]], or a card, note, research, journal '
  + 'or project reference.';

export function hasEvidence(value) {
  return Boolean(value && (!WIKI_EVIDENCE.test(value) || linkTarget(stripHidden(value).text).targetName));
}

function isEvidenceUrl(value) {
  return /^https?:\/\/\S+$/iu.test(value) && URL.canParse(value);
}

/**
 * The stored form of an evidence reference (#142): a URL or a wiki link as given, or an entity reference that
 * resolves, stored by its id (or its `@path` when it has none). Throws `validation` for anything else.
 */
export function evidenceRef(ctx, value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || /[\r\n]/u.test(text) || text.length > EVIDENCE_MAX) throw invalid(EVIDENCE_HINT);
  if (isEvidenceUrl(text)) return text;
  if (WIKI_EVIDENCE.test(text)) {
    if (hasEvidence(text)) return text;
    throw invalid(EVIDENCE_HINT);
  }
  for (const type of EVIDENCE_TYPES) {
    try {
      const found = entity.resolve(ctx, type, text);
      return found.id ?? found.ref;
    } catch (error) {
      if (error?.code !== 'not_found' && error?.code !== 'validation') throw error;
    }
  }
  throw invalid(EVIDENCE_HINT);
}

export function checkCard(ctx, ref, n, { uncheck = false, evidence = undefined } = {}, opts = {}) {
  if (evidence !== undefined && uncheck) throw invalid('Evidence goes with a checked item; leave out --uncheck.');
  const stored = evidence === undefined ? undefined : evidenceRef(ctx, evidence);
  let items;
  const changed = mutate(ctx, ref, 'card.check', (text) => {
    const checked = setAcceptance(text, n, !uncheck, stored);
    items = acceptanceItems(parseFile(checked).body);
    return { text: checked };
  }, opts, false, true);
  return { ...changed, entity: { ...changed.entity, acceptanceItems: items } };
}

/** Where a stored URL or entity selector points. Wiki links are handled by the renderer's wiki resolver. */
export function evidenceTarget(ctx, value) {
  if (typeof value !== 'string') return null;
  if (isEvidenceUrl(value)) return { type: 'url', href: value };
  if (!value.startsWith('@') && !/^[\p{L}\p{N}._-]+$/u.test(value)) return null;
  for (const type of EVIDENCE_TYPES) {
    try {
      const found = entity.resolve(ctx, type, value);
      if ((found.id ?? found.ref) === value) return found;
    } catch (error) {
      if (error?.code === 'unsafe_path') return null;
      if (error?.code !== 'not_found' && error?.code !== 'validation') throw error;
    }
  }
  return null;
}

/** Whether the card's project asks for evidence on every checked Acceptance item before `card done`. */
export function evidenceRequired(ctx, card) {
  const project = card.data?.project;
  if (typeof project !== 'string' || !project) return false;
  try {
    return entity.resolve(ctx, 'project', project).data?.evidence === 'required';
  } catch {
    return false;
  }
}

export function doneCard(ctx, ref, opts = {}) {
  return mutate(ctx, ref, 'card.done', (text, current) => {
    const column = columnFor(ctx.config, 'done');
    if (evidenceRequired(ctx, current)) {
      const missing = acceptanceItems(parseFile(text).body).flatMap((item, index) =>
        item.checked && !hasEvidence(item.evidence) ? [index + 1] : []);
      if (missing.length) {
        throw new CairnError('validation', `The project requires evidence on checked Acceptance items; item${
          missing.length === 1 ? '' : 's'} ${missing.join(', ')} ha${missing.length === 1 ? 's' : 've'} none. `
          + 'Add it with card check <card> <n> --evidence <url|ref>.', { reason: 'evidence_required', items: missing });
      }
    }
    const { done, total } = acceptanceCounts(parseFile(text).body);
    return { patch: { column: column.key, done: ctx.clock.now().toISOString(), lease: undefined },
      warnings: done < total ? [`acceptance_open:${total - done}/${total}`] : [] };
  }, opts, false, true);
}
