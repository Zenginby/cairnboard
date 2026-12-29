# Read a Long Document by Topic: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A long project document opens one topic at a time with open-job counts, and an agent can list its sections and
read one of them.

**Architecture:** `core/doc-topics.mjs` splits the sanitized syntax tree of a document into sections, jobs and topics.
`renderMarkdown` returns the result as data next to the HTML, so the page and the CLI use the same rules and anchors.
Astro components draw it with every part visible; one browser module hides, opens and searches.

**Tech Stack:** Node.js 24.24+, unified/remark/rehype, Astro SSR, vanilla JS modules, `node:test`, Playwright headless
shell, `axe-core`.

**Spec:** `docs/superpowers/specs/2026-12-29-project-topics-design.md`, "Step 1" only. Steps 2 and 3 get their own
plans.

## Global Constraints

- Read `AGENTS.md`, and `DESIGN.md` before UI work. Tokens only; no hand-written colors, spacing, radii or durations.
  No box inside a box on a document page. A state is always shown with a word, never by color or icon alone.
- The document file is never written. No new dependency. No private name in code, tests or messages.
- Every visible string is in both `src/i18n/en.json` and `src/i18n/tr.json`. `core/` returns no visible words.
- Topic view limits: at least 2 topics and at least 8 jobs, moved jobs included. Any other document renders byte for
  byte as today.
- Anchors: headings keep their `sec-…` ids; `intro` is the text before the first heading; `all` is every section;
  `job-<code>` is a job, in lower case.
- `cli/` may not import `server/` (`npm run check:architecture`).
- Browser tests run only with `CAIRN_BROWSER_PATH` set to the Playwright headless shell, never a desktop Chrome. Run
  `npm run build:app` before a page or browser test.
- During a task run only the related test files. Before each commit run `npm test`. Before the pull request also run
  `check:types`, `check:style`, `check:architecture`, `design:lint`, `build:app`, `check:app` and `test:pack`.
- One pull request for all tasks. Do not push or open it until the maintainer asks.

## Review Focus

1. A vault document with a multi-line `%%comment%%` above a heading: `--section` returns the right lines, because
   removed comments shift line numbers. (Task 1)
2. The same heading under several parents ("Tasks" in every phase): the topic list says which one is which. (Task 1)
3. A list of numbered sources (`- [1] Smith`): not counted as jobs. (Task 1)
4. Twenty hidden topics or closed jobs: no empty gap where they were, because `hidden="until-found"` keeps margins.
   (Task 4)
5. A live update while the user types in Find: text, cursor, open jobs and "Show closed" stay. (Task 5)

## Files

| File | Responsibility |
| --- | --- |
| `core/doc-topics.mjs` (new) | Sections, jobs, topics and counts from a syntax tree. Pure. |
| `core/render.mjs`, `core/project-links.mjs` | Option `topics`; line numbers across removed comments. |
| `cli/commands/docs.mjs` | `--outline`, `--section`, outline in a cut result. |
| `server/render-worker.mjs`, `server/render-pool.mjs`, `server/read.mjs` | Carry the view to the page; check card ids. |
| `src/components/TopicView.astro`, `src/components/DocTopics.astro` (new) | The sections; the topic list. |
| `src/styles/doc-topics.css` (new) | Their styles. |
| `src/scripts/doc-topics.js` (new), `src/scripts/doc-toc.js` | Behaviour; the shared wide/narrow disclosure. |
| `test/support/topics-fixture.mjs` (new) | `PLAN` and `bigPlan()`, used by every task. |

---

### Task 1: Sections, jobs and topics in core

**Files:**
- Create: `core/doc-topics.mjs`, `test/doc-topics.test.mjs`, `test/support/topics-fixture.mjs`
- Modify: `core/render.mjs`, `core/project-links.mjs`

**Interfaces:**
- Consumes: the sanitized tree in `render()` after `headingAnchors`. Top-level elements, `h2`/`h3` and `li` still have
  `position` there; inputs and whitespace nodes do not.
- Produces: `renderMarkdown(markdown, { headings: true, topics: true, … })` adds `outline` and `view`:

