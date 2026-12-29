import { archiveAgentCards } from './agent-archive.mjs';
import { archiveColumn, effectiveColumn, listCards } from './card.mjs';
import { list, liveClaim, resolve } from './entity.mjs';
import { normalizeId } from './ids.mjs';
import { keyBetween } from './position.mjs';
import { archiveDays, staleDays } from './settings.mjs';
import { cardTopic, readTopics, TOPIC_LABEL_MAX } from './topic-names.mjs';
import { quote } from './text.mjs';

const DAY = 86_400_000;
const timeOf = (value) => typeof value === 'string' ? Date.parse(value) : NaN;
const duplicateId = (item) => item.card.warnings.includes('duplicate_id');
const duplicateDetail = 'duplicate id must be fixed first';

export function doingStatus(ctx, data, days = staleDays(ctx.config)) {
  const assignee = typeof data.assignee === 'string' && data.assignee.trim() ? data.assignee : null;
  const live = liveClaim(ctx, data);
  const ended = !!assignee && Number.isFinite(timeOf(data.lease)) && !live;
  // Older cards can have only a creation date.
  const time = timeOf(data.updated);
  const updated = Number.isFinite(time) ? time : timeOf(data.created);
  const age = Math.floor((ctx.clock.now().getTime() - updated) / DAY);
  return { assignee, live, ended, updated, staleAge: days > 0 && age >= days ? age : null };
}

export const staleDetail = (age) => `not updated for ${age} ${age === 1 ? 'day' : 'days'}`;

function cardPosition(value) {
  if (typeof value !== 'string' || !/^[A-Za-z][A-Za-z0-9]+$/u.test(value)) return null;
  try { keyBetween(value, null); return value; } catch { return null; }
}

const positionDetail = {
  position_missing: 'no usable position',
  position_tie: 'position shared with another card',
};

function positionFindings(ctx, items, finding) {
  const findings = [];
  const byPath = new Map(items.map((item) => [item.card.path, item]));
  let ordered;
  try {
    ordered = listCards(ctx, { includeDone: true }, items.map(({ card }) => card));
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    // A malformed position can make the board comparator fail. Report the fields without guessing the order.
  }
  const seen = new Set();
  const plan = (ordered ?? items.map(({ card }) => card)).map((card) => {
    const position = cardPosition(card.data.position);
    const kind = position === null ? 'position_missing' : seen.has(position) ? 'position_tie' : null;
    if (position !== null) seen.add(position);
    // Match the placement command's bound for absent fields. An invalid bound blocks the move.
    return { item: byPath.get(card.path), kind, key: card.data.position == null ? 'a0' : position };
  });
  // Keep a tie group intact if any of its cards cannot move. The missing-position fallback also occupies a0.
  const duplicateKeys = new Set(plan.filter(({ item, key }) => key !== null && duplicateId(item))
    .map(({ key }) => key));
  const repair = (index) => {
    const current = plan[index], previous = plan[index - 1], next = plan[index + 1];
    const { item, kind } = current;
    if (!kind || !item.ref || duplicateId(item) || duplicateKeys.has(current.key)
      || previous?.key === null || next?.key === null) return;
    let key;
    try { key = keyBetween(previous?.key, next?.key); } catch { return; }
    if (cardPosition(key) === null || (previous && key <= previous.key) || (next && key >= next.key)) return;
    const after = previous && (next || kind === 'position_tie');
    const anchor = after ? previous : !previous ? next : null;
    if (anchor && !anchor.item.ref) return;
    const place = anchor ? ` --${after ? 'after' : 'before'} ${anchor.item.ref}` : '';
    findings.push(finding(kind, item, positionDetail[kind], `card move ${item.ref} ${item.column.key}${place}`));
    current.key = key;
    current.kind = null;
  };
  // Malformed non-string keys can make comparisons non-transitive even when sorting succeeds.
  const comparable = items.length === 1 || items.every(({ card }) =>
    card.data.position == null || typeof card.data.position === 'string');
  if (ordered && comparable) {
    // Open gaps from the end of each tie, then repair any missing positions before its first valid key.
    for (let i = plan.length - 1; i >= 0; i--) repair(i);
    for (let i = 0; i < plan.length; i++) repair(i);
  }
  for (const { item, kind, key } of plan) {
    const reason = duplicateKeys.has(key) && !duplicateId(item)
      ? duplicateDetail : 'no order-preserving move available';
    if (kind) findings.push(finding(kind, item, `${positionDetail[kind]}; ${reason}`, null));
  }
  return findings.filter(Boolean);
}

const projectRefs = (project) =>
  new Set([project.id, `@${project.path.slice(0, -3)}`, `@${project.path}`].filter((ref) => ref !== null));

