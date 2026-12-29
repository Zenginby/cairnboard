import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkRehype from 'remark-rehype';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import rehypeStringify from 'rehype-stringify';
import { linkTarget } from './links.mjs';
import { splitTopics, topicSource } from './doc-topics.mjs';
import { obsidianComments, stripObsidianComments } from './project-links.mjs';
import { normalizeId, isNoteKey } from './ids.mjs';
import { docAnchor, oneLine, slugify, stripHidden } from './text.mjs';
import { acceptanceItems } from './frontmatter.mjs';

export const RENDER_POLICY = '5';
const MAX_INPUT = 5 * 1024 * 1024;
const MAX_ENTRIES = 200;
const MAX_HTML = 20 * 1024 * 1024;
const MAX_HEADINGS = 500;
const MAX_HEADING_TEXT = 200;
const cache = new Map();
let cachedBytes = 0;

// Obsidian callout types (`> [!note] Title`); aliases fold into these for styling.
const CALLOUT_TYPES = ['note', 'info', 'tip', 'success', 'question', 'warning', 'danger', 'bug', 'example', 'quote',
  'abstract', 'todo'];
const CALLOUT_ALIASES = { summary: 'abstract', tldr: 'abstract', hint: 'tip', important: 'tip', check: 'success',
  done: 'success', help: 'question', faq: 'question', caution: 'warning', attention: 'warning', failure: 'danger',
  fail: 'danger', missing: 'danger', error: 'danger', cite: 'quote' };

// Retain the default clobber protection, but expose only attributes needed by Markdown.
/** @type {import('rehype-sanitize').Options} */
const schema = {
  ...defaultSchema,
  tagNames: defaultSchema.tagNames.filter((tag) => !['img', 'picture', 'source'].includes(tag)),
  attributes: {
    a: ['href', 'title', ['className', 'wikilink']],
    span: [['className', 'wikilink', 'wikilink-ghost']],
    ul: [['className', 'contains-task-list']],
    blockquote: [['className', 'callout', ...CALLOUT_TYPES.map((type) => `callout-${type}`)]],
    p: [['className', 'callout-title']],
    ol: ['start', ['className', 'contains-task-list']],
    li: [['className', 'task-list-item']],
    input: [['type', 'checkbox'], ['disabled', true], 'checked', 'ariaLabel', 'dataAcceptance'],
    th: ['align'], td: ['align'],
  },
  protocols: { href: ['http', 'https', 'mailto', 'obsidian'] },
};

