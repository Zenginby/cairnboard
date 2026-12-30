# Settings

[← README](../README.md)

Owners can toggle five optional features from `/settings` in the web interface or with `cairn config`. All five
default to on when omitted from `.cairn/config.json`:

- **Change trail (`change-trail` / `changeTrail`)**: records external Markdown edits (who, when, which file). Turning
  it off stops reconciliation; turning it back on rebases `.cairn/shadow` and records one `external.gap` event instead
  of synthetic file changes. Own writes and `undo` history are unaffected.
- **What changed (`change-content` / `changeContent`)**: keeps prior content copies in `.cairn/shadow` so
  `changes --diff` can show diffs. Turning it off keeps revisions only (`content_not_kept`). Inactive while
  `change-trail` is off.
- **Live updates (`live-updates` / `liveUpdates`)**: reloads open web pages via `/api/events` when files change. When
  off, `/api/events` returns 404 and pages reload manually; the server watcher still refreshes the index and change
  trail.
- **Unlinked mentions (`mentions`)**: finds and links unlinked note mentions. When off, `mentions` fails with
  `feature_disabled`, `help` labels it `(disabled)` and `agent install` omits it from the agent skill. Previous links
  stay intact.
- **Check for updates (`update-check` / `updateCheck`)** checks npm for a new Cairnboard version. Turn it off
  under Updates or run `cairn config set update-check off` before starting the server to prevent requests.

`/settings` has six sections: General (appearance, language and the Home project), Board, Agents, Wiki, Features (with
the extensions and the change trail store) and Updates. Choose one from the vertical tabs or from **Settings section**
on a small screen. Links such as `/settings#settings-board` open that section; a link to a row, such as
`/settings#settings-language`, opens the section that holds it.

A switch or a choice saves at once. A text or number field shows its Save button once you change it, and so does a
choice made with the arrow keys or while another field has an unsaved edit. Saving opens the relevant section with its
confirmation. Without JavaScript, the server-rendered sections stay stacked with links to each, and every form keeps
its Save button. The Settings dialog in the top bar shows the same sections and tabs; picking a tab there keeps the
current page address.

## Updates

Updates shows the running Cairnboard version and marks each installed agent skill as current or outdated in both
the Settings page and dialog. Choose **Refresh** for an outdated skill to update just that target without
restarting Cairnboard. An intact seal allows a one-click refresh. If you edited the file or it has no seal,
confirm the replacement to keep a copy beside it, `SKILL.md.bak-<timestamp>` or `commands.md.bak-<timestamp>`, before
installing the new skill.
With two or more outdated skills, **Refresh all skills** does the same for all of them: intact skills are refreshed at
once, and the edited ones are listed for one confirmation. If one fails, the others are still refreshed.
If the file changed while Settings was open, reload Settings and review it again.

From the terminal, use `cairn post-update` for intact skills or `cairn agent install --target <target>` to
review changes to one skill.

When update checks are on, the server checks `https://registry.npmjs.org/cairnboard/latest` in the background at
startup if it has no saved check or the last one is at least an hour old. During use, the daily check still runs
when the cached check is a day old.
It sends no board data or cookies. A failed check records the error in the local state folder and keeps the last
known version. The update and restart button requires a successful check.
**Check now** forces a fresh check. Open the release notes to review changes before installing.

A new version puts a dot on the Settings button and shows a card in the lower left. The button and the card's
**Update** link open **Settings → Updates**, where you can install the update. Dismiss the card to hide that version
in this browser. The dot stays until there is no available update.

**What's new** below the running version shows its changes when release notes are available. If you skipped
versions, it also shows the notes for those releases. Each version links to its full release notes.
These notes are available even when **Check for updates** is off.

With `cairn start`, a newer version offers an update and restart for a global npm install or a clean checkout
on `main`. The button first saves a snapshot of the active data folder in `.cairn/backup` with the suffix
`-before-update` and keeps the newest three automatic snapshots for that folder. If the backup fails, the server
keeps running and Settings shows the reason and the manual commands. The running version takes the snapshot, so
the first automatic backup happens on the update after you install a version with this feature. After installing
that version, stop `cairn start` once and run it again; until then Settings cannot name the snapshot, but
`cairn backup list` does. Files a snapshot leaves out, such as symbolic links, are named in the terminal.
After the restart, Settings shows the result and the snapshot name once. Pass that name to `cairn restore` to
restore a copy. Run `cairn open` if the browser needs to sign in again.

