// Project forms use the same write layer as the card forms: one table of routes handed to `createWrites`.
import { readTopics, topicsField, withLabel, withoutTopic, withTopic } from '../core/topic-names.mjs';
import { openCardsOf, usedKeys } from '../core/topic.mjs';
import * as project from '../core/project.mjs';
import { starterText, withStarter } from '../core/project-summary.mjs';
import { CairnError } from '../core/errors.mjs';
import { stripHidden } from '../core/text.mjs';
import { createWrites } from './writes.mjs';

const STATUSES = ['active', 'paused', 'archived'];
const TONES = [1, 2, 3, 4, 5, 6, 7, 8];
const MAX_BODY = 5 * 1024 * 1024;
const ID = 'p-[0-9a-hjkmnp-tv-z]{6}';
const bad = (message) => ({ status: 400, title: 'write.badRequestTitle', message });
const NOT_READY = Object.freeze({ status: 409, title: 'state.notReadyTitle', message: 'projectForm.notReady' });
const notReady = (error) => error instanceof CairnError
  && ['validation', 'not_found', 'format_too_new'].includes(error.code);
const lines = (text) => text.replace(/\r\n/gu, '\n');
const stored = (value) => (value === undefined || value === null ? '' : String(value));

function checkCommon(values) {
  const title = values.title.trim();
  if (!title || title.length > 200 || /[\t\r\n\u0085]/u.test(values.title)
    || stripHidden(values.title).removed > 0) return bad('projectForm.invalidTitle');
  if (!STATUSES.includes(values.status)) return bad('projectForm.invalidStatus');
  if (values.tone !== undefined && !TONES.map(String).includes(values.tone)) return bad('projectForm.invalidTone');
  if (Buffer.byteLength(lines(values.body)) > MAX_BODY) return bad('projectForm.invalidBody');
  return undefined;
}

function topicChanges(values, data) {
  const topics = readTopics(data.topics);
  const changes = [];
  for (const [name, label] of Object.entries(values)) {
    if (!name.startsWith('topic:')) continue;
    const key = name.slice('topic:'.length);
    const current = topics.find((topic) => topic.key === key);
    if (!current) throw new CairnError('conflict', 'Topic no longer exists.');
    if (label !== current.label) changes.push({ key, label });
  }
  return { topics, changes };
}

function editTopics(ctx, current, values, data) {
  const { topics, changes } = topicChanges(values, data);
  let result = topics;
  for (const { key, label } of changes) {
    if (label.trim()) continue;
    if (openCardsOf(ctx, current, key).length) {
      throw new CairnError('validation', 'Open cards still use this topic.', { reason: 'topic_in_use' });
    }
    result = withoutTopic(result, key);
  }
  // Stage every rename before checking any of them, so two labels can trade places.
  const renamed = new Map(changes.filter(({ label }) => label.trim()).map(({ key, label }) => [key, label]));
  result = result.map((topic) => ({ key: topic.key, label: renamed.get(topic.key) ?? topic.label }));
  for (const [key, label] of renamed) result = withLabel(result, key, label);
  if (values.topicNew?.trim()) result = withTopic(result, values.topicNew, usedKeys(ctx, current)).topics;
  return { topics: topicsField(result) };
}

