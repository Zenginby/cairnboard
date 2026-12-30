import { basename } from 'node:path';
import * as entity from '../core/entity.mjs';
import * as journal from '../core/journal.mjs';
import * as index from '../core/index.mjs';
import { listCards, effectiveColumn, archiveColumn, cardAttentionTag } from '../core/card.mjs';
import { normalizeId } from '../core/ids.mjs';
import { endedClaim } from '../core/claim.mjs';
import { boardHealth } from '../core/board-health.mjs';
import { toJson, compact, clean } from './output.mjs';
import { readFile } from '../core/store.mjs';
import { parseFile, sectionRange } from '../core/frontmatter.mjs';
import { oneLine, stripHidden } from '../core/text.mjs';

export function changesView({ changes }) {
  const field = (value) => oneLine(stripHidden(typeof value === 'string' || typeof value === 'number'
    ? String(value) : '').text).slice(0, 200);
  return changes.map((event) => {
    const heading = `${field(event.seq)} ${field(event.ts)} ${field(event.actor ?? 'unknown')} `
      + `${field(event.change ?? event.op)} ${event.paths.map(field).join(', ')}`;
    return heading + (event.diff ? `\n${event.diff}` : event.reason ? `\n(${field(event.reason)})` : '');
  }).join('\n');
}

export function outputOptions(ctx, opts, warnings) {
  return { raw: opts.raw, maxBytes: opts['max-bytes'], columns: ctx.config.columns, warnings,
    markOutside: opts.markOutside !== false };
}

export function result(ctx, items, opts, many = true) {
  const warnings = items.flatMap((item) => [...(item.warnings ?? []),
    ...(item.type === 'card' ? effectiveColumn(ctx.config, item).warnings : [])]);
  const options = outputOptions(ctx, opts, warnings);
  const converted = items.map((item) => opts.compact ? compact(item, { ...options,
    ...(item.type === 'card' ? { column: effectiveColumn(ctx.config, item).key } : {}) }) : toJson(item, options));
  return { data: many || opts.compact ? { items: converted } : converted[0], warnings };
}

// Resolved links of one page plus the pages that link to it; paths and line numbers, bounded in count.
const MAX_LINKS = 500;
const MAX_EXPR = 300;
export function noteLinks(ctx, path, opts) {
  const out = index.outlinks(ctx, path).slice(0, MAX_LINKS).map((link) => ({ expr: clean(link.expr.slice(0, MAX_EXPR), opts),
    target_path: link.target_path ?? null, status: link.status, line: link.line }));
  const back = index.backlinks(ctx, path).slice(0, MAX_LINKS).map(({ src_path, line }) => ({ src_path: clean(src_path, opts), line }));
  return { links: out, backlinks: back };
}

export function showView(ctx, type, ref, opts = {}) {
  const resolved = entity.resolve(ctx, type, ref);
  const shown = result(ctx, [resolved], opts, false);
  if (type === 'note' && !opts.compact) {
    const { links, backlinks } = noteLinks(ctx, resolved.path, opts);
    shown.data.meta = { ...shown.data.meta, backlinks };
    // Link text is page text, so it lives under content like the rest of the page.
    Object.defineProperty(shown.data.content, 'links', { value: links, enumerable: true, configurable: true, writable: true });
  }
  return { ...shown, entity: resolved };
}

const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const titles = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
const newest = (a, b) => (Date.parse(b.data.updated) || 0) - (Date.parse(a.data.updated) || 0)
  || compare(a.path, b.path);
const titleOrder = (a, b) => titles.compare(a.title, b.title) || compare(a.path, b.path);
const priorities = new Map([['urgent', 0], ['important', 1], ['low', 2]]);

// The project configured as `agents.project`: its id and every ref a card may use for it, or null when the setting is
// missing or names no project.
export function agentProject(ctx) {
  const configured = normalizeId(ctx.config.agents?.project);
  if (!configured) return null;
  let project;
  try { project = entity.resolve(ctx, 'project', configured); } catch { return null; }
  return { id: project.id, refs: entity.projectRefs(project) };
}

const line = (value) => oneLine(stripHidden(typeof value === 'string' ? value : '').text).slice(0, 200);

