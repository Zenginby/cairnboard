import { countFocus, dayItems, localDay, nextTask, parsePlans, validDay } from './focus-plan.js';

// Browser-only data. Card titles, paths, authentication tokens and note bodies never enter this state.
export const PREFIX = 'cairn:focus:v1:';
export const PHASES = ['focus', 'shortBreak', 'longBreak'];
export const COLORS = ['tone-1', 'tone-2', 'tone-3', 'tone-4', 'tone-5', 'tone-6', 'tone-7', 'tone-8'];
export const LIMITS = { focusMinutes: [1, 180], breakMinutes: [1, 60], longBreakMinutes: [1, 90],
  longBreakEvery: [2, 12] };
const cardId = /^c-[0-9a-hjkmnp-tv-z]{6}$/u;
const projectId = /^p-[0-9a-hjkmnp-tv-z]{6}$/u;
const integer = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const time = (value) => Number.isFinite(value) && value >= 0 && value < 1e15;
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export function initialState() {
  return {
    v: 1, phase: 'focus', status: 'idle', endsAt: null, remainingMs: null,
    sessionId: null, sessionDay: null, completed: 0, taskId: null, lastCompletion: null, plans: [],
    prefs: { focusMinutes: 25, breakMinutes: 5, longBreakMinutes: 15, longBreakEvery: 4,
      autoBreak: false, autoFocus: false, sound: false, volume: 0.35, notifications: false, comment: false,
      dialColor: 'tone-6', handColor: 'tone-6', motion: 'system', hideTasks: false, onlyTimer: true },
    view: { hiddenProjects: [], hiddenTasks: [], project: '', status: '', priority: '',
      query: '', order: 'board', descending: false, showHidden: false },
  };
}

export function storageKey(scope) {
  if (!/^[0-9a-f]{64}$/u.test(scope)) throw new TypeError('Invalid timer scope.');
  return PREFIX + scope;
}

export const isActive = (s) => s.status === 'running' || s.status === 'paused';

export function duration(s, phase = s.phase) {
  const field = { focus: 'focusMinutes', shortBreak: 'breakMinutes', longBreak: 'longBreakMinutes' }[phase];
  return s.prefs[field] * 60_000;
}

export function remaining(s, now) {
  if (s.status === 'running') return Math.max(0, s.endsAt - now);
  if (s.status === 'paused') return s.remainingMs;
  return s.status === 'complete' ? 0 : duration(s);
}

export function formatClock(ms) {
  const seconds = Math.ceil(Math.max(0, ms) / 1000);
  return String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
}

export function updatePrefs(s, changes) {
  const prefs = { ...s.prefs };
  for (const [key, value] of Object.entries(changes)) {
    if (Object.hasOwn(LIMITS, key)) {
      const [min, max] = LIMITS[key];
      if (!integer(value, min, max) || isActive(s)) continue;
    } else if (key === 'volume') {
      if (!Number.isFinite(value) || value < 0 || value > 1) continue;
    } else if (key === 'dialColor' || key === 'handColor') {
      if (!COLORS.includes(value)) continue;
    } else if (key === 'motion') {
      if (!['system', 'less', 'full'].includes(value)) continue;
    } else if (typeof prefs[key] !== 'boolean' || typeof value !== 'boolean') continue;
    prefs[key] = value;
  }
  return { ...s, prefs };
}

export function parseState(raw) {
  const fallback = initialState();
  if (typeof raw !== 'string' || raw.length > 64_000) return fallback;
  let input;
  try { input = JSON.parse(raw); } catch { return fallback; }
  if (!object(input) || input.v !== 1 || !PHASES.includes(input.phase)
    || !['idle', 'running', 'paused', 'complete'].includes(input.status)) return fallback;
  const s = updatePrefs(fallback, object(input.prefs) ? input.prefs : {});
  s.phase = input.phase;
  s.status = input.status;
  if (s.status === 'running') {
    if (!time(input.endsAt) || typeof input.sessionId !== 'string' || input.sessionId.length > 80) return fallback;
    s.endsAt = input.endsAt;
    s.sessionId = input.sessionId;
  } else if (s.status === 'paused') {
    if (!time(input.remainingMs) || input.remainingMs > duration(s)) return fallback;
    if (typeof input.sessionId !== 'string' || !input.sessionId || input.sessionId.length > 80) return fallback;
    s.remainingMs = input.remainingMs;
    s.sessionId = input.sessionId;
  }
  s.sessionDay = validDay(input.sessionDay) ? input.sessionDay : null;
  s.plans = parsePlans(input.plans);
  s.completed = integer(input.completed, 0, 1_000_000) ? input.completed : 0;
  s.taskId = cardId.test(input.taskId) ? input.taskId : null;
  s.lastCompletion = typeof input.lastCompletion === 'string' ? input.lastCompletion.slice(0, 80) : null;
  const view = object(input.view) ? input.view : {};
  const ids = (values, pattern) => Array.isArray(values)
    ? [...new Set(values.filter((value) => typeof value === 'string' && pattern.test(value)))].slice(0, 1000) : [];
  s.view.hiddenTasks = ids(view.hiddenTasks, cardId);
  s.view.hiddenProjects = ids(view.hiddenProjects, projectId);
  s.view.project = projectId.test(view.project) || view.project === 'unassigned' ? view.project : '';
  s.view.status = ['todo', 'doing'].includes(view.status) ? view.status : '';
  s.view.priority = ['urgent', 'important', 'low', 'none'].includes(view.priority) ? view.priority : '';
  // Search text is deliberately not persisted: it may contain private task text.
  // `order` replaced `sort` when the list became grouped; an old `sort` and its direction are left behind.
  const ordered = ['board', 'priority', 'title', 'project'].includes(view.order);
  s.view.order = ordered ? view.order : 'board';
  s.view.descending = ordered && view.descending === true;
  s.view.showHidden = view.showHidden === true;
  return s;
}

