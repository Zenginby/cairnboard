<img src="docs/images/logo.png" alt="Cairnboard logo: a pixel-art stack of stones" width="96">

# Cairnboard

**A local project board, wiki and journal that your coding agents can use too.**

[Quick start](#quick-start) · [Documentation](#documentation) · [Türkçe](README.tr.md)

[![CI](https://github.com/Zenginby/cairnboard/actions/workflows/ci.yml/badge.svg)](https://github.com/Zenginby/cairnboard/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node.js ≥ 24.24.0](https://img.shields.io/badge/node-%E2%89%A5%2024.24.0-green.svg)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/board-dark.png">
  <img src="docs/images/board-light.png"
    alt="The Cairnboard board: Backlog, Doing and Done columns with cards from two projects">
</picture>

Cairnboard is for developers who work with coding agents (Claude Code, Codex, Gemini CLI, Cursor). It keeps many
projects in one folder of plain Markdown files that you can also open in Obsidian, and gives your agent a
command-line tool so it can pick up a card, report progress and log what it did. Cairnboard never starts agents
itself; your agent runs in its own terminal and uses the board as shared state.

**Status:** early (0.12.0), under active development. The board, wiki, journal, web interface and CLI work; file formats
may still change. The interface speaks the data folder's language, English or Turkish
(`init --language en|tr`).

## Why Cairnboard

- **Plain files.** Cards, notes and journal days are Markdown with frontmatter. Read them in any editor or Obsidian,
  back them up with Git or `cairn backup` ([CLI](docs/cli.md#backup-and-restore)).
- **Built for agents.** A versioned `--json` envelope with revisions, leases and exit codes, so an agent can claim a
  card, tick its acceptance checks and close it without stepping on your edits.
- **One place for many projects.** A board, a wiki with backlinks, a journal and a separate agent board.
- **Local only.** The server listens on loopback and every page needs a sign-in cookie; your data stays on your machine.

## How it works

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

Requires Node.js ≥ 24.24.0.

```sh
npx cairnboard
```

On first run Cairnboard creates and remembers `~/Cairn`, starts the local server, and opens your browser with a
one-time sign-in link.

For daily use and agent setup, install globally:

```sh
npm i -g cairnboard
cairnboard
```

Use `cairn open` to reopen a running instance. To choose a data folder, run `cairn start --data <path>`.
Already have an Obsidian vault? Preview how its folders would map with
`cairn init --detect "./vault" --dry-run --actor owner`. See [CLI](docs/cli.md).

## Use it with your agent

Install the Cairnboard skill for your agents (run it yourself; it asks for confirmation):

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

Writes need an actor name. Agents pass `--actor agent`; in your own terminal set it once instead of typing it each
time:

```sh
export CAIRN_ACTOR=owner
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

The installed skill is a copy and does not change when Cairnboard does. After an update, install it again so your
agents learn the new commands, then check the setup:

```sh
npm i -g cairnboard
cairn agent install
cairn doctor
```

`cairn doctor` checks the data folder (writable, configuration, locks, search index, duplicate ids, unknown columns)
and the agent setup: each skill's version against Cairnboard's and the CLI path it calls. `cairn agent check` shows
the agent part alone. Commands warn when an installed skill is older than Cairnboard, and `cairn doctor --board`
reports card problems on the board.

## Screenshots

| | |
| --- | --- |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/home-dark.png"><img src="docs/images/home-light.png" alt="Home: workspace summary, journal calendar and project progress"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/card-dark.png"><img src="docs/images/card-light.png" alt="A card open in a dialog with its Now and Next lines"></picture> |
| Home | Card |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/note-dark.png"><img src="docs/images/note-light.png" alt="A wiki note with its project link and a backlink from another note"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/journal-dark.png"><img src="docs/images/journal-light.png" alt="A journal day with two jobs, a decision and a discovery"></picture> |
| Wiki note | Journal |

Screenshots use fictional data and are generated with `npm run screenshots`.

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