```js
/** One entry per section in file order; the intro only when it has content. Lines count from 1 in the given Markdown,
 * `end` is exclusive. `bytes` is the UTF-8 size of those lines joined with "\n".
 * @typedef {{ anchor: string, heading: string, level: 0 | 2 | 3, start: number, end: number, bytes: number,
 *   open: number, closed: number, moved: number }} OutlineEntry
 * @typedef {{ type: 'job', key: string, id: string | null, code: string | null, card: string | null,
 *   state: 'open' | 'started' | 'closed' | 'cancelled' | 'moved', line: string, rest: string | null,
 *   steps: { done: number, total: number } | null }} Job
 * @typedef {{ type: 'text', html: string }
 *   | { type: 'jobs', start: number | null, items: Array<Job | { type: 'item', html: string }> }} Block
 * @typedef {{ anchor: string, topic: string | null, heading: string | null, blocks: Block[] }} Section
 * @typedef {{ anchor: string, label: string, open: number, closed: number, moved: number }} Topic
 * @typedef {{ open: number, closed: number, moved: number }} Counts
 * @typedef {{ initial: string, general: Counts | null, topics: Topic[], sections: Section[] }} View */
```

  `line`, `rest`, `html` and `Section.heading` are sanitized HTML. `Section.topic` is null for General. `View.initial`
is `intro` (General), a topic's anchor or `all`. `View.general` counts the jobs above the first heading, and is
null when General has nothing but headings. The page opens on General only when something in it is visible with closed
jobs hidden. `view` is null below the limits.
`start` is the first number of an ordered list and null for bullets.

- [ ] **Step 1: Write the fixture.** `PLAN` is exactly this text; `bigPlan()` returns 20 `## Topic N` sections with 30
  open jobs each (`- [ ] T<N>-<M>` is not a code, so use `- [ ] TOP-<number> · …`), padded to at least 200 KB.

````md
# Orbit plan

Read this first.

## Rules

Keep it short.

## Launch

Why we launch.

- [ ] **ORB-1 · Book the pad** — *3 May*
  Ask the harbour office.
  - [x] Call
  - [ ] Pay
- [~] ORB-2 · Fuel order
- [x] ORB-3 · Name the **crew
  and** backup
- [-] Paint the hull
- A plain remark
- [1] A numbered source

Text between jobs.

- [ ] ORB-1 · Same code again

> - [ ] Quoted job

```text
- [ ] Job in code
```

### Ground team

- c-abc123 · ORB-7 · Hire a cook
- [?] Check the radio

## Parts

### Ground team

- [x] Order bolts

  Loose paragraph.

## Archive

- [x] Old job
- [X] Older job
````

- [ ] **Step 2: Write the failing tests** in `test/doc-topics.test.mjs`. `body` is `titleOf(PLAN, '').body`:

```js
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
```

  More tests in the same file, one assertion group each:
  - Every word of `body` is in the text of all headings, lines, rests and block HTML together. Ignore the markers
    (`[ ]`, `[x]`, `[X]`, `[~]`, `[-]`, `[?]`, not `[1]`) and count `card` as text.
  - One topic with nine jobs, and two topics with seven jobs in total, give `view: null` and a full `outline`.
  - No intro text and no other General content: `initial` is the first topic with an open job. All jobs closed as well:
    `initial` is `all`.
  - `'%%\n## Hidden\n- [ ] no\n%%\n\n## Shown\n\n- [ ] yes\n'` with `obsidian: true`: one entry, `sec-shown`, `open: 1`,
    whose `start` line in the original text is `## Shown`.
  - Two texts that differ only in the length of a comment above `## Shown`, rendered one after the other, give
    different `start` lines.
  - `'## [[#Rules]]\n'` has the anchor `sec-rules` when `resolveLink` answers `{ type: 'href', href: '#' }`.
  - Windows line endings give the same counts as `PLAN`.
  - An ordered list `3. [ ] …`, `4. a remark` gives `start: 3`; a bullet list gives `start: null`. `[/]` is started. A
    loose job and a hard line break give the expected `line` and `rest`.
  - A document whose intro is only a thematic break does not open on General.
