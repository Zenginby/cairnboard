import { test } from 'node:test';
import assert from 'node:assert/strict';
import { titleOf } from '../core/project-docs.mjs';
import { renderMarkdown } from '../core/render.mjs';
import { matchTopics, viewForHash } from '../src/scripts/doc-topics.js';
import { PLAN } from './support/topics-fixture.mjs';

const body = titleOf(PLAN, '').body;
const options = { headings: true, topics: true };

test('sections preserve document order, formatted jobs and distinct anchors', () => {
  const { html, outline, view } = renderMarkdown(body, { headings: true, topics: true });
  assert.deepEqual(outline.map((s) => [s.anchor, s.level, s.open, s.closed, s.moved]), [
    ['intro', 0, 0, 0, 0], ['sec-rules', 2, 0, 0, 0], ['sec-launch', 2, 3, 2, 0], ['sec-ground-team', 3, 1, 0, 1],
    ['sec-parts', 2, 0, 0, 0], ['sec-ground-team-2', 3, 0, 1, 0], ['sec-archive', 2, 0, 2, 0]]);
  assert.equal(outline[1].bytes, Buffer.byteLength('## Rules\n\nKeep it short.\n'));
  assert.equal(body.split('\n')[outline[2].start - 1], '## Launch');
  assert.equal(view.initial, 'intro');
  assert.deepEqual(view.topics.map((t) => [t.anchor, t.label]), [['sec-launch', 'Launch'],
    ['sec-ground-team', 'Launch / Ground team'], ['sec-ground-team-2', 'Parts / Ground team'],
    ['sec-archive', 'Archive']]);
  const launch = view.sections.find((s) => s.anchor === 'sec-launch');
  assert.deepEqual(launch.blocks.map((b) => b.type), ['text', 'jobs', 'text', 'jobs', 'text']);
  const [pad, fuel, crew, hull, remark, source] = launch.blocks[1].items;
  assert.equal(pad.line, '<strong>ORB-1 · Book the pad</strong> — <em>3 May</em>');
  assert.match(pad.rest, /^<p>Ask the harbour office\.<\/p>/u);
  assert.deepEqual([pad.id, pad.code, pad.state, pad.steps], ['job-orb-1', 'ORB-1', 'open', { done: 1, total: 2 }]);
  assert.deepEqual([fuel.state, fuel.line, fuel.rest], ['started', 'ORB-2 · Fuel order', null]);
  assert.equal(crew.line, 'ORB-3 · Name the <strong>crew\nand</strong> backup');
  assert.deepEqual([hull.state, hull.id, hull.key], ['cancelled', null, 'paint-the-hull']);
  assert.deepEqual([remark, source], [{ type: 'item', html: 'A plain remark' },
    { type: 'item', html: '[1] A numbered source' }]);
  assert.equal(launch.blocks[3].items[0].id, 'job-orb-1-2');
  const cook = view.sections.find((s) => s.anchor === 'sec-ground-team').blocks[0].items[0];
  assert.deepEqual([cook.state, cook.card, cook.line], ['moved', 'c-abc123', 'ORB-7 · Hire a cook']);
  assert.equal(html, renderMarkdown(body, { headings: true, docLinks: { base: '', key: '', dir: '' } }).html);
});

test('the view retains every word in order', () => {
  const { view } = renderMarkdown(body, options);
  const words = (text) => text.replace(/\[[ xX~?-]\]/gu, '').match(/[\p{L}\p{N}]+/gu);
  const parts = view.sections.flatMap((section) => [section.heading, ...section.blocks.flatMap((block) =>
    block.type === 'text' ? block.html : block.items.flatMap((item) =>
      item.type === 'item' ? item.html : [item.card, item.line, item.rest]))]);
  assert.deepEqual(words(parts.join(' ').replace(/<[^>]*>/gu, ' ')), words(body.replace('```text', '')));
});

const jobs = (count) => '- [ ] Job\n'.repeat(count);

