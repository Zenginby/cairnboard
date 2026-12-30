import { join } from 'node:path';
import { CairnError } from '../../core/errors.mjs';
import * as entity from '../../core/entity.mjs';
import { documentRoots } from '../../core/documents.mjs';
import { searchDocuments, searchTerms } from '../../core/doc-search.mjs';
import { docSnippet } from '../../core/excerpt.mjs';
import { extractProjectLinks } from '../../core/project-links.mjs';
import { locateLink, projectDocTree, readDoc, sourceHref } from '../../core/project-docs.mjs';
import { foldTr, oneLine, stripHidden } from '../../core/text.mjs';
import { editDistance } from '../../core/edit-distance.mjs';
import { boolean, readOptions, string } from '../options.mjs';
import { bounded, clean } from '../output.mjs';

// Read-only access to a project's documents (the `documents` setting): the same tree and the same path checks as the
// web interface's project pages. Nothing here writes to a vault or repository.

const LINK = /^[a-z][a-z0-9+.-]*:/iu;

function project(ctx, ref) {
  const resolved = entity.resolve(ctx, 'project', ref);
  return { id: resolved.id ?? `@${resolved.path.slice(0, -3)}`, title: resolved.title ?? '',
    body: resolved.body ?? '' };
}

// A document's address for `project doc`: `<source key>/<path in the source>`; the source key alone is its root.
const address = (key, rel) => (rel ? `${key}/${rel}` : key);
const localFile = (root, rel) => (rel ? join(root.path, ...rel.split('/')) : root.path);

function treeItem(item, roots) {
  if (item.type === 'unavailable') {
    return { type: item.type, label: item.label, reason: item.reason, href: item.href };
  }
  const root = roots.find(({ key }) => key === item.key);
  const out = { type: item.type, label: item.label, path: address(item.key, item.rel),
    file: localFile(root, item.rel), source: sourceHref(root, item.rel, item.type === 'group') };
  if (item.type === 'group') out.children = item.children.map((child) => treeItem(child, roots));
  return out;
}

// A cleaned path whose file name held a hidden character points at no file; say so, as `toJson` does for refs.
function hiddenPaths(items, opts, warnings) {
  if (opts.raw) return;
  for (const item of items) {
    if (typeof item.path === 'string' && stripHidden(item.path).removed) warnings.push('hidden_in_path');
    if (item.children) hiddenPaths(item.children, opts, warnings);
  }
}

// YAML dates become ISO strings; other values pass through for `clean`.
const plainData = (value) => (value instanceof Date ? (Number.isNaN(value.getTime()) ? null : value.toISOString())
  : Array.isArray(value) ? value.map(plainData)
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plainData(v)]))
      : value);

function lines(items, depth = 0) {
  return items.flatMap((item) => {
    const where = item.type === 'unavailable' ? `${item.reason} ${item.href}` : item.path;
    const line = `${'  '.repeat(depth)}${oneLine(item.label)}\t${where}`;
    return [line, ...(item.children ? lines(item.children, depth + 1) : [])];
  });
}

const compactLines = (items) => items.flatMap((item) => [
  [item.type, item.type === 'unavailable' ? item.href : item.path, oneLine(item.label)].join('\t'),
  ...(item.children ? compactLines(item.children) : []),
]);

function runTree(ctx, [ref], opts) {
  const { id, title, body } = project(ctx, ref);
  const roots = documentRoots(ctx);
  const tree = projectDocTree(id, extractProjectLinks(body), roots);
  const raw = tree.items.map((item) => treeItem(item, roots));
  const warnings = tree.truncated ? ['truncated'] : [];
  hiddenPaths(raw, opts, warnings);
  const items = clean(raw, opts);
  if (opts.compact) return { data: { items: compactLines(items) }, warnings };
  const data = { project: { id, title: clean(title, opts) },
    sources: roots.map(({ kind, name, key, path }) => ({ kind, name, key, available: path !== null })),
    items, links: clean(tree.links.map(({ label, href }) => ({ label, href })), opts), truncated: tree.truncated };
  if (opts.json) return { data, warnings };
  const text = items.length ? lines(items) : ['No documents: no link in this project points at a configured source.'];
  return { data: text.join('\n'), warnings };
}

