# Board Card Face and "Needs you" Filter: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A board card shows the work, and under it what it asks of the owner; one press leaves only the cards that
ask.

**Architecture:** The server decides which cards wait for the owner with the waiting page's own rule and adds the
answer to each board card. A new `BoardCard.astro` draws one card from that; `BoardColumns.astro` keeps the columns.
The filter script gains one more condition. An answer button is a plain link that opens the card with the answer
filled in.

**Tech Stack:** Node.js 24.24+, Astro SSR, vanilla JS modules, `node:test`, Playwright headless shell.

**Spec:** `docs/superpowers/specs/2026-12-30-board-card-face-design.md`

**Starts from:** `main` with topics on cards merged (`card.topic: { label, known } | null` in the board view, a topic
filter on a one-project board). Rebase this branch first and re-read `BoardColumns.astro`, `board.astro` and
`board-filter.js`.

## Global Constraints

- Read `AGENTS.md`, and `DESIGN.md` before UI work. Tokens only; no hand-written colors, spacing, radii or durations.
- Every visible string is in both `src/i18n/en.json` and `src/i18n/tr.json`, with the words of the spec's table.
- Card files, the CLI and `/api` answers do not change. The waiting rule stays in one place, `server/away.mjs`.
- No button or form inside the card link. Buttons are 36 px high, 44 px on touch. The smallest text is 12 px.
- The card works without scripts: link, answer links, archive form.
- Browser tests run only with `CAIRN_BROWSER_PATH` set to the headless shell; `notifications-browser.test.mjs` needs
  the full test browser. During a task run only the related files; before the pull request run everything.
- The approved look is the prototype's `dayanak` variant; take sizes and tokens from its stylesheet, not from
  screenshots.

## Review Focus

1. The owner answered and nothing changed since: no lower part, not counted, and Home's waiting count agrees. (Task 2)
2. A title that is only the project's name, or whose project has a one-letter alias: the title is never empty and a
   word is never cut in half. (Task 1)
3. A live update arrives while the filter is on and the last waiting card was just answered: the empty words show and
   the toolbar button stays until the filter is turned off. (Task 4)
4. The link carries an answer number that no longer exists because the agent changed the suggestions: the form opens
   empty, never with another answer. (Task 6)
5. A drag starts on the request text, or a press on an answer moves a few pixels: the first drags both parts, the
   second neither drags nor sends. (Task 5)

---

### Task 1: The title a card shows

**Files:**
- Create: `src/components/shown-title.mjs`, `test/shown-title.test.mjs`
- Modify: `server/read.mjs` (`projectMap`, `joinProjects`), `test/server-read.test.mjs`

**Interfaces:**
- Produces: `shownTitle(title: string, names: string[], locale: string): { text: string, issue: number | null }`;
  `card.project.names: string[]` (title first, then aliases) on the cards of `cairn.board()` only.

- [ ] **Step 1: Write the failing tests**

```js
const show = (title, names = ['Atlas', 'atlas-api'], locale = 'tr') => shownTitle(title, names, locale);
assert.deepEqual(show('Atlas: ilk sürüm (#84)'), { text: 'İlk sürüm', issue: 84 });
assert.deepEqual(show('ATLAS-API · login limit', undefined, 'en'), { text: 'Login limit', issue: null });
assert.equal(show('Atlas - ılık renkler').text, 'Ilık renkler');
assert.equal(show('Atlasta gezinti').text, 'Atlasta gezinti');       // not a separate word
assert.equal(show('Atlas-API: keys').text, 'Keys');                  // the longest matching name wins
assert.equal(show('Atlas: ').text, 'Atlas:');                        // nothing would be left
assert.equal(show('(#12)').text, '(#12)');
assert.equal(show('A: b', ['A']).text, 'B');
assert.equal(show('İDA: site', ['ida']).text, 'Site');               // Turkish İ and i match
```

