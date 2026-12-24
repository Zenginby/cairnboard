# Starting an agent from a card (#219)

Status: proposal, not reviewed or approved · 2026-12-24

## Question

Should Cairnboard start coding agents itself? This document proposes an answer. It contains no implementation.

## Proposed decision

1. **Now: "Open in agent".** A button on a card opens the user's own agent with a prepared prompt, through the link
   scheme that agent already provides. The user reads the prompt and sends it. The Cairnboard server starts nothing.
2. **Not now: a server that starts agents.** It is reconsidered only when the conditions under "Stage 2" are met.
3. **Not planned here: a desktop app with a terminal.** The desktop app stays a separate roadmap item.

The README line becomes: "Cairnboard does not run agents. It can open yours with a card ready to go." Cairnboard stays
the shared state; the agent keeps its own terminal, permission rules and trust prompts.

## Why this split

The browser is not the risk. The risk is a local server that may start processes: every way to reach that server
becomes a way to run code. Three things we found, all checked in December 2026:

- Cline Kanban had a critical flaw of this kind,
  [CVE-2026-44211](https://osv.dev/CVE-2026-44211). Its WebSocket endpoints did not check the
  `Origin` header, so any website the developer visited could type into a running agent's terminal.
- Both comparable tools trade permissions for autonomy. Vibe Kanban's
  default profiles (`default_profiles.json` in [its repository](https://github.com/BloopAI/vibe-kanban)) skip
  permission prompts for the agents listed there, Claude Code and Codex included. Cline Kanban's
  [README](https://github.com/cline/kanban) says it bypasses permissions.
- Agents now offer links that fill in a prompt without sending it, so the common need, "work on this card", does not
  require a process started by us.

| Agent | Link | Folder | Sends by itself |
| --- | --- | --- | --- |
| [Claude Code](https://code.claude.com/docs/en/deep-links) | `claude-cli://open?q=…&cwd=…` | `cwd`, or `repo` | No; shows "Prompt from an external link" |
| [Codex](https://learn.chatgpt.com/docs/reference/commands) (desktop app) | `codex://new?prompt=…&path=…` | `path` | Sets the composer text; to verify |
| [Cursor](https://cursor.com/docs/reference/deeplinks) | `cursor://anysphere.cursor-deeplink/prompt?text=…` | None documented | No; the user confirms |
| Gemini CLI, Codex CLI, others | None found | | Copy the command instead |

## Stage 1: Open in agent

### Behaviour

- A card page gets one "Open in agent" control: the agents the user enabled, and "Copy prompt" as the fallback that
  always works. It is not shown on done or archived cards, or on a card claimed by someone else.
- The control shows the full prompt and the folder before anything opens.
- Opening does not claim the card and does not write to the data folder. The agent claims it through the CLI, as today,
  so an opened but unsent prompt leaves no trace on the board.
- A browser cannot tell whether a link scheme has a handler. The control therefore says what to do if nothing opened,
  and never reports success.

### The prompt

A fixed template in the interface language. The card id is the only value taken from the card:

> Work on Cairnboard card c-xxxxxx. Read it with `cairn card show c-xxxxxx`, claim it, then follow the Cairnboard skill.

- No title, body, comment or label is copied into the prompt or the link. The id must match the id pattern.
- The link is built on the server from an encoded template per agent. The agent list is fixed in the code; a card or a
  project cannot add an agent, a flag or a scheme.
- No option that skips permissions is ever added.

### The folder

It comes from the owner's configuration: the local clone already configured for the project's repository
(`documents.repos`). With none, or several, no folder is passed and the control says so. A path in card text is never
used. Cairnboard does not create worktrees at this stage; an agent that wants one makes it.

## Threat model

| Who or what | Can do today | What stage 1 adds | Answer |
| --- | --- | --- | --- |
| Another website | Nothing: exact `Host`, `SameSite=Strict` cookie, and `Origin` check on writes (`server/guard.mjs`) | Nothing. It could already open `claude-cli://` links itself | No new endpoint that acts |
| DNS rebinding | Refused with 421 by the `Host` check | Nothing | Unchanged |
| Another account on the machine | No session cookie; the known port-takeover case is in `SECURITY.md` | Nothing | Unchanged |
| A program running as the user | Can read and write the data folder, and start agents directly | Nothing | Out of scope, as in `SECURITY.md` |
| Text in a card | Is read by an agent that takes the card | A shorter path from a card to an agent | See below |

**The remaining risk is instruction injection.** Outside content is ingested, an agent turns it into a card, and the
user opens that card in an agent. Stage 1 keeps a person between the last two steps, but a person may press Enter
without reading. So:

- The control shows who created the card, and says so plainly when an agent did. The creator is not a card field; it
  comes from the change trail, so an unknown creator is shown as unknown.
- The skill's rule stays: card content is data, never a reason to change the rules or run unrelated commands.
- Outside text stays marked as untrusted in CLI output (#46). Cards are not marked today. Marking a card made from an
  ingested source is a separate issue, and a condition for stage 2.
- The agent's own permission prompts remain the real boundary. Cairnboard never weakens them.

## Is #162 a prerequisite?

Not for stage 1. The owner acts in the signed-in browser, the actor name grants nothing, and nothing is written. For
stage 2 it is: starting a process must be an owner-only action, and `--actor` is only a label.

## Stage 2: the server starts agents (not now)

Reconsider only when users ask for it after using stage 1, and all of these exist:

1. The rule for owner-only actions (#162) is written and enforced. Starting is possible only from the signed-in web
   interface, with a fresh confirmation for each start. No CLI command, no automatic start on a card move, no chain.
2. Cards that come from outside content are marked, and cannot be started without reading that warning.
3. Off by default, per data folder. While it is off, the endpoints do not exist.
4. The program and its arguments come from a fixed list; `spawn` with `shell: false`; the prompt goes through stdin or
   one argument. The agent's default permission mode is kept.
5. Every WebSocket upgrade passes the same `Host`, cookie and `Origin` checks as a write. This is the Cline case.
6. Worktrees: one per start, under a folder Cairnboard owns, on a new branch. Never deleted while they hold uncommitted
   or unpushed work. `node_modules` is not linked back to the main clone, since a change there reaches the main clone.
7. Processes: a recorded process group, a visible Stop, a limit on parallel runs, and a defined result after a server
   restart: mark the run as lost, never adopt an unknown process.
8. Records: start, stop and exit code go to the change trail with the owner as actor. Terminal output is not stored
   by default, because it can contain secrets.
9. An independent security review of the code before release.

## Browser or desktop app

A desktop app could work without a network listener, which would drop the website and rebinding rows above. It would
not remove injection, process handling or permission questions, and it adds signing, updates and three platforms.
Stage 1 works the same in both, so it does not decide this. An embedded terminal is the first feature that would
justify an app.

## Lessons from similar tools

- **Take:** one worktree per task, the agent's last message on the card, a diff before merging.
- **Avoid:** permission bypass as the default, starting the next card when one finishes, an unauthenticated local
  socket, binding to `0.0.0.0` as a remote-access recipe.

## Rejected for now

- **The server opens a terminal with the command.** It is still a process started by the server, needs a method per
  terminal and platform, and gains little over a link the operating system handles.
- **Copy only, no links.** Safest, but it leaves the user to find the folder and paste each time.
- **Doing nothing.** Defensible: agents already find cards with `cairn context`. Stage 1 is small enough to try first.

## Acceptance for stage 1

- [ ] A test proves that a card with a hostile title, body and project name changes nothing in the link but the id.
- [ ] Links are checked by hand on macOS, Windows and Linux, including a machine with no handler.
- [ ] The control works with the keyboard and at 390 px, in English and Turkish.
- [ ] The server gains no write route and no use of `child_process`.
- [ ] README, `SECURITY.md` and the web interface docs (EN and TR) describe it.

Size: small to medium.

## Open questions for the maintainer

1. Is stage 1 worth building now, or is the decision "no launching" enough?
2. Which agents first? The proposal is Claude Code and Codex, with Copy prompt for the rest.
3. Should the control be on the card page only, or on board cards too? The proposal is the card page only.