// A hint may repeat a plain document path, but never a link's credentials, query or fragment: anything that
// could be a link (even with stray spaces around it) is reduced to its scheme, host and path, or left out when it
// cannot be parsed.
function hintRef(target) {
  const trimmed = target.trim();
  if (!LINK.test(trimmed) && !/[?#@]/u.test(trimmed)) return target;
  try {
    const url = new URL(trimmed);
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    return url.href;
  } catch {
    return null;
  }
}

function refDetails(target) {
  const ref = hintRef(target);
  return ref ? { ref } : {};
}

// `target` is a document address from `project docs`, or one of the project's own links (GitHub or obsidian://).
function locate(roots, target) {
  if (LINK.test(target)) {
    const place = locateLink(target, roots, { repoHome: true });
    if (!place) {
      throw new CairnError('not_found', 'The link does not point into a configured document source.',
        refDetails(target));
    }
    if (!place.root.path) {
      throw new CairnError('not_found', 'The document source is not on this machine.', refDetails(target));
    }
    return { root: place.root, rel: place.rel, folder: place.folder };
  }
  const [key, ...parts] = target.replaceAll('\\', '/').split('/');
  const root = roots.find((item) => item.key === key);
  if (!root) {
    throw new CairnError('not_found', 'Unknown document source; run project docs for the paths.', refDetails(target));
  }
  if (!root.path) throw new CairnError('not_found', 'The document source is not on this machine.', refDetails(target));
  return { root, rel: parts.join('/') };
}

async function docOutline(body, obsidian, opts) {
  const { renderMarkdown } = await import('../../core/render.mjs');
  const resolveLink = ({ targetName }) => obsidian && !targetName ? { type: 'href', href: '#' } : null;
  const { outline } = renderMarkdown(body, { headings: true, topics: true, obsidian, resolveLink });
  return outline && clean(outline, opts);
}

const sectionSummary = ({ anchor, heading, level, bytes, open, closed, moved }) =>
  ({ anchor, heading, level, bytes, open, closed, moved });

function findSection(outline, name) {
  const anchor = name.replace(/^#/u, '');
  const exact = outline.find((entry) => entry.anchor === anchor);
  if (exact) return exact;
  const query = foldTr(anchor);
  const matches = outline.filter((entry) => entry.heading && foldTr(entry.heading) === query);
  if (matches.length === 1) return matches[0];
  let closest = matches.length ? matches : outline.filter((entry) =>
    foldTr(entry.anchor).includes(query) || foldTr(entry.heading).includes(query));
  if (!closest.length) {
    const ranked = outline.map((entry) => {
      const target = query.startsWith('sec-') || !entry.heading ? entry.anchor : entry.heading;
      return { entry, distance: editDistance(query, foldTr(target)) };
    });
    closest = ranked.sort((a, b) => a.distance - b.distance).map(({ entry }) => entry);
  }
  const hint = closest.slice(0, 5).map((entry) => entry.anchor).join(', ');
  throw new CairnError('not_found', 'Section not found.', { hint });
}

async function runDoc(ctx, [ref, target], opts) {
  if (opts.outline && opts.section !== undefined) {
    throw new CairnError('usage', 'Use either --outline or --section.');
  }
  const readingSections = opts.outline || opts.section !== undefined;
  const { id } = project(ctx, ref);
  const roots = documentRoots(ctx);
  const { root, rel, folder } = locate(roots, target);
  let doc;
  try {
    doc = readDoc(id, root, rel);
  } catch (error) {
    if (error instanceof CairnError && error.code === 'not_found') {
      error.details = { ...error.details, ...refDetails(target) };
    }
    throw error;
  }
  // A link says whether it names a file (blob) or a folder (tree); the project tree refuses a mismatch, so do we.
  if (folder !== undefined && folder !== (doc.kind === 'folder')) {
    throw new CairnError('not_found', 'Document not found.', refDetails(target));
  }
  const source = { kind: root.kind, name: root.name, key: root.key };
  const warnings = [];
  hiddenPaths([{ path: address(root.key, doc.rel) }], opts, warnings);
  if (doc.kind === 'folder') {
    if (readingSections) throw new CairnError('usage', '--outline and --section require a document.');
    if (doc.truncated) warnings.push('truncated');
    const raw = doc.items.map((item) => treeItem(item, roots));
    hiddenPaths(raw, opts, warnings);
    const items = clean(raw, opts);
    if (opts.compact) return { data: { items: compactLines(items) }, warnings };
    const data = { kind: 'folder', title: clean(doc.title, opts), path: clean(address(root.key, doc.rel), opts),
      file: localFile(root, doc.rel), source, original: sourceHref(root, doc.rel, true), items,
      truncated: doc.truncated };
    return { data: opts.json ? data : [data.title, data.path, ...lines(items)].join('\n'), warnings };
  }
  const path = clean(address(root.key, doc.rel), opts);
  const title = clean(doc.title, opts);
  const meta = { title, path, file: localFile(root, doc.rel), source, original: sourceHref(root, doc.rel),
    updated: doc.updated };
  const header = [oneLine(title), `${path}\t${doc.updated}`, ''];
  const obsidian = root.kind === 'vault';
  if (readingSections) {
    const outline = await docOutline(doc.body, obsidian, opts);
    if (!outline) throw new CairnError('validation', 'Cannot parse document sections.');
    if (opts.outline) {
      if (opts.json && !opts.compact) {
        return { data: { kind: 'outline', ...meta, sections: outline.map(sectionSummary) }, warnings };
      }
      const items = outline.map(({ anchor, open, closed, moved, bytes, heading }) =>
        [anchor, open, closed, moved, bytes, heading].join('\t'));
      return { data: opts.compact ? { items } : [...header, ...items].join('\n'), warnings };
    }
    const { anchor, heading, level, start, end } = findSection(outline, opts.section);
    const markdown = doc.body.split('\n').slice(start - 1, end - 1).join('\n');
    const body = bounded(clean(markdown, opts), opts['max-bytes'], warnings);
    const data = { kind: 'section', ...meta, section: { anchor, heading, level }, body };
    return { data: opts.json ? data : [...header, body].join('\n'), warnings };
  }
  if (opts.compact) return { data: { items: [['doc', path, oneLine(title)].join('\t')] }, warnings };
  const body = bounded(clean(doc.body, opts), opts['max-bytes'], warnings);
  const data = { kind: 'doc', ...meta, frontmatter: clean(plainData(doc.data ?? {}), opts), body };
  if (opts.json && warnings.includes('truncated') && Buffer.byteLength(doc.body) <= 1024 * 1024) {
    const outline = await docOutline(doc.body, obsidian, opts);
    if (outline) data.outline = outline.slice(0, 100).map(sectionSummary);
  }
  return { data: opts.json ? data : [...header, body].join('\n'), warnings };
}

/**
 * `cairn search` results for project documents, the same document search as the web search: each names its project
 * and the `<doc-path>` that `project doc` opens, plus the local file. Compact lines are `doc, project, path, title`.
 */
export function searchDocItems(ctx, query, opts, warnings, limit = 20) {
  const terms = searchTerms(query);
  return searchDocuments(ctx, query, limit).items.map((hit) => {
    const path = address(hit.root.key, hit.rel);
    hiddenPaths([{ path }], opts, warnings);
    const item = clean({ id: null, type: 'doc', ref: null, path, revision: null,
      meta: { project: hit.project.id, source: hit.root.key, updated: hit.updated },
      content: { title: hit.title, snippet: docSnippet(hit.body, terms) }, file: localFile(hit.root, hit.rel) }, opts);
    if (opts.compact) return ['doc', item.meta.project, item.path, item.content.title].map(oneLine).join('\t');
    item.content.snippet = bounded(item.content.snippet, opts['max-bytes'] ?? 65536, warnings);
    return item;
  });
}

export function docsCommands() {
  const base = { mode: 'read', needsData: true, dangerous: false };
  return [
    { ...base, name: 'project docs', summary: "List a project's documents from configured vaults and repositories.",
      args: ['<ref>'], options: readOptions, run: runTree },
    { ...base, name: 'project doc', summary: "Read one of a project's documents or folders, read-only.",
      args: ['<ref>', '<path|link>'], options: {
        ...readOptions,
        outline: boolean('List document sections and job counts.'),
        section: string('Read a section by anchor or unique heading.'),
      }, run: runDoc },
  ];
}