- [ ] **Step 2: Run** `node --test test/shown-title.test.mjs`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** Compare with `normalizeSearch` on both sides; a name counts only when followed by a
  colon, a middle dot after a space, or a dash with spaces around it. Trim, then upper-case the first letter with
  `toLocaleUpperCase(locale)`.
- [ ] **Step 4: Add `names`** to the board's joined projects and assert in `test/server-read.test.mjs` that a board
  card's project has its aliases and that `/api/board` output is unchanged.
- [ ] **Step 5: Run both files.** Expected: PASS. **Commit** `Board card: a title without the project's name`.

### Task 2: Which cards wait for the owner

**Files:**
- Modify: `server/away.mjs`, `server/read.mjs` (`board`), `test/waiting.test.mjs`, `test/server-read.test.mjs`

**Interfaces:**
- Produces: `ownerQuestions(ctx, { attention }): Map<string, Question>` keyed by `card.id ?? card.ref`, answered ones
  included, used by `waitingCards` too; `card.question: { needs: string, choices: string[], multiChoice: boolean } |
  null` on board cards. `null` when answered, done, hidden, or on the agent and archive boards.

- [ ] **Step 1: Write the failing tests:** a card with `needs` has a question; after `POST /cards/<id>/answer` the
  board gives `question: null` while `needs` is still in the file; after an agent's `card update --needs` it is back;
  a card with only the waiting tag has `needs: ''`; for every board card, `question !== null` equals being in
  `waiting().waiting`.
- [ ] **Step 2: Run** `node --test test/waiting.test.mjs test/server-read.test.mjs`. Expected: FAIL on `question`.
- [ ] **Step 3: Implement** inside `index.withReadCache`, so events are read once per page.
- [ ] **Step 4: Run again.** Expected: PASS. **Commit** `Board: the waiting page's rule on every card`.

### Task 3: The card in two parts

**Files:**
- Create: `src/components/BoardCard.astro`, `src/styles/board-card.css`, `test/board-card.test.mjs`
- Modify: `src/components/BoardColumns.astro`, `src/styles/app.css`, `src/styles/glass.css`, `src/i18n/{en,tr}.json`,
  tests that name old markup: `board-filter`, `project-cover`, `agent-board`, `board-lanes`, `live-updates`

**Interfaces:**
- Consumes: `shownTitle`, `card.question`, `card.topic`.
- Produces: `<BoardCard card column now archive quick csrf draggable filterable />`, drawing the `<li>` with today's
  `data-*` attributes plus `data-card-needs` when it waits. Inside: `.card-face` > `a.board-card` (upper part, `h3`
  with the shown title, `data-card-title` with the full one) + `.card-ask` (lower part) + `form.card-quick`.

- [ ] **Step 1: Write the failing tests** on served pages: project name once; "Low" absent; `next` only in To do
  without a question; `now` in Doing; neither in Done; the column's name in a grouped lane; ", claim ended" after the
  assignee; the agent board shows assignee, last comment and time but no `.card-ask`; no `button`, `form` or `a`
  inside `a.board-card`; the archive view keeps Restore; a card without an id is a `div` without buttons; the tag-only
  card shows `waiting.noQuestion`.
