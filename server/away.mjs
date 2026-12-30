import { CairnError } from '../core/errors.mjs';
import { features } from '../core/config.mjs';
import { readEvents } from '../core/events.mjs';
import { changeSince, historyBefore } from '../core/changes.mjs';
import { dayOf } from '../core/dates.mjs';
import { listCards, effectiveColumn, timerComment, cardAttentionTag } from '../core/card.mjs';
import { endedClaim } from '../core/claim.mjs';
import { list } from '../core/entity.mjs';
import { normalizeId } from '../core/ids.mjs';
import { filesystemPathKey } from '../core/paths.mjs';
import { journalEntries } from '../core/index.mjs';
import { parseJournal, visibleLines } from '../core/links.mjs';
import { parseFile, sectionRange } from '../core/frontmatter.mjs';
import { readCanonical } from '../core/schema.mjs';
import { readFile } from '../core/store.mjs';
import { oneLine, stripHidden } from '../core/text.mjs';
import { answerOptions } from './card-marks.mjs';

const time = (value) => typeof value === 'string' ? Date.parse(value) : NaN;
const plain = (value) => stripHidden(oneLine(value)).text.trim();
const web = (event) => typeof event.actor === 'string' && event.actor.startsWith('web:');
const agentMove = (event) => !web(event) && !['system', 'owner:external'].includes(event.actor);
const group = (items) => ({ count: items.length, items: items.slice(0, 5) });
const href = (id) => id ? `/cards/${encodeURIComponent(id)}` : null;

export function awaySince(value) {
  try {
    const cursor = changeSince(value);
    if (cursor?.ts !== undefined) return cursor.ts;
  } catch (error) {
    if (!(error instanceof CairnError)) throw error;
  }
  throw new CairnError('validation', 'Invalid since. Use an ISO timestamp.');
}

// Index the primary target and every affected path once, including cards that did not yet have an id.
function eventsByTarget(ctx, events) {
  const byTarget = new Map();
  for (const event of events) {
    const refs = new Set([event.target, ...(event.targets ?? []).flatMap(({ path, target }) =>
      [filesystemPathKey(ctx, path), target])]);
    for (const ref of refs) {
      if (typeof ref !== 'string') continue;
      if (!byTarget.has(ref)) byTarget.set(ref, []);
      byTarget.get(ref).push(event);
    }
  }
  return byTarget;
}

function cardEvents(ctx, byTarget, card) {
  const refs = [card.id, card.ref, filesystemPathKey(ctx, card.path)];
  return [...new Set(refs.flatMap((ref) => byTarget.get(ref) ?? []))]
    .sort((a, b) => a.seq - b.seq);
}

function decisionCounts(entries) {
  const counts = new Map();
  for (const entry of entries) {
    if (entry.type === 'decision') counts.set(entry.text, (counts.get(entry.text) ?? 0) + 1);
  }
  return counts;
}

