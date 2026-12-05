import { archiveAgentCards } from './agent-archive.mjs';
import { archiveColumn, effectiveColumn } from './card.mjs';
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
  const findings = new Map(), positions = new Map();
  const cards = list(ctx, 'card').map((card) => ({
    card, column: effectiveColumn(ctx.config, card),
    ref: quote(normalizeId(card.id) === card.id && card.id !== null && !card.warnings.includes('duplicate_id')
      ? card.id : `@${card.path}`),
  }));
  const todo = ctx.config.columns.find((column) => column.role === 'todo' && !column.hidden);
  const days = staleDays(ctx.config);
  const add = (kind, { card, column }, detail, fix) => {
    if (!findings.has(kind)) findings.set(kind, []);
    findings.get(kind).push({
      kind, card: { id: card.id, title: card.title, column: column.key }, detail, fix: `cairn ${fix}`,
    });
  };
  for (const item of cards) {
    const { card, column, ref } = item;
    if (column.role === 'doing') {
      const { assignee, ended, staleAge } = doingStatus(ctx, card.data, days);
      if (ended) add('claim_ended', item, `claim ended (${assignee})`, `card release ${ref}`);
      if (staleAge !== null) {
        add('stale_doing', item, staleDetail(staleAge), `card update ${ref} --now '<current status>'`);
      }
      if (!assignee?.trim()) add('state_mismatch', item, 'doing card has no assignee',
        todo ? `card move ${ref} ${todo.key}` : `card claim ${ref}`);
    } else if (column.role === 'done' && typeof card.data.assignee === 'string'
      && card.data.assignee.trim() && liveClaim(ctx, card.data)) {
      add('state_mismatch', item, 'done card still has a live claim', `card release ${ref}`);
    }

    const position = cardPosition(card.data.position);
    if (position === null) {
      add('position_missing', item, 'no usable position; this move appends the card',
        `card move ${ref} ${column.key}`);
      continue;
    }
    const key = `${column.key}:${position}`;
    if (!positions.has(key)) positions.set(key, []);
    positions.get(key).push(item);
  }
  for (const group of positions.values()) {
    if (group.length < 2) continue;
    for (const item of group) {
      add('position_tie', item, 'position shared with another card; this move appends the card',
        `card move ${item.ref} ${item.column.key}`);
    }
  }
  archiveFindings(ctx, cards, add);
  return [...findings.values()].flat();
}

export function boardHealthCounts(findings) {
  const counts = {};
  for (const { kind } of findings) counts[kind] = (counts[kind] ?? 0) + 1;
  return counts;
}