// Each project's newest linked journal job (K5): the latest day, and on that day the last linked job in file order.
function lastJobs(ctx, projects) {
  const ids = new Map(projects.filter((project) => project.id !== null).map((project) => [project.id, project.path]));
  const found = {};
  if (!ids.size) return found;
  const days = entity.list(ctx, 'journal').map((item) => ({ item, date: String(item.data.date
    ?? basename(item.path, '.md')) })).filter(({ date }) => /^\d{4}-\d{2}-\d{2}$/u.test(date))
    .sort((a, b) => b.date.localeCompare(a.date) || a.item.path.localeCompare(b.item.path));
  for (const { item, date } of days) {
    if (Object.keys(found).length === ids.size) break;
    const file = readFile(ctx, item.path);
    if (!file) continue;
    const parsed = parseFile(file.text);
    if (parsed.error) continue;
    for (const section of journal.sections(parsed.body).reverse()) {
      const path = ids.get(section.project);
      if (path === undefined || found[path]) continue;
      found[path] = { title: line(section.title), label: section.label === null ? null : line(section.label), date,
        ref: `@${item.path.slice(0, -3)}` };
    }
  }
  return found;
}

// Per project (keyed by path), the cards on the visible columns counted by role, the first open cards (the doing
// ones first, then in board order), a status line and the newest linked journal job. Hidden (archive) columns are
// not counted. The status line (K2): the first doing card's `now`; else the first open card's `now`, else its title.
// With `asks`, the paths of the cards that wait for the owner, also how many of them wait and the one job to name:
// the newest doing card that does not wait, else the first such todo card, else the newest journal job.
const UPCOMING = 4;
export function projectCardSummary(ctx, projects, cards, { asks } = {}) {
  const columns = ctx.config.columns.filter((column) => column.hidden !== true);
  const order = new Map(columns.map((column, index) => [column.key, index]));
  const summary = {};
  const byRef = new Map();
  for (const project of projects) {
    const entry = { total: 0, done: 0, doing: 0, todo: 0, upcoming: [], status: null, lastJob: null,
      ...(asks ? { waiting: 0, job: null } : {}) };
    summary[project.path] = entry;
    for (const ref of entity.projectRefs(project)) byRef.set(ref, entry);
  }
  const open = [];
  for (const card of cards) {
    const entry = byRef.get(card.data.project);
    const column = columns[order.get(effectiveColumn(ctx.config, card).key)];
    if (!entry || !column) continue;
    entry.total += 1;
    entry[column.role] += 1;
    if (column.role !== 'done') open.push({ entry, card, column });
  }
  const rank = (item) => (item.column.role === 'doing' ? 0 : 1) * columns.length + order.get(item.column.key);
  const sorted = open.sort((a, b) => rank(a) - rank(b));
  const status = (card, source) => ({ text: source === 'now' ? line(card.data.now) : line(card.title), source,
    card: card.id });
  const jobUpdates = new Map();
  // Doing cards sort first, so a project's first open card is its first doing card when it has one.
  for (const { entry, card, column } of sorted) {
    if (entry.status === null) entry.status = status(card, line(card.data.now) ? 'now' : 'title');
    if (!asks) continue;
    if (asks.has(card.path)) {
      entry.waiting++;
      continue;
    }
    const stamp = time(card.data.updated);
    const updated = Number.isFinite(stamp) ? stamp : -Infinity;
    // Keep the first card in board order unless a newer doing card replaces it.
    if (entry.job === null || (column.role === 'doing' && updated > jobUpdates.get(entry))) {
      entry.job = { kind: column.role, id: card.id, title: line(card.title), date: null };
      jobUpdates.set(entry, updated);
    }
  }
  const jobs = lastJobs(ctx, projects);
  for (const [path, job] of Object.entries(jobs)) {
    const entry = summary[path];
    entry.lastJob = job;
    if (asks && entry.job === null) entry.job = { kind: 'journal', id: null, title: job.title, date: job.date };
  }
  for (const { entry, card, column } of sorted) {
    if (entry.upcoming.length >= UPCOMING) continue;
    entry.upcoming.push({ id: card.id, title: line(card.title),
      column: { key: column.key, label: column.label, role: column.role } });
  }
  return summary;
}

