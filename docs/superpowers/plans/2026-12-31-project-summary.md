# A Project That Starts Ready: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A new project starts with a short summary to fill in, and an agent that has just started reads the project's
goal, decisions, topics and next cards from `cairn context`.

**Architecture:** `core/project-summary.mjs` owns the starter text and decides what in a project's text is visible; the
CLI, the web form, the project page and `context` all call it. `core/context-pack.mjs` gets one new section and a
project filter for decisions. Nothing is stored besides the project's own text.

**Tech Stack:** Node.js 24.24+, `remark-parse` (already used), Astro SSR, `node:test`, Playwright headless shell.

**Spec:** `docs/superpowers/specs/2026-12-29-project-topics-design.md`, "Step 3" only.

## Global Constraints

- Read `AGENTS.md`, and `DESIGN.md` before UI work. Tokens only. `formatVersion` stays the same. No new dependency.
- No private name in code, tests, messages or docs.
- Starter text, exactly: `## Goal and scope\n\n## Current decisions\n` (en) and
  `## Amaç ve kapsam\n\n## Güncel kararlar\n` (tr), chosen by `ctx.config.language`.
- `context` `project` section: project text at most 1,000 characters, ten topics, three to-do cards, 1,800 characters
  in all. It stands straight after `projects`.
- Existing projects are not changed. `project update` never adds the text.
- `core/` may not import `cli/` or `server/`; `cli/` may not import `server/`.
- Every visible string is in both `src/i18n/en.json` and `src/i18n/tr.json`. Forms work without JavaScript.
- Browser tests run only with `CAIRN_BROWSER_PATH` set to the Playwright headless shell; run `npm run build:app` first.
- During a task run only the related test files. Before each commit run `npm test`. Before the pull request also run
  `check:types`, `check:style`, `check:architecture`, `design:lint`, `build:cli`, `build:app`, `check:app`, `test:pack`.
- One pull request for all tasks. Do not push or open it until the maintainer asks.

## Decisions the spec left open

1. **An empty heading** has no content up to the next heading of the same or a higher level. A parent whose child
   heading has content stays. Headings inside code blocks are text, not headings.
2. **A document link in `context`** is one that points into a configured source (`locateLink`), whether or not the file
   is on this machine. The page still uses its document tree. Building the tree reads folders, which is too slow for a
   session hook.
3. **"Add a summary"** opens `/projects/<id>/edit?summary=1`. The form shows the current text followed by the starter
   headings it does not have yet. Nothing is saved until the form is sent.
4. **When the section is too long, the project text gives way:** topics and cards are built first, the text gets
   `min(1000, what is left)`. A card title is cut at 80 characters here. A cut text ends with `…`.
5. **Secrets are hidden before the text is cut**, as `line()` in `context-pack.mjs` already does, because a shortened
   key is no longer recognised.
6. **Decisions are matched by reading the journal files** (`projectAt`), newest day first, stopping at ten. The index
   schema does not change.
7. **An explicit `--project` wins over the repository's link.** A broken or stale link gives the existing
   `invalid_project_link` warning and the pack without the section.

## Review Focus

1. A project whose text is only document links and empty headings: the page offers "Add a summary", and `context` shows
   its topics and cards without an empty text part. (Tasks 2 and 3)
2. A project text with a password-like value across character 1,000: no part of it reaches `context`. (Task 3)
3. A summary with Windows line endings, or with one of the two starter headings already filled in: no heading appears
   twice. (Task 2)
4. A linked repository whose project was deleted: the session hook still prints the rest and exits 0. (Task 3)
5. A journal day with jobs of two projects: only the asked project's decisions are listed. (Task 4)

## Files

| File | Change |
|---|---|
| `core/project-summary.mjs` | new: starter text, visible text, missing headings |
| `cli/commands/write.mjs` | `project add`: starter text, warning, `--topic` |
| `server/read.mjs` | `withoutDocLines` moves to core; empty headings left out; `summaryEmpty` |
| `server/projects.mjs`, `src/components/ProjectForm.astro`, `src/pages/projects/[id].astro`, `[id]/edit.astro` | form text, help line, "Add a summary" |
| `core/context-pack.mjs`, `cli/registry.mjs` | `project` section, linked project, project decisions |
| `agents/skill-template.md`, `docs/`, `docs/tr/`, `changelog.d/` | guide and docs |

---

### Task 1: Starter text and `project add`

