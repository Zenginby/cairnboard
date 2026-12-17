import { lessonList } from '../../core/lessons.mjs';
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
  const { items, notes, repeats } = lessonList(ctx, { project: opts.project, note: opts.note,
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
        notes: item.notes.map((path) => clean(path, opts)), repeat: item.repeat },
      content: { title: field(item.section, opts), label: item.label === null ? null : field(item.label, opts),
        text: outsideText(item.text, at(item), output) } })),
    notes: notes.map((note) => ({ path: clean(note.path, opts),
      title: note.title === null ? null : field(note.title, opts), count: note.count, lastSeen: note.lastSeen })),
    repeats: repeats.map((group) => ({ group: group.group,
      entries: group.entries.map((entry) => ({ path: clean(entry.path, opts), line: entry.line,
        date: entry.date })) })),
  };
  return { data, warnings, human: lessonHuman };
}

/** Plain view: each entry's evidence line and marked text, then the notes the entries link to, then repeats. */
export function lessonHuman(data) {
  if (!data.items.length) return 'No lessons match.';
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
  return lines.join('\n').trimEnd();
}
