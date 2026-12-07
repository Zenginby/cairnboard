import { autoArchiveAgentCards } from '../core/agent-archive.mjs';
import { CairnError } from '../core/errors.mjs';

const HOUR = 60 * 60 * 1000;

/**
 * Runs the agent archive when the server starts, then once an hour. Each run opens its own write context, so it sees
 * the saved setting; nothing it does can stop the server. A data folder that cannot be opened yet is a known state
 * and stays quiet; an unexpected error is logged. The timer does not keep the process up.
 * @param {{ openWrite: () => any, setInterval?: typeof globalThis.setInterval,
 *   clearInterval?: typeof globalThis.clearInterval, log?: (error: unknown) => void, intervalMs?: number }} options
 */
export function createAutoArchive({ openWrite, setInterval = globalThis.setInterval,
  clearInterval = globalThis.clearInterval, log = (error) => console.error(error), intervalMs = HOUR }) {
  const run = () => {
    try {
      const result = autoArchiveAgentCards(openWrite());
      if (result.skipped === 'error') log(result.error);
    } catch (error) { if (!(error instanceof CairnError)) log(error); }
  };
  const ready = Promise.resolve().then(run);
  const timer = setInterval(run, intervalMs);
  timer.unref?.();
  return { ready, close: () => clearInterval(timer) };
}