function decisions(ctx, events, since) {
  const byPath = new Map();
  for (const event of events) {
    if (!['journal.add', 'external.change'].includes(event.op)) continue;
    for (const key of new Set((event.targets ?? []).map(({ path }) => filesystemPathKey(ctx, path)))) {
      if (!byPath.has(key)) byPath.set(key, []);
      byPath.get(key).push(event);
    }
  }
  const entriesByPath = new Map();
  for (const entry of journalEntries(ctx, { type: 'decision' })) {
    const key = filesystemPathKey(ctx, entry.path);
    if (!byPath.has(key)) continue;
    if (!entriesByPath.has(key)) entriesByPath.set(key, []);
    entriesByPath.get(key).push(entry);
  }
  const day = dayOf(new Date(since));
  const items = [];
  for (const [key, entries] of [...entriesByPath].reverse()) {
    const events = byPath.get(key);
    const before = events.map((event) => {
      const text = historyBefore(ctx, event, entries[0].path);
      return text === null ? null : decisionCounts(parseJournal(text, ctx.schema.entryTypes));
    });
    before.push(decisionCounts(entries));
    const first = before.findIndex((counts) => counts !== null);
    // Pruned preimages cannot distinguish old decisions on the same day. Keep that prefix on or after
    // the local start day unless it is entirely web writes; with retained images count only agent additions.
    const counted = first > 0 && entries[0].date >= day && events.slice(0, first).some((event) => !web(event))
      ? new Map(before[first]) : new Map();
    for (let i = first; i < events.length;) {
      let next = i + 1;
      while (before[next] === null) next++;
      const include = events.slice(i, next).some((event) => !web(event));
      for (const text of new Set([...before[i].keys(), ...before[next].keys()])) {
        const old = before[i].get(text) ?? 0, current = before[next].get(text) ?? 0;
        const surviving = Math.min(counted.get(text) ?? 0, current);
        counted.set(text, surviving + (include ? Math.max(0, current - old) : 0));
      }
      i = next;
    }
    for (const entry of [...entries].reverse()) {
      const count = counted.get(entry.text) ?? 0;
      if (!count) continue;
      counted.set(entry.text, count - 1);
      items.push({ date: entry.date, text: plain(entry.text) });
    }
  }
  return items;
}

// An external edit found late is logged after the write that covered it; put it back before that write.
function inWriteOrder(events) {
  const late = events.filter((event) => events.some((other) =>
    other.tx === event.overwrittenBy && other.seq < event.seq));
  if (!late.length) return events;
  return events.filter((event) => !late.includes(event))
    .flatMap((event) => [...late.filter((item) => item.overwrittenBy === event.tx), event]);
}

function movedCards(ctx, cards, byTarget, agents, since, now) {
  const columns = new Map(ctx.config.columns.map((column) => [column.key, column]));
  const doing = ctx.config.columns.find((column) => column.role === 'doing');
  const done = ctx.config.columns.find((column) => column.role === 'done');
  const knownTo = (event) => event.op === 'card.move' ? event.to
    : event.op === 'card.claim' ? doing?.key : event.op === 'card.done' ? done?.key : null;
  const items = [];
  for (const card of cards) {
    if (agents?.refs.has(card.data.project)) continue;
    const history = inWriteOrder(cardEvents(ctx, byTarget, card));
    const events = history.filter((event) => time(event.ts) >= since && time(event.ts) <= now);
    if (!events.some((event) => agentMove(event) && (knownTo(event) || event.op === 'card.update'))) continue;
    const before = events.map((event) => {
      if (event.op === 'card.move' && typeof event.from === 'string') return event.from;
      const text = historyBefore(ctx, event, card.path);
      return text === null ? null : effectiveColumn(ctx.config,
        { data: readCanonical(ctx.schema, parseFile(text).data) }).key;
    });
    const current = effectiveColumn(ctx.config, card).key;
    // An update has no column fields in its event; the next preimage supplies its resulting column.
    let after = current;
    const targets = events.map(() => null);
    for (let i = events.length - 1; i >= 0; i--) {
      targets[i] = knownTo(events[i]) ?? after;
      if (before[i] !== null) after = before[i];
      // Without a preimage, any write that can set the column leaves the one before it unknown.
      else if (knownTo(events[i]) || ['card.update', 'external.change'].includes(events[i].op)) after = null;
    }
    let lastColumn = knownTo(history.findLast((event) => time(event.ts) < since && knownTo(event)) ?? {}) ?? null;
    const moves = [];
    // The first later column change by anyone else ends the agent's part of the journey.
    let leftAt = null;
    for (const [i, event] of events.entries()) {
      const from = before[i] ?? lastColumn;
      const to = targets[i];
      const changed = from !== null && to !== null && from !== to;
      if (agentMove(event)) {
        if (knownTo(event) || event.op === 'card.update' && changed) {
          moves.push({ event, from });
          leftAt = null;
        }
      } else if (changed) leftAt ??= from;
      lastColumn = knownTo(event) ?? (before[i] !== null ? to : lastColumn);
    }
    if (!moves.length || (moves.every(({ event }) => event.op === 'card.claim')
      && !(time(card.data.claimed) >= since))) continue;
    const first = moves[0], last = moves.at(-1);
    const to = leftAt ?? current;
    if (first.from === to || !columns.has(to)) continue;
    items.push({ id: card.id, title: plain(card.title), href: href(card.id), at: last.event.ts,
      from: columns.has(first.from) ? plain(columns.get(first.from).label) : null, to: plain(columns.get(to).label) });
  }
  return items.sort((a, b) => time(b.at) - time(a.at));
}