- [ ] **Step 3: Run** `node --import ./test/support/test-mode.mjs --test test/doc-topics.test.mjs`. Expected: FAIL,
  `outline` is undefined.
- [ ] **Step 4: Line numbers.** In `core/project-links.mjs` export `obsidianComments(markdown: string): Array<[start:
  number, end: number]>` (offsets) and build `stripObsidianComments` on it, with the same output as before. `render()`
  uses the ranges to turn a line of the cleaned text into a line of the given Markdown.
- [ ] **Step 5: Implement `core/doc-topics.mjs`:** `splitTopics(tree, { lines, originalLine, markdown, toHtml }): {
  outline: OutlineEntry[], view: View | null }`, where `lines` are the cleaned source lines that tree positions refer
  to and `toHtml(nodes)` stringifies a node list. Rules the tests leave open:
  - Only root children are looked at. Everything between two `h2`/`h3` belongs to the first; consecutive nodes without
    jobs form one `text` block. Generated footnotes have no position and stay in the last section.
  - A list is a `jobs` block when at least one of its items is a job or a moved job.
  - Marker, from the item's source line: `/^\s*(?:[-*+]|\d{1,9}[.)])\s+\[([^\p{L}\p{N}]|[xX])\]\s+\S/u`. `x`, `X`
    closed; `-` cancelled; `~` and `/` started; anything else open. `open` counts open and started, `closed` counts
    closed and cancelled.
  - Moved job: the same list start followed by a card id exactly as the CLI prints it (`c-` only,
    `normalizeId(id) === id`), then a space or the end of the line; `- c-string handling` is not one, because
    `normalizeId` would rewrite it. The id and the separators after it (`·`, `:`, dashes) are taken out of `line`.
  - A heading that opens an item (`- [ ] Title` underlined with `---`) counts as its first paragraph.
  - The first paragraph of a loose item is its `<p>`; of a tight item, the inline nodes directly in the `li` up to the
    first block element. The checkbox `<input>`, the space after it and a marker left as text (`[~] `) are removed.
  - `line` is that paragraph up to its first line break outside a nested element; if a nested element holds the break
    first, the whole paragraph. The remainder opens `rest` as its own `<p>`, followed by the item's other blocks.
  - A summary may not hold a link. In a job with `rest`, a link in `line` is replaced by its text, and the links
    themselves open `rest` in a `<p>` of their own. A job without `rest` keeps its links in `line`.
  - Code: `/^(\p{Lu}{2,10}-\d+)(?![\p{L}\p{N}])/u` on the text of `line`. The code stays in `line`.
  - `steps` counts nested items with a marker at any depth, done when closed or cancelled.
  - `key` is `slugify(code ?? text of line)`, `id` is `job-${slugify(code)}`; both are unique in the document, repeats
    get `-2`, `-3` in file order.
  - `label` is the heading text, with `<h2 text> / ` in front when another topic has the same text and an `h2` is
    above.
- [ ] **Step 6: Wire it into `core/render.mjs`.** Option `topics` (default false) is part of the cache key, and with
  it so is the **given** Markdown: two documents that differ only inside `%%comments%%` have different line numbers.
  `RENDER_POLICY` becomes `'5'`; the size of `outline` and `view` counts toward `cachedBytes`; a caller that changes
  its result does not change the cached one. With `topics`, every heading level gets an id numbered as with
  `docLinks`, so both callers get the same anchors. A result without `topics` keeps its exact shape.
- [ ] **Step 7: Run** the new file with `test/render.test.mjs` and `test/project-docs.test.mjs`. Expected: PASS.
- [ ] **Step 8: Commit** `Split documents into topics and jobs`.

### Task 2: Outline and one section in the CLI

**Files:**
- Create: `changelog.d/doc-topics.added.md`
- Modify: `cli/commands/docs.mjs`, `docs/cli.md`, `docs/tr/cli.md`, `agents/skill-template.md`
- Test: `test/project-docs-cli.test.mjs`, `test/skill-contract.test.mjs`