test('only expandable jobs move title links into the first paragraph of their details', () => {
  const markdown = '## Start\n\n- [ ] **[ORB-1](#one)** and [two](#two)\n  More.\n- [ ] [Stay](#stay)\n'
    + `\n## Next\n\n${jobs(6)}`;
  const { view } = renderMarkdown(markdown, options);
  const [first, second] = view.sections[0].blocks[0].items;
  assert.deepEqual([first.code, first.key, first.line], ['ORB-1', 'orb-1', '<strong>ORB-1</strong> and two']);
  assert.equal(first.rest, '<p><a href="#one">ORB-1</a> <a href="#two">two</a></p><p>More.</p>');
  assert.equal(second.line, '<a href="#stay">Stay</a>');
  assert.equal(second.rest, null);
});

test('both thresholds apply independently of the outline', () => {
  for (const counts of [[9], [3, 4]]) {
    const markdown = counts.map((n, i) => `## Topic ${i}\n\n${jobs(n)}`).join('\n');
    const { outline, view } = renderMarkdown(markdown, options);
    assert.equal(view, null);
    assert.deepEqual(outline.map((entry) => entry.open), counts);
  }
});

test('General counts jobs before the first heading', () => {
  const markdown = '- [x] Set up the repo\n- [ ] Read\n- c-abc123 · Review\n\n## A\n\n'
    + jobs(4) + '\n## B\n\n' + jobs(4);
  assert.deepEqual(renderMarkdown(markdown, options).view.general, { open: 1, closed: 1, moved: 1 });
});

test('without General, open the first active topic or all', () => {
  const markdown = `## Done\n\n- [x] Done\n\n## Next\n\n${jobs(7)}`;
  const { view } = renderMarkdown(markdown, options);
  assert.equal(view.initial, 'sec-next');
  assert.equal(view.general, null);
  const index = { initial: view.initial, anchors: new Map(), jobs: new Map() };
  assert.deepEqual(viewForHash('#intro', index), viewForHash('#unknown', index));
  assert.equal(renderMarkdown(markdown.replaceAll('[ ]', '[x]'), options).view.initial, 'all');
});

const vault = { ...options, obsidian: true };
const commented = '%%\n## Hidden\n- [ ] no\n%%\n\n## Shown\n\n- [ ] yes\n';

test('vault sections refer to the original lines', () => {
  const { outline } = renderMarkdown(commented, vault);
  assert.equal(outline.length, 1);
  assert.equal(outline[0].anchor, 'sec-shown');
  assert.equal(outline[0].open, 1);
  assert.equal(commented.split('\n')[outline[0].start - 1], '## Shown');
});

test('cached offsets and bytes depend on the given Markdown', () => {
  const first = renderMarkdown(commented, vault);
  const second = renderMarkdown(commented.replace('Hidden', 'Hidden\n'), vault);
  assert.equal(second.outline[0].start, first.outline[0].start + 1);
  const original = '## Shown\n%%hidden\ntext%%\n';
  assert.equal(renderMarkdown(original, vault).outline[0].bytes, Buffer.byteLength(original));
});

test('a resolved heading link supplies the section anchor', () => {
  const resolveLink = () => ({ type: 'href', href: '#' });
  assert.equal(renderMarkdown('## [[#Rules]]\n', { ...options, resolveLink }).outline[0].anchor, 'sec-rules');
});

test('Windows line endings preserve counts', () => {
  const counts = (text) => renderMarkdown(text, options).outline
    .map(({ open, closed, moved }) => [open, closed, moved]);
  assert.deepEqual(counts(body.replaceAll('\n', '\r\n')), counts(body));
});

test('topic data is opt-in, isolated from callers and absent on failure', () => {
  const result = renderMarkdown(body, options);
  const expected = structuredClone(result);
  result.outline.pop();
  result.view.sections[0].blocks.pop();
  assert.deepEqual(renderMarkdown(body, options), expected);
  assert.deepEqual(Object.keys(renderMarkdown(body, { headings: true })), ['html', 'toc']);
  assert.deepEqual(renderMarkdown('a'.repeat(5 * 1024 * 1024 + 1), options), { html: null, tooLarge: true });
  const resolveLink = () => { throw new RangeError(); };
  assert.deepEqual(renderMarkdown('[[link]]', { ...options, resolveLink }), { html: null, failed: true });
});

test('a comment inside a heading shifts only later headings', () => {
  const markdown = '## First %%a\nb%%\n\n## Second';
  const { outline } = renderMarkdown(markdown, vault);
  assert.deepEqual(outline.map(({ start, end }) => [start, end]), [[1, 4], [4, 5]]);
});