// Web callers supply the resolved agent project from the shared view. Standalone readers can use the configured id.
function configuredAgents(ctx) {
  const id = normalizeId(ctx.config.agents?.project);
  const project = id && list(ctx, 'project').find((item) => item.id === id);
  return project ? { refs: new Set([id, `@${project.path.slice(0, -3)}`, `@${project.path}`]) } : null;
}

export function awaySummary(ctx, { since, attention, agents }) {
  const now = ctx.clock.now().getTime();
  const start = Math.max(awaySince(since), now - 30 * 86400000);
  const trail = features(ctx.config).changeTrail;
  const summary = { since: new Date(start).toISOString(), trail,
    jobs: { finished: group([]), failed: group([]) }, moved: group([]), decisions: group([]) };
  if (!trail || start > now) return summary;
  const allEvents = readEvents(ctx);
  const events = allEvents.filter((event) => time(event.ts) >= start && time(event.ts) <= now);
  const byTarget = eventsByTarget(ctx, events);
  const cards = listCards(ctx, { includeDone: true });
  const byRef = new Map(cards.map((card) => [card.id ?? card.ref, card]));
  for (const kind of ['finished', 'failed']) {
    const items = attention.items.filter((item) => {
      if (item.kind !== kind || !(time(item.at) >= start && time(item.at) <= now)) return false;
      const card = byRef.get(item.key.slice(kind.length + 1));
      if (!card) return false;
      const events = cardEvents(ctx, byTarget, card);
      if (kind === 'finished') {
        const last = events.findLast((event) => event.op === 'card.done' || event.op === 'card.move'
          && ctx.config.columns.some((column) => column.key === event.to && column.role === 'done'));
        if (last) return !web(last);
      }
      return events.some((event) => !web(event));
    }).map((item) => ({ ...item, card: { ...item.card,
      project: item.card.project === null ? null : plain(item.card.project) } }));
    summary.jobs[kind] = group(items);
  }
  summary.moved = group(movedCards(ctx, cards, eventsByTarget(ctx, allEvents),
    agents === undefined ? configuredAgents(ctx) : agents, start, now));
  summary.decisions = group(decisions(ctx, events, start));
  return summary;
}

function comments(ctx, card) {
  const file = readFile(ctx, card.path);
  const range = file && sectionRange(file.text, 'Comments');
  if (!range) return [];
  const items = [];
  for (const { content } of visibleLines(file.text.slice(...range))) {
    const match = /^- (\S+) (.+?): (.*)$/u.exec(content.trim());
    if (!match || !Number.isFinite(time(match[1]))) continue;
    const timer = match[2] === 'owner' && timerComment(match[3]);
    items.push({ at: match[1], actor: match[2], text: plain(match[3]), timer });
  }
  return items;
}