**Interfaces:**
- Consumes: `renderMarkdown(body, { headings: true, topics: true, obsidian, resolveLink })` and `OutlineEntry` (Task 1).
- Produces, with `--json`:
  - `--outline`: `{ kind: 'outline', title, path, file, source, original, updated, sections }`; a section is
    `{ anchor, heading, level, bytes, open, closed, moved }`.
  - `--section <anchor|heading>`: `{ kind: 'section', title, path, file, source, original, updated,
    section: { anchor, heading, level }, body }`.
  - A document cut by `--max-bytes` keeps its shape and gets `outline`: its first 100 sections.

- [ ] **Step 1: Write the failing tests.** Put `PLAN` at `plans/launch.md` and `bigPlan()` at `plans/big.md` in the test
  vault; `doc = ['project', 'doc', 'Orbit', 'vault-atlas/plans/launch.md']`:

```js
const outline = await run([...doc, '--outline', '--json']);
assert.deepEqual(outline.json.data.sections.map((s) => s.anchor), ['intro', 'sec-rules', 'sec-launch',
  'sec-ground-team', 'sec-parts', 'sec-ground-team-2', 'sec-archive']);
assert.deepEqual(Object.keys(outline.json.data.sections[2]),
  ['anchor', 'heading', 'level', 'bytes', 'open', 'closed', 'moved']);
const compact = await run([...doc, '--outline', '--compact', '--json']);
assert.equal(compact.json.data.items[1], 'sec-rules\t0\t0\t0\t25\tRules');
for (const name of ['sec-rules', '#sec-rules', 'rules']) {
  const one = await run([...doc, '--section', name, '--json']);
  assert.equal(one.json.data.body, '## Rules\n\nKeep it short.\n');
}
const twice = await run([...doc, '--section', 'Ground team', '--json']);
assert.equal(twice.code, 3);
assert.match(twice.json.error.hint, /sec-ground-team, sec-ground-team-2/u);
assert.equal((await run([...doc, '--section', 'x', '--outline', '--json'])).code, 2);
assert.equal((await run(['project', 'doc', 'Orbit', 'vault-atlas/plans', '--outline', '--json'])).code, 2);
const last = await run(['project', 'doc', 'Orbit', 'vault-atlas/plans/big.md', '--section', 'sec-topic-20', '--json']);
assert.match(last.json.data.body, /^## Topic 20\n/u);
assert.deepEqual(last.json.warnings, []);
const cut = await run(['project', 'doc', 'Orbit', 'vault-atlas/plans/big.md', '--json']);
assert.ok(cut.json.warnings.includes('truncated'));
assert.equal(cut.json.data.outline.length, 20);
```

  Also assert that a short document's result has no `outline` key, and that a hidden character in a heading is cleaned
  in `sections` as in other fields. The heading `## [[#Rules]]` has the anchor `sec-rules` in a vault document and
  `sec-untitled` in a repository document, as on the page.
- [ ] **Step 2: Run** `node --import ./test/support/test-mode.mjs --test test/project-docs-cli.test.mjs`. Expected:
  FAIL, unknown option `--outline`.
- [ ] **Step 3: Implement in `runDoc`.** It becomes `async`; both options are registered on `project doc`, and
  `--outline` is answered before the present `--compact` return. Import `core/render.mjs` with `await import()` inside
  the branch that needs it, so other commands do not load it. For a vault document `resolveLink` answers `{ type:
  'href', href: '#' }` for a link without a target name and null otherwise; for a repository document it always
  answers null. That gives the page's anchors (`wikiResolutions`) without reading the vault. `--section` slices
  `doc.body` by `start` and `end`, then applies `clean` and `bounded` as for a whole document. Compact columns:
  anchor, open, closed, moved, bytes, heading. Plain text: title, path and date, then the same columns.
- [ ] **Step 4: Errors.** Both flags together, or either on a folder: `usage`. No match, or a heading that matches
  more than once (compared with `foldTr`): `not_found`, "Section not found.", with up to five anchors in
  `details.hint`: the matches, else the anchors or headings that contain the text, else the first five. A document too
  deeply nested to parse: `validation` with either flag, and no `outline` key on a cut result.
