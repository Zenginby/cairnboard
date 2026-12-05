import { archiveAgentCards } from './agent-archive.mjs';
import { archiveColumn, effectiveColumn, listCards } from './card.mjs';
import { list, liveClaim, resolve } from './entity.mjs';
import { normalizeId } from './ids.mjs';
import { keyBetween } from './position.mjs';
import { archiveDays, staleDays } from './settings.mjs';

const DAY = 86_400_000;
const timeOf = (value) => typeof value === 'string' ? Date.parse(value) : NaN;
const quote = (value) => /^[a-z0-9@_./-]+$/iu.test(value) ? value : "'" + value.replaceAll("'", "'\\''") + "'";

export function doingStatus(ctx, data, days = staleDays(ctx.config)) {
  const assignee = typeof data.assignee === 'string' && data.assignee ? data.assignee : null;
  const live = assignee ? liveClaim(ctx, data) : null;
  const ended = !!assignee && Number.isFinite(timeOf(data.lease)) && !live;
  // Older cards can have only a creation date.
  const time = timeOf(data.updated);
  const updated = Number.isFinite(time) ? time : timeOf(data.created);
  const age = Math.floor((ctx.clock.now().getTime() - updated) / DAY);
  return { assignee, ended, updated, staleAge: days > 0 && age >= days ? age : null };
}

export const staleDetail = (age) => `not updated for ${age} ${age === 1 ? 'day' : 'days'}`;

function cardPosition(value) {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9]+$/iu.test(value)) return null;
  try { keyBetween(value, null); return value; } catch { return null; }
}

function finding(kind, { card, column }, detail, fix) {
  return {
    kind, severity: kind === 'doing_unclaimed' ? 'info' : 'warning',
    card: { id: card.id, title: card.title, column: column.key }, detail, fix: fix === null ? null : `cairn ${fix}`,
  };
}

const positionDetail = {
  position_missing: 'no usable position',
  position_tie: 'position shared with another card',
};

function positionFindings(ctx, items) {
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
  const repair = (index) => {
    const current = plan[index], previous = plan[index - 1], next = plan[index + 1];
    if (!current.kind || previous?.key === null || next?.key === null) return;
    let key;
    try { key = keyBetween(previous?.key, next?.key); } catch { return; }
    let place = '';
    if (previous && (next || current.kind === 'position_tie')) place = ` --after ${previous.item.ref}`;
    else if (!previous && next) place = ` --before ${next.item.ref}`;
    const { item, kind } = current;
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
  for (const { item, kind } of plan) {
    if (kind) findings.push(finding(kind, item, `${positionDetail[kind]}; no order-preserving move available`, null));
  }
  return findings;
}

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
  const refs = new Set([project.id, `@${project.path.slice(0, -3)}`, `@${project.path}`]);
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

/** Read the board without applying any fixes. @param {*} ctx */
export function boardHealth(ctx) {
  const findings = new Map(), workingColumns = new Map();
  const cards = list(ctx, 'card').map((card) => ({
    card, column: effectiveColumn(ctx.config, card),
    ref: quote(normalizeId(card.id) === card.id && card.id !== null && !card.warnings.includes('duplicate_id')
      ? card.id : `@${card.path}`),
  }));
  const days = staleDays(ctx.config);
  const add = (kind, item, detail, fix) => {
    if (!findings.has(kind)) findings.set(kind, []);
    findings.get(kind).push(finding(kind, item, detail, fix));
  };
  for (const item of cards) {
    const { card, column, ref } = item;
    if (column.role === 'doing') {
      const { assignee, ended, staleAge } = doingStatus(ctx, card.data, days);
      if (ended) add('claim_ended', item, `claim ended (${assignee})`, `card release ${ref}`);
      if (staleAge !== null) {
        add('stale_doing', item, staleDetail(staleAge), `card update ${ref} --now '<current status>'`);
      }
      if (!assignee?.trim()) add('doing_unclaimed', item,
        'doing card has no claim; claim it or leave it if this is intentional', `card claim ${ref}`);
    } else if (column.role === 'done' && typeof card.data.assignee === 'string'
      && card.data.assignee.trim() && liveClaim(ctx, card.data)) {
      add('state_mismatch', item, 'done card still has a live claim', `card release ${ref}`);
    }

    if (column.role !== 'done' && !column.hidden) {
      if (!workingColumns.has(column.key)) workingColumns.set(column.key, []);
      workingColumns.get(column.key).push(item);
    }
  }
  archiveFindings(ctx, cards, add);
  const info = findings.get('doing_unclaimed') ?? [];
  findings.delete('doing_unclaimed');
  const positions = ctx.config.columns.flatMap(({ key }) =>
    workingColumns.has(key) ? positionFindings(ctx, workingColumns.get(key)) : []);
  return [...findings.values()].flat().concat(positions, info);
}

export function boardHealthCounts(findings) {
  const counts = {};
  for (const { kind } of findings) counts[kind] = (counts[kind] ?? 0) + 1;
  return counts;
}
