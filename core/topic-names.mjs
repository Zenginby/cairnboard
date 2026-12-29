import { editDistance } from './edit-distance.mjs';
import { CairnError } from './errors.mjs';
import { foldTr, oneLine, slugify, stripHidden } from './text.mjs';

export const NO_TOPIC = 'none';
export const TOPIC_LABEL_MAX = 60;
export const TOPICS_MAX = 50;

function display(value) {
  if (value == null) return '';
  let text;
  try {
    text = typeof value === 'string' ? value : JSON.stringify(value);
  } catch {
    return '';
  }
  return stripHidden(oneLine(text)).text.trim();
}

export function topicKey(text) {
  if (!/[a-z0-9]/.test(foldTr(text))) return null;
  const slug = slugify(text);
  return /^\d+$/.test(slug) ? `topic-${slug}` : slug;
}

function numberedKey(topics) {
  let n = topics.length + 1;
  while (topics.some(({ key }) => key === `topic-${n}`)) n++;
  return `topic-${n}`;
}

export function readTopics(value) {
  if (!value || typeof value !== 'object') return [];
  const topics = [];
  const list = Array.isArray(value);
  const seen = {};
  for (const [field, raw] of Object.entries(value)) {
    if (list && typeof raw !== 'string' && typeof raw !== 'number') continue;
    const name = display(list ? raw : field);
    if (!name) continue;
    // A stored numeric key can exceed slugify's limit by the length of the prefix.
    const key = !list && /^topic-\d+$/.test(name) ? name : topicKey(name) ?? numberedKey(topics);
    if (key === NO_TOPIC || Object.hasOwn(seen, key)) continue;
    seen[key] = true;
    topics.push({ key, label: list ? name : display(raw) || name });
  }
  return topics;
}

function byKey(topics, ref) {
  const slug = topicKey(ref);
  return topics.find(({ key }) => key === ref) ?? topics.find(({ key }) => key === slug);
}

export function cardTopic(topics, value) {
  const ref = display(value);
  if (!ref || ref === NO_TOPIC) return null;
  const topic = byKey(topics, ref);
  return topic ? { ...topic, known: true } : { key: ref, label: ref, known: false };
}

export function findTopic(topics, ref) {
  const text = display(ref);
  const folded = foldTr(text);
  return byKey(topics, text) ?? topics.find(({ label }) => foldTr(label) === folded) ?? null;
}

export function closestTopics(topics, ref, limit = 5) {
  const text = foldTr(display(ref));
  return topics.map((topic) => {
    const names = [topic.key, foldTr(topic.label)];
    const contains = names.some((name) => name.includes(text));
    const distance = Math.min(...names.map((name) => editDistance(name, text)));
    return { topic, contains, distance };
  }).sort((a, b) => b.contains - a.contains || a.distance - b.distance)
    .slice(0, limit).map(({ topic }) => topic);
}

const describe = ({ key, label }) => `${key} (${label})`;

export function unknownTopic(topics, ref) {
  const text = display(ref);
  const closest = closestTopics(topics, text).map(describe).join(', ');
  const hint = (closest ? `Closest topics: ${closest}. ` : '')
    + `Add it with \`cairn topic add\` ${JSON.stringify(text)}`;
  return new CairnError('validation', `Unknown topic: ${text}.`, { reason: 'topic_unknown', hint });
}

export function checkLabel(topics, key, label) {
  const text = display(label);
  if (!text || /[\r\n\u0085\u2028\u2029]/u.test(label) || [...text].length > TOPIC_LABEL_MAX) {
    throw new CairnError('validation', `Use one line of 1 to ${TOPIC_LABEL_MAX} characters.`,
      { reason: 'topic_label' });
  }
  const slug = topicKey(text);
  if (slug === NO_TOPIC) {
    throw new CairnError('validation', `"${NO_TOPIC}" is reserved.`, { reason: 'topic_reserved' });
  }
  const names = new Set([foldTr(text)]);
  if (slug) names.add(slug);
  const taken = topics.find((other) => other.key !== key &&
    (names.has(other.key) || names.has(foldTr(other.label)) || names.has(topicKey(other.label))));
  if (taken) {
    throw new CairnError('validation', 'Topic name already taken.', {
      reason: 'topic_taken', hint: `This name matches ${describe(taken)}.`,
    });
  }
  if (key === null && topics.length >= TOPICS_MAX) {
    throw new CairnError('validation', `A project can have at most ${TOPICS_MAX} topics.`, { reason: 'topics_full' });
  }
  return text;
}

export function withTopic(topics, label) {
  const text = checkLabel(topics, null, label);
  const topic = { key: topicKey(text) ?? numberedKey(topics), label: text };
  return { topics: [...topics, topic], topic };
}

export function withLabel(topics, key, label) {
  const text = checkLabel(topics, key, label);
  return topics.map((topic) => topic.key === key ? { key, label: text } : topic);
}

export function withoutTopic(topics, key) {
  return topics.filter((topic) => topic.key !== key);
}

export function topicsField(topics) {
  return topics.length ? Object.fromEntries(topics.map(({ key, label }) => [key, label])) : undefined;
}