When a newer version is available and you update a global npm install or a linked checkout manually,
stop the server, run the listed install commands and `cairn post-update`, then start the server again with
`cairn start`. If Cairnboard cannot identify the installation, update it with the tool you used to install it,
then run `cairn post-update`. With npx, start again to use the latest version.

## Extensions

Extensions are off by default. The **Pomodoro timer** switch in Settings stores `extensions.pomodoro` in the data
folder's `.cairn/config.json`. Switch changes log `config.change` with `extensions` in `fields`. Hand edits log
`config.external` through the same settings audit.

## Language

`language` (`en` or `tr`) is the interface language of the data folder; the interface falls back to English. It is
not interface-only: journal section labels, the Turkish writing rules and the wiki sort order follow it. Board column
names are your data and are never translated.

- **Web**: choose English or Türkçe under General on `/settings`. The running server switches in the same
  process, so the next page (the error pages included) is already in the new language; no restart.
- **CLI**: `config get language` prints the code and `config set language tr|en` changes it, under the same
  owner-only rule as the features (type `language` to confirm). `config --json` includes `language`.
- After a CLI change or a hand edit, the running interface keeps its previous language until you restart the server
  or press the Save button that appears beside the language on `/settings`.

## Board

In Board on `/settings`, save a column name, hide or show a column, or move it one place up or down. Each action
saves separately. Names must be non-empty and at most 40 characters. Names must be distinct even if they differ
only in case or in the Turkish dotted and dotless i. Each role's first column must stay visible. Column keys and
roles stay the same.

Hidden columns and their cards appear in the archive. Showing the last hidden column removes the archive from the
board. Column order decides the destinations for new, claimed, finished, and restored cards. Lanes keep their role
order, and changing the order leaves existing cards in their columns.

The claim lease is under Agents on `/settings`. Set it to a whole number from 5 to 1440 minutes. The new value applies
to future claims and renewals. If settings changed elsewhere while the page was open, reopen Settings and repeat the
action on the latest values.

The same settings are available from the terminal:

- `cairn config get columns` lists the keys, names, roles, and hidden status in order.
- `cairn config set column.<key>.label "New name"` renames one column.
- `cairn config set column.<key>.hidden on|off` hides or shows one column.
- `cairn config set columns-order <key1>,<key2>,...` sets the order. Include every column key exactly once.
- `cairn config get lease-minutes` reads the lease, and `cairn config set lease-minutes <minutes>` changes it.

## Agents project

`agents.project` names the project whose cards and notes belong to coding agents. Choosing one moves its cards and
notes off your own boards onto the Agents board; choosing none shows setup steps there instead. Neither choice changes
any card file.

- **Web**: pick a project, or "No project chosen", under Agents on `/settings`. A stored id that no
  longer matches a project is shown as a selected "no longer exists" option until you pick another or clear it.
- **CLI**: `cairn config get agents-project` prints the id or `none`; `cairn config set agents-project <id>|none`
  changes it. The id must be an existing project's exact id; titles and aliases are not accepted.

Finished agent cards can be moved to the archive automatically after a number of days:

- `agents.archiveAfterDays` is a whole number from 0 to 365; 0 (or no value) turns it off. Set it with
  `cairn config set agents-archive-days <days>` and read it with `cairn config get agents-archive-days`.
  It can also be set under Agents on `/settings`.
- `cairn agent archive` moves done cards of the agents project that were last updated more than that many days ago
  into the archive (hidden) column. `--days <n>` overrides the setting for one run, `--dry-run` lists the cards
  without moving them and `--json` prints the result as data. A card that changed after the list was made stops the
  run; cards already moved stay moved.
- The same archive also runs on its own with the saved setting: when the server starts, then once an hour while it
  runs (as actor `system:archive`), and after `cairn card done`, `cairn card move` or `cairn card update --column`
  puts an agents project card in a done column. Any problem, such as a concurrent write or a missing archive column or
  agents project, ends that run quietly and the next run tries again; the command that triggered it never fails
  because of it. The server logs only unexpected errors.

Cards that stall in a doing column are listed in the `stale_cards` section of `cairn context`:

