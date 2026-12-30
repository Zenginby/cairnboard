export function donePercent(done, total) {
  if (total === 0) return null;
  if (done === 0) return 0;
  if (done === total) return 100;
  return Math.max(1, Math.min(99, Math.round(done / total * 100)));
}

export function percentText(percent, locale) {
  return percent === null ? '–' : new Intl.NumberFormat(locale, { style: 'percent' }).format(percent / 100);
}

export function stoneFills(percent) {
  return Array.from({ length: 10 }, (_, index) => Math.max(0, Math.min(1, ((percent ?? 0) - index * 10) / 10)));
}
