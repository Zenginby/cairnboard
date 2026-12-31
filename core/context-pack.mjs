import { CairnError } from './errors.mjs';
import { backlinks, journalEntries, rows, secretFindings } from './index.mjs';
import { hideSecrets } from './secret-text.mjs';
import { effectiveColumn, listCards } from './card.mjs';
import { boardHealth, boardHealthCounts, doingStatus, staleDetail } from './board-health.mjs';
import { liveClaim } from './entity.mjs';
import * as entity from './entity.mjs';
import { readFile } from './store.mjs';
import { oneLine, stripHidden } from './text.mjs';
import { markerBytes, wrapUntrusted } from './untrusted.mjs';
import { wakeupSection } from './wiki.mjs';
import { isUnprocessedSource, unprocessedLessons } from './lint-checks.mjs';
import * as fs from './fsx.mjs';
import { checkedPath, readChecked } from './paths.mjs';
import { readEvents } from './events.mjs';
import { listChanges } from './changes.mjs';
import { withLock } from './lock.mjs';
import { ensureDataIgnore } from './roots.mjs';
import { readFeatureSettings, readSettings, staleDays } from './settings.mjs';
import { installedAgentSkills } from './agent.mjs';
import { topicCounts } from './topic.mjs';
import { documentRoots } from './documents.mjs';
import { extractProjectLinks } from './project-links.mjs';
import { locateLink } from './project-docs.mjs';
import { withoutDocLines, withoutEmptyHeadings } from './project-summary.mjs';
import { projectAt } from './journal.mjs';

const DAY = 86_400_000;
const SECTION_MAX_BYTES = 16 * 1024;
const SESSION_CONTEXT_LIMIT = 9_000;
const SESSION_WAKEUP_LIMIT = 3_000;
const LIMIT = 10;
const LINE_MAX = 200;
const PROJECT_MAX = 1800;
const OPEN_PRIORITIES = ['urgent', 'important'];

// Secrets are hidden before the cut: a shortened key would no longer be recognized.
const line = (value, max = LINE_MAX) =>
  hideSecrets(oneLine(stripHidden(String(value ?? '')).text)).replace(/\s+/gu, ' ').trim().slice(0, max);
const bullets = (items) => items.map((item) => `- ${item}`).join('\n');

// Cuts at a line boundary when one exists in the second half, never inside a surrogate pair.
function fit(text, max) {
  if (text.length <= max) return text;
  let cut = text.slice(0, Math.max(0, max));
  if (/[\uD800-\uDBFF]$/u.test(cut)) cut = cut.slice(0, -1);
  const newline = cut.lastIndexOf('\n');
  return newline > cut.length / 2 ? cut.slice(0, newline) : cut;
}

function byteCut(text, maxBytes) {
  if (Buffer.byteLength(text) <= maxBytes) return text;
  let bytes = 0;
  let end = 0;
  for (const char of text) {
    bytes += Buffer.byteLength(char);
    if (bytes > maxBytes) break;
    end += char.length;
  }
  return text.slice(0, end);
}

function wakeup(ctx, warnings) {
  const overviews = rows(ctx, 'note', { kind: 'overview' }).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  if (overviews.length > 1) warnings.push('overview_multiple');
  const selected = overviews[0];
  const path = selected?.path;
  const file = !selected || selected.error === 'too-large' || selected.badEncoding ? null : readFile(ctx, path);
  const section = file && wakeupSection(file.text);
  return section ? { name: 'wakeup', source: { path, revision: file.revision }, text: section.text.trim() } : null;
}

function readCursors(ctx) {
  const text = readChecked(ctx.root, '.cairn/agents/cursors.json', 'utf8');
  const cursors = text === null ? {} : JSON.parse(text);
  if (!cursors || typeof cursors !== 'object' || Array.isArray(cursors)
    || Object.values(cursors).some((seq) => !Number.isSafeInteger(seq) || seq < 0)) {
    throw new CairnError('validation', 'Invalid agent cursors.');
  }
  return cursors;
}