function firstBlock(list) {
  const markdown = `## First\n\n${list}\n\n## Next\n\n${jobs(7)}`;
  return renderMarkdown(markdown, options).view.sections[0].blocks[0];
}

test('ordered jobs preserve their first number and ordinary remarks', () => {
  const block = firstBlock('3. [ ] Check\n4. a remark');
  assert.equal(block.start, 3);
  assert.deepEqual(block.items[1], { type: 'item', html: 'a remark' });
  assert.equal(firstBlock('1. [ ] Check').start, 1);
});

test('bullet jobs have no starting number', () => {
  assert.equal(firstBlock('- [ ] Check').start, null);
});

test('a slash marks a started job', () => {
  const [job] = firstBlock('- [/] Check').items;
  assert.deepEqual([job.state, job.line], ['started', 'Check']);
});

test('a loose job keeps the second paragraph in rest', () => {
  const [job] = firstBlock('- [x] Order bolts\n\n  Loose paragraph.').items;
  assert.deepEqual([job.line, job.rest], ['Order bolts', '<p>Loose paragraph.</p>']);
});

test('a hard line break starts a new paragraph in rest', () => {
  const [job] = firstBlock('- [ ] Check  \n  Next step').items;
  assert.deepEqual([job.line, job.rest], ['Check', '<p>Next step</p>']);
});

test('a moved job supplies the eighth job and second topic', () => {
  const markdown = `## First\n\n${jobs(7)}\n## Moved\n\n- c-abc123 · Check`;
  assert.equal(renderMarkdown(markdown, options).view.topics[1].moved, 1);
});

test('a word that would need card id normalization stays intact', () => {
  const block = firstBlock('- [ ] Check\n- c-string handling');
  assert.deepEqual(block.items[1], { type: 'item', html: 'c-string handling' });
});

test('a setext heading opening a job supplies its line and key', () => {
  const [job] = firstBlock('- [ ] Finish checklist\n  ---').items;
  assert.deepEqual([job.line, job.key, job.rest], ['Finish checklist', 'finish-checklist', null]);
});

test('a thematic break stays in General without opening it', () => {
  const markdown = `---\n\n## First\n\n${jobs(4)}\n## Next\n\n${jobs(4)}`;
  const { view } = renderMarkdown(markdown, options);
  assert.equal(view.initial, 'sec-first');
  assert.equal(view.sections[0].blocks[0].html, '<hr>');
});

test('topic addresses select sections and reveal closed jobs', () => {
  const index = { initial: 'intro', anchors: new Map([['intro', 'intro'], ['sec-rules', 'intro'],
    ['sec-launch', 'sec-launch']]), jobs: new Map([['job-orb-1', { topic: 'sec-launch', closed: false }],
    ['job-orb-3', { topic: 'sec-launch', closed: true }]]) };
  const cases = { '': ['intro', null, false], '#nope': ['intro', null, false], '#all': ['all', null, false],
    '#sec-rules': ['intro', null, false], '#sec-launch': ['sec-launch', null, false],
    '#%E0%A4%A': ['intro', null, false],
    '#job-orb-1': ['sec-launch', 'job-orb-1', false], '#job-orb-3': ['sec-launch', 'job-orb-3', true] };
  for (const [hash, [topic, job, showClosed]] of Object.entries(cases)) {
    assert.deepEqual(viewForHash(hash, index), { topic, job, showClosed });
  }
});

test('Find prefers an exact code, then a single matching job', () => {
  const items = [{ key: 'a', job: true, code: 'POS-1', text: 'POS-1 · İzin formu' },
    { key: 'b', job: true, code: 'POS-10', text: 'POS-10 · Card list' },
    { key: 'c', job: false, code: null, text: 'Why we ask for a form' }];
  const found = (query) => { const { keys, target } = matchTopics(items, query, 'tr'); return [[...keys], target]; };
  assert.deepEqual(found('pos-1'), [['a', 'b'], 'a']);
  assert.deepEqual(found('izin'), [['a'], 'a']);
  assert.deepEqual(found('form'), [['a', 'c'], 'a']);
  assert.deepEqual(found('why'), [['c'], null]);
  assert.deepEqual(found('zzz'), [[], null]);
  assert.deepEqual(found('pos'), [['a', 'b'], null]);
  assert.deepEqual(found('  '), [[], null]);
});