- [ ] **Step 5: Docs and skill.** `docs/cli.md` and `docs/tr/cli.md`: two examples and one paragraph after `project
  doc`. `agents/skill-template.md`, "Project documents", gets both commands and: "A long document: list its sections
  with `--outline`, then read one with `--section`; do not read all of it." In `test/skill-contract.test.mjs` the
  fixture README gets a `## Setup` section and `<section>` becomes `sec-setup`.
- [ ] **Step 6: `changelog.d/doc-topics.added.md`:**

```md
- `cairn project doc --outline` lists a document's sections with their open jobs, and `--section` reads one of them.
```

- [ ] **Step 7: Run** both test files and `npm run build:cli && npm run test:pack`. Expected: PASS.
- [ ] **Step 8: Commit** `Read one section of a project document`.

### Task 3: The page, without JavaScript

**Files:**
- Create: `src/components/TopicView.astro`, `src/components/DocTopics.astro`, `src/styles/doc-topics.css`
- Modify: `server/render-worker.mjs`, `server/render-pool.mjs`, `server/read.mjs`,
  `src/pages/projects/[id]/docs/[...path].astro`, `src/i18n/en.json`, `src/i18n/tr.json`
- Test: `test/server-render-pool.test.mjs`, `test/project-docs-pages.test.mjs`

**Interfaces:**
- Consumes: `View` (Task 1).
- Produces: `pool.render(markdown, links, { topics: true, … })` adds `view` (`View | null`); without `topics`, and
  when a page fails or times out, the result keeps its exact shape. `projectDoc()` returns `data.doc.view`, null in
  those cases too; a moved job in it has `cardHref: string | null`.
- Produces this markup, which Tasks 4 and 5 rely on:

| Element | Attributes |
| --- | --- |
| Page | `doc-page has-toc`, as with `DocToc`, for the two columns |
| View container | classes `document-body doc-body-content`, `id="all"`, `data-topic-view`, `data-initial="<View.initial>"` |
| Section | `<section data-topic-section data-topic="<anchor or intro>">`, `data-first` when in the first view |
| Intro section | also `id="intro"`; always present, even when empty |
| Text block | `data-topic-text` |
| Job list | `<ul>`, or `<ol start>` with `value` on every `li`, so hidden jobs do not renumber the rest |
| Job | `<li id="<Job.id>" data-job data-state="<state>">`, `data-code` when it has a code |
| Openable job | `<details id="row-<key>" data-live-open>` in the `li`, only when `rest` is not null |
| Card id of a moved job | directly in the `li`, before the line or the `details`; a link when `cardHref` is set |
| "Closed jobs hidden" line | `data-topic-closed-note`, `hidden`, in topics that have only closed jobs |
| "Show closed" | `<input type="checkbox" id="topic-closed" data-topic-closed>` in a wrapper with `hidden`, after the sections |
| Topic list | `<nav data-doc-topics data-doc-toc-layout="container">` with `<details data-doc-topics-details>` and `<summary data-topic-current>` |
| Topic link | `href="#<anchor>"`, `data-topic-link="<anchor, intro or all>"`, `data-open`, `data-closed`, `data-label` |
| "Finished" group | `<details id="topic-finished" data-live-open>` in the list |

- [ ] **Step 1: Write the failing tests.** Pool: `PLAN` gives a `view` with four topics; `bigPlan()` with the default
  limits is not `timedOut` and has 20 topics; a call without `topics` has no `view` key. Page (this file runs in
  Turkish), with `PLAN` in the vault and a card `c-abc123` in the data folder:
  - The page has `data-topic-view`, `data-doc-topics` and no `data-doc-toc`. `orbit.md` has the reverse.
  - Topic links in order: `intro`, `sec-launch`, `sec-ground-team`, then in "Bitenler (2)" `sec-ground-team-2` and
    `sec-archive`, then `all`.
  - The accessible name of the Launch link is "Launch, 3 açık"; of General "Genel"; of All "Tümü, 4 açık".
  - Every section, job and topic text is in the HTML, and nothing but the two `hidden` helpers in the table is hidden.
  - ORB-2 shows "Başladı", ORB-3 "Kapalı", the hull "İptal"; ORB-1 shows "1/2 adım"; ORB-2 has no `<details>`.
  - ORB-7 links `/cards/c-abc123`. After the card file is removed, the id is plain text and nothing links to it.
  - All ids on the page are unique.
