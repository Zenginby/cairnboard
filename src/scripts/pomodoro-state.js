export const STORAGE_KEY = 'cairn:pomodoro';
export const PRESETS = [[25, 5], [50, 10]];
/** @type {{ focus: [number, number], break: [number, number] }} */
export const LIMITS = { focus: [1, 180], break: [1, 60] };
const MINUTE_MS = 60_000;

/** @typedef {'focus' | 'break'} ActivePhase */
/** @typedef {'idle' | ActivePhase | 'focusDone' | 'breakDone'} Phase */
/**
 * @typedef {object} State
 * @property {1} v
 * @property {Phase} phase
 * @property {number | null} endsAt
 * @property {number | null} remainingMs
 * @property {number} focusMin
 * @property {number} breakMin
 * @property {{ id: string, title: string } | null} card
 * @property {boolean} comment
 * @property {boolean} sound
 * @property {boolean} notify
 * @property {boolean} open
 * @property {string | null} handled
 */

/** @param {Phase} phase @returns {phase is ActivePhase} */
const active = (phase) => phase === 'focus' || phase === 'break';
/** @param {number} value @param {[number, number]} bounds */
const inRange = (value, [min, max]) => Number.isInteger(value) && value >= min && value <= max;
/** @param {number} focus @param {number} rest */
const validLengths = (focus, rest) => inRange(focus, LIMITS.focus) && inRange(rest, LIMITS.break);
/** @param {number} value */
const validTime = (value) => Number.isFinite(value) && value >= 0;

/** @returns {State} */
export function initialState() {
  const [focusMin, breakMin] = PRESETS[0];
  return { v: 1, phase: 'idle', endsAt: null, remainingMs: null, focusMin, breakMin, card: null,
    comment: true, sound: false, notify: false, open: false, handled: null };
}

/** @param {string | null} raw @returns {State} */
export function parseState(raw) {
  if (raw === null) return initialState();
  let state;
  try { state = JSON.parse(raw); } catch { return initialState(); }
  if (state?.v !== 1) return initialState();
  const { phase, endsAt, remainingMs, focusMin, breakMin, card, comment, sound, open, handled } = state;
  // A state saved before desktop notifications existed has no `notify`: it reads as off.
  const notify = state.notify ?? false;
  if (!['idle', 'focus', 'break', 'focusDone', 'breakDone'].includes(phase) || !validLengths(focusMin, breakMin)
    || (card !== null && (typeof card?.id !== 'string' || typeof card.title !== 'string'))
    || [comment, sound, notify, open].some((value) => typeof value !== 'boolean')
    || (handled !== null && typeof handled !== 'string')) return initialState();
  const running = validTime(endsAt) && remainingMs === null;
  const paused = endsAt === null && validTime(remainingMs);
  if (active(phase) ? !running && !paused : endsAt !== null || remainingMs !== null) return initialState();
  return { ...state, notify };
}

/** @param {State} s @param {number} now @returns {State} */
export function start(s, now) {
  if (active(s.phase)) return { ...s };
  const phase = s.phase === 'focusDone' ? 'break' : 'focus';
  const minutes = phase === 'focus' ? s.focusMin : s.breakMin;
  return { ...s, phase, endsAt: now + minutes * MINUTE_MS, remainingMs: null };
}

/** @param {State} s @param {number} now @returns {State} */
export function pause(s, now) {
  if (s.endsAt === null) return { ...s };
  return { ...s, endsAt: null, remainingMs: remainingMs(s, now) };
}

/** @param {State} s @param {number} now @returns {State} */
export function resume(s, now) {
  if (s.remainingMs === null) return { ...s };
  return { ...s, endsAt: now + s.remainingMs, remainingMs: null };
}

/** @param {State} s @returns {State} */
export function reset(s) {
  return { ...s, phase: 'idle', endsAt: null, remainingMs: null, handled: null };
}

/**
 * @param {State} s @param {number} now
 * @returns {{ state: State, ended: { phase: ActivePhase, id: string, minutes: number } | null }}
 */
export function advance(s, now) {
  const { phase, endsAt } = s;
  if (endsAt === null || endsAt > now || !active(phase)) return { state: { ...s }, ended: null };
  const focus = phase === 'focus';
  return {
    state: { ...s, phase: focus ? 'focusDone' : 'breakDone', endsAt: null, remainingMs: null },
    ended: { phase, id: `${phase}:${endsAt}`, minutes: focus ? s.focusMin : s.breakMin },
  };
}

/** @param {State} s @param {string} id @returns {State} */
export function markHandled(s, id) {
  return { ...s, handled: id };
}

/** @param {State} s @param {number} focusMin @param {number} breakMin @returns {State | null} */
export function setLengths(s, focusMin, breakMin) {
  if (active(s.phase) || !validLengths(focusMin, breakMin)) return null;
  return { ...s, focusMin, breakMin };
}

/** @param {State} s @param {number} now */
export function remainingMs(s, now) {
  if (s.endsAt !== null) return Math.max(0, s.endsAt - now);
  return s.remainingMs ?? (s.phase === 'idle' ? s.focusMin * MINUTE_MS : 0);
}

/** @param {number} ms */
export function formatClock(ms) {
  const seconds = Math.ceil(Math.max(0, ms) / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}
