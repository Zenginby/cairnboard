import { CairnError } from './errors.mjs';

export function validateDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) throw new CairnError('validation', 'Invalid date.');
  const [year, month, day] = value.split('-').map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (!year || month < 1 || month > 12 || day < 1 || day > days[month - 1]) throw new CairnError('validation', 'Invalid date.');
}

// Intl knows zone names, not every TZ value POSIX allows (`:/etc/localtime`); the others mean the system's own zone.
let known = { env: undefined, name: undefined };
function localZone() {
  const env = process.env.TZ;
  if (known.env !== env) {
    let name = env?.replace(/^:/u, '') || undefined;
    try { new Intl.DateTimeFormat('en', { timeZone: name }); } catch { name = undefined; }
    known = { env, name };
  }
  return known.name;
}

export const dayOf = (date) => new Intl.DateTimeFormat('en-CA', {
  timeZone: localZone(), year: 'numeric', month: '2-digit', day: '2-digit',
}).format(date);

/** The local wall clock as `YYYY-MM-DDTHH:MM`. */
export const localTime = (date) => `${dayOf(date)}T${new Intl.DateTimeFormat('en-GB', {
  timeZone: localZone(), hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
}).format(date)}`;

export const localDate = (ctx) => dayOf(ctx.clock.now());