function ownerChanges(ctx, warnings) {
  const events = readEvents(ctx);
  let cursors = {}, writable = !ctx.ephemeral;
  if (ctx.actor && writable) {
    try { cursors = readCursors(ctx); } catch { warnings.push('cursor_read_failed'); writable = false; }
  }
  const since = ctx.actor ? (Object.hasOwn(cursors, ctx.actor) ? cursors[ctx.actor] : 0)
    : new Date(ctx.clock.now().getTime() - DAY).toISOString();
  const owner = events.filter((event) => event.actor === 'owner:external' && event.op === 'external.change'
    && (typeof since === 'number' ? event.seq > since : Date.parse(event.ts) >= Date.parse(since)));
  const changes = listChanges(ctx, { since, actor: 'owner:external', limit: 200 }, owner).slice(0, LIMIT);
  let text = bullets(changes.map((event) => `${event.seq} ${line(event.ts)} ${line(event.change ?? event.op)} `
    + event.paths.map((path) => line(path, 1024)).join(', ')));
  if (owner.length > LIMIT) text += `\nand ${owner.length - LIMIT} more; run changes --since ${changes.at(-1).seq}`;
  return { text, advance() {
    if (!ctx.actor || !writable || ['dry-run', 'inspect'].includes(ctx.mode)) return;
    try {
      const write = { ...ctx, mode: 'write' };
      withLock(write, '_cursors', () => {
        const latest = readCursors(ctx), seq = events.at(-1)?.seq ?? 0;
        const previous = Object.hasOwn(latest, ctx.actor) ? latest[ctx.actor] : 0;
        if (Object.hasOwn(latest, ctx.actor) && previous >= seq) return;
        Object.defineProperty(latest, ctx.actor, { value: Math.max(previous, seq), enumerable: true });
        ensureDataIgnore(ctx.root);
        fs.mkdirSync(checkedPath(ctx.root, '.cairn/agents'), { recursive: true, mode: 0o700 });
        fs.writeFileAtomic(checkedPath(ctx.root, '.cairn/agents/cursors.json'), JSON.stringify(latest));
      });
    } catch { warnings.push('cursor_write_failed'); }
  } };
}

/**
 * Cards in a `doing` role column whose claim has ended (past the lease and its 5 minutes of clock tolerance, as
 * `liveClaim` counts it) or that were not updated for `agents.staleAfterDays` days (0 lists none). Ended claims first,
 * then the oldest; each line says why.
 */
function staleCards(ctx, cards, cardLine) {
  const days = staleDays(ctx.config);
  if (days === 0) return '';
  const stalled = [];
  for (const card of cards) {
    if (effectiveColumn(ctx.config, card).role !== 'doing') continue;
    const { assignee, ended, updated, staleAge } = doingStatus(ctx, card.data, days);
    const reasons = [...(ended ? [`claim ended (${line(assignee, 64)})`] : []),
      ...(staleAge !== null ? [staleDetail(staleAge)] : [])];
    if (reasons.length) stalled.push({ card, ended, updated, text: `${cardLine(card)} — ${reasons.join('; ')}` });
  }
  stalled.sort((a, b) => Number(b.ended) - Number(a.ended) || (a.updated || 0) - (b.updated || 0)
    || (a.card.path < b.card.path ? -1 : 1));
  const shown = bullets(stalled.slice(0, LIMIT).map((item) => item.text));
  return stalled.length > LIMIT ? `${shown}\nand ${stalled.length - LIMIT} more` : shown;
}

