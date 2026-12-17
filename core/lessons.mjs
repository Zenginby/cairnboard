import { entries as journalEntries, projectAt, projectId } from './journal.mjs';
import { outlinks, rowsByPath } from './index.mjs';
import { readFile } from './store.mjs';
import { resolve } from './entity.mjs';
import { foldTr } from './text.mjs';

// Journal entry types that record something learned (#144); decisions are not lessons.
export const LESSON_TYPES = Object.freeze(['discovery', 'pitfall', 'lesson']);
// Two entries are possible repeats when their word sets overlap this much (Jaccard index).
export const REPEAT_SIMILARITY = 0.6;
const MIN_WORDS = 3;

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

/**
 * Discoveries, pitfalls and lessons from the journal with their evidence (day, section, project, linked notes), a
 * per-note summary and groups of possible repeats. Read-only; filters narrow every part of the result.
 * @param {*} ctx
 * @param {{ project?: string, note?: string, unprocessed?: boolean, since?: string }} [filters]
 */
export function lessonList(ctx, { project, note, unprocessed = false, since } = {}) {
  const wantedProject = project === undefined ? undefined : projectId(ctx, project);
  const wantedNote = note === undefined ? undefined : resolve(ctx, 'note', note).path;
  const files = new Map();
  const file = (path) => {
    if (!files.has(path)) {
      // A link name resolves the same way wherever it stands, so one map per day file is enough.
      const targets = new Map(outlinks(ctx, path).filter((link) => link.target_path)
        .map((link) => [link.targetName, link.target_path]));
      files.set(path, { projectAt: projectAt(readFile(ctx, path)?.text ?? ''), targets });
    }
    return files.get(path);
  };
  const items = journalEntries(ctx, { unprocessed, since }).filter((entry) => LESSON_TYPES.includes(entry.type))
    .map((entry) => {
      const { projectAt: at, targets } = file(entry.path);
      const notes = [...new Set(entry.links.map((name) => targets.get(name)).filter(Boolean))].sort();
      return { date: entry.date, path: entry.path, line: entry.line, type: entry.type, section: entry.heading,
        label: entry.label ?? null, project: at(entry.line), processed: entry.processed, notes, text: entry.text };
    })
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
  const titles = new Map(rowsByPath(ctx, [...byNote.keys()]).map((row) => [row.path, row.title]));
  const notes = [...byNote.values()].map((seen) => ({ ...seen, title: titles.get(seen.path) ?? null }))
    .sort((a, b) => b.count - a.count || b.lastSeen.localeCompare(a.lastSeen) || a.path.localeCompare(b.path));
  const repeats = groups.map((group, at) => ({ group: at + 1,
    entries: group.map((index) => ({ path: items[index].path, line: items[index].line, date: items[index].date })) }));
  return { items: items.map((item) => ({ repeat: null, ...item })), notes, repeats };
}
