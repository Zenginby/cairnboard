import { test } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { renderMarkdown, RENDER_POLICY } from '../core/render.mjs';

const html = (markdown, resolveLink) => renderMarkdown(markdown, { resolveLink }).html;

test('raw HTML, comments, executable elements and attributes never reach the result', () => {
  for (const markdown of [
    '<script>alert(1)</script>', '<iframe src="https://example.com"></iframe>',
    '<object data="https://example.com"></object>', '<embed src="https://example.com">',
    '<svg><script>alert(1)</script></svg>', '<form><input autofocus onfocus="alert(1)"></form>',
    '<div style="color:red" onclick="alert(1)">raw block</div>',
    'Before <span style="color:red" onmouseover="alert(1)">inline</span> after',
    '<a id="location" name="document" href="javascript:alert(1)">raw</a>',
    '<!-- secret -->\n\nVisible <!-- inline secret --> end',
  ]) {
    const rendered = html(markdown);
    assert.doesNotMatch(rendered, /<(?:script|iframe|object|embed|svg|form|input|div|span|a)\b|\b(?:style|on\w+|id|name)=|<!--|secret/iu, markdown);
  }
  assert.equal(html('Before <b>inline</b> after'), '<p>Before inline after</p>');
  assert.equal(html('<div>raw block</div>'), '');
});

test('unsafe destinations become text, including obfuscated schemes and relative paths', () => {
  for (const url of [
    'javascript:alert%281%29', 'JaVaScRiPt:alert%281%29', 'java&#x73;cript:alert%281%29',
    'java&#x09;script:alert%281%29', 'java&#x0a;script:alert%281%29',
    'javascript&colon;alert%281%29', 'java%73cript:alert%281%29',
    'data:text/html;base64,PHNjcmlwdD4=', 'vbscript:msgbox%281%29',
    '//evil.test/a', '/%2fevil.test/a', '/%5cevil.test/a', 'foo.md', './foo', '../foo',
    'HTTPS://example.com', 'http%3A//example.com',
  ]) {
    assert.equal(html(`[label](${url})`), '<p>label</p>', url);
  }
  for (const url of ['java\tscript:alert(1)', 'java\nscript:alert(1)', 'javascript:\nalert(1)']) {
    assert.doesNotMatch(html(`[label](<${url}>)`), /<a\b|href=/u, url);
  }
  assert.equal(html('[**label**](javascript:bad)'), '<p>label</p>');
});

test('only supported destinations survive, with external rel and no target', () => {
  for (const url of ['http://example.com', 'https://example.com/a?q=1', 'mailto:reader@example.com', '/notes/n-000001', '#topic']) {
    const rendered = html(`[label](${url})`);
    assert.ok(rendered.includes(`href="${url}"`), url);
    assert.equal(rendered.includes('rel="noopener noreferrer"'), url.startsWith('http'));
    assert.doesNotMatch(rendered, /target=/u);
  }
});

test('Obsidian links require exactly the open endpoint and vault/file query keys', () => {
  assert.equal(html('[open](obsidian://open?vault=My%20Vault&file=notes%2Fpage)'),
    '<p><a href="obsidian://open?vault=My%20Vault&#x26;file=notes%2Fpage">open</a></p>');
  for (const url of ['obsidian://open', 'obsidian://open?vault=A', 'obsidian://open?file=B',
    'obsidian://other?vault=A&file=B', 'obsidian://open/?vault=A&file=B',
    'obsidian://open?vault=A&file=B&extra=C', 'obsidian://open?vault=A&file=B&file=C',
    'obsidian://open?vault=A&file=B#heading', 'obsidian://open?vault=&file=B',
    'obsidian://open@example.com?vault=A&file=B', 'OBSIDIAN://open?vault=A&file=B']) {
    assert.equal(html(`[open](${url})`), '<p>open</p>', url);
  }
});

