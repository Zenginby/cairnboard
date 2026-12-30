import { normalizeSearch } from '../scripts/search-text.js';

/**
 * @param {string} title
 * @param {string[]} names
 * @param {string} locale
 * @returns {{ text: string, issue: number | null }}
 */
export function shownTitle(title, names, locale) {
  let text = title.trim();
  let issue = null;
  const suffix = /\(#(\d+)\)$/u.exec(text);
  if (suffix && suffix.index > 0 && Number.isSafeInteger(Number(suffix[1]))) {
    text = text.slice(0, suffix.index).trim();
    issue = Number(suffix[1]);
  }
  // Turkish casing also needs an English comparison for aliases written in ASCII capitals.
  const normalized = names.map((name) => [normalizeSearch(name, locale), normalizeSearch(name, 'en')]);
  const longest = normalized.reduce((max, [local, english]) => Math.max(max, local.length, english.length), 0);
  let length = 0, start = 0, end = 0;
  let prefix = '';
  for (const { index } of text.matchAll(/:|(?<=\s)·|(?<=\s)[–—-](?=\s)/gu)) {
    const part = text.slice(start, index);
    const trimmed = part.trimEnd();
    // Count each span once, ignoring dots that normalization drops. Keep one dot for Turkish casing.
    const compact = trimmed.replace(/̇+/gu, '̇');
    length += compact.replace(/̇/gu, '').length;
    if (length > longest) break;
    prefix += compact;
    if (prefix) {
      const local = normalizeSearch(prefix, locale), english = normalizeSearch(prefix, 'en');
      if (normalized.some(([a, b]) => a === local || b === english)) end = index + 1;
    }
    length += part.length - trimmed.length;
    // The next prefix would include this separator as well.
    if (length >= longest) break;
    prefix += part.slice(trimmed.length);
    start = index;
  }
  if (end) {
    const remaining = text.slice(end).trim();
    if (remaining) text = remaining.replace(/^\p{L}/u, (letter) => letter.toLocaleUpperCase(locale));
  }
  return { text, issue };
}