- `agents.staleAfterDays` is a whole number from 0 to 365; with no value it is 7, and 0 turns the section off. Set it
  with `cairn config set agents-stale-days <days>` (7 removes the stored value), read it with
  `cairn config get agents-stale-days`, or change it under Agents on `/settings`.

## Lessons

`lessons.mode` is `off` (the default, not stored) or `shadow`. In shadow mode `card claim` and `cairn context` log
the lessons from notes they would offer an agent to `.cairn/lessons/usage.jsonl` and change nothing in their output;
`lesson list` reports what was chosen and whether it was written again later. See [the CLI](cli.md).

- **CLI**: `cairn config get lessons-mode` prints the mode; `cairn config set lessons-mode off|shadow` changes it,
  under the same owner-only rule as the features. There is no web control yet.

## Home project

`home.featuredProject` is the project shown first on Home, in a box the same width as the others.
With "Automatic" (no value) Home features the active project with the most open cards.
The agents project cannot be featured.

- **Web**: pick a project, or "Automatic", for Home project under General on `/settings`. Which projects Home lists at
  all is chosen on Home itself.
- **CLI**: `cairn config get featured-project` prints the id or `none`; `cairn config set featured-project <id>|none`
  changes it, with the same exact-id rule.

## Wiki checks

The Wiki section holds the wiki settings that `wiki lint` and `wiki check` read from `.cairn/config.json`:

- `lint.staleDays` is the age, in days, of a page's `updated` date after which `wiki lint` reports it as `stale`. It
  is a whole number from 0 to 3650; with no value it is 180, and 0 turns the report off. Saving 180 removes the stored
  value. Other `lint` keys are kept.
- `rules` holds the severity of each write rule that `wiki check` and agent writes apply: `required`, `sources`,
  `links` and `filename`. Pick `error` (the write is refused), `warn`, `off`, or Default to remove the stored value.
  Required fields, sources and links warn by default. `filename` is off by default; with the `tr-wiki` schema its
  default is `info`, which `wiki check` treats as off and `cairn config get wiki-rules` prints as `info`.