function answerFor(ctx, card, eventsFor) {
  const items = comments(ctx, card);
  const index = items.findLastIndex((item) => item.actor === 'owner' && !item.timer);
  if (index === -1) return null;
  const last = items[index];
  const events = eventsFor(card);
  // A CLI agent can also call itself owner. When a matching comment event exists, use its full actor.
  const later = items.slice(index + 1).filter((item) => item.actor === 'owner' && time(item.at) === time(last.at));
  const written = events.filter((event) => event.op === 'card.comment'
    && typeof event.actor === 'string' && event.actor.endsWith(':owner') && time(event.ts) === time(last.at))
    .at(-1 - later.length);
  if (written && written.actor !== 'web:owner') return null;
  // An external edit found late is logged after the write that covered it; it does not follow the answer.
  const earlier = new Set(written ? events.filter((event) => event.seq <= written.seq).map((event) => event.tx) : []);
  if (events.some((event) => !web(event) && event.actor !== 'system' && !earlier.has(event.overwrittenBy)
    && ['card.update', 'card.comment', 'external.change'].includes(event.op)
    && (written ? event.seq > written.seq : time(event.ts) > time(last.at)))) return null;
  return { at: last.at, text: last.text };
}

// The board dialog imports the same card panel as the standalone page. Only read the event
// log for cards with a prior owner comment, and share the event index across cards.
export function cardQuestion(ctx, card, column = effectiveColumn(ctx.config, card),
  eventsFor = (item) => cardEvents(ctx, eventsByTarget(ctx, readEvents(ctx)), item)) {
  if (column.role === 'done' || column.hidden === true) return null;
  const raw = typeof card.data.needs === 'string' ? card.data.needs : '';
  if (!raw.trim() && cardAttentionTag(card) !== 'waiting') return null;
  const answer = answerFor(ctx, card, eventsFor);
  const options = answerOptions(card.data);
  return { id: card.id, needs: plain(raw), ...options, choices: answer ? [] : options.choices, answer };
}

const priorityOrder = new Map(['urgent', 'important', 'normal', 'low'].map((value, index) => [value, index]));

// Page readers can key by file so cards with duplicate ids retain their individual questions until repaired.
export function ownerQuestions(ctx, { cards = listCards(ctx, { includeDone: true }),
  keyFor = (card) => card.id ?? card.ref } = {}) {
  let byTarget;
  const eventsFor = (card) => cardEvents(ctx, byTarget ??= eventsByTarget(ctx, readEvents(ctx)), card);
  const questions = new Map();
  for (const card of cards) {
    const column = effectiveColumn(ctx.config, card);
    const question = cardQuestion(ctx, card, column, eventsFor);
    if (question) questions.set(keyFor(card), question);
  }
  return questions;
}

export function waitingCards(ctx) {
  const cards = listCards(ctx, { includeDone: true });
  const questions = ownerQuestions(ctx, { cards, keyFor: (card) => card.path });
  const now = ctx.clock.now().getTime();
  const projects = new Map();
  for (const project of list(ctx, 'project')) {
    for (const ref of [project.id, `@${project.path.slice(0, -3)}`, `@${project.path}`]) {
      if (ref) projects.set(ref, plain(project.title));
    }
  }
  const waiting = [], answered = [];
  for (const card of cards) {
    const question = questions.get(card.path);
    if (!question) continue;
    const column = effectiveColumn(ctx.config, card);
    const assignee = plain(card.data.assignee) || null;
    const item = { ...question, path: card.path, projectRef: card.data.project,
      title: plain(card.title), project: projects.get(card.data.project) ?? null,
      column: plain(column.label), priority: priorityOrder.has(card.data.priority) ? card.data.priority : 'normal',
      updated: typeof card.data.updated === 'string' ? card.data.updated : null,
      now: plain(card.data.now), next: plain(card.data.next), assignee,
      claimEnded: assignee !== null && endedClaim(card.data, now) !== null, acceptance: card.acceptance };
    (question.answer ? answered : waiting).push(item);
  }
  waiting.sort((a, b) => priorityOrder.get(a.priority) - priorityOrder.get(b.priority)
    || (time(b.updated) || 0) - (time(a.updated) || 0));
  answered.sort((a, b) => time(b.answer.at) - time(a.answer.at));
  return { waiting, answered };
}
