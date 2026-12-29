import { normalizeId } from './ids.mjs';
import { slugify } from './text.mjs';

const MARKER = /^\s*(?:[-*+]|\d{1,9}[.)])\s+\[([^\p{L}\p{N}]|[xX])\]\s+\S/u;
const MOVED = /^\s*(?:[-*+]|\d{1,9}[.)])\s+(c-\S+)(?:\s|$)/u;
const BLOCK = new Set(['ul', 'ol', 'blockquote', 'pre', 'table', 'hr', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

function textOf(node) {
  return node.type === 'text' ? node.value : node.children.map(textOf).join('');
}

function hasVisibleContent(node) {
  if (node.type === 'text') return Boolean(node.value.trim());
  return node.children.some(hasVisibleContent);
}

export function topicSource(tree, lines) {
  let patched;
  for (const list of tree.children) {
    if (list.tagName !== 'ul' && list.tagName !== 'ol') continue;
    for (const item of list.children) {
      if (item.tagName !== 'li') continue;
      const index = item.position.start.line - 1;
      const marker = MARKER.exec(lines[index])?.[1];
      if (!['~', '*', '_'].includes(marker)) continue;
      patched ??= lines.slice();
      patched[index] = lines[index].replace(`[${marker}]`, '[ ]');
    }
  }
  return patched?.join('\n');
}

function stateOf(marker) {
  if (marker === 'x' || marker === 'X') return 'closed';
  if (marker === '-') return 'cancelled';
  if (marker === '~' || marker === '/') return 'started';
  return 'open';
}

function stepsOf(item, lines) {
  let done = 0;
  let total = 0;
  function walk(node) {
    for (const child of node.children ?? []) {
      if (child.tagName === 'li') {
        const marker = MARKER.exec(lines[child.position.start.line - 1])?.[1];
        if (marker) {
          total++;
          if (['closed', 'cancelled'].includes(stateOf(marker))) done++;
        }
      }
      walk(child);
    }
  }
  walk(item);
  return total ? { done, total } : null;
}

// Split only between inline elements, never inside a link or formatting.
function splitLine(nodes) {
  for (const [index, node] of nodes.entries()) {
    if (node.tagName === 'br') {
      const rest = nodes.slice(index + 1);
      if (rest[0]?.value === '\n') rest.shift();
      return [nodes.slice(0, index), rest];
    }
    const match = /\r?\n/u.exec(textOf(node));
    if (!match) continue;
    if (node.type !== 'text') break;
    const line = nodes.slice(0, index);
    line.push({ ...node, value: node.value.slice(0, match.index) });
    const rest = nodes.slice(index + 1);
    rest.unshift({ ...node, value: node.value.slice(match.index + match[0].length) });
    return [line, rest];
  }
  return [nodes, []];
}

// Keep the label in the disclosure and move the interactive links into its content.
function extractLinks(nodes, links) {
  return nodes.flatMap((node) => {
    if (node.tagName === 'a') {
      if (links.length) links.push({ type: 'text', value: ' ' });
      links.push(node);
      return node.children;
    }
    return node.children ? { ...node, children: extractLinks(node.children, links) } : node;
  });
}

function jobText(item, card, toHtml) {
  const children = item.children;
  const block = children.findIndex((node) => BLOCK.has(node.tagName));
  const first = children[block];
  const heading = /^h[1-6]$/u.test(first?.tagName) && first.position.start.line === item.position.start.line;
  const paragraph = first?.tagName === 'p' || heading ? first : null;
  const inline = paragraph ? paragraph.children.slice() : children.slice(0, block < 0 ? children.length : block);
  const rest = block < 0 ? [] : children.slice(block + (paragraph ? 1 : 0));
  // Tight lists have a generated newline between the inline content and a nested block.
  if (inline.at(-1)?.value === '\n') inline.pop();
  const checkbox = inline[0]?.tagName === 'input';
  if (checkbox) inline.shift();
  if (inline[0]?.type === 'text') {
    const prefix = card ? /^\S+[ \t·:\p{Pd}]*/u : checkbox ? /^\s+/u : /^\[.\]\s+/u;
    inline[0] = { ...inline[0], value: inline[0].value.replace(prefix, '') };
  }
  const [line, continuation] = splitLine(inline);
  if (continuation.some(hasVisibleContent)) {
    rest.unshift({ type: 'element', tagName: 'p', properties: {}, children: continuation });
  }
  const text = line.map(textOf).join('');
  const details = toHtml(rest).trim();
  if (!details) return { line: toHtml(line), text, rest: null };
  const links = [];
  const summary = extractLinks(line, links);
  const prefix = links.length ? toHtml([{ type: 'element', tagName: 'p', properties: {}, children: links }]) : '';
  return { line: toHtml(summary), text, rest: prefix + details };
}

function uniqueNames() {
  const counts = new Map();
  return (base) => {
    let number = (counts.get(base) ?? 0) + 1;
    let name = number === 1 ? base : `${base}-${number}`;
    while (counts.has(name)) name = `${base}-${++number}`;
    counts.set(base, number);
    counts.set(name, 1);
    return name;
  };
}

function sectionBlocks(nodes, counts, { lines, toHtml, keyOf, idOf }) {
  const blocks = [];
  let pending = [];
  function flush() {
    const html = toHtml(pending).trim();
    if (html) blocks.push({ type: 'text', html });
    pending = [];
  }
  let visible = false;
  function readItem(item) {
    const source = lines[item.position.start.line - 1];
    const marker = MARKER.exec(source)?.[1];
    const candidate = MOVED.exec(source)?.[1];
    const card = normalizeId(candidate) === candidate ? candidate : null;
    if (!marker && !card) {
      visible ||= hasVisibleContent(item);
      return { type: 'item', html: toHtml(item.children) };
    }
    const state = card ? 'moved' : stateOf(marker);
    if (card) counts.moved++;
    else if (state === 'closed' || state === 'cancelled') counts.closed++;
    else counts.open++;
    const { line, text, rest } = jobText(item, card, toHtml);
    const code = /^(\p{Lu}{2,10}-\d+)(?![\p{L}\p{N}])/u.exec(text)?.[1] ?? null;
    const key = keyOf(slugify(code ?? text));
    const id = code ? idOf(`job-${slugify(code)}`) : null;
    return { type: 'job', key, id, code, card, state, line, rest, steps: stepsOf(item, lines) };
  }
  for (const node of nodes) {
    if (node.tagName === 'ul' || node.tagName === 'ol') {
      const items = node.children.filter((child) => child.tagName === 'li').map(readItem);
      if (items.some((item) => item.type === 'job')) {
        flush();
        const start = node.tagName === 'ol' ? node.properties.start ?? 1 : null;
        blocks.push({ type: 'jobs', start, items });
        continue;
      }
    }
    if (!/^h[1-6]$/u.test(node.tagName)) visible ||= hasVisibleContent(node);
    pending.push(node);
  }
  flush();
  return { blocks, visible: visible || counts.open > 0 || counts.moved > 0 };
}

export function splitTopics(tree, { lines, originalLine, markdown, toHtml, headingText }) {
  const source = markdown.split('\n');
  const groups = [{ title: null, start: 1, nodes: [] }];
  for (const node of tree.children) {
    if (node.tagName === 'h2' || node.tagName === 'h3') {
      const { line, offset } = node.position.start;
      groups.push({ title: node, start: originalLine(line, offset), nodes: [] });
    } else groups.at(-1).nodes.push(node);
  }

  const context = { lines, toHtml, keyOf: uniqueNames(), idOf: uniqueNames() };
  const outline = [];
  const sections = [];
  const general = { open: 0, closed: 0, moved: 0 };
  const topics = [];
  const labels = new Map();
  let parent = '';
  let phase = '';
  let total = 0;
  let hasGeneral = false;
  let visibleGeneral = false;
  for (const [index, { title, start, nodes }] of groups.entries()) {
    const counts = title ? { open: 0, closed: 0, moved: 0 } : general;
    const { blocks, visible } = sectionBlocks(nodes, counts, context);
    if (!title && !blocks.length) continue;
    const end = groups[index + 1]?.start ?? source.length + 1;
    const bytes = Buffer.byteLength(source.slice(start - 1, end - 1).join('\n'));
    const anchor = title?.properties.id ?? 'intro';
    const heading = title ? headingText(title) : '';
    const level = title ? Number(title.tagName[1]) : 0;
    outline.push({ anchor, heading, level, start, end, bytes, ...counts });
    const jobs = counts.open + counts.closed + counts.moved;
    total += jobs;
    const topic = title && jobs ? anchor : null;
    if (!topic) {
      hasGeneral ||= visible || counts.closed > 0;
      visibleGeneral ||= visible;
    }
    sections.push({ anchor, topic, heading: title ? toHtml([title]) : null, blocks });
    if (level === 2) parent = heading;
    if (topic) {
      labels.set(heading, (labels.get(heading) ?? 0) + 1);
      topics.push({ anchor, label: heading, parent: level === 3 ? parent : phase, ...counts });
    }
    for (const node of nodes) {
      if (node.tagName === 'h1') {
        phase = headingText(node);
        parent = '';
      }
    }
  }
  if (topics.length < 2 || total < 8) return { outline, view: null };
  const initial = visibleGeneral ? 'intro' : topics.find((topic) => topic.open)?.anchor ?? 'all';
  const named = topics.map(({ label, parent, ...topic }) => ({
    ...topic, label: parent && labels.get(label) > 1 ? `${parent} / ${label}` : label,
  }));
  return { outline, view: { initial, general: hasGeneral ? general : null, topics: named, sections } };
}
