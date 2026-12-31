# Project topics: read a long plan by topic, count work from cards, start a project with a summary

Status: approved by the owner · 2026-12-29. Plans: step 1 (done),
`docs/superpowers/plans/2026-12-29-project-topics-reading.md`; step 2 (done, #283),
`docs/superpowers/plans/2026-12-30-project-topics-cards.md`; step 3 (implemented),
`docs/superpowers/plans/2026-12-31-project-summary.md`.

## Why

A project's plan grows into one long file. In a real project it is 188 KB and 2,089 lines, with ten topics and
599 checkboxes. Three problems follow:

- **People get lost.** "On this page" lists headings only. It does not show the jobs, which are open, or how many.
- **Agents see a part of it.** `project doc` stops at 64 KB by default, so an agent reads the first third and a
  `truncated` warning. It can raise `--max-bytes`, but then it reads all 188 KB to work on one topic.
- **The same job lives twice.** It is a checkbox in the plan and a card on the board. Finishing one leaves the other
  open; 14 finished jobs still sat among the open ones.

A new project has the opposite problem: it starts empty. In a data folder with 19 projects, 7 have no text at all, so
neither a person nor an agent learns what the project is for.

**Success:** the owner reaches any topic in one click and any job by its code. An agent that has just started knows the
project's goal, current decisions and topics from `cairn context`, and puts new work in the right place without being
told. The number of open jobs per topic is right without anyone maintaining it.

## Decisions

1. **A card is the only record of work.** Plan text holds the goal, the topics and the current decisions. It holds no
   checkbox and no status. Counts are computed from cards.
2. **The project record is the summary.** No separate plan, decisions or summary file is created.
3. **A topic is a key and a label on the project; a card stores the key.** Board columns already work this way.
4. **Current decisions are in the project's text; their history stays in the journal.**
5. **Documents outside the data folder stay read-only.** There is no two-way sync between checkboxes and cards and no
   automatic migration.

## Approaches

| Approach | Trade-off | |
| --- | --- | --- |
| **Short project text + cards with topics** | Needs one card field and a topic list. Work is recorded once. | **Chosen** |
| Plan and decisions as separate notes made with the project | Easy to start. Gives an agent two more places for the same facts, and a new user a set of empty files. | |
| Plan file in the project's own repository | Lives beside the code. Cairnboard would have to write outside its data folder, and some projects have no repository. | |
| Cards only | Work is recorded once. The goal and what is out of scope have no place. | |

The owner chose all three steps below after three agents had reviewed the options separately and two had challenged
the combined proposal. Two more reviewed this document.

## Step 1: read a document by topic

For project documents (`/projects/<id>/docs/…`). The file is not changed.

### What counts as a topic and a job

- **Section:** an `h2` or `h3` and everything up to the next `h2` or `h3`. The text before the first one is the intro.
  The page, `--outline` and `--section` all use this one definition.
- **Job:** a list item at the top level of a section that starts with a checkbox. `[x]`, `[X]` and `[-]` (cancelled)
  are closed. **Any other single sign is open**, `[~]` and `[/]` included; another letter or a digit is not a checkbox,
  so a list of numbered sources (`- [1] Smith`) is not a list of jobs. The Markdown parser knows only `[ ]`
  and `[x]`; in the real plan it misses six started jobs, so the raw marker is read from the source line.
- **Steps:** checkboxes nested in a job. They show as "3/8" on the job and are not counted as jobs.
- **Job code:** optional, at the start of the text: 2–10 capital letters, a hyphen, digits (`POS-10`). A job without a
  code works the same way, only without a code to link to.
- **Moved job:** a top-level list item that starts with a card id (`- c-xxxxxx · POS-10 · …`). It is neither open nor
  closed; the page links the id to the card. This keeps a topic in the list after its jobs have become cards.
- **Topic:** a section with at least one job or moved job. When two topics have the same heading ("Tasks" under every
  phase), the list puts the parent heading in front. Any other section belongs to **General**, with the intro.
- Checkboxes inside code blocks and quotes are not jobs. **Text that is not recognised stays where it is**, as ordinary
  Markdown in its section. Nothing is dropped and nothing is guessed from words such as "done".
- **The topic view is used** when a document has at least two topics and at least eight jobs, moved ones included.
  Other documents look exactly as they do today.

### The page

```text
Plan                                             On this page
updated 29 December · Open in Obsidian           [ Find a job: POS-10    ]
                                                   General
Payments                          6 open         ▌ Payments            6
▸ POS-10  Contact permission          3/8          New site           13
▸ POS-3   Accepted cards                           Site               14
                                                   …
☐ Show closed (9)                                  Finished (5)
                                                   All                73
```

- **The topic list replaces "On this page"** and stays in the same place: a side column that follows the scroll on a
  wide page, a closed "Topic: Payments" disclosure at the top on a narrow one. There is no third navigation layer.
- The page opens on General. If that has no visible text, it opens on the first topic with an open job, otherwise on
  All.
- **One topic at a time**, or All. Topics keep the file's order. Topics with neither an open nor a moved job are at the
  end of the list, in a closed "Finished" group. They stay reachable because they may hold text other than jobs.
- **A job is one line:** its first source line, with the code, a word for any state but open, and the step count. It
  opens in place with `<details>`, unless there is nothing more to show. If the first line cannot be split from the
  rest (a line break inside bold text), the whole first paragraph is the line.
- **Closed jobs are hidden** until "Show closed" is on; other text in the topic is not. A topic with only closed jobs
  says how many are hidden. Steps inside an open job are always shown in full.
- **Find** matches code, title and text in every topic and shows matches grouped by topic. It searches closed jobs too
  and marks them. Enter opens the only match, or the job whose code was typed exactly.
- **Links:** `#sec-…` opens that topic (existing links keep working), `#job-pos-10` opens the job, its topic and, for a
  closed job, "Show closed". `#all` shows everything. A code used twice gets `-2`, `-3` in file order. Back returns to
  the previous topic. Opening a job with a code puts its link in the address bar, ready to copy.
- **The browser's own search:** hidden parts use `hidden="until-found"`, so a browser that supports it opens the right
  topic on a match. In others, Find and All do that job.
- **Without JavaScript** the page shows everything, the topic list is plain links and jobs still open and close.
- A live update keeps the topic, the open jobs, "Show closed" and the search text.
- Keyboard: the topic list is a list of links with `aria-current`, not tabs. The count is part of the link's name
  ("Payments, 6 open").

### For agents

```sh
cairn project doc <project> <path> --outline --json
cairn project doc <project> <path> --section 'sec-payments' --json
```

- `--outline` lists each section: anchor, heading, level, bytes, open, closed and moved jobs. It does not return the
  text. Anchors are the page's own ids, made by the same code.
- `--section` takes an anchor, or a heading if only one matches, and returns that section's Markdown. `--max-bytes`
  still applies. An unknown section is `not_found` with the closest headings as a hint.
- When a document is cut, the JSON result also holds its outline (the first 100 sections), so the agent sees at once
  what it can ask for. (Warnings are plain codes and cannot carry a hint.)

## Step 2: topics on cards

### Data

Project front matter, in display order:

```yaml
topics: {payments: Payments, new-site: New site}
```

Card front matter:

```yaml
topic: payments
```

- The key comes from the first label with `slugify` and **never changes**. Renaming changes the label in one file, so no
  card is rewritten and a claimed card does not block it.
- **A card stores the key only.** A hand-written value is compared as a key, then after `slugify` (`Payments` finds
  `payments`); anything else is an unknown topic, shown under its raw text and never dropped.
- **Names cannot become ambiguous.** `add` and `rename` refuse a label that matches another topic's label or key after
  `slugify`. So after `payments` is renamed to "Billing", a new "Payments" is refused with that reason. `none` is
  reserved. A label gets a numbered key (`topic-2`) if, after `foldTr`, it has no letters or digits or any
  letter or digit falls outside `a-z` and `0-9`.
- A hand-written list (`topics: [Payments, Site]`) is also read, with the key derived from each name. The next topic
  command writes the map.
- A label is one line of at most 60 characters. A project has at most 50 topics.
- A card without a project has no topic; `--topic` is refused there and a hand-written value is ignored.
- Both fields are optional and `formatVersion` stays the same. An older Cairnboard keeps the keys and ignores them. The
  `tr-wiki` preset maps them to `konular` and `konu` in new folders. A folder keeps the schema it was created with, so
  existing Turkish folders use the English names until the owner runs `init --detect`.

**Counts** come from cards by their column's role: to-do, doing and done. Cards in hidden (archive) columns are left out
everywhere. The board filters by topic before it limits a done column to its 50 newest cards.

### Commands

```sh
cairn topic list --project <project> --json
cairn topic add '<label>' --project <project> --actor <actor> --json
cairn topic rename <topic> '<label>' --project <project> --actor <actor> --json
cairn topic rm <topic> --project <project> --actor <actor> --json
cairn card add --title '<text>' --project <project> --topic <topic> --actor <actor> --json
cairn card list --project <project> --topic <topic|none> --compact --json
```

- `topic list` gives each topic's key, label and its to-do, doing and done counts, plus the cards without a topic.
- `<topic>` is a key, or a label if no key matches. **An unknown topic is refused (exit 5)** with the closest existing
  topics and the `topic add` command. This, not a rule in the guide, is what stops "Payments", "Payment" and "POS"
  from becoming three topics.
- `card update --topic ''` removes the topic. **Moving a card to another project removes its topic** unless the same
  command sets a new one, because the same key can mean something else there. The CLI reports `topic_removed`.
- `topic rm` is refused while an open card uses the topic. Done cards keep the key; if the topic is added again they
  belong to it again, and the result says how many. The check is a courtesy, not a lock: if another agent adds a card at
  the same moment, that card shows an unknown topic until someone fixes it.
- Agents may add and rename topics. These are ordinary writes: they need `--actor`, take `--if-revision` and follow the
  same single-step `undo` as other writes.

### Web interface

- **Project page:** a Topics box above the open cards: label, open count, how many are in progress, and "No topic" when
  there are such cards. A row opens the board for that project and topic. The open cards box stays as it is.
- **Board:** `?project=…&topic=…`, and a topic choice in the toolbar when the board shows one project. Cards
  show their topic on every board (changed by the board card design, #284).
- **Card form and page:** a Topic choice with the chosen project's topics. If the project changes and the topic does
  not, the topic is removed, as in the CLI. If the user picked a topic that the chosen project does not have, the form
  comes back with an error. Both work without JavaScript.
- **Project form:** one text field per topic to rename it, one to add a topic, and an emptied field removes it under the
  same rule as `topic rm`.
- **A project without topics shows none of this,** except a closed "Topics" part on its edit form, where the first topic
  can be added.

### Health

`doctor --board` reports `topic_unknown` for an open card whose topic is not in its project, for example after a hand
edit. The project page lists such a topic under its raw key, so its cards never disappear.

## Step 3: a project that starts ready

### Starter text

A new project's text starts with two headings, in the data folder's language:

```md
## Goal and scope

## Current decisions
```

- **Web:** the New project form opens with this text in its Description field, with one line of help under it. The user
  can fill it in, change it or delete it. There is no extra option or setting.
- **CLI:** `project add` without `--body` or `--body-file` writes it and returns the warning `project_summary_empty`;
  the guide tells agents to pass the goal with `--body` when they create a project. An empty `--body -` or an empty
  file makes an empty project. `project update` never adds the text. `--topic '<label>'` can be repeated on `project
  add`.
- **Existing projects are not changed.** A project page whose text has no visible content except headings and document
  links shows "Add a summary", which opens the edit form with the starter text added. Empty headings are not shown on
  the project page.

### What an agent sees

`cairn context --project <project>`, and `cairn context` in a repository linked with `cairn link`, get a `project`
section straight after `projects`:

- the project's text without its document links and empty headings, at most 1,000 characters;
- its ten topics with the most open cards, their counts, "No topic", and how many more topics there are;
- the first three cards in the to-do columns, in board order.

The whole section is at most 1,800 of the default 4,800 characters. Sections are still cut from the last one, so this
one is among the last to go. A very long wake-up page can still push it out, as it does any section today.

In a linked repository only this section is added. The other sections keep covering every project, as today.

**Fix:** with `--project`, `decisions` currently lists every project's decisions. It will list the last ten decisions of
jobs linked to that project, without the seven-day limit. Decisions that were logged without a project are not in it.
Without `--project` nothing changes.

### The agent guide

This replaces "put long plan text in a note linked to the project and link it from the card":

> The project's text is its summary: goal, scope and current decisions. Never put tasks or status in it; when a decision
> changes, update it there and log it with `journal add --project <project-id> --decision`.
> Every job is one card; its steps are Acceptance items. If `topic list` shows topics, give the card a `--topic`. Do not
> add topics to a project that has none unless the owner asks.
> Read a long document with `project doc --outline`, then `--section`; do not read all of it.

A topic that needs a long explanation gets a note linked to the project, when the need comes up.

### Moving an old plan

There is no migration command. When work starts on a topic of an external plan, its open jobs become cards and each
line's checkbox is replaced by the card id (`- c-xxxxxx · POS-10 · …`). That makes it a moved job: linked, not counted
twice.

The guide's rule "never write into these folders" stays. An agent creates the cards and gives the owner the lines to
replace; it edits the plan only when the owner asks for that edit. The web interface docs describe this.

## Left out

Dependencies, dates or charts for topics; topics shared between projects; merging topics; the topic view on note
pages; reading a single job from the CLI; a card's live status beside a moved job; the date the project text last
changed (the `updated` field also moves with topics and tone, so it would mislead); writing to external documents;
choosing among templates (#154); requiring `--if-revision` when a filled text is replaced (its own issue).

## Order

Step 1, then 2, then 3. Each is its own issue, pull request and release line, and is useful alone. Step 3 comes last
because the starter text and the guide point agents at topics.

## Left to the builder

Module names, the shape of the render result, how the job line is built in the syntax tree, whether decisions are
matched to a project through the index or by reading the journal file, and the exact look within `DESIGN.md`.

Known starting points: `core/render.mjs` and `server/render-pool.mjs` (the outline must come back from the worker, and
`RENDER_POLICY` changes), `src/components/DocToc.astro` (already takes groups), `core/project-docs.mjs`,
`cli/commands/docs.mjs`, `core/entity.mjs` (`validate`), `core/presets.mjs`, `core/card.mjs` (`listCards`),
`core/board-health.mjs`, `core/context-pack.mjs`, `core/journal.mjs` (`projectAt`), `server/cards.mjs`,
`server/projects.mjs`, `agents/skill-template.md`.

## Acceptance

Step 1:

- [ ] A fixture with `[ ]`, `[x]`, `[~]`, `[-]`, a moved job, nested steps, a code block, a quote, a duplicate code, two
      equal headings, a heading without jobs and text between jobs gives the expected topics, anchors and counts, the
      same in the page and in `--outline`.
- [ ] A topic with only closed jobs and a paragraph is reachable and shows the paragraph.
- [ ] Every visible word of the fixture is on the page in All with "Show closed" on.
- [ ] A document below the limits renders exactly as before.
- [ ] `#sec-…`, `#job-…`, Back, reload and a live update keep or open the right topic and job.
- [ ] `--section` returns a section that starts after the first 64 KB.
- [ ] A 200 KB, 600-checkbox fixture renders within the render pool's time limit.

Step 2:

- [ ] Renaming a topic changes one file; cards, counts and a claimed card are unaffected.
- [ ] An unknown topic exits 5 with suggestions; a hand-written list, `topic: Payments` and an unknown value are read as
      described. After a rename, a new topic with the old name is refused.
- [ ] Counts agree between `topic list`, the project page and the filtered board with archived cards, an unknown topic
      and more than 50 done cards.
- [ ] Finishing a card changes the project page's count with no other write.
- [ ] Moving a card between projects, `topic rm` and `undo` behave as described, in the CLI and the web interface.
- [ ] A project without topics looks as it does today.

Step 3:

- [x] A new project from the web and from the CLI has the starter text in the folder's language. A given body, an empty
      body and an update without a body do not get it.
- [x] `context` in a linked repository shows the project section within its limit with 50 long topics, and the session
      hook stays within its own.
- [x] `context --project` lists only that project's decisions, including older ones.
- [x] A fresh agent given only the installed skill and `context` adds a job to the right topic and reads one section of
      a long document. Tried by hand with Claude Code and Codex.

All steps: keyboard and 390 px, English and Turkish, docs in both languages, a `changelog.d/` line, `npm test`.
