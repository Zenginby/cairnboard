import { CairnError } from '../../core/errors.mjs';
import { lessonList, lessonMatch } from '../../core/lessons.mjs';
import { oneLine } from '../../core/text.mjs';
import { clean, outsideText } from '../output.mjs';
import { outputOptions } from '../views.mjs';

const field = (value, opts) => oneLine(clean(typeof value === 'string' ? value : '', opts));

/**
 * `cairn lesson list`: journal discoveries, pitfalls and lessons with their evidence, a per-note summary and possible
 * repeats. Entry text is journal text an agent may have copied from a source, so it is marked as data (#46); section
 * titles stay one line and are not wrapped, as titles elsewhere.
 */
export function runLessons(ctx, args, opts) {
  const { items, notes, repeats, lessons, usage } = lessonList(ctx, { project: opts.project, note: opts.note,
    unprocessed: opts.unprocessed, since: opts.since });
  const warnings = [];
  const output = outputOptions(ctx, opts, warnings);
  const at = (item) => `${clean(item.path, opts)}:${item.line}`;
  if (opts.compact) {
    return { data: { items: items.map((item) => [item.date, item.type, item.project ?? '-', at(item),
      item.repeat === null ? '-' : `repeat ${item.repeat}`, field(item.section, opts)].join('\t')) }, warnings };
  }
  const data = {
    items: items.map((item) => ({ id: null, type: 'lesson', ref: clean(`@${item.path.slice(0, -3)}`, opts),
      path: clean(item.path, opts), revision: null,
      meta: { date: item.date, entry: item.type, line: item.line, project: item.project, processed: item.processed,
        notes: item.notes.map((path) => clean(path, opts)), lessons: item.lessons.map((ref) => clean(ref, opts)),
        repeat: item.repeat },
      content: { title: field(item.section, opts), label: item.label === null ? null : field(item.label, opts),
        text: outsideText(item.text, at(item), output) } })),
    notes: notes.map((note) => ({ path: clean(note.path, opts),
      title: note.title === null ? null : field(note.title, opts), count: note.count, lastSeen: note.lastSeen })),
    repeats: repeats.map((group) => ({ group: group.group,
      entries: group.entries.map((entry) => ({ path: clean(entry.path, opts), line: entry.line,
        date: entry.date })) })),
    lessons: lessons.map((lesson) => lessonItem(lesson, opts, output, { support: lesson.support,
      lastSeen: lesson.lastSeen, projects: lesson.projects, selected: lesson.selected, after: lesson.after })),
    usage,
  };
  return { data, warnings, human: lessonHuman };
}

// A lesson in a note as a JSON item. Its text may have been copied from a journal entry, so it is marked too (#46).
function lessonItem(lesson, opts, output, meta) {
  const ref = `${lesson.note}:${lesson.line}`;
  return { id: null, type: 'lesson', ref: clean(lesson.ref, opts), path: clean(lesson.note, opts), revision: null,
    meta: { block: lesson.id, line: lesson.line, ...meta },
    content: { title: lesson.title === null ? null : field(lesson.title, opts),
      text: outsideText(lesson.text, clean(ref, opts), output) } };
}

/**
 * `cairn lesson match <text>`: lessons in notes that already say what `text` says, best first, so an agent links a
 * new journal entry to one with `→ [[note#^d-id]]` instead of writing the lesson again.
 */
export function runLessonMatch(ctx, [text], opts) {
  const limit = opts.limit === undefined ? 5 : /^\d{1,2}$/u.test(opts.limit) ? Number(opts.limit) : NaN;
  if (!(limit >= 1 && limit <= 50)) throw new CairnError('validation', 'Invalid limit. Use 1 to 50.');
  const found = lessonMatch(ctx, text, { limit });
  const warnings = [];
  const output = outputOptions(ctx, opts, warnings);
  if (opts.compact) {
    return { data: { items: found.map((lesson) => [lesson.score, lesson.support, clean(lesson.ref, opts),
      lesson.title === null ? '-' : field(lesson.title, opts)].join('\t')) }, warnings };
  }
  const data = { items: found.map((lesson) => lessonItem(lesson, opts, output,
    { score: lesson.score, support: lesson.support, lastSeen: lesson.lastSeen })) };
  return { data, warnings, human: matchHuman };
}

/** Plain view of `lesson match`: score, support and link target, then the marked text. */
export function matchHuman(data) {
  if (!data.items.length) return 'No lesson matches.';
  return data.items.map((item) => [`${item.meta.score}  support ${item.meta.support}  [[${item.ref}]]`,
    item.content.text.replace(/\n$/u, ''), ''].join('\n')).join('\n').trimEnd();
}

/** Plain view: each entry's evidence line and marked text, then the notes the entries link to, then repeats. */
export function lessonHuman(data) {
  if (!data.items.length && !data.lessons.length) return 'No lessons match.';
  const lines = [];
  for (const item of data.items) {
    const evidence = [item.meta.date, item.meta.entry, item.meta.project ?? '-', `${item.path}:${item.meta.line}`,
      item.content.title, ...(item.meta.repeat === null ? [] : [`repeat ${item.meta.repeat}`])];
    lines.push(evidence.join('  '), item.content.text.replace(/\n$/u, ''));
    if (item.meta.notes.length) lines.push(`  Notes: ${item.meta.notes.join(', ')}`);
    lines.push('');
  }
  if (data.notes.length) {
    lines.push('Notes:');
    for (const note of data.notes) {
      lines.push(`  ${note.count}  last ${note.lastSeen}  ${note.path}${note.title ? `  ${note.title}` : ''}`);
    }
    lines.push('');
  }
  if (data.repeats.length) {
    lines.push('Possible repeats:');
    for (const group of data.repeats) {
      lines.push(`  ${group.group}: ${group.entries.map((entry) => `${entry.path}:${entry.line}`).join(', ')}`);
    }
    lines.push('');
  }
  if (data.lessons.length) {
    lines.push('Lessons in notes (support, last entry, block):');
    for (const lesson of data.lessons) {
      lines.push(`  ${lesson.meta.support}  last ${lesson.meta.lastSeen ?? '-'}  ${lesson.ref}`
        + (lesson.meta.selected ? `  selected ${lesson.meta.selected}, written again ${lesson.meta.after}` : ''));
    }
    lines.push('');
  }
  if (data.usage) {
    const { selections, lessons, repeated, entries } = data.usage;
    lines.push(`Shadow selections: ${selections}, naming ${lessons} ${lessons === 1 ? 'lesson' : 'lessons'}; `
      + `${repeated} written again later in ${entries} ${entries === 1 ? 'entry' : 'entries'}.`);
  }
  return lines.join('\n').trimEnd();
}
