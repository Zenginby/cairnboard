# Changelog

## [Unreleased]

## [0.15.0] - 2026-12-31

### Added

- Suggested answers on board cards open the card with an editable reply filled in, ready to send.
- Filter the board to see only the cards that need you, with counts in the toolbar and each column.
- Use `cairn topic` to manage project topics and `--topic` to file and filter cards. The project page and
  `topic list` show counts. Filter the board by topic, edit topics on the project form and choose one on the card form.
- Cards in projects with topics show their topic on every board and in the archives.
- `cairn project doc --outline` lists a document's sections with their open jobs, and `--section` reads one of them.
- Long project documents with task lists open one topic at a time, with open-job counts, a job search and a link for
  each job code.
- New projects start with a summary to fill in, and agents working on a project see its summary, topics and next cards
  in their context.
- A mountain button beside the light and dark button hides everything except the moving background. Esc, a click or
  **Back** brings the page back as it was. To make room for it on a phone held upright, the top bar shows only the mark
  there, without the name.
- On the Pomodoro page, starting the timer leaves only a small timer on the screen. Turn it off with **Show only the
  timer while it runs** in the timer settings.

### Changed

- Board cards separate the work from what needs your attention, show next steps on to-do cards without a request,
  and simplify titles, priority labels and details.
- Move and highlight both parts of a board card together, and announce its full title.
- Home puts requests that need you above the projects. Open a request in place to read its details and choose an answer.
- Home and Projects show the percentage done and a row of stones that fills as cards are finished, with a wave while
  work is in progress. Turn off **Background motion** in Settings to stop the wave.
- The five-week journal calendar shows how much work was recorded each day and links to recorded days.
- See the latest agent jobs and a compact summary of what happened while you were away.
- Cam scene: a richer drawing in both modes, with lit mountains, branched pines, round clouds, reflections in the lake
  and a footpath to the cairn; birds pass by day, and at night a small tent glows beside the cairn. Switching between
  light and dark no longer moves the mountains or the trees.
- Cam scene: the clouds and mist glide in fine steps instead of jumping a pixel a second, the lake ripples, stars come
  and go in their own rhythm, and opening a page no longer sends the clouds back to the start.

### Fixed

- An answer sent from an old page is refused when the card no longer asks anything.
- A card whose column was removed from the settings can be archived, restored and completed like the board shows it.
- `card done` and `card claim` pick a visible column before a hidden one with the same role.
- Project-specific context lists only decisions linked to that project, including older decisions.
- A journal file with an impossible date, such as `2026-02-30`, no longer breaks Home and Projects.
- The agent board marks an ended claim also when the agent's name has a capital letter.
- Ticks in Home's project picker are no longer lost when a card changes before you save them.
- Changing **Background motion** in one tab now reaches the other open tabs.
- On a phone held sideways, the top bar is now one row and the floating buttons are round, so they no longer hide most
  of the page.
- Cam scene: on a phone the picture is drawn smaller, so the mountains, the lake and the cairn are in view instead of a
  small part of it.
- On a phone, a header tab reached with the keyboard is shown whole instead of cut off at the edge.
- `config`, `config get`, `topic list`, `project docs` and `project doc` accept `--preset` like the other read
  commands, so a Turkish wiki that is not set up can be read with them too.
- The agent skill explains card topics, `cairn schema` lists the `sources` field, and the Turkish CLI and wiki docs
  cover questions for the owner, suggested answers and the change log.
- Cam scene: a large or tall window shows more of the place, with new hills, trees, sky and meadow around it, instead of
  the same picture in larger pixels.

## [0.14.0] - 2026-12-28

### Added