function settingsSummary(ctx, warnings, session) {
  if (ctx.ephemeral) return '';
  let settings;
  try {
    settings = session ? readFeatureSettings(ctx) : readSettings(ctx, { stats: false });
  } catch {
    warnings.push('settings_read_failed');
    return '';
  }
  const f = settings.features;
  const lines = [];
  if (!f.changeTrail) {
    // Only the change that turned the trail off dates it; a later change to another feature does not.
    const changed = settings.lastChange?.feature;
    const last = changed === 'changeTrail' || (Array.isArray(changed) && changed.includes('changeTrail'))
      ? settings.lastChange : null;
    const when = settings.trailOffSince ?? last?.ts;
    const ts = when ? line(when) : '';
    const who = last?.actor ? line(last.actor) : '';
    const since = ts ? `since ${ts}${who ? ` (${who})` : ''}` : 'since unknown';
    lines.push(`Change trail is off ${since}: owner edits are not visible to you.`);
  } else if (!f.changeContent) {
    lines.push('Change content is off: cairn changes --diff shows no diffs.');
  }
  if (!f.mentions) lines.push('Unlinked mentions are off.');
  return lines.join('\n');
}

const projectLine = (value, max = LINE_MAX) => fit(line(value, Infinity), max);
const openCount = ({ todo, doing }) => todo + doing;
const topicLine = (topic) => `${projectLine(topic.label)} ${openCount(topic)} open`
  + (topic.doing ? `, ${topic.doing} doing` : '');

function projectSection(ctx, project) {
  const cards = listCards(ctx, { project: `@${project.path}`, includeDone: true });
  const { topics, none } = topicCounts(ctx, project, cards);
  const shown = topics.sort((a, b) => openCount(b) - openCount(a)).slice(0, LIMIT).map(topicLine);
  const next = ctx.config.columns.filter((column) => column.role === 'todo' && !column.hidden)
    .flatMap((column) => cards.filter((card) => effectiveColumn(ctx.config, card).key === column.key))
    .slice(0, 3).map((card) => `${projectLine(card.id ?? card.path, Infinity)} ${projectLine(card.title, 80)}`);
  const head = fit(`${projectLine(project.title)} ${projectLine(project.id ?? project.path, Infinity)}`, PROJECT_MAX);
  const rest = () => {
    const rows = [...shown];
    if (topics.length && openCount(none) + none.done) rows.push(topicLine({ label: 'No topic', ...none }));
    if (topics.length > shown.length) rows.push(`and ${topics.length - shown.length} more topics`);
    return [rows.length ? `Topics: ${rows.join('; ')}` : '', next.length ? `Next: ${next.join('; ')}` : '']
      .filter(Boolean);
  };
  // Hand-written labels and path references can be longer than the usual stored values. Keep entries whole.
  let tail = rest();
  while ([head, ...tail].join('\n').length > PROJECT_MAX && (shown.length || next.length)) {
    if (shown.length) shown.pop();
    else next.pop();
    tail = rest();
  }
  if ([head, ...tail].join('\n').length > PROJECT_MAX) tail = [];

  const roots = documentRoots(ctx);
  const hrefs = new Set(extractProjectLinks(project.body).filter(({ href }) => locateLink(href, roots))
    .map(({ href }) => href));
  const body = withoutEmptyHeadings(withoutDocLines(project.body, hrefs));
  const clean = hideSecrets(stripHidden(body).text).trim();
  const room = Math.min(1000, PROJECT_MAX - [head, ...tail].join('\n').length - 1);
  const summary = room <= 0 ? '' : clean.length <= room ? clean : `${fit(clean, room - 1)}…`;
  return [head, summary, ...tail].filter(Boolean).join('\n');
}

function projectDecisions(ctx, project) {
  const refs = entity.projectRefs(project);
  const byPath = new Map();
  for (const entry of journalEntries(ctx, { type: 'decision' }).reverse()) {
    if (!byPath.has(entry.path)) byPath.set(entry.path, []);
    byPath.get(entry.path).push(entry);
  }
  const found = [];
  for (const [path, entries] of byPath) {
    const at = projectAt(readFile(ctx, path)?.text ?? '');
    for (const entry of entries) {
      if (refs.has(at(entry.line))) found.push(entry);
      if (found.length === LIMIT) return found;
    }
  }
  return found;
}

