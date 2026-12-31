import { markdownCode, parseProjectMarkdown } from './project-links.mjs';
import { foldTr, stripHidden } from './text.mjs';

const STARTER = { en: ['Goal and scope', 'Current decisions'], tr: ['Amaç ve kapsam', 'Güncel kararlar'] };

export function starterText(language) {
  return STARTER[language].map((title) => `## ${title}\n`).join('\n');
}

// A line made only of links (after an optional short label such as "Docs:"), every one of which is in the tree, is
// the project's document list; the cover shows it as the tree, so the description leaves it out.
const LINK = /\[((?:[^\[\]]|\[[^\]]*\])*)\]\(\s*<?([^\s)>]+)>?(?:\s+"[^"]*")?\s*\)/gu;
export function withoutDocLines(body, hrefs) {
  if (!hrefs.size) return body;
  const tree = parseProjectMarkdown(body);
  if (!tree) return body;
  const codeLines = new Set();
  for (const { type, position } of markdownCode(tree)) {
    if (type !== 'code') continue;
    for (let line = position.start.line; line <= position.end.line; line++) codeLines.add(line);
  }
  return body.split('\n').filter((line, index) => {
    if (codeLines.has(index + 1)) return true;
    const found = [...line.matchAll(LINK)].map((match) => match[2]);
    if (!found.length || !found.every((href) => hrefs.has(href))) return true;
    const rest = line.replace(LINK, '');
    return !/^\s*(?:[-*+]\s+)?(?:[^\s:[\]][^:[\]]{0,39}:)?[\s·•|,;–-]*$/u.test(rest);
  }).join('\n');
}

const visible = (text) => /[^\s\p{Cf}\p{Default_Ignorable_Code_Point}]/u.test(stripHidden(text).text);

function hasVisibleContent(node) {
  if (node.type === 'html') return visible(node.value.replace(/<!--[\s\S]*?(?:-->|$)/gu, ''));
  if (node.type === 'definition') return false;
  if (['image', 'imageReference', 'thematicBreak', 'footnoteReference'].includes(node.type)) return true;
  if (typeof node.checked === 'boolean') return true;
  if (typeof node.value === 'string') return visible(node.value);
  return (node.children ?? []).some(hasVisibleContent);
}

export function withoutEmptyHeadings(body) {
  const tree = parseProjectMarkdown(body);
  if (!tree) return body;
  const headings = [];
  const open = [];
  for (const node of tree.children) {
    if (node.type === 'heading') {
      while (open.length && open.at(-1).node.depth >= node.depth) open.pop();
      const heading = { node, empty: true };
      headings.push(heading);
      open.push(heading);
    } else if (hasVisibleContent(node)) {
      for (const heading of open) heading.empty = false;
    }
  }
  // The Markdown parser omits a leading BOM from its offsets.
  const bom = body.startsWith('\uFEFF') ? 1 : 0;
  let text = '', at = 0;
  for (const { node, empty } of headings) {
    if (!empty) continue;
    const { start, end } = node.position;
    const lineStart = bom + start.offset - start.column + 1;
    const lineEnd = bom + end.offset;
    text += body.slice(at, lineStart);
    const blank = body.slice(lineEnd).match(/^(?:[\t ]*(?:\r\n|\r|\n))+/u);
    at = lineEnd + (blank?.[0].length ?? 0);
  }
  return text + body.slice(at);
}

export function summaryIsEmpty(body, hrefs) {
  const text = withoutEmptyHeadings(withoutDocLines(body, hrefs));
  const tree = parseProjectMarkdown(text);
  return tree ? !tree.children.some(hasVisibleContent) : !visible(text);
}

function headingText(node) {
  if (node.type === 'html') return '';
  return node.value ?? node.alt ?? (node.children ?? []).map(headingText).join('');
}

export function withStarter(body, language) {
  const tree = parseProjectMarkdown(body);
  if (!tree) return body;
  const headings = new Set(tree.children.filter((node) => node.type === 'heading')
    .map((node) => foldTr(headingText(node)).trim()));
  const missing = STARTER[language].filter((title) => !headings.has(foldTr(title)));
  if (!missing.length) return body;
  const eol = body.match(/\r\n|\r|\n/u)?.[0] ?? '\n';
  const beforeEnd = body.replace(/(?:\r\n|\r|\n)$/u, '');
  const separator = !body ? '' : beforeEnd === body ? eol + eol : /[\r\n][\t ]*$/u.test(beforeEnd) ? '' : eol;
  return body + separator + missing.map((title) => `## ${title}${eol}`).join(eol);
}
