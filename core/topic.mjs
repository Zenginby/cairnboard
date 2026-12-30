import { effectiveColumn, listCards } from './card.mjs';
import { resolve, update } from './entity.mjs';
import { CairnError } from './errors.mjs';
import {
  cardTopic, findTopic, readTopics, topicKey, topicsField, unknownTopic, withLabel, withoutTopic, withTopic,
} from './topic-names.mjs';

const emptyCounts = () => ({ todo: 0, doing: 0, done: 0 });

function projectCards(ctx, project, cards) {
  return listCards(ctx, { project: `@${project.path}`, includeDone: true }, cards);
}

export function topicCounts(ctx, project, cards) {
  const current = resolve(ctx, 'project', `@${project.path}`);
  return countTopics(ctx, readTopics(current.data.topics), projectCards(ctx, current, cards));
}

function countTopics(ctx, names, cards) {
  const topics = names.map((topic) => ({ ...topic, known: true, ...emptyCounts() }));
  const byKey = new Map(topics.map((topic) => [topic.key, topic]));
  const unknown = [], none = emptyCounts();
  for (const card of cards) {
    const { role, hidden } = effectiveColumn(ctx.config, card);
    if (hidden || !Object.hasOwn(none, role)) continue;
    const topic = cardTopic(names, card.data.topic);
    if (!topic) {
      none[role]++;
      continue;
    }
    if (!byKey.has(topic.key)) {
      const row = { ...topic, ...emptyCounts() };
      byKey.set(topic.key, row);
      unknown.push(row);
    }
    byKey.get(topic.key)[role]++;
  }
  const open = unknown.filter(({ todo, doing }) => todo + doing > 0);
  open.sort((a, b) => a.key.localeCompare(b.key));
  return { topics: [...topics, ...open], none };
}

export function usedKeys(ctx, project) {
  const keys = new Set();
  for (const card of projectCards(ctx, project)) {
    const topic = cardTopic([], card.data.topic);
    if (!topic) continue;
    keys.add(topic.key);
    const slug = topicKey(topic.key);
    if (slug) keys.add(slug);
  }
  return keys;
}

export function openCardsOf(ctx, project, key) {
  return listCards(ctx, { project: `@${project.path}`, topic: key })
    .filter((card) => ['todo', 'doing'].includes(effectiveColumn(ctx.config, card).role))
    .map(({ id, ref, title }) => ({ id, ref, title }));
}

function editTopic(ctx, projectRef, opts, edit) {
  const project = resolve(ctx, 'project', projectRef);
  let topic, cards;
  const result = update(ctx, 'project', projectRef, {}, { ...opts, derive(data) {
    const names = readTopics(data.topics);
    const change = edit(names, project);
    topic = change.topic;
    // Count against the new list for additions and the old one for removals.
    const topics = change.topics.length > names.length ? change.topics : names;
    const counts = countTopics(ctx, topics, projectCards(ctx, project));
    const row = counts.topics.find(({ key }) => key === topic.key);
    cards = { open: row.todo + row.doing, done: row.done };
    return { topics: topicsField(change.topics) };
  } });
  return { ...result, topic, cards };
}

function requireTopic(topics, ref) {
  const topic = findTopic(topics, ref);
  if (!topic) throw unknownTopic(topics, ref);
  return topic;
}

export function addTopic(ctx, projectRef, label, opts = {}) {
  return editTopic(ctx, projectRef, opts, (topics, project) => withTopic(topics, label, usedKeys(ctx, project)));
}

export function renameTopic(ctx, projectRef, topicRef, label, opts = {}) {
  return editTopic(ctx, projectRef, opts, (topics) => {
    const { key } = requireTopic(topics, topicRef);
    const renamed = withLabel(topics, key, label);
    return { topics: renamed, topic: renamed.find((topic) => topic.key === key) };
  });
}

export function removeTopic(ctx, projectRef, topicRef, opts = {}) {
  return editTopic(ctx, projectRef, opts, (topics, project) => {
    const topic = requireTopic(topics, topicRef);
    const open = openCardsOf(ctx, project, topic.key);
    if (open.length) {
      const hint = open.slice(0, 5).map(({ id, ref }) => id ?? ref).join(', ');
      throw new CairnError('validation', 'Open cards still use this topic.', { reason: 'topic_in_use', hint });
    }
    return { topics: withoutTopic(topics, topic.key), topic };
  });
}
