// Short "how long ago" text for card footers ("2 sa. önce", "dün"). The page re-renders on every visit and live
// update, so a server-side value is fresh enough; the full date goes in the <time> element's title.
const STEPS = [
  ['year', 365 * 24 * 3600],
  ['month', 30 * 24 * 3600],
  ['week', 7 * 24 * 3600],
  ['day', 24 * 3600],
  ['hour', 3600],
  ['minute', 60],
];

/**
 * @param {string | undefined | null} iso
 * @param {{ now?: number, locale?: string }} [options]
 * @returns {{ iso: string, text: string, full: string } | null}
 */
export function relativeTime(iso, { now = Date.now(), locale = 'tr' } = {}) {
  if (typeof iso !== 'string') return null;
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return null;
  const seconds = Math.round((time - now) / 1000);
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'short' });
  let text = format.format(0, 'second');
  for (const [unit, size] of STEPS) {
    if (Math.abs(seconds) >= size) {
      text = format.format(Math.trunc(seconds / size), unit);
      break;
    }
  }
  const full = new Date(time).toLocaleString(locale === 'tr' ? 'tr-TR' : 'en-US',
    { dateStyle: 'long', timeStyle: 'short' });
  return { iso, text, full };
}

// Short "time spent" text for agent cards ("2 sa. 15 dk.", "3 days 4 hr"): the two largest non-zero units of days,
// hours and minutes, under a minute as "0 min"; the ISO 8601 duration goes in the <time> element's datetime.
/**
 * @param {number} seconds
 * @param {{ locale?: string }} [options]
 * @returns {{ iso: string, text: string } | null}
 */
export function duration(seconds, { locale = 'tr' } = {}) {
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  const minutes = Math.floor(seconds / 60);
  const parts = [['day', Math.floor(minutes / 1440)], ['hour', Math.floor(minutes / 60) % 24],
    ['minute', minutes % 60]];
  const shown = parts.filter(([, value]) => value > 0).slice(0, 2);
  const units = shown.length ? shown : [['minute', 0]];
  const text = units.map(([unit, value]) => new Intl.NumberFormat(locale,
    { style: 'unit', unit, unitDisplay: 'short' }).format(value)).join(' ');
  const [days, hours, mins] = parts.map(([, value]) => value);
  const iso = `P${days ? `${days}D` : ''}T${hours}H${mins}M`;
  return { iso, text };
}
