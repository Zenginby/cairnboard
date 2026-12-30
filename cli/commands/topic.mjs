import { listCards } from '../../core/card.mjs';
import { resolve } from '../../core/entity.mjs';
import { CairnError } from '../../core/errors.mjs';
import { cardTopic, findTopic, NO_TOPIC, readTopics, unknownTopic } from '../../core/topic-names.mjs';
import { addTopic, removeTopic, renameTopic, topicCounts } from '../../core/topic.mjs';
import { readOptions } from '../options.mjs';
import { table } from '../output.mjs';
import { mutation, mutationOptions, selectedProject } from './write.mjs';

function projectRef(opts) {
  const ref = selectedProject(opts);
  if (!ref) throw new CairnError('usage', 'Choose a project with --project.');
  return ref;
}

export function topicFilter(ctx, opts) {
  const selected = resolve(ctx, 'project', projectRef(opts));
  const project = `@${selected.path}`;
  const topics = readTopics(selected.data.topics);
  const wanted = cardTopic([], opts.topic);
  if (!wanted) return { project, topic: NO_TOPIC };
  const match = findTopic(topics, opts.topic);
  if (match) return { project, topic: match.key };
  const topic = wanted.key;
  // An unknown key can survive on finished cards even after it disappears from topic list.
  if (!listCards(ctx, { project, topic, includeDone: true }).length) {
    throw unknownTopic(topics, topic);
  }
  return { project, topic };
}

function list(ctx, args, opts) {
  const project = resolve(ctx, 'project', projectRef(opts));
  const { topics, none } = topicCounts(ctx, project);
  const rows = [...topics, { key: NO_TOPIC, label: '', known: true, ...none }];
  const display = ({ known, label }) => known ? label : `${label} (not in the project)`;
  if (opts.compact) {
    const items = rows.map((row) => `${row.key}\t${display(row)}\t${row.todo}/${row.doing}/${row.done}`);
    return { data: { items } };
  }
  const data = { project: { id: project.id, title: project.title }, items: topics, none };
  return { data, human: () => table([
    ['Key', 'Topic', 'To do', 'Doing', 'Done'],
    ...rows.map((row) => [row.key, display(row), String(row.todo), String(row.doing), String(row.done)]),
  ]).join('\n') };
}

function edit(change) {
  return (ctx, args, opts) => {
    const ref = projectRef(opts);
    const changed = change(ctx, ref, ...args, mutationOptions(opts));
    const result = mutation(ctx, changed, opts);
    return { ...result, data: { ...result.data, topic: changed.topic, cards: changed.cards } };
  };
}

export function topicCommands({ string }) {
  const base = { mode: 'write', needsData: true, dangerous: false, options: {} };
  return [
    { ...base, name: 'topic list', summary: 'List topics and card counts.', args: [], mode: 'read',
      options: readOptions, run: list },
    { ...base, name: 'topic add', summary: 'Add a project topic.', args: ['<label>'], run: edit(addTopic) },
    { ...base, name: 'topic rename', summary: 'Rename a project topic.',
      args: ['<topic>', '<label>'], run: edit(renameTopic) },
    { ...base, name: 'topic rm', summary: 'Remove a project topic.', args: ['<topic>'], run: edit(removeTopic) },
  ];
}