// `scope: 'owner'` (web Home only): agent work and the agents project are left out and counted per column instead.
// Without a scope the result is the same as before the setting existed (CLI `home`, `/api/home`).
export function homeView(ctx, opts = {},
  { scope, asks, agents = scope === 'owner' ? agentProject(ctx) : null } = {}) {
  const all = entity.list(ctx);
  const isAgentCard = (card) => agents !== null && agents.refs.has(card.data.project);
  const isAgentItem = (item) => agents !== null && (item.id === agents.id
    || (item.type === 'card' && agents.refs.has(item.data.project)));
  const activeProjects = all.filter((item) => item.type === 'project' && !isAgentItem(item)
    && (item.data.status === undefined || item.data.status === 'active')).sort(titleOrder);
  // Owner scope only: `home.hiddenProjects` leaves those projects off Home; every other one (new ones too) shows.
  const hiddenList = scope === 'owner' && Array.isArray(ctx.config.home?.hiddenProjects)
    ? ctx.config.home.hiddenProjects : [];
  const hidden = new Set(hiddenList.map(normalizeId).filter((id) => id !== null));
  const isShown = (item) => item.id === null || !hidden.has(item.id);
  const projects = activeProjects.filter(isShown);
  const allCards = listCards(ctx, { includeDone: true }, all.filter((item) => item.type === 'card'));
  // Agent work has its own board: Home lists only the owner's open cards and counts agent cards per visible column.
  const cards = allCards.filter((card) => !isAgentCard(card) && effectiveColumn(ctx.config, card).role !== 'done');
  const agentColumns = agents === null ? null : ctx.config.columns.filter((column) => column.hidden !== true)
    .map(({ key, label, role }) => ({ key, label, role,
      count: allCards.filter((card) => isAgentCard(card) && effectiveColumn(ctx.config, card).key === key).length }))
    .filter((column) => column.count > 0);
  let featuredProject = null;
  const configured = normalizeId(ctx.config.home?.featuredProject);
  if (configured) {
    try { featuredProject = entity.resolve(ctx, 'project', configured).id; } catch {
      // A configured feature is optional; any read failure uses the computed fallback.
    }
    // The agents project is not on the owner's Home, so it cannot be its featured project either.
    if (agents !== null && featuredProject === agents.id) featuredProject = null;
    // Nor can a project the owner left off Home (the CLI and API Home keep the setting as before).
    if (scope === 'owner' && hidden.has(featuredProject)) featuredProject = null;
  }
  if (featuredProject === null && projects.length) {
    const counts = new Map();
    for (const card of cards) counts.set(card.data.project, (counts.get(card.data.project) ?? 0) + 1);
    const count = (project) => [...entity.projectRefs(project)]
      .reduce((total, ref) => total + (counts.get(ref) ?? 0), 0);
    featuredProject = [...projects].sort((a, b) => count(b) - count(a) || titleOrder(a, b))[0].id;
  }
  const warnings = [];
  let today = null;
  try { today = journal.show(ctx); } catch (error) {
    if (error?.code !== 'not_found') warnings.push('journal_unreadable');
  }
  const shape = (items) => {
    const shown = result(ctx, items, opts);
    warnings.push(...shown.warnings);
    return shown.data.items;
  };
  return { data: {
    pinned: shape(all.filter((item) => item.data.pinned === true && !isAgentItem(item)).sort(newest)),
    recentNotes: shape(all.filter((item) => item.type === 'note' && item.kind === 'note').sort(newest).slice(0, 10)),
    // Stable sorting preserves listCards' position and path order within each priority.
    openCards: shape(cards.sort((a, b) => (priorities.get(a.data.priority) ?? 3) - (priorities.get(b.data.priority) ?? 3)).slice(0, 50)),
    journal: today ? shape([today])[0] : null,
    projects: shape(projects), featuredProject,
    // Additive: lets the Home page show the journal panel only when some journal entry exists.
    journalCount: all.filter((item) => item.type === 'journal').length,
    // Owner scope only: null when no agents project is configured; otherwise the visible columns holding agent cards.
    ...(scope === 'owner' ? { agents: agentColumns, calendar: monthCalendar(ctx, all),
      projectCards: projectCardSummary(ctx, projects, allCards.filter((card) => !isAgentCard(card)), { asks }),
      // The Home project picker: every active project, and whether Home shows it.
      projectChoices: activeProjects.map((item, order) => ({ id: item.id,
        title: oneLine(stripHidden(item.title ?? '').text).slice(0, 200), tone: toneOf(item, order),
        shown: isShown(item) })),
      hiddenProjects: [...hidden] } : {}),
  }, warnings, journalEntity: today };
}

