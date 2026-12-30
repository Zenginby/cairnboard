import { basename } from 'node:path';
import { validateDate } from '../core/dates.mjs';
import { parseFile } from '../core/frontmatter.mjs';
import { rows } from '../core/index.mjs';
import { sections } from '../core/journal.mjs';
import { readFile } from '../core/store.mjs';
import { oneLine, stripHidden } from '../core/text.mjs';

export function journalDate(row) {
  for (const date of [row.data.date, basename(row.path, '.md')]) {
    try { validateDate(date); return date; } catch { /* Try the filename before giving up. */ }
  }
  return null;
}

export function heatCuts(counts) {
  if (counts.length < 8) return [2, 5, 9];
  const sorted = counts.toSorted((a, b) => a - b);
  return [1, 2, 3].map((k) => sorted[Math.ceil(sorted.length * k / 4) - 1]);
}

export function heatLevel(jobs, cuts) {
  return 1 + cuts.filter((cut) => jobs > cut).length;
}

const TITLE_CACHE_LIMIT = 512;
const titlesByFile = new Map();

function journalTitles(ctx, row) {
  const key = JSON.stringify([ctx.root, row.path]);
  const cached = titlesByFile.get(key);
  if (row.revision && cached?.revision === row.revision && !row.badEncoding) return cached.titles;
  titlesByFile.delete(key);
  if (row.badEncoding) return null;
  try {
    const file = readFile(ctx, row.path);
    if (!file) return null;
    const parsed = parseFile(file.text);
    if (parsed.error) return null;
    const titles = sections(parsed.body).map(({ title }) => oneLine(stripHidden(title).text));
    titlesByFile.set(key, { revision: file.revision, titles });
    if (titlesByFile.size > TITLE_CACHE_LIMIT) titlesByFile.delete(titlesByFile.keys().next().value);
    return titles;
  } catch {
    return null;
  }
}

const dayMs = 86_400_000;
const isoDate = (ms) => new Date(ms).toISOString().slice(0, 10);
const descending = (a, b) => a < b ? 1 : a > b ? -1 : 0;

export function homeJournal(ctx, today) {
  const dated = rows(ctx, 'journal').flatMap((row) => {
    const date = journalDate(row);
    return date === null ? [] : [{ row, date }];
  });
  const journalCount = new Set(dated.map(({ date }) => date)).size;
  const midnight = Date.parse(`${today}T00:00:00Z`);
  const monday = midnight - (new Date(midnight).getUTCDay() + 6) % 7 * dayMs;
  const start = monday - 28 * dayMs;
  const oldest = isoDate(midnight - 83 * dayMs);
  const newestFirst = dated.filter(({ date }) => date <= today)
    .sort((a, b) => descending(a.date, b.date) || descending(a.row.path, b.row.path));
  const counts = new Map();
  const recent = new Map();
  let unreadable = false;
  for (const { date, row } of newestFirst) {
    if (date < oldest && recent.size === 2 && !recent.has(date)) break;
    const titles = journalTitles(ctx, row);
    if (!titles) {
      unreadable = true;
      continue;
    }
    if (date >= oldest) counts.set(date, (counts.get(date) ?? 0) + titles.length);
    if (!recent.has(date) && recent.size < 2) recent.set(date, { date, jobs: [], total: 0 });
    const day = recent.get(date);
    if (day) {
      const remaining = 6 - day.jobs.length;
      if (remaining > 0) day.jobs.push(...titles.slice(-remaining).reverse());
      day.total += titles.length;
    }
  }
  const cuts = heatCuts([...counts.values()]);
  const days = Array.from({ length: 35 }, (_, i) => {
    const date = isoDate(start + i * dayMs);
    const jobs = counts.get(date) ?? null;
    return { date, jobs, level: jobs === null ? 0 : heatLevel(jobs, cuts),
      today: date === today, future: date > today };
  });
  return { days, recent: [...recent.values()], journalCount, warnings: unreadable ? ['journal_unreadable'] : [] };
}