**Files:** Create `core/project-summary.mjs`, `test/starter-summary.test.mjs`. Modify `cli/commands/write.mjs`,
`server/read.mjs` (import the moved function), `test/fixtures/schema.json`.

**Interfaces — produces:**

- `starterText(language: 'en'|'tr'): string`
- `withoutDocLines(body: string, hrefs: Set<string>): string` (moved from `server/read.mjs`, unchanged)
- `withoutEmptyHeadings(body: string): string`
- `summaryIsEmpty(body: string, hrefs: Set<string>): boolean`: nothing visible is left after both functions
- `withStarter(body: string, language): string`: `body` plus the starter headings it lacks, compared with `foldTr`

- [ ] **Step 1: Write the failing tests.**
  - `withoutEmptyHeadings('## A\n\n## B\ntext\n')` → `'## B\ntext\n'`; `'# P\n## C\ntext\n'` is unchanged; a `## x` line
    inside a fenced block stays; a body over the parser's limit comes back unchanged.
  - `summaryIsEmpty` is true for `''`, `starterText('tr')` and a body of one document link line plus empty headings;
    false for one sentence.
  - `withStarter('## Goal and scope\r\nShip it.\r\n', 'en')` has "Goal and scope" once and "Current decisions" once,
    and keeps `\r\n`.
  - CLI: `project add --title Atlas` stores `starterText` in the folder's language (run in an `en` and a `tr` folder)
    and returns the warning `project_summary_empty`. `--body-file` with text, `--body -` with empty stdin and an empty
    `--body-file` store exactly what was given, without the warning. `project update --title` leaves an empty body
    empty.
  - CLI: `project add --title Atlas --topic Payments --topic 'New site'` stores
    `{payments: Payments, new-site: New site}` in that order; a repeated or reserved (`none`) label exits 5 and creates
    no project; `--dry-run` writes nothing.
- [ ] **Step 2: Run** `node --import ./test/support/test-mode.mjs --test test/starter-summary.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement.** `body === undefined` (not `''`) is what selects the starter text. Topics go through
  `withTopic` one by one, then `topicsField`. `--topic` is only on `project add`, not on `project update`.
- [ ] **Step 4: Run** it with `test/cli-contract.test.mjs test/project-cover.test.mjs test/topic-cli.test.mjs`.
  Expected: PASS after the schema fixture gets the new option.
- [ ] **Step 5: Commit** `Start a new project with a summary to fill in`.

### Task 2: Web form and project page

**Files:** Modify `server/projects.mjs`, `server/read.mjs`, `src/components/ProjectForm.astro`,
`src/pages/projects/[id].astro`, `src/pages/projects/[id]/edit.astro`, both i18n files. Test:
`test/summary-pages.test.mjs`, `test/project-form-browser.test.mjs`.

**Interfaces — consumes:** Task 1's functions. **Produces:** `projects.view(cookie, id, { summary?: boolean })` returns
`body: string`, the text the form opens with; the project read result has `summaryEmpty: boolean`.

New strings:

| Key | en | tr |
|---|---|---|
| `projectForm.bodyHint` | Write what the project is for and the decisions that hold now. Agents read this first. | Projenin amacını ve şu an geçerli kararları yaz. Ajanlar önce bunu okur. |
| `project.addSummary` | Add a summary | Özet ekle |

- [ ] **Step 1: Write the failing tests.**
  - `/projects/new` has the starter text in the folder's language in its textarea, and the hint tied to it with
    `aria-describedby`. Sent unchanged it stores the starter text; sent empty it stores an empty body.
  - The page of a project with an empty body, with only the starter text, or with only document links and empty
    headings shows a link "Add a summary" to `/projects/<id>/edit?summary=1` and no empty heading. One sentence of text
    removes the link.
  - `edit?summary=1` keeps the document links and adds each starter heading once; `edit` without it shows the stored
    text. A failed save keeps what the user typed.
  - A project without an id shows no link.
- [ ] **Step 2: Run** `npm run build:app` and the two test files. Expected: FAIL.
- [ ] **Step 3: Implement.** The link is a plain link in the hero where the description would be, in the existing
  `project-go` style. The hint reuses `card-field-hint`.
- [ ] **Step 4: Run** them with `test/project-cover.test.mjs test/server-projects.test.mjs test/topic-forms.test.mjs`.
  Expected: PASS. Look at both pages at 1440 and 390 px, in light and dark.
- [ ] **Step 5: Commit** `Offer a summary on the project form and page`.

### Task 3: The `project` section in `context`

**Files:** Modify `core/context-pack.mjs`, `cli/registry.mjs`. Test: `test/context-project.test.mjs`.

**Interfaces — consumes:** Task 1's functions, `topicCounts`, `documentRoots`, `extractProjectLinks`, `locateLink`.
**Produces:** `buildContext(ctx, { …, linked?: string })`; `linked` adds the section and filters nothing else.

Format (parts without content are left out):

```text
Atlas p-3k9x2m
<project text>
Topics: Payments 6 open, 2 doing; New site 3 open; No topic 1 open; and 4 more topics
Next: c-aaaaaa Card title; c-bbbbbb Card title
```

`open` counts to-do and doing together, as on the project page.

- [ ] **Step 1: Write the failing tests.**
  - `context --project` and `context` in a linked repository both have `project` straight after `projects`; an unlinked
    folder has no such section and its output is byte for byte what it was.
  - In a linked repository `projects`, `urgent_cards` and `decisions` still cover every project.
  - Topics are ordered by open count, then project order; three cards come in board order from the `todo` role columns;
    cards in hidden columns are not counted.
  - 50 topics with 60-character labels, a 5,000-character text and long card titles: the section is at most 1,800
    characters, the text part at most 1,000, and topics and cards are whole.
  - With a full board the default pack stays within 4,800 characters and the session hook within its own limit, with the
    section present in both.
  - A secret-like value that spans the cut does not appear, in whole or in part.
  - Only links and empty headings: no text part. A stale link: warning `invalid_project_link`, exit 0, hook included.
- [ ] **Step 2: Run** the file. Expected: FAIL.
- [ ] **Step 3: Implement** `projectSection(ctx, project)`. In `registry.mjs` pass `project: opts.project` as today and
  `linked: opts.project === undefined ? listProject(ctx, opts) : undefined`. The hook's read-only snapshot must cover
  every read.
- [ ] **Step 4: Run** it with `test/context-pack.test.mjs test/wiki-regressions.test.mjs test/lesson-support.test.mjs
  test/build.test.mjs`. Expected: PASS.
- [ ] **Step 5: Commit** `Show the project's summary, topics and next cards in context`.