// Web Home only: today's month and its days that have a journal entry (`journal/YYYY-MM-DD.md`).
function monthCalendar(ctx, all) {
  const today = entity.localDate(ctx);
  const month = today.slice(0, 7);
  const days = all.filter((item) => item.type === 'journal')
    .map((item) => String(item.data.date ?? basename(item.path, '.md')))
    .filter((date) => /^\d{4}-\d{2}-\d{2}$/u.test(date) && date.startsWith(`${month}-`));
  return { today, month, days: [...new Set(days)].sort() };
}

// A project's tone: its own `tone` (1–8) or one by its place in title order, as on Home.
const toneOf = (item, order) => Number.isInteger(item.data.tone) && item.data.tone >= 1 && item.data.tone <= 8
  ? item.data.tone : order % 8 + 1;

// Project cover: the same summary as Home and My projects for one project (agent cards left out).
export function projectSummary(ctx, project) {
  const agents = agentProject(ctx);
  const cards = listCards(ctx, { includeDone: true })
    .filter((card) => agents === null || !agents.refs.has(card.data.project));
  return projectCardSummary(ctx, [project], cards)[project.path];
}

// Web "My projects" only: every project but the agents project, in title order, with the same card summary as Home.
export function projectsView(ctx, opts = {}, { asks } = {}) {
  const all = entity.list(ctx);
  const agents = agentProject(ctx);
  const isAgentCard = (card) => agents !== null && agents.refs.has(card.data.project);
  const projects = all.filter((item) => item.type === 'project' && (agents === null || item.id !== agents.id))
    .sort(titleOrder);
  const cards = listCards(ctx, { includeDone: true }, all.filter((item) => item.type === 'card'))
    .filter((card) => !isAgentCard(card));
  const shown = result(ctx, projects, opts);
  return { data: { projects: shown.data.items, projectCards: projectCardSummary(ctx, projects, cards, { asks }) },
    warnings: shown.warnings };
}

const time = (value) => (typeof value === 'string' ? Date.parse(value) : NaN);

// When an agent card's job finished, in milliseconds, or null while it is open. A card in a done column is finished;
// elsewhere it is finished when `card done` stamped it after its last claim (a later claim reopened the job). The
// time is the `done` stamp, else (moved to a done column by hand) the last change.
function finishedAt(card, role) {
  const done = time(card.data.done), claimed = time(card.data.claimed);
  if (role === 'done') return Number.isNaN(done) ? time(card.data.updated) || 0 : done;
  return !Number.isNaN(done) && (Number.isNaN(claimed) || done >= claimed) ? done : null;
}

// The last line of a card's Comments section as `card comment` writes it: `- <ISO time> <actor>: <text>`.
const COMMENT = /^- (\S+) (.+?): (.*)$/u;
function lastComment(ctx, card) {
  const file = readFile(ctx, card.path);
  if (!file) return null;
  const range = sectionRange(file.text, 'Comments');
  if (!range) return null;
  const lines = file.text.slice(range[0], range[1]).split(/\r?\n/u);
  for (let i = lines.length - 1; i > 0; i -= 1) {
    const match = COMMENT.exec(lines[i].trim());
    if (match && !Number.isNaN(Date.parse(match[1]))) {
      return { at: match[1], actor: line(match[2]), text: line(match[3]) };
    }
  }
  return null;
}

// An agent board card's activity (#43): the time spent on the job, from its claim to when it finished (or now while
// it runs, or to the lease end once the claim lapsed), and its last comment. Either is null when the card has none.
// The archive view (`comments: false`, every card, no cap) leaves the comment out to spare a file read per card.
function agentActivity(ctx, card, finished, now, { comments = true } = {}) {
  const from = time(card.data.claimed);
  // A claim whose lease ran out stops the clock at the lease end, shown in the "claim ended" tooltip.
  const ended = finished === null ? endedClaim(card.data, now) : null;
  const to = finished ?? (ended ? time(ended.lease) : now);
  const elapsed = Number.isNaN(from) || to < from ? null : { from: card.data.claimed,
    to: finished === null && !ended ? null : new Date(to).toISOString(), seconds: Math.floor((to - from) / 1000) };
  return { finished: finished !== null, elapsed, lastComment: comments ? lastComment(ctx, card) : null };
}