- Home has two compact, expandable cards for activity while you were away and cards waiting for your answer.
  Reply from `/waiting` and review answered cards with their questions (#45).
- The bell shows board warnings and offers tips for features you can try. You can dismiss tips or turn them off (#152).
- The card dialog has a Wide view button that widens it for long Markdown and tables, remembered in this
  browser (#157).
- Wiki lint warns about likely passwords and keys in board files without showing the suspected values (#163).
- `cairn setup` previews and sets up a data folder, detected agent skills and the Claude Code session summary
  with one confirmation (#239).
- Codex and Antigravity CLI can now load your board summary at session start. Run `cairn setup` and review
  the new Codex hook with `/hooks`.
- Show a Settings dot and a dismissible card for available updates. Check for updates at startup when the last check
  is at least an hour old or missing.
  Keep the last known version when a check fails and refresh the notice when a check finds a different version.
- Agents can suggest answers with `--choice`. Pick a suggestion or write your own on the waiting page
  or in the card. Check several answers when the agent uses `--multi-choice`, then review and send.
- Answer pending questions directly in the board dialog even without suggested options. The dialog shows
  your saved answer and can open the full card in a new tab.

### Changed

- The journal day groups jobs in contents order and shows when each new job was written (#153).
- Markdown tables keep a readable cell width and scroll sideways instead of squeezing each column to one
  word (#157).
- Home is much shorter: a compact greeting and calendar, five rows per list with a link to the rest, the newest journal
  entries first, and no Pinned box while the open Pinned panel already shows the same notes.
- An opened summary card on Home fills its row, and the pressed heading stays in place.
- Home groups project progress with the title and puts the latest journal entry in a quieter footer.
- On your first visit, expand While away to see the last 24 hours without waiting for a break.

### Fixed

- Commands that belong to you, such as `project rm` and `config set`, now also refuse to run in the shell of
  Antigravity CLI, and `init --detect --yes` no longer lets an agent change saved settings. "Who may do what" in the
  settings docs explains the rule and its limits (#162).
- The board and Home say "1 card" instead of "1 cards" when there is one card, and "1 column" for one column.
- Settings reopened right after closing no longer stays on its loading rows.

## [0.13.0] - 2026-12-24

### Added

- Settings → Updates refreshes all outdated agent skills with one button. Skills you edited, or installed before 0.10.0,
  are listed for one confirmation and backed up first (#245).

### Changed

- In your own terminal, writes no longer need `--actor` or `CAIRN_ACTOR`: the actor defaults to `owner`. Scripts,
  `--json` output and coding agents' shells still have to name one (#215).
- An older Node.js now gets one readable error that says which version is needed and how to install it, and the first
  start tells how to install the skill for your coding agent (#215).
- The npm package is about a fifth smaller: source files that only the build needs are left out (#215).
- Cairnboard runs on Node.js 22.23.4 or newer again, instead of 24.24.0. Node 22 gets security fixes until 2027-04-30;
  the minimum will rise again before then. Older supported versions no longer print Node's SQLite warning (#215).
- The Pomodoro workspace is easier to read (#248). The task list is grouped by column, cards in progress first, five
  at a time; filters and sorting sit behind one Filter button, and active filters show as chips you can remove. Each
  task has one action, Add to today. Today's plan is a short list: press a task to put it on the timer and to open its
  target, order, completion and removal. Sorting starts again in board order.
- The interface uses Atkinson Hyperlegible Next, a font drawn to keep similar letters and digits apart, instead of Inter
  (#250).

### Fixed

- The background picture covers tall windows too, instead of ending in a straight line near the bottom (#246).
- On the Pomodoro page the gear in the header opens the general settings, as on every other page. Timer settings have
  their own button on the timer (#247).
- The floating Pomodoro panel and its button have an opaque background, so the cards behind them no longer show through
  the text (#249).

## [0.12.0] - 2026-12-22

### Added

- The Update button in Settings saves a snapshot of the data folder first and keeps the newest three; if the backup
  fails, nothing is installed (#69).
- After an update, the notification panel and Settings → Updates show what changed in a few lines,
  in English or Turkish (#151).

### Changed

- The agent skill installs from any folder: it names the CLI path once and keeps its command list in a second file,
  `commands.md`, that agents open when needed. Run `cairn post-update` to refresh installed skills (#238).
- `cairn card`, `cairn card --help` and `cairn help card` list the commands of a group. Command help shows its own
  options first, marks required ones and leaves out general options without effect (#238).
- CLI errors name the wrong option, suggest the closest command or option and list valid columns, priorities, statuses
  and research kinds. `--json` errors carry the same text in `error.hint` (#238).
- `card list` reports an unknown `--column`, `--column-role` or `--priority` instead of returning an empty list, and
  `wiki lint --code` and `--evidence` work again (#238).
- Settings has six sections instead of eleven, and older section links still open the right one. A choice saves as soon
  as you pick it, a text or number field shows Save only after you change it, and each board column takes one line. The
  claim lease is now under Agents.

## [0.11.0] - 2026-12-22

### Added

- `cairn backup [--to <folder>] [--keep <n>]` saves a dated, checksummed snapshot of the data folder without the
  search index or temporary files; `cairn backup list` lists snapshots and `cairn restore <snapshot>` restores one
  into a new folder, or over the data folder with `--replace` after confirmation and an automatic snapshot.
  Backup retries concurrent changes. Replace locks out Cairn writers and resets agent read cursors (#77).
- `cairn journal add --key <key>` replaces the items written earlier that day with the same key instead of adding
  them again. An unchanged retry keeps the latest change undoable (#78).
- `cairn journal export --to <folder> [--since <date>]` writes one Markdown file per journal day into a folder outside
  the data folder, one way; it marks and hashes its own files and on the next run rewrites only those still as it
  wrote them. It preserves notes created during export and reads the data folder without writing its index (#78).
- Refresh individual outdated agent skills in Settings → Updates. Edited or unsealed skills require
  confirmation and are backed up before replacement (#229).

### Fixed

- Settings → Updates shows installed agent skill versions and refresh commands on the page and in the dialog.
  Manual update steps appear only for newer releases, respect the install type, and include skill refresh and
  restart (#226).

## [0.10.0] - 2026-12-18

### Added

- The Settings page has a Wiki checks card for the `wiki lint` stale days (`lint.staleDays`) and the severity of each
  write rule (`rules`). `cairn config get|set wiki-stale-days`, `cairn config get wiki-rules` and
  `cairn config set wiki-rule.<rule>` change the same settings, and hand edits to `.cairn/config.json` still work (#41).
- The CLI marks outside text as data for agents in `research show`, `search --json`, `mentions --json`
  and `changes --diff`, including deleted research records. Writing a research body back with both markers
  removes the wrapper at the outer boundaries and restores the original brackets and literal escapes (#46).
- `cairn post-update` refreshes installed agent skills after an update and repoints Claude Code hooks that still match
  the installer defaults. It preserves custom hooks, lists current hooks and skips unreadable skills while continuing
  other updates. Skills now carry a seal in their stamp so hand-edited skills are kept and listed (#69, #80).
- Get a notification when a new Cairnboard version is available. Settings → Updates lets you turn off daily npm
  checks, read release notes and update supported installations with an automatic restart (#69).
- `cairn card check <card> <n> --evidence <url-or-ref>` records a URL, a `[[wiki link]]` with a non-empty target, or a
  card, note, research, journal or project reference after the item's full paragraph, including lazy or tab-indented
  continuation lines. `card check --json` returns each item's evidence. The web card page links full URLs and entity
  references, including journal days, named journal jobs and notes without IDs. A project set to `--evidence required`
  makes `card done` stop on a checked item without evidence (#142).
- `cairn lesson list` shows the journal's discoveries, pitfalls and lessons with their day, section, project,
  resolved note paths per entry, note counts and groups of possible repeats. An entry counts as processed when its
  closing link resolves to a note. `--project`, `--note`, `--unprocessed` and `--since` narrow the list, and entry
  text is marked as data for agents (#144).
- Lessons can live in notes as lines ending with a block id `^d-<id>`; journal entries support them with
  `→ [[note#^d-id]]`, `cairn lesson list` shows each lesson's support, and agents run the new
  `cairn lesson match '<text>'` before recording a lesson. Oversized notes and code blocks are skipped, and escaped
  links do not count as support. A `lessons.mode` setting (`off` by default, `shadow`) logs the lessons `card claim`
  and regular `cairn context` would offer. SessionStart remains read-only. The usage summary follows lesson filters,
  counts distinct later entries by local day, and keeps the lesson list available if the usage log is unreadable (#145).
- Clear read items from the notification panel in your browser (#210).
- Add an opt-in Pomodoro workspace with a winding dial, daily task allocations and queue, filters, break skipping,
  local alerts and confirmed card completion. The compact timer remains the default Pomodoro experience (#209).

### Changed

- Stale skill warnings suggest `cairn post-update` for intact seals and targeted `cairn agent install` otherwise (#80).
- Without `--json`, `cairn home`, `wiki lint`, `wiki check`, `open` and `mentions --link` print a short readable view
  instead of JSON; `--json` output is unchanged (#175).
- Cairnboard now needs Node.js 24.24.0 or newer (was 22.23.4), because Node 22 reaches end of life on 30 April 2027.
  The startup check and `npm run dev:doctor` name the new minimum (#188).

### Fixed

- On Windows, `cairn agent install` writes the CLI path of a clone on a network share (UNC path) with forward slashes,
  so skill commands and Claude Code hooks find it from Git Bash as well as PowerShell. Run
  `cairn agent install --hooks` again to replace hooks written with the old backslash path (#156).
- The `post-merge` hook is executable again, so a merge on `main` warns while a release is pending; a test fails if
  any hook in `security/hooks/` loses its executable bit (#176).

## [0.9.0] - 2026-12-15

### Added

- Notifications (#44): a bell in the top bar lists agent cards waiting for review or finished, and cards tagged
  `failed` or `waiting` on your answer, with a count of the ones this browser has not seen. It follows the live
  update channel; Settings → Appearance → Browser notifications adds a system notification while a tab is open.
  `GET /api/notifications` serves the list.
- Agent board (#43): each card shows its last comment and the time spent on the job (claim to finish, or to now
  while it runs), and finished jobs come first in their column, the last finished on top.

### Changed

- `cairn help` groups its commands (Getting started, Board, Wiki and research, Journal, Agents, Settings and data)
  and lists `start`, `init`, `doctor` and `agent install` first (#103). `cairn help --json` is unchanged.
- Without `--json`, the CLI prints for a person (#99): card, project, note and research lists are a table that
  starts with the id (cards add their column), one item shows its id and metadata on a readable line instead of
  JSON, and `board`, `status` and `init` print short summaries. `--compact` and `--json` are unchanged.
- `cairn card claim --renew`, and claiming a card one already holds, keep the card's `claimed` time instead of
  resetting it, so the time spent covers the whole job.

### Fixed

- Pressing C right after Escape no longer leaves the new-card dialog empty, and Escape while a card is saving no longer
  keeps the dialog from opening again until a reload (#187).
- With six or seven top tabs at 1280px the tabs no longer touch the search field on Linux (#183): those tabs take
  slightly narrower padding.
- Unprocessed discoveries, pitfalls and lessons older than 30 days no longer drop out of `cairn wiki lint` and the
  `cairn context` count (#143): lint groups them into one `unprocessed_lesson` finding, the context pack counts them
  and adds `unprocessed_lessons_older`, and both point to `cairn journal list --unprocessed`.

## [0.8.0] - 2026-12-12

### Added

- Pomodoro timer (#33), off by default: turn it on under the new Settings → Extensions section. It sits above the
  Quick note button, shows the time of day when idle, has adjustable lengths, and can link a card for a short
  comment, play a sound or send a desktop notification when a phase ends.
- Human CLI errors include a `hint:` line for initialization, missing actor (`--actor` or `CAIRN_ACTOR`),
  missing refs (`not_found`), mistyped commands (`did you mean ...?`), and positional titles (`--title`),
  while keeping exit codes and `--json` error envelopes unchanged.
- New cards on the board let you choose End of the column or Top, show a confirmation toast with an Open link,
  and scroll and highlight the added card in its column.
- The New card dialog has a closed "Add details" section for the Now line, details and acceptance items, so a card
  can be written in one go.
- Home and Board guide new users through adding their first project, installing the agent skill and handing off a card.
- `cairn agent install --hooks` adds the Claude Code SessionStart hook alongside the wiki write hook, giving agents
  a read-only board summary of up to 9,000 characters at session start. Select either hook with `--hooks write` or
  `--hooks session`.
- In the New card dialog, Shift+Enter saves the card and keeps the dialog open with the column and project kept, so
  several cards can be added in a row.
- A floating New card button and the `C` shortcut open the New card dialog on every page that has the Quick note
  button, and a project page's Open cards panel has an Add card link that preselects the project; the dialog closes
  with its own Close button only, and an empty title shows a message in the page language instead of the browser's
  bubble.

### Fixed

- `cairn agent install --hooks session` refreshes a session hook installed from an earlier clone path instead of
  reporting it as manual, and `cairn agent --hooks install` works again.
- Adding cards in a row with Shift+Enter keeps text typed while a save is on its way, ignores a held key and an
  IME confirmation, closes "Add details" again and names the right card when the dialog closes.
- The first-steps command keeps its copy feedback through live updates and explains how to copy when access is denied.
- `cairn context` without `--json` folds multiple outdated agent skill warnings into one stderr line listing all
  affected targets and a single `cairn agent install` command.

## [0.7.1] - 2026-12-10

### Changed

- The README's agent section lists the setup for each agent: the Claude Code write hook, `cairn agent print` for a
  project's `AGENTS.md`, the Antigravity CLI target and `CAIRN_ACTOR`.

### Fixed

- Reclaiming a stale lock removes its `.stale-` temporary file once moved, and `cairn doctor` treats any remaining
  `.stale-` file as a harmless leftover instead of failing the `locks` check.
- New cards opened from a project board or a board with a project filter start with that project selected.
- `cairn doctor` without `--json` prints a readable check list instead of raw JSON while keeping exit 5 when a
  check fails.

## [0.7.0] - 2026-12-08

### Added

- `cairn doctor --board` reports card problems and suggests position fixes that preserve the displayed order.
  Fixes target the selected data folder and omit unsafe moves or selectors. `cairn context` counts only warnings
  and honors the project filter.
- The board marks a card whose claim lease ran out with a "Claim ended" chip and the time it ended, using the same
  clock tolerance as the claim check. The card page says anyone can claim it now and offers Release, which clears
  the agent's name.
- Smooth scrolling in the Cam theme on machines without GPU raster (Linux, software compositing): glass boxes draw
  their tint over a pre-blurred copy of the scene (`npm run design:frost`) instead of a live backdrop blur, and look
  the same. The top bar, dialogs and small floating items keep the live blur.
- Pages open quickly and softly: hovering a link prefetches the page (a `Speculation-Rules` header and
  `/speculation-rules.json`, never `/api`, `/auth` or links that download or open elsewhere), and the new page fades in
  over the old one with the app bar held still. Reduced motion turns the fade off.
- The agent archive runs on its own with the saved setting: when the server starts, once an hour while it runs, and
  after `cairn card done`, `card move` or `card update --column` finishes an agents project card. A conflict skips that
  run quietly; `cairn agent archive` stays for manual runs and `--dry-run`.
- `cairn search` also returns matching project documents from configured vaults and clones, after the pages, as
  `doc` items with their project, path and local file; `--type doc` searches only documents. The agent skill
  mentions it.
- `cairn context` has a `stale_cards` section: cards in a doing column whose claim has ended, or that were not updated
  for a number of days, each with the reason. The day count is the `agents.staleAfterDays` setting (default 7, 0 is
  off), set with `cairn config set agents-stale-days` or on the Settings page.
- Settings shows app and skill versions. Settings and `cairn context` give reinstall commands per stale target.

### Changed

- Settings, the page and the window from the top bar, shows one section at a time, with vertical tabs on desktop
  and a section picker on mobile.
- Search matches word prefixes: each query word finds words that start with it (`cairnboar` finds `Cairnboard`),
  in ⌘K, `/search` and `cairn search`, for pages, raw sources (`--type raw`) and project documents, and snippets
  mark those words. A single letter still matches only a whole word. The `related` pages of `cairn ingest` still
  share whole words.
- Server page rendering reads indexed rows much faster: ignore globs are compiled once per pattern, indexed rows no
  longer run full path classification on every query, entity list queries filter by type in SQL, and repeated row reads
  within one page render reuse a request-scoped snapshot.

## [0.6.1] - 2026-12-04

### Added

- `card add` takes `--before` and `--after` to place the new card in its column, as `card move` does.

### Changed

- The agent skill tells agents to add later work to the to-do column in priority order, to add it at the bottom
  and ask when unsure, and not to reorder the user's cards.

- README: an "Updating" section on reinstalling agent skills and checking the setup with `cairn doctor`.

### Fixed

- `card move` with `--after` and `--before` naming cards that are not next to each other no longer gives the card
  the same position as a card between them.

## [0.6.0] - 2026-12-03

### Added

- Project pages become a document site: a document tree on the left built from the project's Obsidian and GitHub
  links, and each linked Markdown file (from a configured vault or local clone) opens at `/projects/<id>/docs/…` with
  an "On this page" contents column, Obsidian callouts and wikilinks, and an "Open in Obsidian" or "Open on GitHub"
  button. Configure the folders with `cairn config set documents.vault.<name>|documents.repo.<owner/repo> <folder>`.
- Agents read the same documents from the CLI: `cairn project docs <project>` lists the tree with each document's
  path and local file, and `cairn project doc <project> <path|link>` returns one document's Markdown, read-only. The
  installed agent skill explains both.
- Search (⌘K and /search) also finds projects and the project documents from configured vaults and clones; a
  document result opens its page in Cairnboard.

## [0.5.0] - 2026-11-29

### Added

- Rename, hide, show, and reorder columns and change the claim lease from Board in Settings.
- Choose the agents project and the featured Home project in Settings (and with
  `cairn config set agents-project|featured-project`).
- Choose Light, Dark, or Follow system for the appearance in Settings; Follow system returns the top-bar toggle to the
  system preference.
- Jump between the cards on the Settings page from a section list: a sticky column on wide screens and a scrolling row
  above the cards on narrow ones.
- Keep the top bar in place while scrolling as floating controls over a transparent bar with a soft top-edge fade.
  Controls use frosted glass when the Cam glass setting is on, opaque pills when off, and a solid bar under reduced
  transparency; the measured height still leaves room for in-page links and side panels.
- `cairn agent archive` moves finished agent cards older than N days to the archive column. The
  `agents-archive-days` setting (`cairn config set agents-archive-days <0-365>`) sets the default; 0 turns it off.
  The Agents card on `/settings` has a field for it.

### Changed

- `release:check` and the Git hooks accept reviewed GitHub noreply commit identities listed in
  `security/identity-allowlist.txt`. `CAIRN_ALLOW_IDENTITIES` now adds to that list and `user.email` instead of
  replacing them. The hooks keep the repository-local address when a worktree or global setting overrides it,
  follow `include` entries in the repository config and ignore an inherited `GIT_CONFIG`.
- CI checks that imports between the core, server, CLI and web layers follow the allowed directions
  (`npm run check:architecture`).
- Developer tests skip disk flushes by default. Durability tests and nightly CI still exercise real flushes.

### Fixed

- Show Acceptance and other task-list checkboxes as aligned, themed boxes without list bullets on the card page and
  in the Board card panel; long items wrap beside the box.
- Validate column names and claim leases on the server, and explain unavailable column actions in Board settings.

## [0.4.1] - 2026-11-26

### Fixed

- `agent install --target antigravity-cli` writes the skill to `~/.gemini/config/skills/`, where the Antigravity CLI
  reads machine-wide skills. A copy under the old `~/.gemini/antigravity-cli/skills/` path can be deleted.
- `agent check` reports an unsafe destination, such as a symlinked `~/.gemini/config`, on that target alone instead
  of failing the whole check.

## [0.4.0] - 2026-11-26

### Added

- Start Cairnboard with `npx cairnboard`, or install it globally for daily use and agent setup.

### Fixed

- Make the packaged web build portable across operating systems and keep build-machine paths out of it.
- Forward directed interrupts to the launched server and use a consistent home for data and server state.
- Stop the launched server when the terminal closes and force it to stop on a second Ctrl-C.
- Update Astro to 7.4.13 and the Node adapter to 11.1.14 to address the image endpoint path traversal advisory.
- Security scan: Dependabot's sign-off address and GitHub compare links in commit messages are no longer reported.
- Push hook: a branch update that merges history the remote already has, or a remote that advertises pull request
  refs we never fetched, no longer re-scans published commits. Exclusions come from the push destination and are
  used for an update only when it shows the reported tip; grafts and shallow history make the hook refuse.

## [0.3.0] - 2026-11-16

- Cam scene: more detail (pines, a larger cairn, rocks, a lake with the sun or moon reflected) and slow background
  motion: clouds and mist drift, stars and lake glints take turns. Settings > Appearance gains "Background motion"
  (follow system, on, off), kept per browser; it stands still with reduced motion.
- Board: with the pinned rail open, the board stays centred on the screen while it fits, instead of on the space
  left of the rail.
- Release process: `docs/releasing.md` checklist and `npm run release:verify` version consistency check.
- Fix pinned-note excerpt stalls on `[` runs, `N` opening a duplicate form on `/notes/new`, `$&` in `{title}`
  replacements, and overlapping live-update pauses across the board and pinned rail.
- Notes: edit a note from its page (`/notes/<ref>/edit`, `POST /notes/<ref>`), script-free, with stale-revision and
  write-rule refusals returning the form with the text kept.
- Notes: a note link opens the note in a dialog (pin, edit, delete, open page); delete moves the note to the data
  folder's trash (`POST /notes/<ref>/delete`, with a confirm step). The notes page gains a title search, side-by-side
  topic columns and pin/delete buttons on each row.
- Quick note: the dialog closes after a save and a short toast links to the new note; the title field is a rounded
  field; an "Add link" picker writes `[[name|title]]` links, and the note page explains its "Linked from" list.
- Pinned rail: each note shows when it was added.
- Note dialog: pin, edit, delete, open page and close are icons at the top right; the note page no longer lists
  "Linked from" for now, the "Add link" picker is gone and the note field is labelled as plain text. On the notes
  page the row buttons sit where the chevron is, on slightly taller rows.
- Notes keep each typed line on its own line when read; a blank line still starts a new paragraph.
- Note dialog: only Close sits in the header; pin and larger, labelled Edit (blue) and Delete (red) buttons sit
  right under it, and "Open page" is gone. A note's "Updated" date moves to the bottom right. Deleting asks in a
  themed dialog in the middle of the screen instead of the browser's box.

## [0.2.0] - 2026-11-15

- Notes list page at `/notes`: pinned notes first, one section per topic (the folder under the notes root), project
  filter chips; the top bar gains a Notes entry.
- Quick notes: `POST /notes`, `/notes/new` and a global `N` shortcut dialog let the owner save a note from any page.
- Floating quick-note button, quick-note pin option, note-page `Pin` / `Unpin` action (`POST /notes/<ref>/pin`), and a
  wide-screen pinned-notes rail (`pinnedNotes`) across shell pages with row unpin + Undo and live updates.
- Settings: a Language card on `/settings` and `cairn config get|set language tr|en` change the data folder's
  language (owner-only, logged as `config.language`). A web save switches the running server at once, without a
  restart; `cairn config --json` includes `language`.
- The interface now falls back to English instead of Turkish when no language is set.
- The 404 and 500 pages are rendered per request instead of at build time, so they follow the interface language.

## [0.1.0] - 2026-11-15

First public release.

- The web interface follows the data folder's language (English or Turkish) instead of always Turkish.
- README: shorter English README with screenshots, a Turkish README.tr.md, and the full reference moved to `docs/`
  (`docs/tr/` in Turkish). `npm run screenshots` regenerates the images from fictional data.
- Owner board: drag cards between columns or reorder them; Alt + arrow keys offer the same moves.
- Board: a search box (focus it with `/`) matches card titles, status lines and project names; the project pills
  become one project choice, priority pills show their counts, and a clear button resets every filter.
- Board cards end with one row: project, priority and how long ago the card changed (full date on hover). A dot in
  each column heading and beside that time shows the column's role: amber for to do, blue for doing, green for done.
- Board cards and "Add card" open in a dialog instead of a new page; the edit form now has the Now, Next and Needs
  lines (they were missing, so the form looked empty) above the Markdown details. The card page keeps a compact
  move select as the keyboard and no-script path. The archive pill lifts with its card.
- Card dialog: a card opens readable, Edit switches to the form and Save returns to it; Go to project sits beside
  Close. Long Now/Next/Needs lines wrap. Form fields follow the theme. The project cover keeps its two buttons
  together at the end.
- Faster pages: the search index ran SQLite `quick_check` on every open (about 0.2 s on a few MB, several times per
  request); it now runs once per index file per process, and `cairn doctor` still checks on demand.
- Board archive: done cards carry an Archive button that moves them to the configured hidden done column, the
  toolbar links to `/board?archive` with its count, and archived cards there have a Restore button back to Done.
  The board search also matches card tags. With one column per role the board drops the "every column" link.
- Board shows one lane per column role by default, always in the order to do, doing, done, and lanes stop widening
  on large screens; a card in a merged lane carries its column as a chip and new cards go to the lane's first
  column. A toolbar link switches to every column, remembered in a cookie. Data and the agent board are unchanged.
- Optional Tools screen: reads per-machine snapshots from `.cairn/tools/` (written by a scanner outside Cairnboard),
  with kind, no-description and unused filters; the tab appears only when a snapshot exists.
- Fix research filters never hiding rows: the app had no `.hidden` rule.
- Cam is the default theme: frosted glass boxes over a dithered pixel horizon, with an opaque fallback when backdrop
  blur is missing or the reader asks for reduced transparency or more contrast. Every theme gains `glass-*` tokens;
  a test composites glass text pairs over every scene color, since the design.md lint reads alpha as opaque.
- Settings: a per-browser glass choice (follow system, on, off) for the Cam theme.
- Home boxes widen into the holes the six-column grid would leave, whichever boxes render.
- On phones each Board filter group is one row that scrolls sideways instead of wrapping into many rows.

- Open Settings in a centred dialog with a solid gear icon, feature switches and a shared no-script page.

- Fix the theme reveal circle finishing in under a millisecond in built pages (the minified duration token was
  read as milliseconds); project boxes lift on hover.
- Project cover and card page show a card's Next and Needs lines beside Now; the card page lists all three
  under the heading.
- Agent board: an optional `agents.project` setting moves that project's cards from the main board and Home to
  `/agents`; Home counts them per column. Columns may carry `hidden: true` (an archive) and are then left off both
  boards, with an Archive view on `/agents`. The CLI and the read API are unchanged.
- Settings and the agent board open from round icon buttons beside search; Settings is no longer a tab.
- Edit and move cards, tick acceptance items and add comments from the web card page.
- Add cards from the web board with validated fields and a session-bound, form-specific CSRF token.
- Move the shared checks of web writes (rate, content type, body size, CSRF, repeated fields) into one route table
  (`server/writes.mjs`); CSRF tokens are bound to a form name. Settings behave as before.
- Search: ⌘K dialog on every page and a /search page (cards and notes).
- Fix the edit hook reading a different file for a POSIX name that contains a backslash; such files are allowed
  unchecked with a warning.
- Add optional `features` settings (`changeTrail`, `changeContent`, `liveUpdates`, `mentions`) with single-entry
  reconcile gaps (`external.gap`), revision-only diff mode (`content_not_kept`), manual drift events
  (`config.external`), `clearShadow` (`shadow.clear`) and `feature_disabled` gates.
- Add `cairn config` (`get`, interactive owner-only `set` and `clear-shadow`), report disabled `mentions` in `help`
  and omit it from installed agent skills via template markers.
- Add the web `/settings` page and the first POST write path (`/settings/feature`, `/settings/clear-shadow`) with
  `Origin`, `Sec-Fetch-Site`, session-bound CSRF, body-size and rate checks; disable `/api/events` and the live
  script when `liveUpdates` is off.
- Report disabled agent-facing features in session `context`, forbid `.cairn/config.json` edits in the agent skill
  and document settings in English and Turkish.
- Fix change-trail review findings: track rebuilt undo revisions, run orphan pruning on full scans only, match
  filesystem case sensitivity with O(1) shadow lookups and size/mtime stamps, scope 8.3 short-name checks to
  Windows, validate event revisions, record file/folder swaps, block post-preflight `board.md` export overwrites and
  report disk failures as `reconcile_failed`.

- Record external Markdown edits with prior content, five-second watcher coalescing and one reconcile before CLI writes.
- Add `changes` with bounded line diffs, owner changes in session context, actor cursors and revision-conflict
  attribution.
- Git-ignore private shadow copies and agent cursors, preserving user ignore rules when upgrading existing data folders.
- Add `init --detect` with bounded read-only vault scanning, explained schema previews and confirmed config writes.
- Home shows a panel only when it has data; a folder with no content keeps the getting-started guidance.
- Fix the login launcher redirect so browsers reach the signed-in home page.
- Add `cairn help` and resolve `--project` by title or alias, including Turkish case folding.
- Treat Markdown in every eligible folder as notes and expose path-derived `n-<hash>` keys for notes without IDs.
- Normalize valid note IDs for lookup; notes with external IDs use note keys and keep their frontmatter.
- Keep note keys stable across updates; never overwrite an existing ID on other entity types.
- Reuse a healthy server watcher's successful index refresh across requests, checking cache generations and
  falling back to request scans when watching fails. Share ignored directories between the watcher and index.

- Add shared home/board CLI views, a cookie-protected GET read API and sanitized Markdown rendering. Markdown
  renders in a worker thread with a 5 s limit per page (`render_timeout`), so a slow page never stalls the server.
- Serve `/_astro/` without a cookie only when the raw path matches the parsed one; missing assets never reach pages.
- Add the local-only web server skeleton, CSP-safe Astro pages, startup state and `cairn open`.
- Require a sign-in cookie for every page: one-time 60 s login link from `npm start` / `cairn open`, HttpOnly
  SameSite=Strict cookie, key in the user state folder.
- Serve only a private site name (`<label>.cairnboard.localhost`, label derived from the key) on both loopbacks;
  every other Host gets 421 without a redirect. Login tokens never appear on a command line or in warnings.
- Skip ports whose IPv6 loopback is taken, so `localhost:<port>` cannot reach another app.

- Reject text mutations of invalid UTF-8 files without changing their bytes; preserve byte mutations.
- Skip and report unreadable pages and raw sources on indexed and fallback reads.
- Add mutually exclusive `--pin` / `--unpin` note options and expose research validity and
  replacement fields (`--valid-from`, `--valid-until`, `--superseded-by`) in the CLI and schema.
- Cache wiki summaries while indexing; rebuild older index schemas and avoid warm listing body reads.

- Fix review findings: wiki classification, text matching, bounded reads, indexing, mentions and repeatable source/code options.
- Add `mentions`: pages that name a note without linking to it (Turkish folding, word boundaries,
  code and existing links skipped), and `--link path:line` to convert one mention with confirmation and undo.
  The skill lists mentions after saving a note. 5,000 pages: ~30 ms of its own on top of the shared index freshness check.
- Reject generated skills larger than 24 KB before installation, including long or Unicode clone paths.
  Document and exercise marking summarized sources as processed so completed work leaves pending counts.
- Add wiki indexing, lint, draft checks, session context, source ingestion and raw-source search,
  with evidence, code drift and validity checks and transient reads of existing Turkish wikis.
- Add the optional Claude Code Write/Edit hook with settings previews, backups and fail-open handling.
  Honor explicit data/preset options and preserve separate backups for installs in the same second.
- Extend agent skills and the AGENTS.md fragment with the wiki workflow; document it in English and
  Turkish. Run every fenced skill example with fixtures and dry-run, preserve sources and enforce 24 KB.
- Repository skeleton and leak gate.
- Build the packaged CLI before tests on Linux, macOS and Windows; nightly runs use
  200 stress rounds and report CLI benchmark results without failing the job.
- Add bilingual CLI setup, agent workflow, confirmation and safety documentation.
- Add `npm run bench:cli`: 1,000 generated cards, 20 runs per command, one list warm-up,
  with process startup included. macOS, Node 24: median list 225.31 ms, claim 451.58 ms.
  Both exceed the respective < 150 ms and < 200 ms targets; reported as warnings only.