test('images and reference images become safe links or plain alt text', () => {
  assert.equal(html('![remote](https://example.com/image.png)'),
    '<p><a href="https://example.com/image.png" rel="noopener noreferrer">remote</a></p>');
  assert.equal(html('![image][ref]\n\n[ref]: /image.png'), '<p><a href="/image.png">image</a></p>');
  for (const url of ['javascript:bad', 'data:image/png;base64,AA==', '//evil.test/image.png', 'image.png']) {
    assert.equal(html(`![alt](${url})`), '<p>alt</p>');
  }
  assert.doesNotMatch(html('<img src="https://example.com" onerror="alert(1)">'), /<img|onerror/u);
});

test('hidden characters are removed while ZWJ and ZWNJ remain', () => {
  const hidden = '\u202e\u2066\u2067\u2068\u2069\u200b';
  assert.equal(html(`a${hidden}b`), '<p>ab</p>');
  assert.equal(html('a\u200cb\u200dc'), '<p>a\u200cb\u200dc</p>');
});

test('wiki links use typed routes, labels and safe heading slugs', () => {
  const calls = [];
  assert.equal(html('[[Page.md#A heading!|Label]]', (target) => {
    calls.push(target);
    return { type: 'note', id: 'n-000001' };
  }), '<p><a class="wikilink" href="/notes/n-000001#a-heading">Label</a></p>');
  assert.deepEqual(calls, [{ targetName: 'Page', heading: 'A heading!' }]);
  for (const [type, id, route] of [['card', 'c-000001', 'cards'], ['project', 'p-000001', 'projects'],
    ['research', 'r-000001', 'research'], ['journal', '2026-11-01', 'journal']]) {
    assert.match(html('[[Page]]', () => ({ type, id })), new RegExp(`href="/${route}/${id}"`, 'u'));
  }
  for (const resolution of [null, { status: 'ambiguous' }, { type: 'unknown', id: 'n-000001' },
    { type: 'note', id: '//evil.test' }, { type: '__proto__', id: 'n-000001' }]) {
    assert.equal(html('[[Missing#Heading|Ghost]]', () => resolution),
      '<p><span class="wikilink wikilink-ghost">Ghost</span></p>');
  }
  assert.equal(html('[[Missing]]'), '<p><span class="wikilink wikilink-ghost">Missing</span></p>');
  assert.doesNotMatch(html('[[Page#"><script>alert(1)</script>|safe]]', () => ({ type: 'note', id: 'n-000001' })), /<script/u);
});

test('wiki syntax in code and existing link labels never resolves or creates nested links', () => {
  const resolve = () => assert.fail('code must not resolve links');
  assert.equal(html('`[[Page]]`', resolve), '<p><code>[[Page]]</code></p>');
  assert.equal(html('```md\n[[Page]]\n```', resolve), '<pre><code>[[Page]]\n</code></pre>');
  assert.equal(html('[[[Page]]](https://example.com)', resolve),
    '<p><a href="https://example.com" rel="noopener noreferrer">[[Page]]</a></p>');
});

test('GFM tables and disabled task list checkboxes survive the allow-list', () => {
  const tasks = html('- [x] Done\n- [ ] Pending');
  assert.match(tasks, /<ul class="contains-task-list">/u);
  assert.match(tasks, /<li class="task-list-item"><input type="checkbox" checked disabled aria-label="Done">/u);
  assert.match(tasks, /<input type="checkbox" disabled aria-label="Pending">/u);
  assert.doesNotMatch(tasks, /\b(?:style|id|name|on\w+)=/u);
  const table = html('| A | B |\n| - | - |\n| one | two |');
  assert.match(table, /<table>/u);
  assert.match(table, /<th>A<\/th>/u);
  assert.match(table, /<td>two<\/td>/u);
});

test('task checkbox names use trimmed, bounded plain text, including loose and nested items', () => {
  const tasks = html('- [ ] **Read** [the guide](https://example.com) and `code`  \n\n- [x] Parent\n  - [ ] Child');
  assert.match(tasks, /aria-label="Read the guide and code"/u);
  assert.match(tasks, /checked disabled aria-label="Parent\s+Child"/u);
  assert.match(tasks, /disabled aria-label="Child"/u);
  assert.match(html(`- [ ] ${'a'.repeat(121)}`), new RegExp(`aria-label="${'a'.repeat(120)}"`, 'u'));
});

