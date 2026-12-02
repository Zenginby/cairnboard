import { join } from 'node:path';
import { CairnError } from '../../core/errors.mjs';
import * as entity from '../../core/entity.mjs';
import { documentRoots } from '../../core/documents.mjs';
import { extractProjectLinks } from '../../core/project-links.mjs';
import { locateLink, projectDocTree, readDoc, sourceHref } from '../../core/project-docs.mjs';
import { oneLine } from '../../core/text.mjs';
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
  const items = clean(tree.items.map((item) => treeItem(item, roots)), opts);
  const warnings = tree.truncated ? ['truncated'] : [];
  if (opts.compact) return { data: { items: compactLines(items) }, warnings };
  const data = { project: { id, title: clean(title, opts) },
    sources: roots.map(({ kind, name, key, path }) => ({ kind, name, key, available: path !== null })),
    items, links: clean(tree.links.map(({ label, href }) => ({ label, href })), opts), truncated: tree.truncated };
  if (opts.json) return { data, warnings };
  const text = items.length ? lines(items) : ['No documents: no link in this project points at a configured source.'];
  return { data: text.join('\n'), warnings };
}

// `target` is a document address from `project docs`, or one of the project's own links (GitHub or obsidian://).
function locate(roots, target) {
  if (LINK.test(target)) {
    const place = locateLink(target, roots, { repoHome: true });
    if (!place) throw new CairnError('not_found', 'The link does not point into a configured document source.');
    if (!place.root.path) throw new CairnError('not_found', 'The document source is not on this machine.');
    return { root: place.root, rel: place.rel };
  }
  const [key, ...parts] = target.replaceAll('\\', '/').split('/');
  const root = roots.find((item) => item.key === key);
  if (!root) throw new CairnError('not_found', 'Unknown document source; run project docs for the paths.');
  if (!root.path) throw new CairnError('not_found', 'The document source is not on this machine.');
  return { root, rel: parts.join('/') };
}

function runDoc(ctx, [ref, target], opts) {
  const { id } = project(ctx, ref);
  const roots = documentRoots(ctx);
  const { root, rel } = locate(roots, target);
  const doc = readDoc(id, root, rel);
  const source = { kind: root.kind, name: root.name, key: root.key };
  if (doc.kind === 'folder') {
    const items = clean(doc.items.map((item) => treeItem(item, roots)), opts);
    if (opts.compact) return { data: { items: compactLines(items) } };
    const data = { kind: 'folder', title: clean(doc.title, opts), path: address(root.key, doc.rel),
      file: localFile(root, doc.rel), source, original: sourceHref(root, doc.rel, true), items };
    return { data: opts.json ? data : [data.title, data.path, ...lines(items)].join('\n') };
  }
  const warnings = [];
  const text = bounded(clean(doc.body, opts), opts['max-bytes'], warnings);
  const data = { kind: 'doc', title: clean(doc.title, opts), path: address(root.key, doc.rel),
    file: localFile(root, doc.rel), source, original: sourceHref(root, doc.rel), updated: doc.updated,
    frontmatter: clean(doc.data ?? {}, opts), body: text };
  if (opts.json) return { data, warnings };
  return { data: [oneLine(data.title), `${data.path}\t${data.updated}`, '', text].join('\n'), warnings };
}

export function docsCommands() {
  const base = { mode: 'read', needsData: true, dangerous: false };
  return [
    { ...base, name: 'project docs', summary: "List a project's documents from configured vaults and repositories.",
      args: ['<ref>'], options: {}, run: runTree },
    { ...base, name: 'project doc', summary: "Read one of a project's documents or folders, read-only.",
      args: ['<ref>', '<path|link>'], options: {}, run: runDoc },
  ];
}