### Task 4: Decisions of one project

**Files:** Modify `core/context-pack.mjs`. Test: `test/context-project.test.mjs`.

- [ ] **Step 1: Write the failing tests.** With `--project`: the last ten decisions of jobs linked to it by id or by
  path, newest first, including one from 40 days ago; none from another project's job on the same day; none from a job
  without a project. Without `--project`, linked repository included: the seven-day list as today.
- [ ] **Step 2: Run** the file. Expected: FAIL (other projects' decisions are listed).
- [ ] **Step 3: Implement.** Group `journalEntries(ctx, { type: 'decision' })` by path, read a file only when its
  entries are reached, stop at ten.
- [ ] **Step 4: Run** it with `test/context-pack.test.mjs`. Expected: PASS.
- [ ] **Step 5: Commit** `List only the project's own decisions in context --project`.

### Task 5: Agent guide, docs and a trial

**Files:** Modify `agents/skill-template.md`, `docs/cli.md`, `docs/web-interface.md`, `docs/tr/cli.md`,
`docs/tr/web-arayuzu.md`, the spec's status line. Create `changelog.d/project-summary.added.md`,
`changelog.d/context-decisions.fixed.md`. Test: `test/skill-contract.test.mjs`.

- [ ] **Step 1: Write the failing test:** the rendered skill has "The project's text is its summary", `--outline`,
  `--section` and `project add` with `--body`, and no longer has "put long plan text in a note".
- [ ] **Step 2: Put the spec's guide text** ("The agent guide") in place of that clause and of the current `topic list`
  sentence, keeping "record it as an open card linked to its project, with a one-line `now`". Add: pass the goal with
  `--body` on `project add`.
- [ ] **Step 3: Docs in both languages:** starter text, `--topic`, `project_summary_empty`, "Add a summary", the
  `project` section, the decisions change, and moving an old plan's open jobs to cards (spec, "Moving an old plan").
- [ ] **Step 4: Run** `npm test` and every check in Global Constraints. Expected: all pass.
- [ ] **Step 5: Trial by hand** in a temporary data folder with one linked repository: a fresh Claude Code and a fresh
  Codex, given only the skill and `context`, add a job to the right topic and read one section of a long document.
  Record both results in the pull request text.
- [ ] **Step 6: Commit** `Tell agents where a project's summary, jobs and decisions go`, then an independent review of
  the whole branch by an agent that did not write it.
