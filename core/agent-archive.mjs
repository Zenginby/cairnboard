import { CairnError } from './errors.mjs';
import * as entity from './entity.mjs';
import { normalizeId } from './ids.mjs';
import { loadConfig } from './config.mjs';
import { archiveColumn, effectiveColumn, listCards, moveCard } from './card.mjs';
import { archiveDays } from './settings.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;

// Every ref a card may use for the project configured as `agents.project`.
function agentRefs(ctx, configured) {
  let project = null;
  if (configured) { try { project = entity.resolve(ctx, 'project', configured); } catch { /* reported below */ } }
  // Only the exact id counts: resolve also matches titles and aliases, which must never pick another project.
  if (!project || normalizeId(project.id) !== configured) {
    throw new CairnError('not_found', 'No agents project is configured, or it no longer exists.');
  }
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
  const configured = normalizeId(ctx.config.agents?.project);
  const refs = agentRefs(ctx, configured);
  if (!target) throw new CairnError('validation', 'No hidden column exists to archive cards to.');
  const cutoff = ctx.clock.now().getTime() - days * DAY_MS;
  const due = listCards(ctx, { includeDone: true })
    .filter((card) => refs.has(card.data.project))
    .filter((card) => {
      const column = effectiveColumn(ctx.config, card);
      return column.role === 'done' && column.hidden !== true;
    })
    .map((card) => ({ card, revision: card.revision, time: Date.parse(String(card.data.updated)) }))
    .filter(({ time }) => Number.isFinite(time) && time < cutoff)
    .sort((a, b) => a.time - b.time || (a.card.path < b.card.path ? -1 : 1));
  const moved = [];
  for (const { card, revision } of due) {
    if (!dryRun) {
      // The file is the truth, not the context's copy: stop if the destination or the agents project changed.
      const fresh = loadConfig(ctx.root), now = archiveColumn(fresh);
      if (now?.key !== target.key || now.hidden !== true || normalizeId(fresh.agents?.project) !== configured) {
        throw new CairnError('conflict', 'Configuration changed while archiving.');
      }
      // By path, not by id (imported ids may be non-canonical or duplicated), and only if the card is unchanged.
      const result = moveCard(ctx, `@${card.path}`, { column: target.key, before: undefined, after: undefined },
        { ifRevision: revision });
      moved.push({ id: result.entity?.id ?? card.id ?? null, title: card.title });
    } else moved.push({ id: card.id ?? null, title: card.title });
  }
  return { moved, days, column: target.key };
}

/** Whether `card` belongs to the configured agents project and sits in a done column; false when none is configured. */
export function isFinishedAgentCard(ctx, card) {
  if (card?.type !== 'card' || effectiveColumn(ctx.config, card).role !== 'done') return false;
  try {
    return agentRefs(ctx, normalizeId(ctx.config.agents?.project)).has(card.data?.project);
  } catch { return false; }
}

/**
 * The automatic archive run (server start, hourly, and after an agent card is finished from the CLI): the saved
 * `agents.archiveAfterDays`, nothing when it is 0 or the context does not write. It never throws: a concurrent write,
 * a missing agents project or archive column, or any other error ends the run quietly, and the next run tries again;
 * `skipped` names the error code (`error` for an unexpected one, which is returned as `error` for the caller to log).
 * `archive` is for tests.
 * @returns {{ moved: Array<{ id: string|null, title: string }>, skipped: string|null, error?: unknown }}
 */
export function autoArchiveAgentCards(ctx, { archive = archiveAgentCards } = {}) {
  if (ctx.mode !== 'write') return { moved: [], skipped: null };
  try {
    const days = archiveDays(ctx.config);
    if (days === 0) return { moved: [], skipped: null };
    return { moved: archive(ctx, { days }).moved, skipped: null };
  } catch (error) {
    return error instanceof CairnError ? { moved: [], skipped: error.code } : { moved: [], skipped: 'error', error };
  }
}
