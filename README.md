<img src="docs/images/logo.png" alt="Cairnboard logo: a pixel-art stack of stones" width="96">

# Cairnboard

**A local project board, wiki and journal that your coding agents can use too.**

[Quick start](#quick-start) · [Compare](#compared-with-similar-tools) ·
[Documentation](#documentation) · [Türkçe](README.tr.md)

[![CI](https://github.com/Zenginby/cairnboard/actions/workflows/ci.yml/badge.svg)](https://github.com/Zenginby/cairnboard/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node.js ≥ 22.23.4](https://img.shields.io/badge/node-%E2%89%A5%2022.23.4-green.svg)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/board-dark.png">
  <img src="docs/images/board-light.png"
    alt="The Cairnboard board: Backlog, Doing and Done columns with cards from two projects">
</picture>

Cairnboard is for developers who work with coding agents (Claude Code, Codex, Gemini CLI, Cursor). It keeps many
projects in one folder of plain Markdown files that you can also open in Obsidian, and gives your agent a
command-line tool so it can pick up a card, report progress and log what it did. Your agent runs in its own terminal
and uses the board as shared state.

**Status:** early (0.13.0), under active development. The board, wiki, journal, web interface and CLI work; file formats
may still change. The interface speaks the data folder's language, English or Turkish
(`init --language en|tr`).

## Why Cairnboard

Cairnboard is the shared state and memory for you and your agents: what is planned, who is on it, what was decided and
why. It does not launch agents today.

- **One place for many projects.** One board, wiki and journal for all your repositories, and a separate agent board.
- **Memory that lasts.** A wiki for each project, notes, saved sources, decisions and lessons. `cairn context` gives an
  agent the current picture at the start of a session.
- **Safe to share.** An agent claims a card for a limited time, and a write that names the revision it read is refused
  if the card has changed since, so agents and you do not overwrite each other. Output is a versioned `--json`
  envelope with stable exit codes.
- **Plain files.** Cards, notes and journal days are Markdown with frontmatter. Read them in any editor or Obsidian,
  back them up with Git or `cairn backup` ([CLI](docs/cli.md#backup-and-restore)).
- **Local only.** The server listens on loopback and every page needs a sign-in cookie; your data stays on your machine
  ([security model](#security-model)).

### Compared with similar tools

From each project's own documentation, December 2026. Please open an issue if a row is out of date.

| | Where data lives | How agents connect | Interface | Scope |
| --- | --- | --- | --- | --- |
| **Cairnboard** | One folder of Markdown files for all projects | CLI with `--json`, taught by a skill | Web, CLI | Board, wiki and journal across projects |
| [Backlog.md](https://github.com/MrLesk/Backlog.md) | [Markdown in the repository](https://github.com/MrLesk/Backlog.md#2-initialize), or a folder without Git | [CLI with `--json`](https://github.com/MrLesk/Backlog.md#cli--json) | [Web, terminal, CLI](https://github.com/MrLesk/Backlog.md#one-project-three-ways-to-work) | Tasks, docs and decisions of a repository or a [multi-repo workspace](https://github.com/MrLesk/Backlog.md#multi-repo-workspaces) |
| [Beads](https://github.com/gastownhall/beads) | [Dolt database in `.beads/`](https://github.com/gastownhall/beads/blob/main/docs/architecture/dolt.md) | CLI with JSON, or an [MCP server](https://github.com/gastownhall/beads/blob/main/docs/integrations/mcp-server.md) | CLI; [community UIs](https://github.com/gastownhall/beads/blob/main/docs/community-tools.md) | Dependency graph of issues, with [claims and leases](https://github.com/gastownhall/beads/blob/main/docs/multi-agent/coordination.md) and project memories |
| [Vibe Kanban](https://github.com/BloopAI/vibe-kanban) | [Local app data](https://www.vibekanban.com/docs/troubleshooting); issues on a [server you host](https://www.vibekanban.com/docs/self-hosting/overview) | Starts the agents itself; also an [MCP server](https://www.vibekanban.com/docs/integrations/vibe-kanban-mcp-server) | Web | Runs agents in workspaces and reviews their diffs. The company closed; the project is [community maintained](https://www.vibekanban.com/blog/shutdown) |
| [Task Master](https://github.com/eyaltoledano/claude-task-master) | [`tasks.json`](https://github.com/eyaltoledano/claude-task-master/blob/main/docs/task-structure.md) in the project | [MCP server or CLI](https://github.com/eyaltoledano/claude-task-master#quick-start) | CLI, [VS Code extension](https://github.com/eyaltoledano/claude-task-master/blob/main/apps/extension/README.md) | Turns a requirements document into tasks; its [`loop` command](https://github.com/eyaltoledano/claude-task-master/blob/main/apps/docs/capabilities/loop.mdx) runs Claude Code |

Another tool may suit you better: Backlog.md if tasks should live and merge with the code, Beads if agents work through
a large dependency graph, Vibe Kanban if you want one app to run agents and review their changes, Task Master if you
start from a requirements document.

### Why there is no MCP server

Cairnboard has no MCP server for now. That is a decision, not a missing piece:

- **The agents it is made for have a shell.** Claude Code, Codex, Gemini CLI and Cursor can run `cairn` directly, so a
  server would offer the same actions a second time.
- **One contract for every client.** Agents, scripts and you use the same commands, the same versioned `--json`
  envelope and the same revision check on writes.
- **Easy to follow.** Each step is a command you can read in the agent's terminal and run again yourself.

An MCP server would help apps that cannot run commands, such as a chat app. If you need that, please
[open an issue](https://github.com/Zenginby/cairnboard/issues) and say which app and what it should read.

## How it works

<img src="docs/images/demo.gif"
  alt="Demo: you ask your agent for a project and then for a feature; it opens both, claims the card, checks its
  criteria as it works, finishes it and logs the work in the journal, while the pages below update live">

```mermaid
flowchart LR
    you["You<br/>web interface"]
    data[("Markdown folder<br/>cards · notes · journal")]
    agent["Your agent, in its terminal<br/><code>cairn card claim · done</code><br/><code>cairn journal add</code>"]
    you -->|plans| data
    data -.->|live| you
    agent -->|works| data
```

## Quick start

Requires Node.js ≥ 22.23.4.

To try Cairnboard, run `npx cairnboard`. For daily use, run these commands in your terminal.

```sh
npm i -g cairnboard
cairn setup
cairnboard
```

`cairn setup` previews the changes and asks for confirmation once. The default data folder is `~/Cairn`.
`cairnboard` starts the local server and opens your browser with a one-time sign-in link.

Use `cairn open` to reopen a running instance. To choose a data folder, run `cairn start --data <path>`.
Already have an Obsidian vault? Preview how its folders would map with
`cairn init --detect "./vault" --dry-run`. See [CLI](docs/cli.md).

## Use it with your agent

`cairn setup` installs the skill for detected agents and adds a session summary for Claude Code.
Use `cairn agent install` to choose specific targets or hooks.

```sh
cairn agent install
```

Without `--target` it installs the skill for Claude Code (`~/.claude/skills`) and for agents that read
`~/.agents/skills` (Codex, Gemini CLI, Cursor, Antigravity desktop). Per agent:

- **Claude Code:** the skill. Add `--target claude --hooks` to check wiki pages before Claude Code saves them and to
  load the `cairn context` board summary (open cards, stale claims and board health) at session start. Use
  `--hooks write` or `--hooks session` to select a single hook. [Hook details](docs/wiki.md)
- **Codex, Gemini CLI and others:** the skill. `cairn agent print` prints a short fragment to paste into a project's
  `AGENTS.md`, so agents working in that project know about the board.
- **Antigravity CLI:** `cairn agent install --target antigravity-cli` the first time; later plain installs keep it
  current.

Every write is recorded with an actor name. Agents pass `--actor agent`; in your own terminal you are `owner` unless
you say otherwise:

```sh
cairn card add --title "Next step"
```

The skill teaches the agent the workflow (it calls the CLI by its full path):

```sh
cairn card list --unassigned --column-role todo --compact --json
cairn card claim <card> --actor agent --json
cairn card check <card> 1 --actor agent --json
cairn card done <card> --if-revision <revision> --actor agent --json
cairn journal add --label acme --title "What I did" --item "…" --actor agent --json
```

Work for later goes into the to-do column in priority order; the agent places it next to an existing card:

```sh
cairn card add --title "Next step" --column backlog --after <card> --actor agent --json
```

Name a project in `.cairn/config.json` as `"agents": { "project": "<project-id>" }` and its cards move to their own
agent board, so agent work stays apart from yours.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/agents-dark.png">
  <img src="docs/images/agents-light.png"
    alt="The agent board: one card in Backlog, one claimed by the agent with 1 of 2 checks done, one finished">
</picture>

## Updating

Cairnboard checks npm for a new version at startup if the last check is missing or at least an hour old.
It also checks daily during use. You can turn off these checks in Settings.
A new version puts a dot on the Settings button and shows a card in the lower left.
**Settings → Updates** shows what changed. With `cairn start`, a global npm install or a clean checkout on `main`
updates with one button: Cairnboard saves a snapshot of your data folder, installs the version and restarts.

To update a global npm install from the terminal, stop the server and run:

```sh
npm i -g cairnboard
cairn post-update
cairn start
```

For a checkout, **Settings → Updates** lists the commands to run. The skill your agents use is a copy, so it does not
change by itself: `cairn post-update` refreshes it and leaves skills you edited alone. **Settings → Updates** refreshes
skills too; it asks before replacing an edited one and keeps a backup. `cairn doctor` checks the data folder and the
agent setup, and `cairn doctor --board` reports card problems on the board. More in
[Settings](docs/settings.md#updates).

## What is inside

The core is the board, the wiki and the journal that you and your agents share:

- **Board and cards:** priorities, acceptance checks, Now / Next / Needs you lines, comments, and evidence for checks.
- **Project wiki:** a project page can have its own wiki, made of the Markdown files you already keep in the repository
  or in an Obsidian vault. Pages open inside Cairnboard with a page tree, contents, callouts and wikilinks. It is
  read-only; agents read the same pages with `cairn project docs`
  ([how to connect a folder](docs/settings.md#document-sources)).
- **Notes:** quick notes on their own page. Link them to a project or to each other, and pin the ones you need often.
- **Research:** saved sources and findings, with checks that find stale pages and broken links
  ([Wiki commands](docs/wiki.md)).
- **Journal:** the day's jobs with decisions, discoveries, pitfalls and lessons.
- **Search:** ⌘K / Ctrl+K finds cards, notes, research, projects and project wiki pages.
- **Notifications:** agent cards that are finished or waiting for review, and any card tagged `waiting` or `failed`.
- **Backup:** `cairn backup` and `cairn restore` ([CLI](docs/cli.md#backup-and-restore)).

### Optional tools

Side tools stay out of the way until you want them. A new data folder starts without them, and turning one off keeps
your cards and notes as they are.

- **Pomodoro:** a floating timer, or a full workspace with a plan for today. Turn either on under
  **Settings → Features → Extensions** ([Pomodoro workspace](docs/pomodoro-workspace.md)).
- **Tools list:** a page of the tools on your machines. It appears only when a scanner of your own writes a snapshot
  ([Web interface](docs/web-interface.md)).

| | |
| --- | --- |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/home-dark.png"><img src="docs/images/home-light.png" alt="Home: workspace summary, journal calendar, project progress and pinned notes"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/card-dark.png"><img src="docs/images/card-light.png" alt="A card open in a dialog with its Now and Next lines and acceptance checks"></picture> |
| Home | Card |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/project-dark.png"><img src="docs/images/project-light.png" alt="A project page: its wiki on the left, open cards and notes"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/project-wiki-dark.png"><img src="docs/images/project-wiki-light.png" alt="A page of the project wiki with a table, a callout, an On this page list and an Open in Obsidian button"></picture> |
| Project | Project wiki |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/note-dark.png"><img src="docs/images/note-light.png" alt="A pinned note with a table and a link to another note"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/journal-dark.png"><img src="docs/images/journal-light.png" alt="A journal day with two jobs, a decision and a discovery"></picture> |
| Note | Journal |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/search-dark.png"><img src="docs/images/search-light.png" alt="The search dialog with a matching project, card and project wiki pages"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/pomodoro-dark.png"><img src="docs/images/pomodoro-light.png" alt="The Pomodoro workspace: today's tasks, the timer dial and the task list"></picture> |
| Search | Pomodoro workspace (optional) |

Screenshots use fictional data and are generated with `npm run screenshots`; the demo with `npm run demo:gif`
(its conversation is scripted, its `cairn` commands are real).

## Security model

The web interface listens only on `127.0.0.1` and `::1`, at a private `*.cairnboard.localhost` address derived from
your key. Every page needs a sign-in cookie, and the key stays in your user state folder, never in the data folder.
Commands only the owner should run (removing a project, taking over a claim, changing settings, installing the
agent skill) ask for confirmation and refuse to run inside a known coding-agent shell. Details:
[Web interface](docs/web-interface.md) and [SECURITY.md](SECURITY.md).

## Documentation

- [Web interface](docs/web-interface.md): address and sign-in, read API, agent board, optional tools list
- [CLI](docs/cli.md): install, data folder, agent workflow, JSON output and exit codes
- [Wiki](docs/wiki.md): context packs, ingesting sources, lint and checks, mentions, Claude Code hook
- [Settings](docs/settings.md): change trail, diffs, live updates, mentions
- [Roadmap](ROADMAP.md) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Design](DESIGN.md)

## License

[MIT](LICENSE)
