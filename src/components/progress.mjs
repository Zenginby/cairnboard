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

export function stoneHops(old, next) {
  if (next <= (old ?? 0)) return [];
  const start = Math.floor((old ?? 0) / 10);
  return Array.from({ length: Math.ceil(next / 10) - start }, (_, i) => start + i);
}

export function waveStones(percent, box, step) {
  const laid = Math.ceil((percent ?? 0) / 10);
  return Array.from({ length: laid }, (_, index) => ({
    index, delay: (box * 2 + index) * step, last: index === laid - 1,
  }));
}

export function settlingDelay(stone, box, stagger, maxItems) {
  return (Math.min(box, maxItems - 1) + Math.floor(stone / 2) * 1.5) * stagger;
}

export function readStoneMemory(raw) {
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const entries = Object.entries(value);
    if (entries.some(([, share]) => share !== null && (!Number.isInteger(share) || share < 0 || share > 100))) {
      return null;
    }
    return new Map(entries);
  } catch { return null; }
}

export function startingShare(memory, path, percent, settle) {
  if (memory.has(path)) return memory.get(path);
  return settle && percent !== null ? 0 : percent;
}