export function start(s, now, id) {
  if (!['idle', 'complete'].includes(s.status)) return s;
  let phase = s.phase;
  if (s.status === 'complete') {
    phase = phase === 'focus'
      ? (s.completed % s.prefs.longBreakEvery === 0 ? 'longBreak' : 'shortBreak') : 'focus';
  }
  const taskId = phase === 'focus' ? nextTask(s, localDay(now)) : s.taskId;
  // Finishing the daily allocation must not silently start an unassigned or over-budget focus.
  if (phase === 'focus' && !taskId && dayItems(s, localDay(now)).some((item) => !item.unavailable)) {
    return { ...reset(s), phase, taskId: null };
  }
  const next = { ...s, phase, taskId,
    status: 'running', remainingMs: null, sessionId: id,
    sessionDay: phase === 'focus' ? localDay(now) : null };
  next.endsAt = now + duration(next);
  return next;
}

export function pause(s, now) {
  return s.status === 'running'
    ? { ...s, status: 'paused', remainingMs: remaining(s, now), endsAt: null } : s;
}

export function resume(s, now) {
  return s.status === 'paused'
    ? { ...s, status: 'running', endsAt: now + s.remainingMs, remainingMs: null } : s;
}

export function reset(s) {
  return { ...s, status: 'idle', endsAt: null, remainingMs: null, sessionId: null, sessionDay: null };
}

export function skipBreak(s, now, id) {
  if (s.phase === 'focus' && s.status !== 'complete') return s;
  return start({ ...reset(s), phase: 'focus' }, now, id);
}

export function setPhase(s, phase) {
  return PHASES.includes(phase) && !isActive(s)
    ? { ...reset(s), phase } : s;
}

export function advance(s, now, id, allowAutoFocus = true) {
  if (s.status !== 'running' || s.endsAt > now) return { state: s, ended: null };
  const ended = s.lastCompletion === s.sessionId ? null
    : { id: s.sessionId, phase: s.phase, minutes: duration(s) / 60_000, taskId: s.taskId };
  let next = { ...s, status: 'complete', endsAt: null, remainingMs: null, lastCompletion: s.sessionId,
    completed: Math.min(1_000_000, s.completed + (ended?.phase === 'focus' ? 1 : 0)) };
  if (ended?.phase === 'focus' && s.sessionDay && ended.taskId) {
    next = countFocus(next, s.sessionDay, ended.taskId);
  }
  if (s.phase === 'focus' ? s.prefs.autoBreak : allowAutoFocus && s.prefs.autoFocus) next = start(next, now, id);
  return { state: next, ended };
}

// Clockwise from noon. One revolution is one hour; more turns can reach the 180 minute limit.
export function dialMinutes(previous, angle, previousAngle, max = 180, min = 1) {
  let delta = angle - previousAngle;
  if (delta > 180) delta -= 360;
  if (delta < -180) delta += 360;
  return Math.max(min, Math.min(max, previous + delta / 6));
}

// A click picks a position within the current hour. Winding remains continuous across noon.
// At exact noon, choose the closer endpoint of this turn; zero is clamped to one minute on commit.
export function dialSelection(previous, angle, max = 180) {
  const turn = Math.max(0, Math.min(Math.ceil(max / 60) - 1, Math.floor(previous / 60)));
  const degrees = (angle % 360 + 360) % 360;
  const atNoon = degrees < 1e-7;
  const endAvailable = (turn + 1) * 60 <= max;
  const part = atNoon && endAvailable && previous - turn * 60 >= 30 ? 60 : degrees / 6;
  return Math.max(0, Math.min(max, turn * 60 + part));
}

export function dialLayers(minutes) {
  const value = Number.isFinite(minutes) ? Math.max(0, Math.min(180, minutes)) : 0;
  return [0, 1, 2].map((turn) => Math.max(0, Math.min(1, (value - turn * 60) / 60)));
}