export function createProjects({ key, port, open, openWrite }) {
  const back = { href: '/projects', label: 'projectForm.back' };
  const editBack = ({ id }) => ({ href: `/projects/${id}`, label: 'projectForm.backToProject' });
  const bodyLimit = 4 * MAX_BODY + 4096;
  const CONFLICT = Object.freeze({ status: 409, title: 'projectForm.conflictTitle', message: 'projectForm.conflict' });
  const refusalView = (result, values, id) => ({
    ...result, view: { url: id ? `/projects/${id}/edit` : '/projects/new', values, message: result.message },
  });
  const failure = (error, { values, params: { id } }) => {
    const reason = error.details?.reason;
    if (reason === 'topic_in_use') return refusalView(bad('projectForm.topicInUse'), values, id);
    if (reason === 'topic_taken') return refusalView(bad('projectForm.topicTaken'), values, id);
    if (['topic_label', 'topic_reserved', 'topics_full'].includes(reason)) {
      return refusalView(bad('projectForm.invalidTopic'), values, id);
    }
    const result = error.code === 'conflict' ? CONFLICT
      : ['duplicate_id', 'unsupported_frontmatter'].includes(error.code)
        ? { status: 409, title: 'projectForm.blockedTitle', message: 'projectForm.blocked' }
        : error.code === 'locked'
          ? { status: 503, title: 'write.busyTitle', message: 'write.busy', headers: { 'Retry-After': '1' } }
        : error.code === 'validation' ? bad('projectForm.invalidWrite') : undefined;
    return result ? refusalView(result, values, id) : undefined;
  };
  const exact = (values, names, optional = []) => {
    const allowed = new Set([...names, ...optional]);
    return names.every((name) => Object.hasOwn(values, name)) && Object.keys(values).every((name) => allowed.has(name));
  };
  const opened = () => {
    try { return { ctx: open() }; } catch (error) {
      if (notReady(error)) return { refusal: NOT_READY };
      throw error;
    }
  };

  const routes = [
    { path: '/projects', form: 'project', back, failure, bodyLimit,
      run({ values }) {
        if (!exact(values, ['title', 'body', 'status'], ['tone'])) {
          return refusalView(bad('projectForm.invalidFields'), values);
        }
        const invalid = checkCommon(values);
        if (invalid) return refusalView(invalid, values);
        const { refusal } = opened();
        if (refusal) return refusal;
        const fields = { title: values.title.trim(), status: values.status };
        if (values.tone !== undefined) fields.tone = Number(values.tone);
        const changed = project.create(openWrite(), fields, lines(values.body), {});
        return `/projects/${changed.entity.id}`;
      } },
    { path: new RegExp(`^/projects/(?<id>${ID})$`, 'u'), form: 'project', back: editBack, failure,
      bodyLimit: bodyLimit + 64 * 1024,
      run({ values, params: { id } }) {
        const fields = Object.keys(values).filter((name) => name.startsWith('topic:'));
        if (!exact(values, ['title', 'body', 'status', 'revision'], ['tone', 'topicNew', ...fields])) {
          return refusalView(bad('projectForm.invalidFields'), values, id);
        }
        const invalid = checkCommon(values);
        if (invalid) return refusalView(invalid, values, id);
        if (!/^[0-9a-f]{16}$/iu.test(values.revision)) {
          return refusalView(bad('projectForm.invalidRevision'), values, id);
        }
        const { ctx, refusal } = opened();
        if (refusal) return refusal;
        const current = project.resolve(ctx, id);
        const patch = {};
        const title = values.title.trim();
        if (title !== current.title) patch.title = title;
        if (values.status !== stored(current.data.status)) patch.status = values.status;
        if (values.tone !== undefined && values.tone !== stored(current.data.tone)) patch.tone = Number(values.tone);
        const text = lines(values.body);
        const same = text === lines(current.body);
        const topicsChanged = values.topicNew?.trim() || topicChanges(values, current.data).changes.length;
        if (!topicsChanged && same && !Object.keys(patch).length) return `/projects/${id}`;
        const body = same ? {} : { body: current.body.includes('\r\n') ? text.replace(/\n/gu, '\r\n') : text };
        const write = openWrite();
        const derive = topicsChanged ? (data) => editTopics(write, current, values, data) : undefined;
        project.update(write, id, patch, { ...body, ifRevision: values.revision, derive });
        return `/projects/${id}`;
      } },
  ];
  const writes = createWrites({ key, port, routes });

  /** What the form pages show; `state` is 'notReady' or 'notFound' when the form cannot open. */
  function view(cookieHeader, id, { summary = false } = {}) {
    const csrf = writes.token(cookieHeader, 'project');
    const { ctx, refusal } = opened();
    if (refusal) return { state: 'notReady', csrf };
    let item;
    if (id !== undefined) {
      if (typeof id !== 'string' || !new RegExp(`^${ID}$`, 'u').test(id)) return { state: 'notFound', csrf };
      try { item = project.resolve(ctx, id); } catch (error) {
        if (error instanceof CairnError && error.code === 'not_found') return { state: 'notFound', csrf };
        throw error;
      }
      if (!item.id) return { state: 'notFound', csrf };
    }
    const tone = Number.isInteger(item?.data.tone) && item.data.tone >= 1 && item.data.tone <= 8
      ? item.data.tone : item ? undefined : project.list(ctx).length % 8 + 1;
    const status = item ? stored(item.data.status) || 'active' : 'active';
    const topics = readTopics(item?.data.topics);
    const body = item ? (summary ? withStarter(item.body, ctx.config.language) : item.body)
      : starterText(ctx.config.language);
    return { state: 'ready', csrf, item, body, topics, tones: TONES, tone, status, statuses: STATUSES };
  }

  return { routes, view };
}
