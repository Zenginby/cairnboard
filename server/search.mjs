import * as index from '../core/index.mjs';
import { foldTr, termMatches } from '../core/text.mjs';
import { CairnError } from '../core/errors.mjs';
import { effectiveColumn } from '../core/card.mjs';
import { searchDocuments } from '../core/doc-search.mjs';
import { capSnippet, excerpt, linkText } from '../core/excerpt.mjs';

// Types with a web detail page; adding a type here adds it to `/api/search`, `/search` and the dialog. `doc` is a
// project document from a configured vault or clone (see `core/doc-search.mjs`), the rest come from the index.
export const WEB_SEARCH_TYPES = Object.freeze(['project', 'card', 'note', 'research', 'doc']);
const PATHS = { project: 'projects', card: 'cards', note: 'notes', research: 'research' };

// Private-use marks that SQLite places around snippet hits; only these become <mark> after escaping.
const OPEN = '\uE000', CLOSE = '\uE001';
const MARKS = /[\uE000\uE001]/gu;
const WORD = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu;
const MAX_QUERY = 200, MAX_LIMIT = 50, DEFAULT_LIMIT = 5, COUNT_CEILING = 1000;

const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (text) => text.replace(/[&<>"']/gu, (char) => ENTITIES[char]);

// Marks are trusted only when they alternate open/close and end closed; a file may contain the same characters.
function balanced(text) {
  let open = false;
  for (const char of text) {
    if (char === OPEN) { if (open) return false; open = true; } else if (char === CLOSE) {
      if (!open) return false;
      open = false;
    }
  }
  return !open;
}

/**
 * Turns a search snippet into safe HTML: everything is escaped, and only `<mark>` elements are produced.
 * `marked` snippets carry SQLite marks; otherwise whole words whose fold matches a query term
 * (`termMatches`: starts with it) are marked.
 * @param {string} text @param {{ marked: boolean, terms: string[] }} options
 */
export function snippetHtml(text, { marked, terms }) {
  text = capSnippet(typeof text === 'string' ? text : '');
  if (marked && balanced(text)) {
    return text.split(OPEN).map((part, at) => {
      if (at === 0) return escapeHtml(part);
      const [hit, rest] = part.split(CLOSE);
      return `<mark>${escapeHtml(hit)}</mark>${escapeHtml(rest)}`;
    }).join('');
  }
  text = text.replace(MARKS, '');
  let html = '', last = 0;
  for (const match of text.matchAll(WORD)) {
    html += escapeHtml(text.slice(last, match.index));
    const folded = foldTr(match[0]);
    const hit = terms.some((term) => termMatches(folded, term));
    html += hit ? `<mark>${escapeHtml(match[0])}</mark>` : escapeHtml(match[0]);
    last = match.index + match[0].length;
  }
  return html + escapeHtml(text.slice(last));
}

const clampLimit = (limit) => Number.isInteger(limit) && limit >= 1 ? Math.min(limit, MAX_LIMIT) : DEFAULT_LIMIT;

/**
 * Grouped web search over `WEB_SEARCH_TYPES`. `type` limits the results to one type; counts cover every type.
 * @param {*} ctx
 * @param {{ q: string, type?: string, limit?: number }} params
 * @param {Map<string, { id: string, title: string, tone: number }>} projects project references from the read layer
 */
export function searchView(ctx, { q, type, limit }, projects) {
  if (type === '') type = undefined;
  if (type !== undefined && type !== null && !WEB_SEARCH_TYPES.includes(type)) {
    throw new CairnError('validation', 'Invalid search type.');
  }
  const query = Array.from(typeof q === 'string' ? q.trim() : '').slice(0, MAX_QUERY).join('').trim();
  const terms = [...new Set(foldTr(query).match(WORD) ?? [])];
  const max = clampLimit(limit);
  const view = { query, type: type ?? null, results: {}, counts: {}, more: {} };
  for (const kind of WEB_SEARCH_TYPES) {
    if (kind === 'doc') {
      const shown = !type || type === kind;
      const { total, items } = terms.length ? searchDocuments(ctx, query, shown ? max : 0) : { total: 0, items: [] };
      view.counts.doc = total > COUNT_CEILING ? `${COUNT_CEILING}+` : total;
      view.more.doc = shown && total > max;
      view.results.doc = items.map((hit) => {
        const project = projects.get(hit.project.id);
        return { type: kind, ref: hit.href, href: hit.href, title: hit.title,
          snippetHtml: snippetHtml(excerpt(linkText(hit.body), terms), { marked: false, terms }),
          project: { id: hit.project.id, name: project?.title ?? hit.project.title, tone: project?.tone ?? 7 },
          column: null, updated: hit.updated };
      });
      continue;
    }
    // Count without snippets; eligibility precedes the limit in both the count and the displayed results.
    const options = { type: kind, validIdsOnly: kind !== 'note' };
    const count = terms.length ? index.searchCount(ctx, query, { ...options, limit: COUNT_CEILING + 1 }) : 0;
    view.counts[kind] = count > COUNT_CEILING ? `${COUNT_CEILING}+` : count;
    view.results[kind] = [];
    view.more[kind] = false;
    if (!count || (type && type !== kind)) continue;
    const hits = index.search(ctx, query, { ...options, limit: max, mark: [OPEN, CLOSE] });
    const rows = new Map(index.rowsByPath(ctx, hits.map((hit) => hit.path)).map((row) => [row.path, row]));
    view.more[kind] = count > max;
    view.results[kind] = hits.map((hit) => {
      const row = rows.get(hit.path);
      const project = row ? projects.get(row.data.project) : undefined;
      // The index holds folded text; show the original body when it can still be read, else the folded snippet.
      const body = index.searchBody(ctx, hit.path);
      return {
        type: kind,
        ref: hit.ref,
        href: `/${PATHS[kind]}/${encodeURIComponent(hit.ref)}`,
        title: String(hit.title ?? '').replace(MARKS, ''),
        snippetHtml: body === null ? snippetHtml(hit.snippet, { marked: hit.marked === true, terms })
          : snippetHtml(excerpt(kind === 'project' ? linkText(body) : body, terms), { marked: false, terms }),
        project: project && kind !== 'project' ? { id: project.id, name: project.title, tone: project.tone } : null,
        column: kind === 'card' && row ? effectiveColumn(ctx.config, row).label : null,
        updated: typeof row?.data.updated === 'string' ? row.data.updated : null,
      };
    });
  }
  return view;
}