// The cards worth the owner's attention (#44), newest first, at most 50: agent cards that wait in the `review` column
// or finished their job (a visible done column), and any card tagged `failed` or `waiting` (on the owner's answer)
// outside the done and hidden columns. A failed card that also waits is listed once, as failed. The list describes
// the board as it is now; the browser keeps which keys it has seen, so the server keeps no notification state.
// `key` is the kind and the card ref: a card that leaves the list and comes back is new again. `total` counts every
// item before the cap, so the browser forgets a seen key only when the list it got was complete. The server's away
// summary passes its own `limit` to count every item; nothing else does.
const NOTIFICATIONS_MAX = 50;
const WARNING_CHECKS = ['claim_ended', 'stale_doing', 'state_mismatch'];

function notificationWarnings(ctx, cards, projects, items) {
  // An unresolved or ambiguous id cannot link to the right card.
  const byId = new Map(cards.filter((card) => card.id && normalizeId(card.id) === card.id
    && !card.warnings.includes('duplicate_id') && effectiveColumn(ctx.config, card).hidden !== true)
    .map((card) => [card.id, card]));
  // One line per card: the panel already lists these.
  for (const { card } of items) if (card) byId.delete(card.id);
  const findings = boardHealth(ctx, { cards, includeMaintenance: false });
  const warnings = [];
  for (const check of WARNING_CHECKS) {
    for (const { kind, card: { id } } of findings) {
      if (kind !== check || !byId.has(id)) continue;
      const card = byId.get(id);
      byId.delete(id);
      // The lease or update time makes a later warning about the same card new again after it was cleared.
      const since = check === 'claim_ended' ? card.data.lease : card.data.updated;
      warnings.push({ key: `warning:${id}:${check}:${since ?? ''}`, kind: 'warning', check,
        href: `/cards/${encodeURIComponent(id)}`,
        at: check === 'claim_ended' ? card.data.lease : null,
        card: { id, title: line(card.title), project: projects.get(card.data.project) ?? null } });
    }
  }
  return warnings;
}

const TIP_FEATURES = [
  ['agents', '/settings#settings-agents', (ctx) => !ctx.config.agents?.project],
  ['acceptance', '/board', (_ctx, cards) => !cards.some((card) => card.acceptance.total > 0)],
  ['journal', '/journal', (ctx) => !index.hasJournalEntries(ctx)],
  ['pin', '/notes', (ctx) => !index.rows(ctx, 'note').some((note) => note.data.pinned === true)],
  ['featured', '/settings#settings-home', (ctx) => !ctx.config.home?.featuredProject],
];

function notificationTips(ctx, cards) {
  if (cards.length < 5) return [];
  return TIP_FEATURES.filter(([, , unused]) => unused(ctx, cards))
    .map(([tip, href]) => ({ key: `tip:${tip}`, kind: 'tip', tip, href }));
}

export function notificationsView(ctx, update = null, notes = null, { limit = NOTIFICATIONS_MAX, panel = false } = {}) {
  const agents = agentProject(ctx);
  const projects = new Map();
  for (const project of entity.list(ctx, 'project')) {
    for (const ref of entity.projectRefs(project)) projects.set(ref, project.title);
  }
  const items = [];
  const cards = listCards(ctx, { includeDone: true });
  for (const card of cards) {
    const column = effectiveColumn(ctx.config, card);
    if (column.hidden === true) continue;
    const agent = agents !== null && agents.refs.has(card.data.project);
    const tag = column.role !== 'done' && cardAttentionTag(card);
    const kind = tag || (agent && column.role === 'done' ? 'finished'
      : agent && column.key === 'review' ? 'review' : null);
    if (!kind) continue;
    const at = kind === 'finished' && !Number.isNaN(time(card.data.done)) ? card.data.done : card.data.updated;
    const ref = card.id ?? card.ref;
    items.push({ key: `${kind}:${ref}`, kind, at: typeof at === 'string' ? at : null,
      href: card.id ? `/cards/${encodeURIComponent(card.id)}` : null,
      card: { id: card.id, title: line(card.title), project: projects.get(card.data.project) ?? null,
        column: line(column.label) } });
  }
  items.sort((a, b) => (time(b.at) || 0) - (time(a.at) || 0) || compare(a.key, b.key));
  // Keep update items ahead of waiting cards, even when the list is full.
  if (notes?.fresh) {
    const { version, at, items: [{ en, tr }] } = notes;
    items.unshift({ key: `notes:${version}`, kind: 'notes', version, at,
      href: '/settings#settings-updates', notes: { en, tr } });
  }
  if (update?.available) items.unshift({ key: `update:${update.latest}`, kind: 'update', version: update.latest,
    at: update.checkedAt, href: '/settings#settings-updates' });
  const data = { items: items.slice(0, limit), total: items.length };
  if (!panel) return data;
  const warnings = notificationWarnings(ctx, cards, projects, items);
  return { ...data, warnings, tips: warnings.length ? [] : notificationTips(ctx, cards) };
}