- [ ] **Step 2: Run** `npm run build:app`, then both test files. Expected: FAIL.
- [ ] **Step 3: Carry the data.** `topics` and `view` go through the worker message, the pool's job, its result and
  its `slow` key. `projectDoc` asks for `topics` and sets `cardHref` when `findById` (`core/index.mjs`, returns a list
  of paths) finds exactly one file and it is a card. The distinct ids are looked up together, the first 500 only; the
  rest stay plain text.
- [ ] **Step 4: Topic list, `DocTopics.astro`.** Props `{ view }`. It reuses the `doc-toc` classes with the
  `doc-toc--container` layout and takes the place of `DocToc` on the page. Order: General, topics, "Finished", All.
  General is left out when it has no content; it shows a count when it has jobs, and All includes them. **A topic is
  finished when it has no open and no moved job**; a topic whose jobs are all on the board stays in the main list with
  "moved to cards" in its name. The first view's link has `aria-current="true"`.
- [ ] **Step 5: Sections, `TopicView.astro`.** Props `{ view }`. HTML fields use `set:html`; everything else is
  escaped. The open count stands beside the topic's heading. A job without `rest` is a plain line. An open job shows
  no state word.
- [ ] **Step 6: Strings** (`en` / `tr`). The panel title stays `docToc.title`.

| Key | English | Turkish |
| --- | --- | --- |
| `docTopics.general` | General | Genel |
| `docTopics.all` | All | Tümü |
| `docTopics.finished` | Finished ({n}) | Bitenler ({n}) |
| `docTopics.current` | Topic: {topic} | Konu: {topic} |
| `docTopics.open` | {n} open | {n} açık |
| `docTopics.moved` | moved to cards: {n} | karta taşınan: {n} |
| `docTopics.movedJob` | On a card | Kartta |
| `docTopics.steps` | {done}/{total} steps | {done}/{total} adım |
| `docTopics.started` | Started | Başladı |
| `docTopics.closed` | Closed | Kapalı |
| `docTopics.cancelled` | Cancelled | İptal |
| `docTopics.showClosed` | Show closed ({n}) | Kapalıları göster ({n}) |
| `docTopics.closedHidden` | Closed jobs hidden: {n} | Gizlenen kapalı iş: {n} |

- [ ] **Step 7: Styles.** Job lines are separated by hairlines, not boxes. Before the script starts, only the first view
  shows: inside `@media (scripting: enabled)`, hide sections without `data-first` and closed jobs while the container
  has no `data-ready`. Without scripting everything shows. At 390 px nothing overflows sideways.
- [ ] **Step 8: Run** both test files, `npm run design:lint` and `npm run check:types`. Expected: PASS. Compare the page
  with the sketch in the spec at 1440 and 390 px, light and dark.
- [ ] **Step 9: Commit** `Show long documents by topic`.

### Task 4: One topic at a time

**Files:**
- Create: `src/scripts/doc-topics.js`, `test/doc-topics-browser.test.mjs`
- Modify: `src/scripts/doc-toc.js`, `src/styles/doc-topics.css`, `src/pages/projects/[id]/docs/[...path].astro`
- Test: also `test/doc-topics.test.mjs`, `test/doc-toc-browser.test.mjs` (unchanged, must still pass)

**Interfaces:**
- Consumes: the markup table of Task 3.
- Produces: `viewForHash(hash: string, index): { topic: string, job: string | null, showClosed: boolean }`, where
  `index` is `{ initial: string, anchors: Map<string, string>, jobs: Map<string, { topic: string, closed: boolean }>
  }` and `anchors` maps every id inside a section to its topic. `doc-toc.js` exports `bindDisclosure(panel, details):
  { isWide(): boolean, cleanup(): void }`, its present wide/narrow code moved out.