/**
 * The session-start context pack (wiki spec §11): sections in priority order, each `{ name, source, content: { text },
 * truncated }`, plus warnings. Reads the cache through the ordinary readers (no strict index), never writes pages.
 */
/**
 * @param {*} ctx
 * @param {{ budget?: number, project?: string, linked?: string, advanceCursor?: boolean,
 *   home?: string, session?: boolean }} [options]
 */
export function buildContext(ctx, {
  budget = 1200, project, linked, advanceCursor = true, home, session = false,
} = {}) {
  if (!Number.isSafeInteger(budget) || budget < 0) throw new CairnError('validation', 'Invalid budget.');
  const warnings = [];
  const outdatedSkills = installedAgentSkills(home).filter(({ installed, current }) => installed !== current);
  if (outdatedSkills.length) warnings.push('agent_skill_outdated');
  const selected = project === undefined ? null : entity.resolve(ctx, 'project', project);
  const actor = typeof ctx.actor === 'string' && ctx.actor.includes(':') ? ctx.actor.slice(ctx.actor.indexOf(':') + 1) : null;
  const cardLine = (card) => `${card.id ?? card.path} ${line(card.title)}`
    + (card.data.priority ? ` [${line(card.data.priority, 32)}]` : '');
  const raw = [];
  const add = (name, text, source = null) => { if (text) raw.push({ name, source, text }); };

  const first = wakeup(ctx, warnings);
  if (first) add('wakeup', first.text, first.source);
  add('settings', settingsSummary(ctx, warnings, session));

  const projects = selected ? [selected] : entity.list(ctx, 'project').filter((item) => (item.data.status ?? 'active') === 'active');
  add('projects', bullets(projects.map((item) => `${line(item.title)} (${item.data.status ?? 'active'}) ${item.id ?? item.path}`)));
  const focus = selected ?? (linked === undefined ? null : entity.resolve(ctx, 'project', linked));
  if (focus) add('project', projectSection(ctx, focus));
  const owner = ownerChanges(ctx, warnings);
  add('owner_changes', owner.text);

  const cards = listCards(ctx, { project: selected ? selected.id ?? selected.ref : undefined });
  if (actor) {
    add('my_cards', bullets(cards.filter((card) => card.data.assignee === actor && liveClaim(ctx, card.data)).map(cardLine)));
  }
  const rank = (card) => OPEN_PRIORITIES.indexOf(card.data.priority);
  add('urgent_cards', bullets(cards.filter((card) => rank(card) >= 0).sort((a, b) => rank(a) - rank(b)).slice(0, LIMIT).map(cardLine)));
  add('stale_cards', staleCards(ctx, cards, cardLine));
  const warningsOnly = boardHealth(ctx, { project: selected }).filter(({ severity }) => severity === 'warning');
  const health = Object.entries(boardHealthCounts(warningsOnly));
  if (health.length) {
    add('board_health', `${health.map(([kind, count]) => `${kind}: ${count}`).join(', ')}. Run cairn doctor --board.`);
  }

  const since = new Date(ctx.clock.now().getTime() - 7 * DAY).toISOString().slice(0, 10);
  const decisions = selected ? projectDecisions(ctx, selected)
    : journalEntries(ctx, { type: 'decision', since }).reverse().slice(0, LIMIT);
  add('decisions', bullets(decisions.map((item) => `${item.date} ${line(item.text)}`)));

  const hubs = rows(ctx, 'note').filter((row) => row.kind !== 'note')
    .map((row) => ({ row, count: new Set(backlinks(ctx, row.path).filter((link) => link.src_path !== row.path)
      .map((link) => link.src_path)).size }))
    .filter((hub) => hub.count > 0).sort((a, b) => b.count - a.count || a.row.path.localeCompare(b.row.path)).slice(0, LIMIT);
  add('hubs', bullets(hubs.map(({ row }) => `${line(row.title)} (${line(row.path, 1024)})`)));

  const sources = rows(ctx, 'research').filter((row) => isUnprocessedSource(row.data)).length;
  // Same rule as lint's unprocessed_lesson: every unprocessed entry counts; older ones are also counted apart.
  const lessons = unprocessedLessons(journalEntries(ctx, { unprocessed: true }), ctx.clock.now().getTime());
  const older = lessons.older.length;
  const hint = `before ${lessons.since}; list them with cairn journal list --unprocessed`;
  const olderLine = older ? `\nunprocessed_lessons_older: ${older} (${hint})` : '';
  const total = lessons.recent.length + older;
  const secretCount = ctx.config?.lint?.secret_text === 'off' ? 0 : secretFindings(ctx).length;
  const secretLine = secretCount
    ? `\nsecret_text: ${secretCount} possible ${secretCount === 1 ? 'secret' : 'secrets'}; run cairn wiki lint.` : '';
  add('pending', `unprocessed_sources: ${sources}\nunprocessed_lessons: ${total}${olderLine}${secretLine}`);

  // Page text is cleaned of hidden characters; the 16 KB safety cut applies to every section, wakeup included.
  const sections = raw.map(({ name, source, text }) => {
    const clean = hideSecrets(stripHidden(text).text);
    // A long wakeup still leaves room for cards and board health in the hook output.
    const capped = session && name === 'wakeup' ? fit(clean, SESSION_WAKEUP_LIMIT) : clean;
    const cut = byteCut(capped, SECTION_MAX_BYTES);
    if (cut !== clean) warnings.push(`section_cut:${name}`);
    return { name, source, content: { text: cut }, truncated: cut !== clean };
  });

  // Trim from the last section backwards. The hook budgets board sections separately from wakeup.
  const limit = session ? Math.min(budget * 4, SESSION_CONTEXT_LIMIT - SESSION_WAKEUP_LIMIT) : budget * 4;
  const used = () => sections.reduce((sum, section) =>
    sum + (session && section.name === 'wakeup' ? 0 : section.content.text.length), 0);
  if (used() > limit) {
    for (let i = sections.length - 1; i >= 0 && used() > limit; i--) {
      if (sections[i].name === 'wakeup') continue;
      const text = sections[i].content.text;
      const room = limit - (used() - text.length);
      sections[i].content.text = fit(text, room);
      sections[i].truncated = true;
    }
    if (used() > limit) warnings.push('wakeup_over_budget');
  }
  if (advanceCursor) owner.advance();
  return { sections, warnings, ...(outdatedSkills.length ? { outdatedSkills } : {}) };
}

