// Daily plans contain card IDs and counts only, never task content. Dates use the browser's local calendar.
export const MAX_TARGET = 24;
const cardId = /^c-[0-9a-hjkmnp-tv-z]{6}$/u;
export function localDay(now = Date.now()) {
  const date = new Date(now);
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')].join('-');
}

export function validDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const date = new Date(value + 'T12:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function parsePlans(input) {
  if (!Array.isArray(input)) return [];
  const days = new Map();
  for (const day of input.slice(0, 7)) {
    if (!day || !validDay(day.date) || !Array.isArray(day.items)) continue;
    const items = new Map();
    for (const item of day.items.slice(0, 100)) {
      if (!item || typeof item.taskId !== 'string' || !cardId.test(item.taskId) || items.has(item.taskId)) continue;
      items.set(item.taskId, { taskId: item.taskId,
        target: Number.isInteger(item.target) && item.target >= 1 && item.target <= MAX_TARGET ? item.target : 1,
        done: Number.isInteger(item.done) && item.done >= 0 && item.done <= 1_000_000 ? item.done : 0,
        ...(item.cardDone === true ? { cardDone: true } : {}),
        ...(item.unavailable === true ? { unavailable: true } : {}) });
    }
    days.set(day.date, { date: day.date, items: [...items.values()] });
  }
  return [...days.values()].sort((a, b) => b.date.localeCompare(a.date));
}

export const dayItems = (s, date) => s.plans.find((day) => day.date === date)?.items ?? [];
export const pendingTask = (item) => !item.cardDone && !item.unavailable && item.done < item.target;

// Keep an unfinished selected task until its allocation is filled, then continue in plan order.
export function nextTask(s, date) {
  const items = dayItems(s, date);
  const index = items.findIndex((item) => item.taskId === s.taskId);
  if (index >= 0 && pendingTask(items[index])) return s.taskId;
  return [...items.slice(index + 1), ...items.slice(0, index + 1)].find(pendingTask)?.taskId ?? null;
}

export function markCardDone(s, taskId) {
  return { ...s, taskId: s.taskId === taskId ? null : s.taskId,
    plans: s.plans.map((day) => ({ ...day, items: day.items.map((item) =>
    item.taskId === taskId ? { ...item, cardDone: true } : item) })) };
}

// Refresh availability from the current board, without persisting titles or other card content.
export function reconcileTasks(s, tasks, { fresh = false } = {}) {
  let changed = false;
  const plans = s.plans.map((day) => ({ ...day, items: day.items.map((item) => {
    const task = tasks.get(item.taskId);
    const cardDone = task?.status === 'done' || ((!fresh || !task) && Boolean(item.cardDone));
    const unavailable = !task;
    if (cardDone === Boolean(item.cardDone) && unavailable === Boolean(item.unavailable)) return item;
    changed = true;
    const { cardDone: oldDone, unavailable: oldUnavailable, ...counts } = item;
    return { ...counts, ...(cardDone ? { cardDone: true } : {}), ...(unavailable ? { unavailable: true } : {}) };
  }) }));
  const taskId = tasks.has(s.taskId) && tasks.get(s.taskId).status !== 'done' ? s.taskId : null;
  return changed || taskId !== s.taskId ? { ...s, taskId, plans } : s;
}

function changeDay(s, date, change) {
  if (!validDay(date)) return s;
  const items = change(dayItems(s, date));
  const plans = [{ date, items }, ...s.plans.filter((day) => day.date !== date)]
    .sort((a, b) => b.date.localeCompare(a.date)).slice(0, 7);
  return { ...s, plans };
}

export function addToDay(s, date, taskId) {
  if (!cardId.test(taskId)) return s;
  return changeDay(s, date, (items) => items.some((item) => item.taskId === taskId) || items.length >= 100
    ? items : [...items, { taskId, target: 1, done: 0 }]);
}

export function removeFromDay(s, date, taskId) {
  return changeDay(s, date, (items) => items.filter((item) => item.taskId !== taskId));
}

// The timer's task is chosen in the day's plan. Without one there, the task just added becomes it; removing it clears
// the choice. A running or paused phase keeps its task.
export function planTask(s, date, taskId, active) {
  const chosen = dayItems(s, date).some((item) => item.taskId === s.taskId);
  const next = addToDay(s, date, taskId);
  return !active && !chosen && dayItems(next, date).some((item) => item.taskId === taskId)
    ? { ...next, taskId } : next;
}

export function unplanTask(s, date, taskId, active) {
  const next = removeFromDay(s, date, taskId);
  return !active && s.taskId === taskId ? { ...next, taskId: null } : next;
}

// Another tab may have removed or completed the task since its row was drawn, so check the state being changed.
export function chooseTask(s, date, taskId, active) {
  const item = dayItems(s, date).find((entry) => entry.taskId === taskId);
  return active || !item || item.cardDone || item.unavailable ? s : { ...s, taskId };
}

export function setTarget(s, date, taskId, target) {
  if (!Number.isInteger(target) || target < 1 || target > MAX_TARGET) return s;
  return changeDay(s, date, (items) => items.map((item) => item.taskId === taskId ? { ...item, target } : item));
}

export function moveInDay(s, date, taskId, anchorId, after = false) {
  return changeDay(s, date, (items) => {
    const moved = items.find((item) => item.taskId === taskId);
    if (!moved || taskId === anchorId || !items.some((item) => item.taskId === anchorId)) return items;
    const next = items.filter((item) => item !== moved);
    next.splice(next.findIndex((item) => item.taskId === anchorId) + (after ? 1 : 0), 0, moved);
    return next;
  });
}

export function countFocus(s, date, taskId) {
  if (!s.plans.some((day) => day.date === date)) return s;
  return changeDay(s, date, (items) => items.map((item) => item.taskId === taskId
    ? { ...item, done: Math.min(1_000_000, item.done + 1) } : item));
}