- [ ] **Step 1: Write the failing unit tests** for `viewForHash` in `test/doc-topics.test.mjs`:

```js
const index = { initial: 'intro', anchors: new Map([['intro', 'intro'], ['sec-rules', 'intro'],
  ['sec-launch', 'sec-launch']]), jobs: new Map([['job-orb-1', { topic: 'sec-launch', closed: false }],
  ['job-orb-3', { topic: 'sec-launch', closed: true }]]) };
const cases = { '': ['intro', null, false], '#nope': ['intro', null, false], '#all': ['all', null, false],
  '#sec-rules': ['intro', null, false], '#sec-launch': ['sec-launch', null, false], '#%E0%A4%A': ['intro', null, false],
  '#job-orb-1': ['sec-launch', 'job-orb-1', false], '#job-orb-3': ['sec-launch', 'job-orb-3', true] };
for (const [hash, [topic, job, showClosed]] of Object.entries(cases)) {
  assert.deepEqual(viewForHash(hash, index), { topic, job, showClosed });
}
```

- [ ] **Step 2: Write the failing browser test** in `test/doc-topics-browser.test.mjs`, set up as in
  `test/doc-toc-browser.test.mjs` with `PLAN` in a vault. At 1440 px, in this order:
  1. The page opens on General: "Read this first." and "Keep it short." are visible, "Why we launch." is not.
  2. A click on Launch shows only Launch, sets `#sec-launch` and `aria-current`. ORB-3 is hidden; "Show closed (2)" is
     visible. Checking it shows ORB-3 and the hull.
  3. The view container is no taller with hidden sections and jobs than after they are removed from the DOM.
  4. Opening ORB-1 sets the address to `#job-orb-1` without a new history entry; closing it restores `#sec-launch`. Back
     returns to General.
  5. `#job-orb-3` opened directly shows Launch, the job in view and "Show closed" checked. Reload keeps it.
  6. `#sec-archive` opens the "Finished" group and says "Closed jobs hidden: 2".
  7. `#all` shows every section; opening a job there leaves the address alone.
  8. After ORB-1 is opened and "Show closed" checked, a real live update keeps topic, open job and checkbox and does
     not scroll. The test's event stream keeps its response; after the vault file gets a new last line, the test
     writes `event: change` with `{"kinds":["project"]}` and waits for that line. Swapping a clone of `<main>`, as
     the older test does, skips `live-updates.js` and does not count.
  9. `beforematch` dispatched on a hidden section selects its topic; on a closed job it also checks "Show closed".
  10. At 390 px the list is a closed disclosure "Topic: Launch"; choosing a topic closes it and updates the name; no
      sideways overflow.
  11. With JavaScript off, every section and every job line is visible, closed ones included; a topic link jumps to
      its heading; a job and the "Finished" group open on click.
  12. `axe-core` finds no violation in any of the views above, and there is no page error.
- [ ] **Step 3: Run** both. Expected: FAIL.
- [ ] **Step 4: Implement `src/scripts/doc-topics.js`.** The address is the only record of the selected topic: links
  stay plain anchors, `hashchange` applies `viewForHash` and scrolls to the target. "Show closed" lives in a module
  variable; open jobs are kept by `data-live-open`. On `live:updated` bind again and apply without scrolling. Back,
  Forward and Reload leave the reading position to the browser. `#intro` without a General link is an unknown address.
  A `hashchange` to an address outside the document's topics and jobs changes nothing. Set `data-ready` last.
- [ ] **Step 5: Hiding.** Sections outside the topic and closed jobs get `hidden="until-found"`; a capturing
  `beforematch` listener selects what the browser is about to reveal. Browsers without support treat the value as
  plain `hidden`. An element hidden this way keeps its own margin and border, so spacing goes on its content or is
  reset with `[hidden]`; and no rule may set `display` on it.
- [ ] **Step 6: Run** both files and `test/doc-toc-browser.test.mjs`. Expected: PASS.
- [ ] **Step 7: Commit** `Open one topic at a time`.

### Task 5: Find a job