- [ ] **Step 2: Run** `node --test test/board-card.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** markup and styles. The wrapper owns shadow, lift and focus ring; the link's `::before`
  covers both parts. Below the width where project and time fit one line the topic goes first; on touch Archive gets
  its own line.
- [ ] **Step 4: Remove** the old card's chip row rules and Cam's corner arrow for board cards. `CardStatus.astro`
  stays for the project and document pages.
- [ ] **Step 5: Run** the new file and the five listed ones. Expected: PASS. **Commit** `Board card: the work, and
  what it asks of you`.

### Task 4: The filter

**Files:**
- Modify: `src/scripts/board-filter.js`, `src/pages/board.astro`, `src/components/BoardColumns.astro`,
  `test/board-filter.test.mjs`

**Interfaces:**
- Produces: `filterBoardCards(cards, { …, needs: boolean })` returns also `needsTotal: number` and `needsCounts:
  Record<columnKey, number>`; both follow every other filter but not `needs` itself. Buttons carry
  `data-filter-needs`; the board carries `data-needs-only` while the filter is on.

- [ ] **Step 1: Write the failing unit tests:** six cards over two columns; `needs` alone, with priority, project,
  topic and search; `needsTotal` is the same with `needs` on and off; priority counts follow `needs`.
- [ ] **Step 2: Write the failing browser tests:** toolbar and column buttons share one state; Enter and Space work;
  Clear turns it off; a request over five lines is whole while it is on; empty column words are `board.emptyNeeds` or
  `board.emptyFiltered`; after a live update that answers the last card the filter is still on (Review Focus 3); with
  nothing waiting and the filter off there is no button; the archive has none; search finds a card by its full title.
- [ ] **Step 3: Run** `node --test test/board-filter.test.mjs`. Expected: FAIL. **Implement. Run.** Expected: PASS.
- [ ] **Step 4: Commit** `Board: show only what needs you`.

### Task 5: Moving, revealing and opening

**Files:**
- Modify: `src/scripts/board-drag.js`, `src/scripts/board-reveal.js`, `src/styles/app.css`,
  `test/board-drag.test.mjs`, `test/board-reveal.test.mjs`

- [ ] **Step 1: Write the failing tests:** dragging from the request text moves the card and the ghost holds both
  parts; a press on an answer that moves ten pixels starts no drag; Alt + arrows still move and announce the full
  title; the highlight covers both parts; a click on either part opens the card dialog.
- [ ] **Step 2: Run both files.** Expected: FAIL. **Implement:** the ghost clones `.card-face`; `CONTROL` gains
  `.card-answers`; announcements read `data-card-title`. **Run.** Expected: PASS.
- [ ] **Step 3: Commit** `Board: both parts of a card move as one`.

### Task 6: An answer that opens filled in

**Files:**
- Modify: `src/components/BoardCard.astro`, `src/components/AnswerForm.astro` (`draft?: string`),
  `src/pages/cards/[id].astro`, `src/scripts/card-dialog.js`, `test/waiting-page.test.mjs`,
  `test/card-dialog-wide-browser.test.mjs`

**Interfaces:**
- Produces: `/cards/<id>?answer=<n>`, `n` from 1 in the order of `choices`; links `a.card-answer-link` in
  `.card-answers`.

- [ ] **Step 1: Write the failing tests:** `?answer=2` puts the second suggestion in the text field; `0`, `9`, `x`, a
  card with several choices allowed, and an answered card leave it empty; nothing is written by opening it; from the
  board the dialog opens with the text and its suggestion marked, closes without a discard question when untouched,
  and one press on Send answers the card and removes its lower part; without scripts the link opens the page with the
  text.
- [ ] **Step 2: Run both files.** Expected: FAIL. **Implement:** the dialog also opens `a.card-answer-link` and drops
  `?answer` from the address it reloads. **Run.** Expected: PASS.
- [ ] **Step 3: Commit** `Board: an answer button fills in the answer`.

### Task 7: Rules, notes and the whole check

**Files:**
- Create: `changelog.d/board-card-face.changed.md`
- Modify: `DESIGN.md` ("Board card" under Components), `design/prototypes/board/README.md`

- [ ] **Step 1: Write** both texts from the spec, then `npm run design:build`.
- [ ] **Step 2: Look** at the board, one project's board, the archive and the agent board in four themes at 1440, 1100
  and 375 px, with touch and with reduced motion, on a copy of a full data folder. Expected: no horizontal overflow,
  no console errors, no cut text.
- [ ] **Step 3: Run** `npm test`, `check:types`, `check:style`, `check:architecture`, `design:lint`, `build:app`,
  `test:pack`. Expected: all pass. **Commit** `Board card: design rules and changelog`.