test('Find folds whitespace in both the source and the query', () => {
  for (const newline of ['\n', '\r\n']) {
    const items = [{ key: 'a', job: true, code: null, text: `Ask the harbour${newline}office.` }];
    assert.equal(matchTopics(items, 'harbour office', 'en').target, 'a');
    assert.equal(matchTopics(items, 'harbour  \toffice', 'en').target, 'a');
  }
});

test('Find treats dotted and dotless i alike in Turkish titles and exact codes', () => {
  const items = [
    { key: 'a', job: true, code: 'API-1', text: 'DIS' },
    { key: 'b', job: true, code: 'API-10', text: 'İzin' },
    { key: 'c', job: true, code: null, text: 'ISI' },
  ];
  const target = (query) => matchTopics(items, query, 'tr').target;
  assert.equal(target('api-1'), 'a');
  assert.equal(target('dis'), 'a');
  assert.equal(target('izin'), 'b');
  assert.equal(target('ısı'), 'c');
  assert.equal(target('isi'), 'c');
});

test('General needs a body and opens only for visible content', () => {
  const phases = [1, 2].map((n) => `## Phase ${n}\n\n### Tasks\n\n${jobs(4)}`).join('\n');
  const read = (intro) => renderMarkdown(intro + phases, options).view;
  assert.equal(read('').general, null);
  assert.equal(read('#### Heading only\n\n').general, null);
  assert.equal(read('').initial, 'sec-tasks');
  const closed = '- [x] Done\n';
  const { initial, general } = read(closed);
  assert.deepEqual(general, { open: 0, closed: 1, moved: 0 });
  assert.equal(initial, 'sec-tasks');
  const index = { initial, anchors: new Map([['intro', 'intro']]), jobs: new Map() };
  assert.equal(viewForHash('#intro', index).topic, 'intro');
  for (const extra of ['- Plain', '- [ ] Open', '- c-abc123 · Moved', '\nProse']) {
    assert.equal(read(closed + extra + '\n\n').initial, 'intro');
  }
});

test('marker punctuation cannot format the job title or alter ordinary HTML and code', () => {
  for (const sign of ['~', '*', '_']) {
    const line = `POS-10 · Wait 5${sign}10s`;
    const item = `- [${sign}] ${line}`;
    const markdown = `## First\n\n${item}\n\n    ~~~\n    ${item}\n    ~~~\n\n## Next\n\n${jobs(7)}`;
    const { view, html } = renderMarkdown(markdown, options);
    assert.equal(html, renderMarkdown(markdown, { headings: true }).html);
    const job = view.sections[0].blocks[0].items[0];
    assert.equal(job.id, 'job-pos-10');
    assert.equal(job.line, line);
    assert.equal(job.state, sign === '~' ? 'started' : 'open');
    assert.ok(job.rest.includes(item));
  }
});

test('duplicate level two topics use the preceding level one heading', () => {
  const markdown = [1, 2].map((n) => `# Phase ${n}\n\n## Tasks\n\n${jobs(4)}`).join('\n');
  const { view } = renderMarkdown(markdown, options);
  assert.deepEqual(view.topics.map((t) => t.label), ['Phase 1 / Tasks', 'Phase 2 / Tasks']);
});

test('a stripped continuation leaves no disclosure', () => {
  assert.equal(firstBlock('- [ ] ORB-1 · Book the pad\n  <br>').items[0].rest, null);
});

test('outline headings have the same limit as the table of contents', () => {
  const { outline, toc } = renderMarkdown('## ' + 'x'.repeat(300), options);
  assert.equal(outline[0].heading, toc[0].text);
});

test('Find folds circumflexes but preserves other Turkish letters', () => {
  const find = (text, query) => matchTopics([{ key: 'a', job: true, text }], query, 'tr').target;
  assert.equal(find('Zekât', 'zekat'), 'a');
  assert.equal(find('zekat', 'Zekât'), 'a');
  assert.equal(find('âîû', 'aiu'), 'a');
  for (const [i, letter] of [...'şçğöü'].entries()) assert.equal(find(letter, 'scgou'[i]), null);
});