// `scope` (web only; the CLI passes none and sees every column and card):
// - `owner`: visible columns, without agent cards;
// - `agents`: visible columns with agent cards only, planning columns left out while empty;
// - `archive`: hidden columns with agent cards only;
// - `owner-archive`: hidden columns without agent cards (the owner's archive).
// `project` (web only): a set of project refs; only that project's cards are kept.
// `roles` limits card details to the selected column roles while keeping all column totals. `agents` is the agents
// project when the caller has already looked it up.
export function boardView(ctx, opts = {},
  { scope, project, topic, roles, agents = scope ? agentProject(ctx) : null } = {}) {
  const isAgentCard = (card) => agents !== null && agents.refs.has(card.data.project);
  const ownerSide = scope === 'owner' || scope === 'owner-archive';
  const inScope = ownerSide ? (card) => !isAgentCard(card) : scope ? isAgentCard : () => true;
  const archiveScope = scope === 'archive' || scope === 'owner-archive';
  const keep = project ? (card) => inScope(card) && project.has(card.data.project) : inScope;
  const scoped = listCards(ctx, { includeDone: true }).filter(keep);
  const cards = topic && !archiveScope ? scoped.filter(topic) : scoped;
  const warnings = [];
  const shownColumns = scope === undefined ? ctx.config.columns
    : ctx.config.columns.filter((column) => (column.hidden === true) === archiveScope);
  const agentBoard = scope === 'agents' || scope === 'archive';
  const now = ctx.clock.now().getTime();
  const columns = shownColumns.map(({ key, label, role, hidden }) => {
    const items = cards.filter((card) => effectiveColumn(ctx.config, card).key === key);
    const column = { key, label, role, ...(hidden === true ? { hidden } : {}) };
    if (roles && !roles.includes(role)) return { ...column, cards: [], total: items.length };
    // The archive view lists every archived card; everywhere else a done column shows its 50 newest.
    const recent = role === 'done' && !archiveScope ? new Set([...items].sort(newest).slice(0, 50)) : null;
    let kept = recent ? items.filter((item) => recent.has(item)) : items;
    // The agent board puts finished jobs first in each column, the last finished on top; the rest keep board order.
    const finish = agentBoard ? new Map(kept.map((card) => [card, finishedAt(card, role)])) : null;
    if (finish) kept = [...kept].sort((a, b) => (finish.get(b) ?? -Infinity) - (finish.get(a) ?? -Infinity) || 0);
    const shown = result(ctx, kept, opts);
    warnings.push(...shown.warnings);
    const shownCards = finish ? shown.data.items.map((item, i) => (item && typeof item === 'object'
      ? { ...item, agent: agentActivity(ctx, kept[i], finish.get(kept[i]) ?? null, now,
        { comments: !archiveScope }) } : item))
      : shown.data.items;
    return { ...column, cards: shownCards, total: items.length };
  }).filter((column) => scope !== 'agents' || column.role !== 'todo' || column.total > 0);
  const data = { columns };
  const hiddenKeys = new Set(ctx.config.columns.filter((column) => column.hidden === true)
    .map((column) => column.key));
  const archivedCount = () => scoped.filter((card) => hiddenKeys.has(effectiveColumn(ctx.config, card).key)).length;
  if (scope === 'agents' || scope === 'archive') {
    data.agentProject = agents?.id ?? null;
    data.archived = scope === 'agents' ? archivedCount() : null;
  }
  // The owner's board links to its archive when the configuration has a hidden done column to move cards to.
  if (scope === 'owner') {
    data.archive = archiveColumn(ctx.config) ? { count: archivedCount() } : null;
  }
  return { data, warnings };
}
