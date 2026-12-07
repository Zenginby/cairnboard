import { foldTr, termMatches } from './text.mjs';

// Short plain-text excerpts around the first query word, shared by the web search and `cairn search`.

// Private-use marks that SQLite places around snippet hits; excerpts never carry them.
const MARKS = /[\uE000\uE001]/gu;
const WORD = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu;
const MAX_SNIPPET = 240;

// Bound code points before escaping, including SQLite snippets when the original file cannot be read.
export function capSnippet(text) {
  let end = 0, points = 0;
  for (const char of text) {
    if (points++ === MAX_SNIPPET) return `${text.slice(0, end).trimEnd()}…`;
    end += char.length;
  }
  return text;
}

const BEFORE = 8, AFTER = 16;

// A window of words from the original body around the first word whose fold matches a query term (the body's start when
// only the title matched), with line breaks collapsed and an ellipsis wherever the body was cut.
export function excerpt(body, terms) {
  const text = body.replace(MARKS, '').replace(/\s+/gu, ' ').trim();
  const before = [];
  let at = 0, from = 0, to = text.length, end = BEFORE + AFTER, found = false;
  for (const word of text.matchAll(WORD)) {
    const folded = foldTr(word[0]);
    if (!found && terms.some((term) => termMatches(folded, term))) {
      found = true;
      from = at > BEFORE ? before[0] : 0;
      to = text.length;
      end = Math.max(at + AFTER, BEFORE + AFTER);
    }
    if (at === end) {
      to = word.index;
      if (found) break;
    }
    if (!found) {
      before.push(word.index);
      if (before.length > BEFORE) before.shift();
    }
    at++;
  }
  return `${from > 0 ? '… ' : ''}${text.slice(from, to).trim()}${to < text.length ? ' …' : ''}`;
}

// Project and document snippets show a Markdown link's text, not its address (a project's document list is mostly
// addresses); images keep only their alt text.
// Bounded, without line breaks or nested brackets, so a long run of `[` stays linear; a destination may hold one
// level of balanced parentheses and a title.
const LINKS = new RegExp(String.raw`!?\[((?:[^[\]\r\n]|\[[^[\]\r\n]{0,200}\]){0,300})\]`
  + String.raw`\((?:[^()\s]|\([^()\s]{0,200}\)){0,2000}(?:\s+"[^"\r\n]{0,200}")?\)`, 'gu');
export const linkText = (body) => body.replace(LINKS, '$1');

/** A project document's excerpt: link text instead of addresses, at most `MAX_SNIPPET` code points. */
export const docSnippet = (body, terms) => capSnippet(excerpt(linkText(body), terms));
