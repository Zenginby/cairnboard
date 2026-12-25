import { basename } from 'node:path';
import { CairnError } from './errors.mjs';
import { parseFile, setFields, sectionRange, appendToSection } from './frontmatter.mjs';
import { readCanonical, physicalPatch, destination, isRawPath } from './schema.mjs';
import { ensureFresh, journalEntries } from './index.mjs';
import { sectionTitle, visibleLines, JOURNAL_TIME_MARK } from './links.mjs';
import { write } from './store.mjs';
import { localDate, validateDate, resolve, list as entityList } from './entity.mjs';

const invalid = (message) => new CairnError('validation', message);
const types = ['decision', 'discovery', 'pitfall', 'lesson'];
const line = (value) => typeof value === 'string' && value.trim() && !/[\r\n]/u.test(value);
const SUMMARY_MAX = 2000;

// A job's project link: one HTML comment line right under its `## title · label` heading. It moves with the section,
// reads as plain Markdown, renders as nothing and leaves the heading and the item lines alone.
const PROJECT_MARK = /^<!--[\t ]*cairn:project[\t ]+([^\s<>]+)[\t ]*-->[\t ]*$/u;
const projectMark = (id) => `<!-- cairn:project ${id} -->`;

function timeIn(content) {
  const value = content.match(JOURNAL_TIME_MARK)?.[1].trim();
  if (value?.length !== 20) return undefined;
  const date = new Date(value);
  // Date parsing can normalize impossible days and 24:00; only accept an exact UTC round trip.
  if (Number.isFinite(date.getTime()) && date.toISOString() === value.replace(/Z$/u, '.000Z')) return value;
}

// A keyed entry (#78): the items of one `journal add --key` call between two comment lines, so a retried call finds
// and replaces them instead of adding them again. The key is unique within its day and stays in its job.
const KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const KEY_START = /^<!--[\t ]*cairn:key[\t ]+(\S+?)[\t ]*-->[\t ]*$/u;
const KEY_END = /^<!--[\t ]*\/cairn:key[\t ]+(\S+?)[\t ]*-->[\t ]*$/u;
const keyStart = (key) => `<!-- cairn:key ${key} -->`;
const keyEnd = (key) => `<!-- /cairn:key ${key} -->`;

/** Whether a line is a keyed entry's start or end comment, which readers hide like the project mark. */
export const isKeyMark = (content) => KEY_START.test(content) || KEY_END.test(content);

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/u;
const unclosedItem = () => invalid('Journal items with a key must close every code block they open.');

// The fence still open after this line, or null.
export function nextFence(content, fence) {
  const marker = content.match(FENCE);
  if (fence) {
    return marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim() ? null : fence;
  }
  return marker && (marker[1][0] === '~' || !marker[2].includes('`')) ? marker[1] : null;
}

// Put a leading code block on a continuation line with its code indentation intact.
function leadingCodeBlock(lines) {
  const fence = nextFence(lines[0], null);
  if (!fence) return lines;
  const end = lines.findIndex((content, index) => index > 0 && nextFence(content, fence) === null);
  if (end < 0) throw unclosedItem();
  const indent = lines[0].indexOf(fence);
  const code = lines.slice(1, end).map((content) => content.slice(Math.min(indent, content.match(/^ */u)[0].length)));
  // Removing the opener's indentation can expose a fence-shaped line inside the code.
  let width = fence.length;
  for (const content of code) {
    const marker = content.match(FENCE);
    if (marker?.[1][0] === fence[0] && !marker[2].trim()) width = Math.max(width, marker[1].length + 1);
  }
  const delimiter = fence[0].repeat(width);
  return ['', delimiter + lines[0].slice(indent + fence.length), ...code, delimiter, ...lines.slice(end + 1)];
}

/**
 * The keyed block for `key` in a journal file's text, outside fenced blocks: `start` is the offset of its start line,
 * `inner` and `innerEnd` bound the item lines between the two comments. Null when the key is not there.
 */
function keyBlock(text, key) {
  const file = parseFile(text);
  let found = null;
  let open = null;
  let fence = null;
  let at = file.bodyStart;
  while (at < text.length) {
    const end = text.indexOf('\n', at);
    const next = end < 0 ? text.length : end + 1;
    const content = text.slice(at, end < 0 ? text.length : end).replace(/\r$/u, '');
    const wasFenced = fence !== null;
    fence = nextFence(content, fence);
    if (wasFenced || fence) { at = next; continue; }
    if (open) {
      if (KEY_END.exec(content)?.[1] === key) {
        if (found) throw invalid('Journal key appears more than once.');
        found = { start: open.start, inner: open.inner, innerEnd: at };
        open = null;
      } else if (/^#{1,2}[\t ]/u.test(content) || KEY_START.test(content)) {
        throw invalid('Journal key block is not closed.');
      }
    } else if (KEY_START.exec(content)?.[1] === key) {
      if (found) throw invalid('Journal key appears more than once.');
      open = { start: at, inner: next };
    }
    at = next;
  }
  // Everything after an unclosed fence reads as code, so a key written there could not be found again.
  if (fence) throw invalid('Journal day has an unclosed code block; a keyed entry cannot be found in it safely.');
  if (open) throw invalid('Journal key block is not closed.');
  return found;
}

