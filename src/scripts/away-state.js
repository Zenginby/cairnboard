export const AWAY_KEY = 'cairn-away';
export const AWAY_GAP = 30 * 60_000;
const WRITE_GAP = 30_000;
const timestamp = (value) => Number.isFinite(value) && value >= 0 && value <= 8.64e15;

// Timestamps are milliseconds since the epoch. A malformed record is a first visit.
export function readAway(storage) {
  try {
    const state = JSON.parse(storage.getItem(AWAY_KEY));
    if (timestamp(state?.active) && (state.since === null || (timestamp(state.since) && state.since <= state.active))
      && typeof state.shown === 'boolean' && typeof state.dismissed === 'boolean') return state;
  } catch { /* Storage may be unavailable or corrupt. */ }
  return null;
}

// Check the gap before advancing active. No timer advances it while a tab sits idle.
export function activity(state, now) {
  if (!state) return { active: now, since: null, shown: false, dismissed: false };
  if (now - state.active >= AWAY_GAP) {
    const since = !state.shown && !state.dismissed && state.since !== null ? state.since : state.active;
    return { active: now, since, shown: false, dismissed: false };
  }
  if (now < state.active) return { ...state, active: now,
    since: state.since === null ? null : Math.min(state.since, now) };
  return now - state.active >= WRITE_GAP ? { ...state, active: now } : state;
}

export function writeAway(storage, state) {
  try { storage.setItem(AWAY_KEY, JSON.stringify(state)); return true; }
  catch { return false; }
}