**Files:**
- Modify: `src/scripts/doc-topics.js`, `src/components/DocTopics.astro`, `src/styles/doc-topics.css`,
  `src/i18n/en.json`, `src/i18n/tr.json`, `docs/web-interface.md`, `docs/tr/web-arayuzu.md`,
  `changelog.d/doc-topics.added.md`
- Test: `test/doc-topics.test.mjs`, `test/doc-topics-browser.test.mjs`

**Interfaces:**
- Consumes: the markup table of Task 3, `viewForHash` (Task 4), `normalizeSearch` (`src/scripts/search-text.js`).
- Produces: `matchTopics(items, query, locale): { keys: Set<string>, target: string | null }`, where an item is
  `{ key: string, job: boolean, code: string | null, text: string }`. `target` is the job Enter opens. The script gives
  every job and text block its number in page order as `key`, so a job without a code or id can be found and opened.

- [ ] **Step 1: Write the failing unit tests:**

```js
const items = [{ key: 'a', job: true, code: 'POS-1', text: 'POS-1 · İzin formu' },
  { key: 'b', job: true, code: 'POS-10', text: 'POS-10 · Card list' },
  { key: 'c', job: false, code: null, text: 'Why we ask for a form' }];
const found = (query) => { const { keys, target } = matchTopics(items, query, 'tr'); return [[...keys], target]; };
assert.deepEqual(found('pos-1'), [['a', 'b'], 'a']);
assert.deepEqual(found('izin'), [['a'], 'a']);
assert.deepEqual(found('form'), [['a', 'c'], 'a']);
assert.deepEqual(found('why'), [['c'], null]);
assert.deepEqual(found('zzz'), [[], null]);
```

  A code typed exactly wins; otherwise `target` is the only matching job. An empty query is not a search.
- [ ] **Step 2: Extend the browser test:**
  1. Typing "same" on General shows Launch's heading and that one job, marks nothing current, and announces "Matches:
     1".
  2. "old" finds the closed jobs in Archive, with the word "Closed", while "Show closed" is off.
  3. Enter on "orb-3" clears the field, sets `#job-orb-3` and opens Launch. Enter on "radio", a job without a code,
     selects its topic and brings the job into view. Enter on "old", which matches two jobs, does nothing.
  4. Clearing the field, or Escape, returns to the topic that was open. A click on a topic also ends the search.
  5. "zzz" shows "No match in this document."
  6. `/` focuses the field. At 390 px the field is in the disclosure and the results show below it.
  7. With "same" typed and the cursor after "sa", a real live update (as in Task 4) keeps text, cursor and results.
- [ ] **Step 3: Run** both. Expected: FAIL.
- [ ] **Step 4: Implement.** The field is `<input type="search" id="topic-find" data-topic-find data-slash-search>`
  above the list, in a wrapper that is `hidden` until the script runs. While searching, everything that does not match
  gets plain `hidden`, not `until-found`; a section with a match keeps its heading. The result line has
  `role="status"`. On `live:updated` the field already holds its text again (`live-updates.js`), so the search runs
  from its value.

| Key | English | Turkish |
| --- | --- | --- |
| `docTopics.find` | Find a job | İş bul |
| `docTopics.findPlaceholder` | Title or code | Başlık ya da kod |
| `docTopics.matches` | Matches: {n} | Eşleşen: {n} |
| `docTopics.noMatch` | No match in this document. | Bu belgede eşleşen yok. |

- [ ] **Step 5: Docs.** Both web interface pages: one paragraph after the one on "On this page", covering when the topic
  view appears, topics, closed jobs, Find and job links. Add to the changelog fragment:

```md
- Long project documents with task lists open one topic at a time, with open-job counts, a job search and a link for
  each job code.
```

- [ ] **Step 6: Run** the related tests, then every check in Global Constraints. Expected: PASS.
- [ ] **Step 7: Try it on a real long plan** with `npm start`: ten topics, closed jobs, a job by its code, 390 px,
  keyboard only, both languages, light and dark. Compare the counts with `project doc --outline`.
- [ ] **Step 8: Commit** `Find a job in a long document`. Ask the maintainer before pushing.
