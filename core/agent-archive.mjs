import { CairnError } from './errors.mjs';
import * as entity from './entity.mjs';
import { normalizeId } from './ids.mjs';
import { archiveColumn, effectiveColumn, listCards, moveCard } from './card.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;

// Every ref a card may use for the project configured as `agents.project`.
function agentRefs(ctx) {
  const configured = normalizeId(ctx.config.agents?.project);
  let project = null;
  if (configured) { try { project = entity.resolve(ctx, 'project', configured); } catch { /* reported below */ } }
  if (!project) throw new CairnError('not_found', 'No agents project is configured, or it no longer exists.');
  return new Set([project.id, `@${project.path.slice(0, -3)}`, `@${project.path}`].filter((ref) => ref !== null));
}

/**
 * Moves finished cards of the agents project that were last updated more than `days` days ago to the archive column.
 * Only cards in a visible done column move. Oldest first; the first write error stops the run and is rethrown, and
 * cards already moved stay moved. `days` 0 or missing moves nothing. `dryRun` lists the cards without writing.
 * @param {*} ctx @param {{ days?: number, dryRun?: boolean }} [options]
 * @returns {{ moved: Array<{ id: string|null, title: string }>, days: number, column: string|null }}
 */
export function archiveAgentCards(ctx, { days = 0, dryRun = false } = {}) {
  const target = archiveColumn(ctx.config);
  if (!(days > 0)) return { moved: [], days: 0, column: target?.key ?? null };
  const refs = agentRefs(ctx);
  if (!target) throw new CairnError('validation', 'No hidden column exists to archive cards to.');
  const cutoff = ctx.clock.now().getTime() - days * DAY_MS;
  const due = listCards(ctx, { includeDone: true })
    .filter((card) => refs.has(card.data.project))
    .filter((card) => {
      const column = effectiveColumn(ctx.config, card);
      return column.role === 'done' && column.hidden !== true;
    })
    .map((card) => ({ card, time: Date.parse(String(card.data.updated)) }))
    .filter(({ time }) => Number.isFinite(time) && time < cutoff)
    .sort((a, b) => a.time - b.time || (a.card.path < b.card.path ? -1 : 1));
  const moved = [];
  for (const { card } of due) {
    if (!dryRun) moveCard(ctx, card.id ?? `@${card.path}`, { column: target.key, before: undefined, after: undefined });
    moved.push({ id: card.id ?? null, title: card.title });
  }
  return { moved, days, column: target.key };
}
