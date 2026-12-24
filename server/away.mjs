import { CairnError } from '../core/errors.mjs';
import { features } from '../core/config.mjs';
import { readEvents } from '../core/events.mjs';
import { changeSince, historyBefore } from '../core/changes.mjs';
import { dayOf } from '../core/dates.mjs';
import { listCards, effectiveColumn } from '../core/card.mjs';
import { list } from '../core/entity.mjs';
import { normalizeId } from '../core/ids.mjs';
import { filesystemPathKey } from '../core/paths.mjs';
import { journalEntries } from '../core/index.mjs';
import { parseJournal, visibleLines } from '../core/links.mjs';
import { parseFile, sectionRange } from '../core/frontmatter.mjs';
import { readCanonical } from '../core/schema.mjs';
import { readFile } from '../core/store.mjs';
import { oneLine, stripHidden } from '../core/text.mjs';
import { mark } from './cards.mjs';

const time = (value) => typeof value === 'string' ? Date.parse(value) : NaN;
const plain = (value) => stripHidden(oneLine(value)).text.trim();
const web = (event) => typeof event.actor === 'string' && event.actor.startsWith('web:');
const agentMove = (event) => !web(event) && !['system', 'owner:external'].includes(event.actor);
const group = (items) => ({ count: items.length, items: items.slice(0, 5) });
const jobGroup = (items, more = false) => ({ ...group(items), more });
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

function decisions(ctx, events, since) {
  const first = new Map();
  for (const event of events) {
    if (!['journal.add', 'external.change'].includes(event.op)) continue;
    for (const { path } of event.targets ?? []) {
      const key = filesystemPathKey(ctx, path);
      if (!first.has(key)) first.set(key, event);
    }
  }
  const previous = new Map();
  const day = dayOf(new Date(since));
  const items = [];
  for (const entry of journalEntries(ctx, { type: 'decision' })) {
    const key = filesystemPathKey(ctx, entry.path);
    const event = first.get(key);
    if (!event) continue;
    if (!previous.has(key)) {
      const before = historyBefore(ctx, event, entry.path);
      const counts = before === null ? null : new Map();
      if (counts) for (const item of parseJournal(before, ctx.schema.entryTypes)) {
        if (item.type === 'decision') counts.set(item.text, (counts.get(item.text) ?? 0) + 1);
      }
      previous.set(key, counts);
    }
    const counts = previous.get(key);
    if (counts === null && entry.date <= day) continue;
    const old = counts?.get(entry.text) ?? 0;
    if (old) counts.set(entry.text, old - 1);
    else items.push({ date: entry.date, text: plain(entry.text) });
  }
  return items.reverse();
}

function movedCards(ctx, cards, byTarget, agents, since) {
  const columns = new Map(ctx.config.columns.map((column) => [column.key, column]));
  const doing = ctx.config.columns.find((column) => column.role === 'doing');
  const done = ctx.config.columns.find((column) => column.role === 'done');
  const items = [];
  for (const card of cards) {
    if (agents?.refs.has(card.data.project)) continue;
    const moves = cardEvents(ctx, byTarget, card).filter((event) => agentMove(event)
      && (event.op === 'card.move' && typeof event.from === 'string' && typeof event.to === 'string'
        || event.op === 'card.claim' && doing || event.op === 'card.done' && done));
    if (!moves.length || (moves.every((event) => event.op === 'card.claim')
      && !(time(card.data.claimed) >= since))) continue;
    const first = moves[0];
    let from = first.from ?? null;
    if (from === null) {
      const before = historyBefore(ctx, first, card.path);
      if (before) from = effectiveColumn(ctx.config, { data: readCanonical(ctx.schema, parseFile(before).data) }).key;
    }
    const to = effectiveColumn(ctx.config, card);
    if (from === to.key) continue;
    items.push({ id: card.id, title: plain(card.title), href: href(card.id), at: moves.at(-1).ts,
      from: columns.has(from) ? plain(columns.get(from).label) : null, to: plain(to.label) });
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
    jobs: { finished: jobGroup([]), failed: jobGroup([]) }, moved: group([]), decisions: group([]) };
  if (!trail || start > now) return summary;
  const events = readEvents(ctx).filter((event) => time(event.ts) >= start && time(event.ts) <= now);
  const byTarget = eventsByTarget(ctx, events);
  const cards = listCards(ctx, { includeDone: true });
  const byRef = new Map(cards.map((card) => [card.id ?? card.ref, card]));
  const more = attention.total > attention.items.length && time(attention.items.at(-1)?.at) >= start;
  for (const kind of ['finished', 'failed']) {
    const items = attention.items.filter((item) => {
      if (item.kind !== kind || !(time(item.at) >= start && time(item.at) <= now)) return false;
      const card = byRef.get(item.key.slice(kind.length + 1));
      return card && cardEvents(ctx, byTarget, card).some((event) => !web(event));
    }).map((item) => ({ ...item, card: { ...item.card,
      project: item.card.project === null ? null : plain(item.card.project) } }));
    summary.jobs[kind] = jobGroup(items, more);
  }
  summary.moved = group(movedCards(ctx, cards, byTarget, agents === undefined ? configuredAgents(ctx) : agents, start));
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
    if (match[2] === 'owner' && /^Pomodoro: \d+ (?:min focus|dk odak)$/u.test(match[3])) continue;
    items.push({ at: match[1], actor: match[2], text: plain(match[3]) });
  }
  return items;
}

