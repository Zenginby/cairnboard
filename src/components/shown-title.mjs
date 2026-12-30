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
  const suffix = /\s*\(#(\d+)\)$/u.exec(text);
  if (suffix && suffix.index > 0 && Number.isSafeInteger(Number(suffix[1]))) {
    text = text.slice(0, suffix.index).trim();
    issue = Number(suffix[1]);
  }
  // Turkish casing also needs an English comparison for aliases written in ASCII capitals.
  const matches = (prefix) => names.some((name) => normalizeSearch(name, locale) === normalizeSearch(prefix, locale)
    || normalizeSearch(name, 'en') === normalizeSearch(prefix, 'en'));
  // Match whole prefixes in the original text, longest first, even if normalization changes their length.
  for (const separator of [...text.matchAll(/:|(?<=\s)·|(?<=\s)[–—-](?=\s)/gu)].reverse()) {
    const prefix = text.slice(0, separator.index);
    if (!prefix.trim() || !matches(prefix)) continue;
    const remaining = text.slice(separator.index + 1).trim();
    if (remaining) text = remaining.replace(/^\p{L}/u, (letter) => letter.toLocaleUpperCase(locale));
    break;
  }
  return { text, issue };
}