/** Human-readable form: each section starts `# <name> (<source path>)`. */
export function formatContext({ sections }) {
  return sections.map((section) => `# ${section.name}${section.source ? ` (${section.source.path})` : ''}\n${section.content.text}`)
    .join('\n\n') + (sections.length ? '\n' : '');
}

export function formatSessionContext(pack, notices, hook = 'session-start') {
  const context = formatContext(pack);
  const warning = '\nwarning: context_truncated\n';
  if (hook === 'antigravity-session-start') {
    const source = 'Cairnboard board';
    const marked = wrapUntrusted(context, source) + '\n';
    if (marked.length + notices.length <= SESSION_CONTEXT_LIMIT) return marked + notices;
    // The marker is ASCII. Limit the escaped body and reserve its closing line even for very long notices.
    const room = SESSION_CONTEXT_LIMIT - warning.length - markerBytes(source);
    const suffix = fit(notices, room - 1);
    return wrapUntrusted(context, source, (body) => fit(body, room - suffix.length)) + warning + suffix;
  }
  if (context.length + notices.length <= SESSION_CONTEXT_LIMIT) return context + notices;
  const room = SESSION_CONTEXT_LIMIT - warning.length;
  const suffix = fit(notices, room);
  return fit(context, room - suffix.length) + warning + suffix;
}
