import { entries as journalEntries, projectAt, projectId } from './journal.mjs';
import { ensureFresh, journalNoteTargets, MAX_SIZE, rows, withReadOnlySnapshot } from './index.mjs';
import { bodyLinks, closingLinkTarget } from './links.mjs';
import { parseFile } from './frontmatter.mjs';
import { markdownCode, parseProjectMarkdown } from './project-links.mjs';
import { readFile } from './store.mjs';
import { list as listEntities, resolve } from './entity.mjs';
import { lessonsMode } from './config.mjs';
import { dayOf } from './dates.mjs';
import { checkedPath, openForAppend, openForRead, readChecked } from './paths.mjs';
import * as fs from './fsx.mjs';
import { retryWhileLocked, withLock } from './lock.mjs';
import { foldTr } from './text.mjs';

// Journal entry types that record something learned (#144); decisions are not lessons.
export const LESSON_TYPES = Object.freeze(['discovery', 'pitfall', 'lesson']);
// Two entries are possible repeats when their word sets overlap this much (Jaccard index).
export const REPEAT_SIMILARITY = 0.6;
const MIN_WORDS = 3;

/** @typedef {{ project?: string, note?: string, unprocessed?: boolean, since?: string }} LessonFilters */

/** The words of an entry's text that say what was learned: links and their arrow unwrapped, short words dropped. */
export function lessonWords(text) {
  const plain = foldTr(text).replace(/\[\[([^[\]\n|#]+)(?:[#|][^[\]\n]*)?\]\]/gu, ' $1 ').replace(/→/gu, ' ');
  return new Set((plain.match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => word.length >= 3));
}

function similar(a, b) {
  if (!a.size || !b.size) return false;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared++;
  if (shared === a.size && shared === b.size) return true;
  if (a.size < MIN_WORDS || b.size < MIN_WORDS) return false;
  return shared / (a.size + b.size - shared) >= REPEAT_SIMILARITY;
}

/**
 * Groups of two or more entries whose text is similar, by index into `items`, each group in item order. Rule-based:
 * word sets compared pairwise, skipping pairs whose sizes alone rule the threshold out.
 */
export function repeatGroups(items) {
  const words = items.map((item) => lessonWords(item.text));
  const parent = items.map((_, at) => at);
  const root = (at) => {
    while (parent[at] !== at) at = parent[at] = parent[parent[at]];
    return at;
  };
  const order = items.map((_, at) => at).sort((a, b) => words[a].size - words[b].size || a - b);
  for (let i = 0; i < order.length; i++) {
    const a = words[order[i]];
    for (let j = i + 1; j < order.length; j++) {
      const b = words[order[j]];
      // Sizes only grow along `order`, so once the smaller set is too small for the threshold the rest are too.
      if (a.size < MIN_WORDS ? b.size > a.size : a.size / b.size < REPEAT_SIMILARITY) break;
      if (similar(a, b)) parent[root(order[j])] = root(order[i]);
    }
  }
  const groups = new Map();
  for (let at = 0; at < items.length; at++) {
    const key = root(at);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(at);
  }
  return [...groups.values()].filter((group) => group.length > 1).sort((a, b) => a[0] - b[0]);
}

// A lesson in a note is a paragraph or list item that ends with an Obsidian block id, `^d-<id>` (#145).
export const LESSON_ID = /^d-[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const BLOCK = /^(.*?\S)[\t ]+\^(d-[a-z0-9]+(?:-[a-z0-9]+)*)[\t ]*$/u;
// Selection limits (#145): what card claim and context would show, and the character budget each selection fits in.
export const SELECTION = Object.freeze({ claim: 5, context: 3, budget: 1200, textMax: 300 });
const USAGE_LOG = '.cairn/lessons/usage.jsonl';

/** The lessons a note's text holds: `{ id, line, text }`, the first line per id, outside code blocks. */
export function noteLessons(text) {
  const { body, bodyStart } = parseFile(text);
  const tree = parseProjectMarkdown(body);
  if (!tree) return [];
  const code = markdownCode(tree).filter((node) => node.type === 'code');
  const firstLine = text.slice(0, bodyStart).split('\n').length;
  const found = new Map();
  let next = 0;
  for (const [at, content] of body.split(/\r?\n/u).entries()) {
    const line = at + 1;
    while (code[next]?.position.end.line < line) next++;
    if (code[next]?.position.start.line <= line) continue;
    const block = BLOCK.exec(content);
    if (!block || found.has(block[2])) continue;
    const plain = block[1].replace(/^[\t ]*(?:>[\t ]*)*(?:(?:[-+*]|\d{1,9}[.)])[\t ]+)?(?:\[[ xX]\][\t ]+)?/u, '');
    if (plain.trim()) found.set(block[2], { id: block[2], line: firstLine + at, text: plain.trim() });
  }
  return [...found.values()];
}

const tagSet = (value) => new Set((Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [])
  .filter((tag) => typeof tag === 'string').map((tag) => foldTr(tag.trim().replace(/^#/u, ''))).filter(Boolean));

// The file may have changed since indexing. Bound the read to its opened size plus one byte to detect growth.
function readNoteText(ctx, path) {
  let fd;
  try {
    fd = openForRead(ctx.root, path);
    const { size } = fs.fstatSync(fd);
    if (size > MAX_SIZE) return null;
    const bytes = Buffer.alloc(size + 1);
    let length = 0;
    for (let count; length < bytes.length && (count = fs.readSync(fd, bytes, length, bytes.length - length, null));) {
      length += count;
    }
    return length > size ? null : bytes.toString('utf8', 0, length);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** Every lesson in the notes, in path and line order: `{ ref, note, id, line, title, text, tags }`. */
function noteCatalog(ctx) {
  const lessons = [];
  for (const row of rows(ctx, 'note')) {
    if (row.error === 'too-large') continue;
    const text = readNoteText(ctx, row.path);
    if (typeof text !== 'string' || !text.includes('^d-')) continue;
    for (const found of noteLessons(text)) {
      lessons.push({ ref: `${row.path}#^${found.id}`, note: row.path, id: found.id, line: found.line,
        title: row.title ?? null, text: found.text, tags: tagSet(row.data?.tags) });
    }
  }
  return lessons;
}

// The lessons an entry links to with `[[note#^d-id]]`, as `<note path>#^<id>`, once each.
function blockLinks(text, targets) {
  const refs = new Set();
  for (const { targetName, heading } of bodyLinks(text)) {
    const id = heading?.startsWith('^') ? heading.slice(1).trim() : null;
    const path = targets.get(targetName);
    if (path && id && LESSON_ID.test(id)) refs.add(`${path}#^${id}`);
  }
  return [...refs].sort();
}

/**
 * Journal discoveries, pitfalls and lessons with their project, linked notes and linked lessons. An entry counts as
 * processed only when its closing link resolves to a note (#144). `titles`, when given, collects linked note titles.
 * @param {*} ctx @param {{ unprocessed?: boolean, since?: string }} [filters] @param {Map<string, *>} [titles]
 */
function journalLessons(ctx, { unprocessed = false, since = undefined } = {}, titles = new Map()) {
  const entries = journalEntries(ctx, { since }).filter((entry) => LESSON_TYPES.includes(entry.type));
  const targetsBySource = entries.length ? journalNoteTargets(ctx) : new Map();
  const files = new Map();
  const file = (path) => {
    if (!files.has(path)) {
      const targets = targetsBySource.get(path) ?? new Map();
      // A link name resolves the same way wherever it stands, so one map per day file is enough.
      const paths = new Map([...targets].map(([name, target]) => [name, target.path]));
      files.set(path, { projectAt: projectAt(readFile(ctx, path)?.text ?? ''), targets, paths });
    }
    return files.get(path);
  };
  const items = [];
  for (const entry of entries) {
    const { projectAt: at, targets, paths } = file(entry.path);
    const processed = entry.processed && targets.has(closingLinkTarget(entry.text));
    if (unprocessed && processed) continue;
    const notes = new Set();
    for (const name of entry.links) {
      const target = targets.get(name);
      if (!target) continue;
      notes.add(target.path);
      titles.set(target.path, target.title);
    }
    items.push({ date: entry.date, path: entry.path, line: entry.line, type: entry.type, section: entry.heading,
      label: entry.label ?? null, project: at(entry.line), processed, notes: [...notes].sort(),
      lessons: blockLinks(entry.text, paths), text: entry.text });
  }
  return items;
}

// Support per lesson: the distinct entries linking to it (an entry counts once), their last date and projects.
function supportOf(items) {
  const support = new Map();
  for (const item of items) {
    for (const ref of item.lessons) {
      const seen = support.get(ref) ?? { support: 0, lastSeen: item.date, projects: new Set(), entries: [] };
      seen.support++;
      if (item.date > seen.lastSeen) seen.lastSeen = item.date;
      if (item.project) seen.projects.add(item.project);
      seen.entries.push(item);
      support.set(ref, seen);
    }
  }
  return support;
}

/** Lessons in the notes with their support from the whole journal. */
function catalog(ctx) {
  const support = supportOf(journalLessons(ctx));
  return noteCatalog(ctx).map((lesson) => {
    const seen = support.get(lesson.ref);
    return { ...lesson, support: seen?.support ?? 0, lastSeen: seen?.lastSeen ?? null,
      projects: seen?.projects ?? new Set() };
  });
}

const bySupport = (a, b) => b.support - a.support || (b.lastSeen ?? '').localeCompare(a.lastSeen ?? '')
  || a.ref.localeCompare(b.ref);

/**
 * Discoveries, pitfalls and lessons from the journal with their evidence (day, section, project, linked notes), a
 * per-note summary, groups of possible repeats, the lessons in notes with their support and, when lessons were
 * selected in shadow mode, how often they were written again afterwards. Read-only; filters narrow every part.
 * @param {*} ctx
 * @param {LessonFilters} [filters]
 */
export function lessonList(ctx, filters = {}) {
  return ensureFresh(ctx) ? list(ctx, filters) : withReadOnlySnapshot(ctx, () => list(ctx, filters));
}

/** @param {*} ctx @param {LessonFilters} filters */
function list(ctx, { project, note, unprocessed = false, since }) {
  const wantedProject = project === undefined ? undefined : projectId(ctx, project);
  const wantedNote = note === undefined ? undefined : resolve(ctx, 'note', note).path;
  const titles = new Map();
  const items = journalLessons(ctx, { unprocessed, since }, titles)
    .filter((item) => (wantedProject === undefined || item.project === wantedProject)
      && (wantedNote === undefined || item.notes.includes(wantedNote)));
  const groups = repeatGroups(items);
  groups.forEach((group, at) => { for (const index of group) items[index].repeat = at + 1; });
  const byNote = new Map();
  for (const item of items) {
    for (const path of item.notes) {
      const seen = byNote.get(path) ?? { path, count: 0, lastSeen: item.date };
      seen.count++;
      if (item.date > seen.lastSeen) seen.lastSeen = item.date;
      byNote.set(path, seen);
    }
  }
  const notes = [...byNote.values()].map((seen) => ({ ...seen, title: titles.get(seen.path) ?? null }))
    .sort((a, b) => b.count - a.count || b.lastSeen.localeCompare(a.lastSeen) || a.path.localeCompare(b.path));
  const repeats = groups.map((group, at) => ({ group: at + 1,
    entries: group.map((index) => ({ path: items[index].path, line: items[index].line, date: items[index].date })) }));
  const support = supportOf(items);
  const records = readUsage(ctx);
  const selected = selections(records);
  const afterEntries = new Set();
  // With a filter on entries, a lesson none of the remaining entries supports is left out.
  const narrowed = wantedProject !== undefined || unprocessed || since !== undefined;
  const lessons = noteCatalog(ctx).filter((lesson) => wantedNote === undefined || lesson.note === wantedNote)
    .map((lesson) => {
      const seen = support.get(lesson.ref);
      const usage = selected.get(lesson.ref);
      // Entries linked to the lesson on a later local day than its first selection.
      const firstDay = usage ? dayOf(new Date(usage.first)) : null;
      const after = firstDay ? (seen?.entries ?? []).filter((entry) => entry.date > firstDay) : [];
      for (const entry of after) afterEntries.add(entry);
      return { ref: lesson.ref, note: lesson.note, id: lesson.id, line: lesson.line, title: lesson.title,
        text: lesson.text, support: seen?.support ?? 0, lastSeen: seen?.lastSeen ?? null,
        projects: [...(seen?.projects ?? [])].sort(), selected: usage?.count ?? 0, after: after.length };
    })
    .filter((lesson) => !narrowed || lesson.support > 0).sort(bySupport);
  const used = lessons.filter((lesson) => lesson.selected > 0);
  const usedRefs = new Set(used.map((lesson) => lesson.ref));
  const usage = selected.size ? {
    selections: records.filter((record) => record.lessons.some((ref) => usedRefs.has(ref))).length,
    lessons: used.length, repeated: used.filter((lesson) => lesson.after > 0).length, entries: afterEntries.size,
  } : null;
  return { items: items.map((item) => ({ repeat: null, ...item })), notes, repeats, lessons, usage };
}

/**
 * Existing lessons that say much the same as `text`, best first: the share of the shorter word set found in the
 * other. A lesson must share at least two words with the text (or all of a shorter text's words).
 * @param {*} ctx @param {string} text @param {{ limit?: number }} [options]
 */
export function lessonMatch(ctx, text, { limit = 5 } = {}) {
  const words = lessonWords(text);
  if (!words.size) return [];
  return catalog(ctx).map((lesson) => {
    const own = lessonWords(lesson.text);
    let shared = 0;
    for (const word of words) if (own.has(word)) shared++;
    return { lesson, shared, score: own.size ? shared / Math.min(words.size, own.size) : 0 };
  }).filter(({ shared }) => shared >= Math.min(2, words.size))
    .sort((a, b) => b.score - a.score || bySupport(a.lesson, b.lesson)).slice(0, limit)
    .map(({ lesson, score }) => ({ ref: lesson.ref, note: lesson.note, id: lesson.id, line: lesson.line,
      title: lesson.title, text: lesson.text, support: lesson.support, lastSeen: lesson.lastSeen,
      score: Math.round(score * 100) / 100 }));
}

// Lessons in order until the next one would pass the character budget; each counts at most `textMax` characters.
function withinBudget(lessons) {
  const kept = [];
  let used = 0;
  for (const lesson of lessons) {
    const size = Math.min(lesson.text.length, SELECTION.textMax);
    if (used + size > SELECTION.budget) break;
    used += size;
    kept.push(lesson);
  }
  return kept;
}

const safeProject = (ctx, ref) => {
  if (typeof ref !== 'string' || !ref.trim()) return null;
  try { return projectId(ctx, ref); } catch { return null; }
};

/**
 * The lessons `card claim` would show for a card: supported lessons that match its project (the projects of their
 * journal entries), its tags (the note's tags) or its title words; ranked by matches (a project match counts two),
 * then support; at most five, within the budget.
 */
export function selectForCard(ctx, card) {
  const project = safeProject(ctx, card.data?.project);
  const tags = tagSet(card.data?.tags);
  const words = lessonWords(String(card.title ?? ''));
  return withinBudget(catalog(ctx).filter((lesson) => lesson.support > 0).map((lesson) => {
    const own = lessonWords(lesson.text);
    const score = (project !== null && lesson.projects.has(project) ? 2 : 0)
      + [...tags].filter((tag) => lesson.tags.has(tag)).length + [...words].filter((word) => own.has(word)).length;
    return { lesson, score };
  }).filter(({ score }) => score > 0).sort((a, b) => b.score - a.score || bySupport(a.lesson, b.lesson))
    .slice(0, SELECTION.claim).map(({ lesson }) => lesson));
}

/**
 * The lessons `cairn context` would show: for each project in turn, its three best-supported lessons (a lesson
 * counts for a project when one of its entries belongs to it), each lesson once, within the budget.
 * @param {*} ctx @param {string[]} projects project ids
 */
export function selectForProjects(ctx, projects) {
  const lessons = catalog(ctx).filter((lesson) => lesson.support > 0).sort(bySupport);
  const taken = new Set();
  const picked = [];
  for (const project of projects) {
    for (const lesson of lessons.filter((item) => item.projects.has(project) && !taken.has(item.ref))
      .slice(0, SELECTION.context)) {
      taken.add(lesson.ref);
      picked.push(lesson);
    }
  }
  return withinBudget(picked);
}

/** Appends one selection to the usage log. Lines are short and appended in one write. */
function logSelection(ctx, record) {
  // Locked so a `restore --replace` never runs into an append; reads log too, so the lock needs its own write mode.
  retryWhileLocked(() => withLock({ ...ctx, mode: 'write' }, '_usage', () => {
    fs.mkdirSync(checkedPath(ctx.root, '.cairn/lessons'), { recursive: true, mode: 0o700 });
    const fd = openForAppend(ctx.root, USAGE_LOG);
    try {
      fs.writeFileSync(fd, `${JSON.stringify({ v: 1, ts: ctx.clock.now().toISOString(), actor: ctx.actor ?? null,
        mode: 'shadow', ...record })}\n`);
    } finally {
      fs.closeSync(fd);
    }
  }), { budgetMs: 500 });
}

/** The usage log's records, oldest first; unreadable lines are skipped. */
export function readUsage(ctx) {
  let text;
  try {
    text = readChecked(ctx.root, USAGE_LOG, 'utf8');
  } catch (error) {
    if (!fs.isFilesystemError(error) && error.code !== 'unsafe_path') throw error;
    ctx.warnings ??= [];
    if (!ctx.warnings.includes('lesson_log_unreadable')) ctx.warnings.push('lesson_log_unreadable');
    return [];
  }
  if (!text) return [];
  return text.split('\n').flatMap((line) => {
    let record;
    try { record = JSON.parse(line); } catch { return []; }
    return record?.v === 1 && typeof record.ts === 'string' && Number.isFinite(Date.parse(record.ts))
      && Array.isArray(record.lessons) && record.lessons.every((ref) => typeof ref === 'string') ? [record] : [];
  });
}

// Per lesson: how many selections named it and the timestamp of the earliest selection.
function selections(records) {
  const byRef = new Map();
  for (const record of records) {
    const time = Date.parse(record.ts);
    for (const ref of new Set(record.lessons)) {
      const seen = byRef.get(ref) ?? { count: 0, first: time };
      seen.count++;
      if (time < seen.first) seen.first = time;
      byRef.set(ref, seen);
    }
  }
  return byRef;
}

/**
 * Shadow mode for `card claim`: logs the lessons the claim would show and adds nothing to its output. Does nothing
 * unless `lessons.mode` is `shadow`. Returns the logged refs.
 */
export function shadowClaim(ctx, cardRef) {
  if (lessonsMode(ctx.config) !== 'shadow') return [];
  const card = resolve(ctx, 'card', cardRef);
  const lessons = selectForCard(ctx, card).map((lesson) => lesson.ref);
  if (lessons.length) {
    logSelection(ctx, { source: 'claim', card: card.id ?? card.ref ?? card.path,
      project: safeProject(ctx, card.data?.project), lessons });
  }
  return lessons;
}

/**
 * Shadow mode for `cairn context`: logs the lessons the context would show for the selected project, or for every
 * active project, and adds nothing to the output. Does nothing unless `lessons.mode` is `shadow`.
 */
export function shadowContext(ctx, project) {
  if (lessonsMode(ctx.config) !== 'shadow') return [];
  const projects = project === undefined ? listEntities(ctx, 'project')
    .filter((item) => (item.data.status ?? 'active') === 'active') : [resolve(ctx, 'project', project)];
  const ids = projects.map((item) => safeProject(ctx, item.id ?? item.ref)).filter(Boolean);
  const lessons = selectForProjects(ctx, ids).map((lesson) => lesson.ref);
  if (lessons.length) logSelection(ctx, { source: 'context', ...(project === undefined ? {} : { project: ids[0] }),
    lessons });
  return lessons;
}