function allowedLink(href, docs = false) {
  if (typeof href !== 'string' || /[\s\p{Cc}\p{Cf}\\]/u.test(href)) return false;
  if (href.startsWith('#')) return true;
  if (href.startsWith('/') && !href.startsWith('//')) {
    try {
      const decoded = decodeURIComponent(href);
      return !decoded.startsWith('//') && !/[\\\p{Cc}]/u.test(decoded);
    } catch { return false; }
  }
  if (/^(?:https?:\/\/|mailto:)/iu.test(href)) {
    try { return ['http:', 'https:', 'mailto:'].includes(new URL(href).protocol); } catch { return false; }
  }
  if (!/^obsidian:\/\/open\?[^#]+$/u.test(href)) return false;
  const params = new URL(href).searchParams;
  return [...params].length === 2 && params.has('vault') && params.has('file')
    && Boolean(params.get('vault')) && (docs || Boolean(params.get('file')));
}

function wikiHref(resolved, heading) {
  // A document page or Obsidian itself, already built by the server; the link policy below still checks it.
  if (resolved?.type === 'href' && typeof resolved.href === 'string') {
    if (resolved.href === '#' && heading) return `#sec-${slugify(heading)}`;
    if (resolved.href.startsWith('/')) return `${resolved.href}${heading ? `#sec-${slugify(heading)}` : ''}`;
    return resolved.href.startsWith('obsidian://') ? resolved.href : null;
  }
  const routes = { note: 'notes', research: 'research', card: 'cards', project: 'projects', journal: 'journal' };
  if (!resolved || !Object.hasOwn(routes, resolved.type)) return null;
  const id = normalizeId(resolved.id)
    ?? (resolved.type === 'note' && isNoteKey(resolved.id) ? resolved.id : null)
    ?? (resolved.type === 'journal' && /^\d{4}-\d{2}-\d{2}$/u.test(resolved.id) ? resolved.id : null);
  if (!id) return null;
  const fragment = resolved.type === 'journal' ? resolved.job : heading && slugify(heading);
  return `/${routes[resolved.type]}/${id}${fragment ? `#${fragment}` : ''}`;
}

// Visit text only; link labels must not acquire nested anchors, and code is never traversed.
function wikiText(tree, visit) {
  if (['link', 'linkReference', 'code', 'inlineCode'].includes(tree.type)) return;
  if (!tree.children) return;
  tree.children = tree.children.flatMap((node) => {
    if (node.type === 'text') return visit(node);
    wikiText(node, visit);
    return [node];
  });
}

const wikiPattern = /\[\[([^[\]\n]+)\]\]/gu;
const targetKey = ({ targetName, heading }) => JSON.stringify([targetName, heading]);

function wikiLinks() {
  return (tree, file) => {
    wikiText(tree, (node) => {
      const nodes = [];
      let start = 0;
      for (const match of node.value.matchAll(wikiPattern)) {
        if (match.index > start) nodes.push({ type: 'text', value: node.value.slice(start, match.index) });
        const target = linkTarget(match[0]);
        const href = file.data.resolutions.get(targetKey(target));
        const label = match[1].includes('|') ? match[1].slice(match[1].indexOf('|') + 1)
          : target.targetName || (href?.startsWith('#') ? target.heading : '');
        nodes.push({ type: 'text', value: label, data: {
          hName: href ? 'a' : 'span',
          hProperties: { className: href ? ['wikilink'] : ['wikilink', 'wikilink-ghost'], ...(href ? { href } : {}) },
          hChildren: [{ type: 'text', value: label }],
        } });
        start = match.index + match[0].length;
      }
      if (start < node.value.length) nodes.push({ type: 'text', value: node.value.slice(start) });
      return nodes;
    });
  };
}

// Evidence is a child list item in both tight and loose Markdown lists. Use its source line so ordinary
// list items are unaffected, and build the full link before HTML sanitizing and link checks.
function acceptanceLinks() {
  return (tree, file) => {
    const links = file.data.evidenceLinks;
    if (!links.size) return;
    function walk(node) {
      const link = node.type === 'listItem' && links.get(node.position?.start.line);
      const paragraph = link && node.children[0];
      if (paragraph?.type === 'paragraph' && paragraph.position.start.line === paragraph.position.end.line) {
        paragraph.children = [{ type: 'text', value: 'Evidence: ' },
          { type: 'link', url: link.href, children: [{ type: 'text', value: link.label }] }];
      }
      for (const child of node.children ?? []) walk(child);
    }
    walk(tree);
  };
}

function imageLinks() {
  return (tree) => {
    function walk(node) {
      if (node.type === 'element' && node.tagName === 'img') {
        node.tagName = 'a';
        node.children = [{ type: 'text', value: node.properties.alt ?? '' }];
        node.properties = { href: node.properties.src, title: node.properties.title };
      }
      for (const child of node.children ?? []) walk(child);
    }
    walk(tree);
  };
}

function textOf(node) {
  return node.type === 'text' ? node.value : (node.children ?? []).map(textOf).join('');
}

// Labels every task checkbox and marks those the core counts as Acceptance items with their one-based number, so
// a page can offer exactly the items `card check` would change. The number comes from the item's source line.
function taskLabels() {
  return (tree, file) => {
    const numbers = file.data.acceptance ?? new Map();
    function walk(node, item) {
      if (node.type === 'element' && node.tagName === 'li') {
        item = node.properties.className?.includes('task-list-item') ? node : null;
      }
      if (item && node.type === 'element' && node.tagName === 'input' && node.properties.type === 'checkbox') {
        node.properties.ariaLabel = textOf(item).trim().slice(0, 120).trimEnd();
        const number = numbers.get(item.position?.start.line);
        if (number) node.properties.dataAcceptance = number;
      }
      for (const child of node.children ?? []) walk(child, item);
    }
    walk(tree, null);
  };
}

function safeLinks() {
  return (tree, file) => {
    function walk(node) {
      if (!node.children) return;
      node.children = node.children.map((child) => {
        walk(child);
        if (child.type !== 'element' || child.tagName !== 'a') return child;
        if (!allowedLink(child.properties.href, Boolean(file.data.docLinks))) {
          return { type: 'text', value: textOf(child) };
        }
        if (/^https?:/iu.test(child.properties.href)) child.properties.rel = ['noopener', 'noreferrer'];
        return child;
      });
    }
    walk(tree);
  };
}

const headingText = (node) => oneLine(textOf(node)).trim().slice(0, MAX_HEADING_TEXT).trimEnd();

// Lists h2 and h3 when requested. Project documents also need destinations for links to every heading level.
// Runs on the sanitized tree; the `sec-` prefix keeps headings clear of IDs used by the page shell.
function headingAnchors() {
  return (tree, file) => {
    const { toc } = file.data;
    const links = file.data.docLinks || file.data.topics;
    if (!toc && !links) return;
    const counts = new Map();
    const used = new Set();
    function walk(node) {
      const list = toc && toc.length < MAX_HEADINGS && (node.tagName === 'h2' || node.tagName === 'h3');
      if (node.type === 'element' && (list || (links && /^h[1-6]$/u.test(node.tagName)))) {
        const text = headingText(node);
        if (!text && !links) return;
        const base = slugify(text);
        let number = (counts.get(base) ?? 0) + 1;
        let id = `sec-${number === 1 ? base : `${base}-${number}`}`;
        while (links && used.has(id)) id = `sec-${base}-${++number}`;
        counts.set(base, number);
        if (links) used.add(id);
        node.properties = { ...node.properties, id };
        if (list && text) toc.push({ id, level: Number(node.tagName[1]), text });
        return;
      }
      if (!links && toc.length >= MAX_HEADINGS) return;
      for (const child of node.children ?? []) walk(child);
    }
    walk(tree);
  };
}

// `> [!type] Title` as the first line of a blockquote marks an Obsidian callout: the quote gets the type as a class and
// the title its own paragraph. Only for documents rendered with `obsidian`.
function callouts() {
  return (tree, file) => {
    if (!file.data.obsidian) return;
    function walk(node) {
      for (const child of node.children ?? []) walk(child);
      if (node.type !== 'blockquote') return;
      const first = node.children?.[0];
      const text = first?.type === 'paragraph' ? first.children?.[0] : null;
      const match = text?.type === 'text' ? /^\[!([A-Za-z-]+)\][+-]?[ \t]*([^\n]*)(?:\n|$)/u.exec(text.value) : null;
      if (!match) return;
      const raw = match[1].toLowerCase();
      const type = CALLOUT_TYPES.includes(raw) ? raw : Object.hasOwn(CALLOUT_ALIASES, raw)
        ? CALLOUT_ALIASES[raw] : 'note';
      text.value = text.value.slice(match[0].length);
      const titleText = match[2].trim() || raw.charAt(0).toUpperCase() + raw.slice(1);
      const rest = text.value || first.children.length > 1 ? [first] : [];
      if (!text.value) first.children.shift();
      node.data = { hProperties: { className: ['callout', `callout-${type}`] } };
      node.children = [{ type: 'paragraph', data: { hProperties: { className: ['callout-title'] } },
        children: [{ type: 'text', value: titleText }] }, ...rest, ...node.children.slice(1)];
    }
    walk(tree);
  };
}

const SCHEME = /^[a-z][a-z0-9+.-]*:/iu;
const encodePath = (rel) => rel.split('/').map(encodeURIComponent).join('/');

// Rewrites links inside a project document (option `docLinks`): a relative link to a file of the same source, an
// `obsidian://` link into a configured vault and a GitHub link into a configured repository open as document pages.
// Other relative links open the file where it lives. Runs after sanitizing; the link policy still checks the result.
function docLinks() {
  return (tree, file) => {
    const options = file.data.docLinks;
    if (!options) return;
    const resolutions = new Map(options.resolutions ?? []);
    const page = (key, rel) => `${options.base}/${encodeURIComponent(key)}${rel ? `/${encodePath(rel)}` : ''}`;
    const markdownTarget = (rel) => /\.md$/iu.test(rel) || !posix.extname(rel);
    function rewrite(href) {
      if (href.startsWith('#')) return href.length > 1 ? docAnchor(href.slice(1)) : href;
      if (href.startsWith('/')) return href;
      if (SCHEME.test(href)) {
        if (!resolutions.size) return href;
        try {
          const url = new URL(href).href;
          return allowedLink(url, true) ? resolutions.get(url) ?? href : href;
        } catch { return href; }
      }
      const [pathPart, hash = ''] = href.split('#');
      let decoded;
      try { decoded = decodeURIComponent(pathPart.split('?')[0]); } catch { return href; }
      const joined = posix.normalize(posix.join(options.dir || '.', decoded)).replace(/\/+$/u, '');
      if (joined.startsWith('..') || posix.isAbsolute(joined)) return href;
      const rel = joined === '.' ? '' : joined;
      if (markdownTarget(rel)) return `${page(options.key, rel)}${docAnchor(hash)}`;
      // Anything else (images, code) opens where it lives.
      return options.source?.kind === 'vault'
        ? `obsidian://open?${new URLSearchParams({ vault: options.source.name, file: rel })}`
        : options.source?.kind === 'repo'
          ? `https://github.com/${options.source.name}/blob/HEAD/${encodePath(rel)}` : href;
    }
    function walk(node) {
      if (node.type === 'element' && node.tagName === 'a' && typeof node.properties.href === 'string'
        && !node.properties.className?.includes('wikilink')) {
        node.properties.href = rewrite(node.properties.href);
      }
      for (const child of node.children ?? []) walk(child);
    }
    walk(tree);
  };
}

const processor = unified().use(remarkParse).use(remarkGfm).use(wikiLinks).use(acceptanceLinks).use(callouts)
  .use(remarkRehype).use(imageLinks).use(taskLabels).use(rehypeSanitize, schema).use(docLinks).use(safeLinks)
  .use(headingAnchors)
  .use(rehypeStringify).freeze();

// Headings arrive in file order. Only comments before the heading can shift its source line.
function sourceLines(visible, ranges) {
  let next = 0;
  let skipped = 0;
  let removed = 0;
  return (line, offset) => {
    while (next < ranges.length && ranges[next][0] <= offset + skipped) {
      const [start, end] = ranges[next++];
      removed += visible.slice(start, end).split('\n').length - 1;
      skipped += end - start;
    }
    return line + removed;
  };
}

// Very deep nesting overflows the parser's stack; such a page is shown without its rendered body.
export function renderMarkdown(markdown, options = {}) {
  try {
    return render(markdown, options);
  } catch (error) {
    if (error instanceof RangeError) return { html: null, failed: true };
    throw error;
  }
}

/**
 * With `headings`, each h2 and h3 gets an id and the result carries `toc`, a list of `{ id, level, text }`.
 * @param {string} markdown
 * @param {{ resolveLink?: (target: *) => *, headings?: boolean, topics?: boolean, docLinks?: *, obsidian?: boolean,
 * evidenceLinks?: Array<[number, { href: string, label: string }]> }} [options]
 */
function render(markdown, options = {}) {
  const { resolveLink = () => null, headings = false, docLinks: links = null, obsidian = false,
    topics = false, evidenceLinks = [] } = options;
  if (Buffer.byteLength(markdown, 'utf8') > MAX_INPUT) return { html: null, tooLarge: true };
  // Obsidian `%%comments%%` are hidden in Obsidian's reading view; hide them here too.
  const visible = stripHidden(markdown).text;
  const ranges = obsidian ? obsidianComments(visible) : [];
  const cleaned = ranges.length ? stripObsidianComments(visible, ranges) : visible;
  const tree = processor.parse(cleaned);
  const resolutions = new Map();
  wikiText(tree, (node) => {
    for (const match of node.value.matchAll(wikiPattern)) {
      const target = linkTarget(match[0]);
      const key = targetKey(target);
      if (!resolutions.has(key)) resolutions.set(key, wikiHref(resolveLink(target), target.heading));
    }
    return [node];
  });
  // Hidden characters are stripped for display only; the core reads the stored text, so items are counted there.
  // Stripping never removes a line feed, so line numbers agree.
  const acceptance = new Map(acceptanceItems(markdown).map((item, index) => [item.line, index + 1]));
  const digest = createHash('sha256').update(topics ? markdown : cleaned).update('\0').update(RENDER_POLICY)
    .update('\0').update(JSON.stringify([...resolutions])).update('\0').update(JSON.stringify([...acceptance]))
    .update('\0').update(headings ? 'headings' : '').update('\0').update(obsidian ? 'obsidian' : '')
    .update('\0').update(topics ? 'topics' : '')
    .update('\0').update(JSON.stringify(links)).update('\0').update(JSON.stringify(evidenceLinks)).digest('hex');
  const answer = ({ html, toc, details }) => ({
    html,
    ...(headings ? { toc: toc.map((entry) => ({ ...entry })) } : {}),
    ...(topics ? structuredClone(details) : {}),
  });
  const hit = cache.get(digest);
  if (hit) {
    cache.delete(digest);
    cache.set(digest, hit);
    return answer(hit);
  }
  const toc = [];
  const data = { resolutions, acceptance, obsidian, topics, docLinks: links, evidenceLinks: new Map(evidenceLinks),
    ...(headings ? { toc } : {}) };
  const sanitized = processor.runSync(tree, { data });
  const html = processor.stringify(sanitized);
  let details = null;
  if (topics) {
    const lines = cleaned.split('\n');
    // Inline Markdown can pair a job marker with punctuation in its title. Keep the original lines for state.
    const patched = topicSource(sanitized, lines);
    const topicTree = patched ? processor.runSync(processor.parse(patched), { data: { ...data, toc: [] } }) : sanitized;
    details = splitTopics(topicTree, {
      lines, originalLine: sourceLines(visible, ranges), markdown, headingText,
      toHtml: (children) => processor.stringify({ type: 'root', children }),
    });
  }
  const bytes = Buffer.byteLength(html, 'utf8') + (details ? Buffer.byteLength(JSON.stringify(details)) : 0);
  if (bytes <= MAX_HTML) {
    cache.set(digest, { html, bytes, toc, details });
    cachedBytes += bytes;
    while (cache.size > MAX_ENTRIES || cachedBytes > MAX_HTML) {
      const oldest = cache.keys().next().value;
      cachedBytes -= cache.get(oldest).bytes;
      cache.delete(oldest);
    }
  }
  return answer({ html, toc, details });
}