test('task checkbox names escape text and cannot inject attributes or elements', () => {
  const tasks = html('- [ ] &quot; autofocus onfocus=&quot;alert(1) &amp; more');
  assert.match(tasks, /aria-label="&#x22; autofocus onfocus=&#x22;alert\(1\) &#x26; more"/u);
  assert.equal([...tasks.matchAll(/<input\b[^>]*>/gu)].length, 1);
  assert.doesNotMatch(tasks.match(/<input\b[^>]*>/u)[0], /" (?:autofocus|onfocus|onerror)\b/u);
  assert.doesNotMatch(html('- [ ] Safe <input type="checkbox" aria-label="Forged" onfocus="alert(1)">'), /Forged|onfocus/u);
  assert.doesNotMatch(html('- Ordinary item\n\n<input type="checkbox" aria-label="Forged">'), /<input|aria-label/u);
});

test('oversized UTF-8 inputs return before parsing or resolving', () => {
  const markdown = 'é'.repeat(5 * 1024 * 1024 / 2 + 1);
  const start = performance.now();
  assert.deepEqual(renderMarkdown(markdown, { resolveLink: () => assert.fail('must not parse') }), { html: null, tooLarge: true });
  assert.ok(performance.now() - start < 1000);
});

test('task boxes the core counts as Acceptance items carry their one-based number; others carry none', () => {
  const body = '- [ ] Outside\n\n## Acceptance\n\n- [ ] First\n  - [x] Nested\n\n```md\n- [ ] Code\n```\n\n'
    + '- [\u200b ] Hidden bracket\n- [ ] \u200b\n- [x] Last\n\n## Notes\n\n- [ ] After\n';
  const rendered = renderMarkdown(body).html;
  const numbers = [...rendered.matchAll(/aria-label="([^"]*)"(?: data-acceptance="(\d+)")?>/gu)]
    .map((match) => [match[1].split(/\s/u)[0], match[2]]);
  assert.deepEqual(numbers, [['Outside', undefined], ['First', '1'], ['Nested', '2'], ['Hidden', undefined],
    ['Last', '4'], ['After', undefined]], 'the invisible third item has no box; the fourth keeps its number');
  assert.doesNotMatch(renderMarkdown('- [ ] Plain <input type="checkbox" data-acceptance="1">').html,
    /data-acceptance/u, 'only the renderer sets the number');
  // The same visible text with a different stored item list must not share a cached page.
  const visible = '## Acceptance\n\n- [ ] A\n- [ ] B\n';
  assert.match(renderMarkdown(visible).html, /aria-label="A" data-acceptance="1"/u);
  assert.match(renderMarkdown(visible.replace('- [ ] A', '- [\u200b ] A')).html, /aria-label="A">/u);
});

test('cached output is identical and changed or missing link resolutions invalidate it', () => {
  assert.equal(typeof RENDER_POLICY, 'string');
  const markdown = 'Cache [[Target]]';
  const first = renderMarkdown(markdown, { resolveLink: () => ({ type: 'note', id: 'n-000001' }) });
  assert.deepEqual(renderMarkdown(markdown, { resolveLink: () => ({ type: 'note', id: 'n-000001' }) }), first);
  const changed = html(markdown, () => ({ type: 'note', id: 'n-000002' }));
  assert.match(changed, /\/notes\/n-000002/u);
  assert.doesNotMatch(changed, /n-000001/u);
  assert.match(html(markdown), /wikilink-ghost/u);
  assert.match(html(markdown, () => ({ type: 'card', id: 'c-000001' })), /\/cards\/c-000001/u);
});

test('heading ids and the heading list come from the tree, only when asked for', () => {
  const markdown = [
    '# Title', '## Küçük *Başlık* & `code`', 'Text.', '### Same', '## Same', '#### Deep', '## <b>raw</b>', '##',
    '[t](https://example.com "<h2>x<img src=x onerror=alert(1)></h2>")',
  ].join('\n\n');
  const plain = renderMarkdown(markdown);
  assert.doesNotMatch(plain.html, /\bid=/u, 'no ids unless asked for');
  assert.equal(plain.toc, undefined);

  const { html: rendered, toc } = renderMarkdown(markdown, { headings: true });
  assert.deepEqual(toc, [
    { id: 'sec-kucuk-baslik-code', level: 2, text: 'Küçük Başlık & code' },
    { id: 'sec-same', level: 3, text: 'Same' },
    { id: 'sec-same-2', level: 2, text: 'Same' },
    { id: 'sec-raw', level: 2, text: 'raw' },
  ]);
  assert.match(rendered, /<h2 id="sec-kucuk-baslik-code">Küçük <em>Başlık<\/em> &#x26; <code>code<\/code><\/h2>/u);
  assert.match(rendered, /<h1>Title<\/h1>/u);
  assert.match(rendered, /<h4>Deep<\/h4>/u);
  assert.equal(rendered.match(/\bid="/gu).length, 4, 'only listed headings carry an id');
  // Attribute text that looks like a heading stays attribute text.
  assert.match(rendered, /title="<h2>x<img src=x onerror=alert\(1\)><\/h2>"/u);
  // The two forms are cached apart.
  assert.deepEqual(renderMarkdown(markdown, { headings: true }), { html: rendered, toc });
  assert.equal(renderMarkdown(markdown).html, plain.html);
});

test('Obsidian callouts and comments are opt-in', () => {
  const callouts = '> [!caution] Handle with care\n> Check the seal.\n\n> [!tip]\n> Pack a spare.';
  const markdown = `${callouts}\n\nVisible%% private\ncomment%% text.`;
  const plain = '<blockquote>\n<p>[!caution] Handle with care\nCheck the seal.</p>\n</blockquote>\n'
    + '<blockquote>\n<p>[!tip]\nPack a spare.</p>\n</blockquote>';
  assert.equal(html(markdown), `${plain}\n<p>Visible%% private\ncomment%% text.</p>`);

  const { html: rendered } = renderMarkdown(markdown, { obsidian: true });
  assert.match(rendered,
    /<blockquote class="callout callout-warning">\s*<p class="callout-title">Handle with care<\/p>/u);
  assert.match(rendered, /<blockquote class="callout callout-tip">\s*<p class="callout-title">Tip<\/p>/u);
  assert.match(rendered, /<p>Check the seal\.<\/p>/u);
  assert.match(rendered, /<p>Pack a spare\.<\/p>/u);
  assert.match(rendered, /<p>Visible text\.<\/p>/u);
  assert.doesNotMatch(rendered, /private|comment|%%/u);
  assert.equal(html(callouts), plain, 'the same callout syntax still renders as a plain blockquote');
});

test('document rendering rewrites links within configured sources and keeps escapes out of doc pages', () => {
  const base = '/projects/p-000001/docs';
  const markdown = [
    '[Next](Next%20Step.md#First%20Step)',
    '[Here](#Current%20Step)',
    '[Outside](../../Outside.md)',
    '![Diagram](images/diagram.png)',
    '[Vault](obsidian://open?vault=Atlas&file=Field%20Notes)',
    '[[Overview#First Step|Overview]]',
  ].join('\n\n');
  const { html: rendered } = renderMarkdown(markdown, {
    obsidian: true,
    docLinks: { base, key: 'repo-orbit', dir: 'guides',
      resolutions: [['obsidian://open?vault=Atlas&file=Field%20Notes', `${base}/vault-atlas/Field%20Notes.md`]],
      source: { kind: 'repo', name: 'acme-labs/orbit' } },
    resolveLink: () => ({ type: 'href', href: `${base}/vault-atlas/Overview.md` }),
  });
  assert.ok(rendered.includes(`href="${base}/repo-orbit/guides/Next%20Step.md#sec-first-step"`));
  assert.ok(rendered.includes('href="#sec-current-step"'));
  assert.match(rendered, /<p>Outside<\/p>/u);
  assert.ok(rendered.includes('href="https://github.com/acme-labs/orbit/blob/HEAD/guides/images/diagram.png"'));
  assert.ok(rendered.includes(`href="${base}/vault-atlas/Field%20Notes.md"`));
  assert.ok(rendered.includes(`href="${base}/vault-atlas/Overview.md#sec-first-step"`));

  const plain = html(markdown);
  assert.match(plain, /<p>Next<\/p>/u);
  assert.ok(plain.includes('href="#Current%20Step"'));
  assert.doesNotMatch(plain, /\/docs\/|blob\/HEAD/u);
});

test('document rewriting leaves resolved wikilink anchors alone, including Obsidian fallbacks', () => {
  const base = '/projects/p-000001/docs';
  const href = 'obsidian://open?vault=Atlas&file=Missing+Note';
  const { html: rendered } = renderMarkdown(`[[Missing Note]] and [Folder](${href})`, {
    resolveLink: () => ({ type: 'href', href }),
    docLinks: { base, key: 'vault-atlas', resolutions: [[href, `${base}/vault-atlas/Missing%20Note`]] },
  });
  assert.match(rendered, /class="wikilink" href="obsidian:\/\/open\?vault=Atlas&#x26;file=Missing\+Note"/u);
  assert.ok(rendered.includes(`href="${base}/vault-atlas/Missing%20Note">Folder</a>`));
});

test('an Obsidian callout whose type is an object prototype key falls back to note', () => {
  const { html: rendered } = renderMarkdown('> [!constructor] Overview\n> Pack a spare.', { obsidian: true });
  assert.match(rendered, /<blockquote class="callout callout-note">\s*<p class="callout-title">Overview<\/p>/u);
});

test('Obsidian comments leave percent markers in fenced code and inline code spans intact', () => {
  const markdown = [
    'Before ``%% x ` y %%`` after%% remove this\nand this%%.',
    '', '```r', 'x %% 2; y %% 3', '```', '', '~~~', '%% literal %%', '~~~',
  ].join('\n');
  const { html: rendered } = renderMarkdown(markdown, { obsidian: true });
  assert.match(rendered, /Before <code>%% x ` y %%<\/code> after\./u);
  assert.match(rendered, /<pre><code>x %% 2; y %% 3\n<\/code><\/pre>/u);
  assert.match(rendered, /<pre><code>%% literal %%\n<\/code><\/pre>/u);
  assert.doesNotMatch(rendered, /remove this|and this/u);
});

test('document heading anchors include every level and headings beyond the TOC cap', () => {
  const markdown = [
    '# Start', '## Repeat', '### Repeat', '#### Repeat-2', '##### Detail', '###### End', '[Jump](#detail)',
    ...Array.from({ length: 499 }, (_, index) => `## Section ${index + 1}`),
  ].join('\n\n');
  const docLinks = { base: '/projects/p-000001/docs', key: 'vault-atlas' };
  const { html: rendered, toc } = renderMarkdown(markdown, { docLinks, headings: true });
  for (const [level, slug] of [[1, 'start'], [2, 'repeat'], [3, 'repeat-2'], [4, 'repeat-2-2'],
    [5, 'detail'], [6, 'end'], [2, 'section-499']]) {
    assert.ok(rendered.includes(`<h${level} id="sec-${slug}">`), slug);
  }
  assert.ok(rendered.includes('href="#sec-detail"'));
  const ordinary = renderMarkdown(markdown, { headings: true });
  assert.deepEqual(toc, ordinary.toc);
  assert.match(ordinary.html, /<h4>Repeat-2<\/h4>/u);
  assert.match(ordinary.html, /<h2>Section 499<\/h2>/u);
  assert.match(renderMarkdown('# Start', { docLinks }).html, /<h1 id="sec-start">/u);
});

test('an Obsidian comment hides code it contains, and an unclosed marker stays', () => {
  const markdown = ['Visible %% private `code` note %% after.', '', 'Shown', '%%', '```js', 'const hidden = 1;',
    '```', '%%', 'End %% open'].join('\n');
  const { html: rendered } = renderMarkdown(markdown, { obsidian: true });
  assert.doesNotMatch(rendered, /private|code|hidden/u);
  assert.match(rendered, /Visible\s+after\./u);
  assert.match(rendered, /End %% open/u);
});
