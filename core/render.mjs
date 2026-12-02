import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkRehype from 'remark-rehype';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import rehypeStringify from 'rehype-stringify';
import { linkTarget } from './links.mjs';
import { normalizeId, isNoteKey } from './ids.mjs';
import { oneLine, slugify, stripHidden } from './text.mjs';
import { acceptanceItems } from './frontmatter.mjs';

export const RENDER_POLICY = '4';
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

function allowedLink(href) {
  if (typeof href !== 'string' || /[\s\p{Cc}\p{Cf}\\]/u.test(href)) return false;
  if (href.startsWith('#')) return true;
  if (href.startsWith('/') && !href.startsWith('//')) {
    try {
      const decoded = decodeURIComponent(href);
      return !decoded.startsWith('//') && !/[\\\p{Cc}]/u.test(decoded);
    } catch { return false; }
  }
  if (/^(?:https?:\/\/|mailto:)/u.test(href)) {
    try { return ['http:', 'https:', 'mailto:'].includes(new URL(href).protocol); } catch { return false; }
  }
  if (!/^obsidian:\/\/open\?[^#]+$/u.test(href)) return false;
  const params = new URL(href).searchParams;
  return [...params].length === 2 && params.has('vault') && params.has('file')
    && Boolean(params.get('vault')) && Boolean(params.get('file'));
}

function wikiHref(resolved, heading) {
  // A document page or Obsidian itself, already built by the server; the link policy below still checks it.
  if (resolved?.type === 'href' && typeof resolved.href === 'string') {
    if (resolved.href.startsWith('/')) return `${resolved.href}${heading ? `#sec-${slugify(heading)}` : ''}`;
    return resolved.href.startsWith('obsidian://') ? resolved.href : null;
  }
  const routes = { note: 'notes', research: 'research', card: 'cards', project: 'projects', journal: 'journal' };
  if (!resolved || !Object.hasOwn(routes, resolved.type)) return null;
  const id = normalizeId(resolved.id)
    ?? (resolved.type === 'note' && isNoteKey(resolved.id) ? resolved.id : null)
    ?? (resolved.type === 'journal' && /^\d{4}-\d{2}-\d{2}$/u.test(resolved.id) ? resolved.id : null);
  if (!id) return null;
  return `/${routes[resolved.type]}/${id}${heading ? `#${slugify(heading)}` : ''}`;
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
        const label = match[1].includes('|') ? match[1].slice(match[1].indexOf('|') + 1) : target.targetName;
        const href = file.data.resolutions.get(targetKey(target));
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
  return (tree) => {
    function walk(node) {
      if (!node.children) return;
      node.children = node.children.map((child) => {
        walk(child);
        if (child.type !== 'element' || child.tagName !== 'a') return child;
        if (!allowedLink(child.properties.href)) return { type: 'text', value: textOf(child) };
        if (/^https?:/u.test(child.properties.href)) child.properties.rel = ['noopener', 'noreferrer'];
        return child;
      });
    }
    walk(tree);
  };
}

// Gives each h2 and h3 an id and lists them, when the caller asks for the list. It runs on the sanitized tree, so an
// id is a property of an element node; the HTML text is never rewritten. The `sec-` prefix keeps a heading from
// taking an id the page shell already uses.
function headingAnchors() {
  return (tree, file) => {
    const toc = file.data.toc;
    if (!toc) return;
    const counts = new Map();
    function walk(node) {
      if (toc.length >= MAX_HEADINGS) return;
      if (node.type === 'element' && (node.tagName === 'h2' || node.tagName === 'h3')) {
        const text = oneLine(textOf(node)).trim().slice(0, MAX_HEADING_TEXT).trimEnd();
        if (!text) return;
        const base = slugify(text);
        const seen = counts.get(base) ?? 0;
        counts.set(base, seen + 1);
        const id = `sec-${seen ? `${base}-${seen + 1}` : base}`;
        node.properties = { ...node.properties, id };
        toc.push({ id, level: Number(node.tagName[1]), text });
        return;
      }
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
      const type = CALLOUT_TYPES.includes(raw) ? raw : CALLOUT_ALIASES[raw] ?? 'note';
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
    const vaults = new Map(options.vaults ?? []);
    const repos = new Map(options.repos ?? []);
    const page = (key, rel) => `${options.base}/${encodeURIComponent(key)}${rel ? `/${encodePath(rel)}` : ''}`;
    const anchor = (hash) => {
      if (!hash) return '';
      try { return `#sec-${slugify(decodeURIComponent(hash))}`; } catch { return ''; }
    };
    const markdownTarget = (rel) => /\.md$/iu.test(rel) || !posix.extname(rel);
    function rewrite(href) {
      if (href.startsWith('#')) return href.length > 1 ? anchor(href.slice(1)) : href;
      if (href.startsWith('/')) return href;
      if (href.startsWith('obsidian://')) {
        let parsed;
        try { parsed = new URL(href); } catch { return href; }
        const key = vaults.get(parsed.searchParams.get('vault'));
        const target = parsed.searchParams.get('file');
        if (!key || !target) return href;
        return page(key, /\.md$/iu.test(target) ? target : `${target}.md`);
      }
      if (/^https:\/\/(?:www\.)?github\.com\//iu.test(href)) {
        let parsed;
        try { parsed = new URL(href); } catch { return href; }
        let parts;
        try { parts = parsed.pathname.split('/').filter(Boolean).map(decodeURIComponent); } catch { return href; }
        const key = repos.get(`${parts[0]}/${parts[1]}`.toLowerCase());
        if (!key || parts.length < 4 || !['blob', 'tree'].includes(parts[2])) return href;
        const rel = parts.slice(4).join('/');
        if (parts[2] === 'blob' && !/\.md$/iu.test(rel)) return href;
        return `${page(key, rel)}${anchor(parsed.hash.slice(1))}`;
      }
      if (SCHEME.test(href) || href.startsWith('//')) return href;
      const [pathPart, hash = ''] = href.split('#');
      let decoded;
      try { decoded = decodeURIComponent(pathPart.split('?')[0]); } catch { return href; }
      const joined = posix.normalize(posix.join(options.dir || '.', decoded)).replace(/\/+$/u, '');
      if (joined.startsWith('..') || posix.isAbsolute(joined)) return href;
      const rel = joined === '.' ? '' : joined;
      if (markdownTarget(rel)) return `${page(options.key, rel)}${anchor(hash)}`;
      // Anything else (images, code) opens where it lives.
      return options.source?.kind === 'vault'
        ? `obsidian://open?${new URLSearchParams({ vault: options.source.name, file: rel })}`
        : options.source?.kind === 'repo'
          ? `https://github.com/${options.source.name}/blob/HEAD/${encodePath(rel)}` : href;
    }
    function walk(node) {
      if (node.type === 'element' && node.tagName === 'a' && typeof node.properties.href === 'string') {
        node.properties.href = rewrite(node.properties.href);
      }
      for (const child of node.children ?? []) walk(child);
    }
    walk(tree);
  };
}

const processor = unified().use(remarkParse).use(remarkGfm).use(wikiLinks).use(callouts)
  .use(remarkRehype).use(imageLinks).use(taskLabels).use(rehypeSanitize, schema).use(docLinks).use(safeLinks)
  .use(headingAnchors)
  .use(rehypeStringify).freeze();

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
 * @param {{ resolveLink?: (target: *) => *, headings?: boolean, docLinks?: *, obsidian?: boolean }} [options]
 */
function render(markdown, options = {}) {
  const { resolveLink = () => null, headings = false, docLinks: links = null, obsidian = false } = options;
  if (Buffer.byteLength(markdown, 'utf8') > MAX_INPUT) return { html: null, tooLarge: true };
  // Obsidian `%%comments%%` are hidden in Obsidian's reading view; hide them here too.
  const cleaned = obsidian ? stripHidden(markdown).text.replace(/%%[\s\S]*?%%/gu, '') : stripHidden(markdown).text;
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
  const digest = createHash('sha256').update(cleaned).update('\0').update(RENDER_POLICY)
    .update('\0').update(JSON.stringify([...resolutions])).update('\0').update(JSON.stringify([...acceptance]))
    .update('\0').update(headings ? 'headings' : '').update('\0').update(obsidian ? 'obsidian' : '')
    .update('\0').update(JSON.stringify(links)).digest('hex');
  const answer = ({ html, toc }) => (headings ? { html, toc: toc.map((entry) => ({ ...entry })) } : { html });
  const hit = cache.get(digest);
  if (hit) {
    cache.delete(digest);
    cache.set(digest, hit);
    return answer(hit);
  }
  const toc = [];
  const data = { resolutions, acceptance, obsidian, docLinks: links, ...(headings ? { toc } : {}) };
  const html = processor.stringify(processor.runSync(tree, { data }));
  const bytes = Buffer.byteLength(html, 'utf8');
  if (bytes <= MAX_HTML) {
    cache.set(digest, { html, bytes, toc });
    cachedBytes += bytes;
    while (cache.size > MAX_ENTRIES || cachedBytes > MAX_HTML) {
      const oldest = cache.keys().next().value;
      cachedBytes -= cache.get(oldest).bytes;
      cache.delete(oldest);
    }
  }
  return answer({ html, toc });
}