- `lint.secret_text` controls likely credential warnings. It defaults to `warn`. Change it under Wiki on
  `/settings` or in `.cairn/config.json`. See [Secret text](wiki.md#secret-text).
- **Web**: change the stale days or a rule's severity under Wiki on `/settings`. Each save checks the
  config revision, so a change made elsewhere first is refused with a conflict instead of being overwritten.
- **CLI**: `cairn config get wiki-stale-days` prints the days and `cairn config set wiki-stale-days <days>` changes
  them. `cairn config get wiki-rules` lists each rule with its severity, marked `default` when nothing is stored.
  `cairn config set wiki-rule.<rule> error|warn|off|default` changes one rule.

Editing `.cairn/config.json` by hand still works; the page and the CLI show what the file holds. A hand-written
`lint.staleDays` above 3650 is still read, but the page and the CLI only save values up to 3650.

## Document sources

`.cairn/config.json` may hold `documents.vaults` (Obsidian vault name to local folder) and `documents.repos`
(`owner/repo` to the folder of a local clone), for example vault `"Atlas"` mapped to `"../atlas"` and repository
`"acme-labs/orbit"` mapped to `"../orbit"`. A relative folder is resolved against the data folder, so a data folder
synced between machines can use the same sibling paths on each. Up to 50 sources are allowed in total.

The web interface reads Markdown files from these folders read-only and never writes to them; see
[Web interface](web-interface.md) for how configured sources appear on project pages.

- `cairn config get documents` prints one `kind<TAB>name<TAB>folder` line per source (vaults first, then repositories),
  or `none` when no sources are configured. Pass `--json` for structured output (`cairn config --json` also includes
  `documents`).
- `cairn config set documents.vault.<name> <folder>|none` sets or removes a vault folder (for example,
  `cairn config set documents.vault.Atlas ../atlas` or `none` to remove it).
- `cairn config set documents.repo.<owner/repo> <folder>|none` sets or removes a local repository clone (for example,
  `cairn config set documents.repo.acme-labs/orbit ../orbit` or `none` to remove it).
- Both `config set` commands require the owner's interactive terminal and typed confirmation of the setting name, like
  the other `config set` commands, and support `--dry-run`.

## Appearance

The first rows of General are per-browser choices that are never sent to the server: Mode (Follow system, Light or
Dark), Glass effect, Background motion and Browser notifications (see [Notifications](web-interface.md); turning them
on asks the browser for permission, and a refusal leaves them off with a note). Mode and the light/dark button in the
top bar stay in step; choosing "Follow system" makes the page follow the operating system's light or dark preference
again. **Show tips** is on by default. Turn it off to hide tips in the bell panel in this browser. The rows need
JavaScript and stay hidden without it.

## Commands

Inspect settings from any terminal, or change them and clear stored shadow content copies (leaving trail revisions
intact) from your own interactive terminal or `/settings`:

```sh
node dist/cairn.mjs config --data "./cairn-data" --json
node dist/cairn.mjs config get change-trail --data "./cairn-data"
node dist/cairn.mjs config set change-content off --data "./cairn-data"
node dist/cairn.mjs config get language --data "./cairn-data"
node dist/cairn.mjs config set language tr --data "./cairn-data"
node dist/cairn.mjs config clear-shadow --data "./cairn-data"
```

Writes with `config set` and `config clear-shadow` require the owner's interactive terminal and a typed confirmation.
Non-TTY streams or known coding-agent shells fail with `owner_only`. Type the setting name (for example,
`language` or `lease-minutes`) for `config set` and `clear` for `config clear-shadow`. `--actor` defaults to
`owner` (`cli:owner`). `cairn context` lists disabled agent-facing features in a `settings` section.

## Who may do what

Some actions belong to you alone: changing settings, removing a project, taking over another actor's live claim
(`--steal`), linking a repository, installing skills and hooks, and restoring a backup over existing data.

- They run in the web interface, where you are signed in, or in your own terminal after you type a confirmation.
  Commands meant for agents never perform them.
- In the shells of Claude Code, Codex, Gemini CLI, Cursor and Antigravity CLI they refuse to run at all.
- An agent may set up a folder that has no settings yet (`init --detect --yes`), but not change saved settings that way.
- The actor name (`--actor`, `CAIRN_ACTOR`) is whatever the caller writes. The change trail records it, and card claims
  and `undo` compare it so that people and agents do not undo each other's work by accident. It is not proof of who is
  writing: an agent that writes `--actor owner` can release a card you claimed or undo your last command. Give each
  agent its own name.

This protects against mistakes, not against a program that sets out to get around it. An agent runs under your user
account: it could drive its own terminal, clear those variables, or edit `.cairn/config.json` and the Markdown files
directly. `cairn changes` lists the recorded changes, edits made outside Cairnboard included. If you do not trust an
agent, do not let it run commands on your machine.

## Settings events

- Changes to language, Board, agents project, featured Home project, archive days, stalled days and wiki checks from the
  web or CLI, changes to document sources from the CLI, and changes to Home project visibility from the web, log
  `config.change`. Its `fields` array contains only the changed field names. Feature toggles also log `config.change`,
  using `feature`, `before`, and `after`. The former `config.language` and `config.home` event names are retired.
- Detected hand edits to `features`, `language`, `home.hiddenProjects`, `home.featuredProject`, `agents.project`,
  `agents.archiveAfterDays`, `agents.staleAfterDays`, `lint.staleDays`, `rules`, `documents`, `leaseMinutes`,
  `lessons.mode`, and column names, visibility, or order log `config.external` with actor `owner:external`. Feature
  changes use `changed` and `after`, while other tracked settings use `fields`. The column field names are
  `columns.label`, `columns.hidden`, and
  `columns.order`. Adding or removing a column by hand affects the recorded column order. If the revision changed and
  the previous field digests are unavailable, `unknown: true` marks the listed fields as possibly changed.
- Clearing the shadow store logs `shadow.clear`.

## Pomodoro workspace

The **Pomodoro workspace** switch under **Features** enables `/pomodoro` and stores
`extensions.focusWorkspace`. It is off by default. While enabled it replaces the compact floating timer with a
navigation tab and a full workspace; the existing Pomodoro extension preference is kept.
Starting a workspace focus stops a running compact timer, including in other open tabs. Turning the workspace off
cancels its timer and restores the compact timer when that extension is enabled.

See [Pomodoro workspace](pomodoro-workspace.md) for daily plans, task targets, alerts and privacy.