// The section's project mark: the first non-blank line after the heading, when it is one.
function markIn(text, range) {
  const eol = text.indexOf('\n', range[0]);
  let at = eol < 0 ? range[1] : eol + 1;
  while (at < range[1]) {
    const end = text.indexOf('\n', at);
    const stop = end < 0 || end > range[1] ? range[1] : end;
    const content = text.slice(at, stop).replace(/\r$/u, '');
    if (content.trim()) {
      const match = content.match(PROJECT_MARK);
      return match ? { id: match[1] } : null;
    }
    at = stop + 1;
  }
  return null;
}

/**
 * For a journal file's text, a function from a line number to the project id of the job (`## ` section) that holds
 * the line, or null. Line numbers count from the top of the file, as the index stores entry lines. A link counts only
 * as the first non-blank line under the heading, as in `sections`; a fenced block there means no link.
 */
export function projectAt(text) {
  const jobs = [];
  let current = null;
  let previous = 0;
  for (const { content, line } of visibleLines(text)) {
    // A gap in the visible line numbers is a fenced block, which ends the place where a link may stand.
    if (current?.open && line !== previous + 1) current.open = false;
    previous = line;
    if (sectionTitle(content) !== null) {
      current = { line, project: null, open: true };
      jobs.push(current);
    } else if (/^#[\t ]/u.test(content)) {
      current = { line, project: null, open: false };
      jobs.push(current);
    } else if (current?.open && content.trim()) {
      current.project = content.match(PROJECT_MARK)?.[1] ?? null;
      current.open = false;
    }
  }
  return (line) => jobs.findLast((job) => job.line < line)?.project ?? null;
}

function splitHeading(heading) {
  const parts = heading.split(/\s·\s/u).map((part) => part.trim());
  return parts.length > 1 ? { title: parts.slice(0, -1).join(' · '), label: parts.at(-1) }
    : { title: heading, label: null };
}

/**
 * Each `## ` job of a journal day's body (the text after the frontmatter), in file order, with its project id or
 * null. The link is read as it is written (markIn): only when it is the first non-blank line under the heading, so a
 * fenced block there means no link, and headings inside fences are not jobs. The optional time comes right after
 * the link or in its place when unlinked.
 */