function answerFor(ctx, card, trail, eventsFor) {
  const items = comments(ctx, card);
  const last = trail ? items.findLast((item) => item.actor === 'owner') : items.at(-1);
  if (last?.actor !== 'owner') return null;
  if (trail) {
    const events = eventsFor(card);
    // A CLI agent can also call itself owner. When a matching comment event exists, use its full actor.
    const written = events.findLast((event) => event.op === 'card.comment'
      && typeof event.actor === 'string' && event.actor.endsWith(':owner') && time(event.ts) === time(last.at));
    if (written && written.actor !== 'web:owner') return null;
    if (events.some((event) => !web(event) && event.actor !== 'system'
      && ['card.update', 'card.comment', 'external.change'].includes(event.op)
      && time(event.ts) > time(last.at))) return null;
  }
  return { at: last.at, text: last.text };
}

const priorityOrder = new Map(['urgent', 'important', 'normal', 'low'].map((value, index) => [value, index]));

export function waitingCards(ctx, { attention }) {
  const tagged = new Set(attention.items.filter((item) => item.kind === 'waiting').map((item) => item.key));
  const projects = new Map();
  for (const project of list(ctx, 'project')) {
    for (const ref of [project.id, `@${project.path.slice(0, -3)}`, `@${project.path}`]) {
      if (ref) projects.set(ref, plain(project.title));
    }
  }
  const trail = features(ctx.config).changeTrail;
  let byTarget;
  const eventsFor = (card) => cardEvents(ctx, byTarget ??= eventsByTarget(ctx, readEvents(ctx)), card);
  const waiting = [], answered = [];
  for (const card of listCards(ctx, { includeDone: true })) {
    const column = effectiveColumn(ctx.config, card);
    if (column.role === 'done' || column.hidden === true) continue;
    const raw = typeof card.data.needs === 'string' ? card.data.needs : '';
    if (!raw.trim() && !tagged.has(`waiting:${card.id ?? card.ref}`)) continue;
    const answer = answerFor(ctx, card, trail, eventsFor);
    const item = { id: card.id, title: plain(card.title), project: projects.get(card.data.project) ?? null,
      column: plain(column.label), needs: plain(raw),
      priority: priorityOrder.has(card.data.priority) ? card.data.priority : 'normal',
      updated: typeof card.data.updated === 'string' ? card.data.updated : null, mark: mark(raw), answer };
    (answer ? answered : waiting).push(item);
  }
  waiting.sort((a, b) => priorityOrder.get(a.priority) - priorityOrder.get(b.priority)
    || (time(b.updated) || 0) - (time(a.updated) || 0));
  answered.sort((a, b) => time(b.answer.at) - time(a.answer.at));
  return { waiting, answered };
}