function archiveFindings(ctx, cards, add) {
  const days = archiveDays(ctx.config), projectId = normalizeId(ctx.config.agents?.project);
  if (!days || !projectId) return;
  let project, preview;
  try {
    project = resolve(ctx, 'project', projectId);
    if (normalizeId(project.id) !== projectId) return;
    preview = archiveAgentCards(ctx, { days, dryRun: true });
  } catch (error) {
    if (['not_found', 'validation'].includes(error.code)) return;
    // A malformed field can prevent the batch preview from comparing positions or parsing dates.
    if (!project || !(error instanceof TypeError)) throw error;
  }
  const target = preview?.column ?? archiveColumn(ctx.config)?.key;
  if (!target || preview?.moved.length === 0) return;
  const refs = projectRefs(project);
  const identity = ({ id, title }) => JSON.stringify([id, title]);
  const due = preview && new Set(preview.moved.map(identity));
  const cutoff = ctx.clock.now().getTime() - days * DAY;
  // Preview rows expose only IDs and titles. The cutoff disambiguates same-title cards without IDs and
  // preserves the preview's age rule when a malformed field prevented it from returning a result.
  for (const item of cards) {
    const { card, column, ref } = item;
    if (column.role === 'done' && !column.hidden && refs.has(card.data.project)
      && timeOf(card.data.updated) < cutoff && (!due || due.has(identity(card)))) {
      add('archive_ready', item, `finished agent card last updated more than ${days} days ago`,
        `card move ${ref} ${target}`);
    }
  }
}

/**
 * Read the board without applying fixes.
 * @param {*} ctx @param {{ project?: { id: string|null, path: string }|null, cards?: Array<*>,
 *   includeMaintenance?: boolean }} [options]
 */
export function boardHealth(ctx, { project, cards = list(ctx, 'card'), includeMaintenance = true } = {}) {
  const topicsByProject = new Map();
  for (const entry of list(ctx, 'project')) {
    const topics = readTopics(entry.data.topics);
    for (const ref of projectRefs(entry)) topicsByProject.set(ref, topics);
  }
  const findings = new Map(), workingColumns = new Map();
  const items = cards.map((card) => ({
    card, column: effectiveColumn(ctx.config, card),
    ref: quote(normalizeId(card.id) === card.id && card.id !== null && !card.warnings.includes('duplicate_id')
      ? card.id : `@${card.path}`),
  }));
  const days = staleDays(ctx.config);
  const firstDoing = ctx.config.columns.find((column) => column.role === 'doing');
  const refs = project && projectRefs(project);
  // A registered folder is the CLI default. Pin overrides to the inspected absolute root.
  const data = ctx.dataSource && !['default', 'state'].includes(ctx.dataSource) ? quote(ctx.root, true) : '';
  const finding = (kind, item, detail, fix) => {
    const { card, column, ref } = item;
    if (refs && !refs.has(card.data.project)) return null;
    let blocker;
    if (duplicateId(item)) blocker = duplicateDetail;
    else if (!ref) blocker = 'card selector cannot be shown on one line';
    else if (data === null) blocker = 'data path cannot be shown on one line';
    return {
      kind, severity: kind === 'doing_unclaimed' ? 'info' : 'warning',
      card: { id: card.id, title: card.title, column: column.key },
      detail: blocker ? `${detail}; ${blocker}` : detail,
      fix: blocker || fix === null ? null : `cairn ${fix}${data ? ` --data ${data}` : ''}`,
    };
  };
  const add = (kind, item, detail, fix) => {
    const result = finding(kind, item, detail, fix);
    if (!result) return;
    if (!findings.has(kind)) findings.set(kind, []);
    findings.get(kind).push(result);
  };
  for (const item of items) {
    const { card, column, ref } = item;
    if (column.role === 'doing') {
      const { assignee, live, ended, staleAge } = doingStatus(ctx, card.data, days);
      if (ended) add('claim_ended', item, `claim ended (${assignee})`, `card release ${ref}`);
      if (staleAge !== null) {
        add('stale_doing', item, staleDetail(staleAge), `card update ${ref} --now '<current status>'`);
      }
      if (!live && !ended) {
        const canClaim = column.key === firstDoing.key;
        const detail = canClaim ? 'claim it or leave it if this is intentional'
          : `claiming would move it to ${firstDoing.key}`;
        add('doing_unclaimed', item, `doing card has no claim; ${detail}`, canClaim ? `card claim ${ref}` : null);
      }
    } else if (column.role === 'done' && liveClaim(ctx, card.data)) {
      add('state_mismatch', item, 'done card still has a live claim', `card release ${ref}`);
    }

    const topics = topicsByProject.get(card.data.project);
    if (topics && !column.hidden && ['todo', 'doing'].includes(column.role)) {
      const topic = cardTopic(topics, card.data.topic);
      if (topic && !topic.known) {
        const name = [...topic.key].slice(0, TOPIC_LABEL_MAX).join('');
        add('topic_unknown', item, `topic ${name} is not in its project`, `card update ${ref} --topic '<topic>'`);
      }
    }
    if (includeMaintenance && column.role !== 'done' && !column.hidden) {
      if (!workingColumns.has(column.key)) workingColumns.set(column.key, []);
      workingColumns.get(column.key).push(item);
    }
  }
  if (includeMaintenance) archiveFindings(ctx, items, add);
  const info = findings.get('doing_unclaimed') ?? [];
  findings.delete('doing_unclaimed');
  const positions = ctx.config.columns.flatMap(({ key }) =>
    workingColumns.has(key) ? positionFindings(ctx, workingColumns.get(key), finding) : []);
  return [...findings.values()].flat().concat(positions, info);
}

export function boardHealthCounts(findings) {
  const counts = {};
  for (const { kind } of findings) counts[kind] = (counts[kind] ?? 0) + 1;
  return counts;
}