export function sections(body) {
  const found = [];
  let current = null;
  let fence = null;
  for (const content of body.split(/\r?\n/u)) {
    const wasFenced = fence !== null;
    fence = nextFence(content, fence);
    if (wasFenced || fence) {
      if (current) current.open = false;
      continue;
    }
    const heading = content.match(/^##[\t ]+(.*?)[\t ]*$/u);
    if (heading) {
      current = { ...splitHeading(heading[1]), project: null, open: true };
      found.push(current);
      continue;
    }
    if (/^#[\t ]/u.test(content)) { current = null; continue; }
    if (!current?.open || !content.trim()) continue;
    const mark = content.match(PROJECT_MARK);
    if (mark && current.project === null) {
      current.project = mark[1];
      continue;
    }
    const time = timeIn(content);
    if (time !== undefined) current.time = time;
    current.open = false;
  }
  return found.map(({ open, ...section }) => section);
}

export function projectId(ctx, ref) {
  if (!line(ref)) throw invalid('Invalid journal project.');
  const project = resolve(ctx, 'project', ref.trim());
  if (project.id === null) throw invalid('The project needs an id before a journal job can link to it.');
  return project.id;
}

function summaryValue(summary) {
  if (summary === undefined) return undefined;
  if (typeof summary !== 'string' || /[\r\n]/u.test(summary)) throw invalid('Journal summary must be one line.');
  const value = summary.trim();
  if (value.length > SUMMARY_MAX) throw invalid(`Journal summary must be at most ${SUMMARY_MAX} characters.`);
  return value;
}

export function addEntry(ctx, { date = localDate(ctx), title, label, entries, project, summary, key }, opts = {}) {
  validateDate(date);
  if (key !== undefined && (typeof key !== 'string' || !KEY.test(key))) {
    throw invalid('Journal key must be 1 to 128 letters, digits, dots, colons, dashes or underscores.');
  }
  const summaryText = summaryValue(summary);
  // A summary alone sets the day's summary and adds no job; anything else needs a job title.
  const jobless = title === undefined && summaryText !== undefined && project === undefined && key === undefined
    && label === undefined && Array.isArray(entries) && !entries.length;
  if (!jobless && (!line(title) || (label !== undefined && !line(label)) || !Array.isArray(entries))) {
    throw invalid('Invalid journal entry.');
  }
  const projectRef = project === undefined ? null : projectId(ctx, project);
  const lines = entries.map(({ type, text }) => {
    if ((type !== null && !types.includes(type)) || typeof text !== 'string' || !text.trim()) throw invalid('Invalid journal item.');
    const labels = ctx.schema.entryTypes[type] ?? [];
    const name = labels[ctx.config.language === 'tr' ? 0 : 1] ?? labels[0];
    if (type !== null && !line(name)) throw invalid('Missing journal item label.');
    const body = text.replace(/\r\n|\r/gu, '\n').split('\n');
    const content = key === undefined ? body : leadingCodeBlock(body);
    return `- ${type === null ? '' : `**${name}:** `}${content.join('\n  ')}`;
  });
  if (key !== undefined && lines.flatMap((value) => value.split('\n'))
    .reduce((fence, content) => nextFence(content, fence), null)) {
    throw unclosedItem();
  }
  const path = destination(ctx.schema, 'journal', null, date);
  if (isRawPath(ctx.schema, path)) throw invalid('Raw sources cannot be journals.');
  const originalHeading = title + (label === undefined ? '' : ` · ${label}`);
  const heading = key === undefined ? originalHeading
    : title.trim() + (label === undefined ? '' : ` · ${label.trim()}`);
  /** @type {'added'|'updated'|'unchanged'|undefined} */
  let keyed;
  const written = write(ctx, { ...opts, path, target: `@${path.slice(0, -3)}`, op: 'journal.add',
    skipUnchanged: key !== undefined, apply: (before) => {
    let text = before ?? '';
    const file = parseFile(text);
    if (file.error) throw invalid(file.error);
    const data = readCanonical(ctx.schema, file.data);
    const fields = { ...(data.date === undefined ? { date } : {}),
      // An empty summary removes the field (undefined deletes the key); an unchanged one writes nothing.
      ...(summaryText === undefined || (summaryText || undefined) === data.summary ? {}
        : { summary: summaryText || undefined }) };
    const patch = physicalPatch(ctx.schema, file.data, fields);
    if (data.date !== undefined && data.date !== date) throw invalid('Journal date does not match its path.');
    if (Object.keys(patch).length) text = setFields(text, patch);
    if (jobless) return text;
    let range = sectionRange(text, heading);
    const found = key === undefined ? null : keyBlock(text, key);
    if (found) {
      const hasKey = (section) => section && found.start >= section[0] && found.start < section[1];
      // Older headings could retain spaces between the title and separator.
      const previousHeading = originalHeading.trim();
      if (!hasKey(range) && previousHeading !== heading) range = sectionRange(text, previousHeading);
      if (!hasKey(range)) throw invalid('This journal key belongs to another job.');
    }
    const added = key === undefined || found ? lines : [keyStart(key), ...lines, keyEnd(key)];
    if (key !== undefined) keyed = found ? 'updated' : 'added';
    if (projectRef !== null) {
      const mark = range ? markIn(text, range) : null;
      if (mark && mark.id !== projectRef) throw invalid('This journal job is linked to another project.');
      if (range && !mark) {
        // Under the heading line of an existing job that has no link yet.
        const eol = text.indexOf('\n', range[0]);
        const newline = parseFile(text).eol;
        text = eol < 0 ? `${text}${newline}${newline}${projectMark(projectRef)}${newline}`
          : `${text.slice(0, eol + 1)}${newline}${projectMark(projectRef)}${newline}${text.slice(eol + 1)}`;
      }
    }
    if (!range) {
      const time = ctx.clock.now().toISOString().replace(/\.\d{3}Z$/u, 'Z');
      const marks = projectRef === null ? [] : [projectMark(projectRef)];
      marks.push(`<!-- cairn:time ${time} -->`);
      return appendToSection(text, heading, added.length ? [...marks, '', ...added] : marks);
    }
    if (found) {
      // Found again, since a project mark written above moves the offsets.
      const block = keyBlock(text, key);
      const newline = parseFile(text).eol;
      const items = lines.map((value) => value.replace(/\n/gu, newline) + newline).join('');
      const replaced = text.slice(0, block.inner) + items + text.slice(block.innerEnd);
      if (replaced === before) keyed = 'unchanged';
      return replaced;
    }
    return appendToSection(text, heading, added);
  } });
  return key === undefined ? written : { ...written, keyed };
}

export function show(ctx, date = localDate(ctx)) {
  validateDate(date);
  try {
    return resolve(ctx, 'journal', `@${destination(ctx.schema, 'journal', null, date).slice(0, -3)}`);
  } catch (error) {
    if (error instanceof CairnError && error.code === 'not_found') error.details = { ...error.details, ref: date };
    throw error;
  }
}

/** @param {*} ctx @param {{ month?: string }} [filters] */
export function list(ctx, { month } = {}) {
  if (month !== undefined && (typeof month !== 'string' || !/^\d{4}-(?:0[1-9]|1[0-2])$/u.test(month))) throw invalid('Invalid month.');
  return entityList(ctx, 'journal').filter((item) => month === undefined || String(item.data.date ?? basename(item.path, '.md')).startsWith(`${month}-`));
}

export function entries(ctx, filters = {}) {
  if (filters.since !== undefined) validateDate(filters.since);
  if (filters.type !== undefined && !types.includes(filters.type)) throw invalid('Invalid journal item type.');
  ensureFresh(ctx);
  return journalEntries(ctx, filters);
}
