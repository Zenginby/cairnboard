# Web interface

[← README](../README.md)

The interface uses the data folder's `language` (`en` or `tr`, set by `init --language`) and falls back to English.
Change it under General on `/settings`: the running server switches at once. After a change from the CLI or by hand,
restart the server or press Save beside the language on `/settings` ([Settings](settings.md)).

Run `npm start` to build and start the web interface and open your browser. The server uses the first
free port in 4321–4340 and listens only on the loopback (`127.0.0.1` and `::1`). Use `cairn open` to reopen a
running instance.

The interface lives at a private address such as `http://<26 letters>.cairnboard.localhost:4321/`. The letters
come from your key, so they stay the same on this machine and nobody else can guess them; `*.localhost` always
points at your own machine. Other addresses (`127.0.0.1`, `localhost`) are refused. Browsers share cookies between
all ports of a name, so a fixed name would let another account on the same machine collect the cookie with a page
on another port.

Every page, reads included, needs a sign-in cookie. `npm start` and `cairn open` open the browser with a
one-time link that is valid for 60 seconds; the cookie then lasts 30 days and survives restarts. A browser
without it sees a page that asks you to run `cairn open`. The key behind it is kept in your user state folder,
never in the data folder. Signing in is what makes you the owner here; the actor names that agents write are no
proof of that (see [Who may do what](settings.md#who-may-do-what)).

The cookie-protected read API serves `/api/home`, `/api/board`, `/api/notifications`, `/api/away?since=<ISO>`,
`/api/cards/:id` and
`/api/notes/:id` via GET
(HEAD is also supported).

**Home.** The date and overall card counts are followed by Waiting for you. Up to three requests appear as short
lines in priority order. Press one to read the full question and card details in place. Next requests opens up to
four more requests, and All opens the waiting page. Suggested answers open the card with a draft ready to send.
You can answer directly on the waiting page. Answers become card comments and appear with the original question
in Answered until an agent updates a card that still needs your input. When nothing waits, Home may show the latest
card in progress if its project box does not already name it.

Home and Projects both show the percentage of finished cards and a row of ten stones that fills as work is done.
The boxes show card counts and how many requests need you. On Home they also show a current or upcoming job, the
latest journal job or the project description. Choose which projects appear on Home with the On Home picker.
A project with work in progress and some finished cards has a moving wave along its stones. To stop the wave, turn
off Background motion under General on `/settings`, or turn on reduced motion in your system.

Agent jobs appear below the projects, up to six, with their latest comments and time spent or expired claim.
The journal sits beside the projects on wide screens and below the agents on narrow screens. Its five-week calendar
uses four shades to show how many jobs were recorded each day. Today has a ring. Hover over a day, or focus a recorded
one, for its details, and select a recorded day to open it. Below the calendar are the two latest recorded days, up
to six jobs each. Research and recent notes follow. On wide screens the open Pinned panel at the right replaces the
Pinned box when it lists the same notes; the box returns when you close the panel.

**Journal.** The day page, day dialog and month preview list jobs by project in the order the projects first appear.
Jobs within a project follow the file from oldest to newest, and jobs without a project come last. New jobs show
when they were written in 24-hour time. The project page's job list includes the full date and time. The web
interface formats times in the server's local time zone and leaves the time blank for older jobs.

**While you were away.** After 30 minutes without activity, Home summarizes finished and failed agent jobs,
card moves and new decisions from the change trail in a line under the date. Open it to see the details or press
Got it to dismiss it until your next visit, even while it is collapsed. If nothing changed, the automatic summary
stays hidden. On your first visit you can ask to see the last 24 hours. If the summary fails to load, you can
try again; if the change trail is off, the line offers a link to Settings.

**Smooth scrolling and page changes.** In the Cam theme the glass boxes (panels, board columns, headings, document
pages) are drawn as their glass tint over `cam-<mode>-frost.png`, a pre-blurred copy of the scene fixed to the
window, instead of asking the browser for a live backdrop blur of every box, which held a software-rendered browser
(a Linux machine without GPU raster) to about 20 frames a second. The look is the same; only the top bar, dialogs and
the small floating items keep the live blur. Resting the pointer on a link prefetches the page, so opening a tab is
quick: pages answer with a `Speculation-Rules` header naming `/speculation-rules.json` (same origin and session
cookie; never `/api`, `/auth`, `/board?columns=` or links that download, open elsewhere, carry `rel="nofollow"` or
`data-no-prefetch`). The new page then fades in over the old one for 150 ms while the app bar stays still (a
cross-document view transition); with reduced motion, pages swap instantly. Browsers without these
features simply load the page as before.

**Agent board.** Keep agent work in one project and name it in `.cairn/config.json` as
`"agents": { "project": "<project-id>" }`. Its cards leave the main board and appear on `/agents` (the
robot button beside search). Home shows up to six jobs from the columns for work in progress, and counts for the
other non-empty visible columns. A column with `"hidden": true` (for example
`{ "key": "archive", "label": "Archive", "role": "done", "hidden": true }`) is left off both boards: move reviewed
agent cards there and open them from the board's Archive link. The CLI and the API still list every column and card.
Each agent card shows its last comment under the title and, once claimed, the time spent on the job: from the claim
to when it finished, to now while it runs, or to the lease end once the claim ran out; renewing a claim keeps its
start. Finished jobs come first in their column, the last finished on top; a card counts as finished in a done column,
or elsewhere when `card done` stamped it after its last claim. The Archive view shows the time but not the comment.
A card whose claim lease ran out (5 minutes of clock tolerance, as for the claim check) shows "claim ended" after the
agent's name on either board. The tooltip shows when the claim ended. The card page says anyone can claim it now and
offers a Release button that clears the agent's name (`POST /cards/<id>/release`).

**Tools (optional).** Cairnboard does not scan your machine. A scanner of your own may write one snapshot per machine
to `.cairn/tools/<machine>.json`; when at least one exists, a Tools tab lists every tool with its kind, the machines
that have it, its use count and description. The format, version 1:
`{ "version": 1, "machine": "laptop", "scannedAt": "2026-11-14T09:00:00Z", "tools": [{ "name": "lantern",
"kind": "skill", "description": "…", "cost": "…", "link": "https://…", "uses": { "count": 3, "last": "2026-11-13" } }]
}`. Only `name`
is required per tool; links must start with `https://`, `http://` or `obsidian://`. A file over 1 MB, with another
version or a broken shape is skipped with a warning. Snapshots are not records: no change trail, search or backup.

**New card from any page.** Press `C` or click the floating New card button beside the Quick note one (when not typing
in a field or another dialog) to open the New card dialog; on a project page it preselects that project, as does the
project's Add card link. Only the dialog's Close button (or Esc) closes it, an empty title shows a message under the
field, and the card is announced in a toast (a page with live updates off reloads first). Without scripts the button is
a link to `/cards/new`.

**Card topics.** Edit a project and expand Topics to add the first topic. Rename a topic in place or clear its
name to remove it. Renaming keeps its cards together. To remove a topic, first finish or reassign its open cards.

The Topics box on the project page shows how many cards are open and how many are in progress. Select a row to
open the filtered board. Use the topic buttons to switch topics or show all cards in the project. Add card starts
with the selected topic. On a new or existing card, choose a project and then a topic or No topic. Changing the
project clears the previous topic unless you choose a topic in the new project.

**Card dialog.** The board opens a card in a dialog. Wide view, beside Close, widens it to the full content width for
long Markdown; this browser remembers the choice. A wide table scrolls sideways inside itself. On a narrow screen both
widths are the same, so the button is hidden.

**Needs you.** Use the filter in the board toolbar or at a column heading to show only cards awaiting your answer.
Selecting a suggested answer on a card opens it with the answer filled in. Only Send answer sends it.

**Notifications.** The bell beside the agent board button lists what waits for you: agent cards in the `review`
column or finished in a done column (with an agents project set), and any card tagged `failed` or `waiting` (on your
answer) outside the done and hidden columns. A failed card that also waits is listed once, as failed. The number on
the bell counts items this browser has not shown yet. The panel has a tab each for cards, updates and warnings, with
its own count, and opens on the first one with something new. Showing a tab marks its items read; the other tabs
keep counting. A card that leaves the list and comes back counts again. The list follows the live update channel, so
it changes while the page is open; the server keeps no notification state. Turn on Settings → General → Browser
notifications to get a system notification for new cards and updates while Cairnboard is open in a tab. A hidden tab
asks once a minute, and a closed tab gets nothing. Tag a card with `cairn card update <ref> --tag failed` or `--tag
waiting` (`--tag` sets the whole list, so repeat the card's other tags). Tell agents in a project's `AGENTS.md` when
to do so.
Use **Clear read** to hide the read items of the open tab in this browser until they leave the list and return.

**Warnings.** This tab links to cards with expired claims, in-progress cards that need an update, and done cards
that still have a live claim. Warnings count toward the bell badge and can be cleared after reading. They appear
only in the panel.

**Tips.** A board with at least five cards can show one tip for an unused feature at the bottom of the Cards tab
when there are no warnings. **Dismiss** hides that tip in this browser. Another tip can appear on a later day. Tips
appear only in the panel and leave the badge count as it is. Turn them off in Settings → General → **Show tips**.

**Updates.** The bell lists new Cairnboard versions separately from cards. Select a version to open
[Settings → Updates](settings.md#updates), check again, read the release notes or install the update.
For 14 days after an update, the bell also shows the installed version's changes when notes are available.
Select **What's new** to open the notes in Settings. The notes appear even when update checks are off.
Keep the tab open while the server restarts. Use `cairn open` if it cannot reconnect.

**Pomodoro timer.** Off by default; turn it on under Settings → Features. A timer button then sits above the Quick
note button (beside it on a phone held sideways) and shows the time of day, or the phase and time left while a
timer is set. Clicking it opens a panel (not a dialog: the page stays usable) to pick the lengths (25/5, 50/10 or
your own), link a card from a To do or Doing column, and choose a comment on that card, a sound or a desktop
notification when a phase ends; Minimize or Esc closes it. Breaks never start by themselves. The timer lives in the
browser, so it survives reloads and tab switches, and all tabs show the same one; with every Cairnboard tab closed
nothing runs, and a phase that ended meanwhile is shown (and commented once) when a tab opens again.

**Scene only.** The mountain button beside the light and dark button hides everything except the moving background.
Press Esc, click anywhere or choose **Back** to return; the page is not reloaded, so typed text and your place stay. On
the [Pomodoro page](pomodoro-workspace.md) the same view opens by itself while the timer runs. A phone screen narrower
than 360 pixels has no room for the button.

**Quick notes and pinned rail.** Press `N` or click the floating Quick note button on any page (when not typing in a
field or another dialog) to open the quick-note dialog and save a Markdown note (`kind: note`), optionally linked to a
project or pinned (`Pin note`), or open `/notes/new` directly without scripts. Saving from the dialog keeps the current
page open and links to the saved note; `/notes` also has an Add note link. Note pages carry a script-free Pin / Unpin
button (`POST /notes/<ref>/pin`), and screens 90 rem and wider show a collapsible pinned-notes rail on every page
(kept in the browser's `localStorage`, defaulting to open) with direct links, row unpin with Undo, and live updates.

**Editing a note.** A note page's Edit action opens `/notes/<ref>/edit`, a script-free form for the title, the Markdown
body and the project; saving posts `POST /notes/<ref>` with the revision the form was opened at. If the note changed
elsewhere meanwhile, the form comes back (409) with your text kept; an `error` write rule also returns the form (422)
naming the rule, and a `warn` rule saves and shows one warning line on the note page. The overview page, notes with a
broken id and notes of the agents project have no Edit action; edit those in their files.

**Project summary.** The New project form starts its Description field with “Goal and scope” and “Current decisions”
in the data folder's language. Fill in the headings, change them or delete them before saving. Agents working in a
linked repository get this summary at the start. Keep jobs in cards, with their steps as Acceptance items. Record
current decisions in the summary and log changes in the journal. Existing project text stays as saved. Empty headings
are hidden on the project page. When the summary has no visible text beyond empty headings and document-list links,
choose **Add a summary** to open the edit form with the missing starter headings added to the existing text. Changes
are saved only when the form is submitted.

**Project page and documents.** A project page is the cover of a document site: a document tree on the left, followed
by the project summary, open cards, jobs and notes. Links in the project body that point into a configured document
source ([Settings](settings.md)) become tree items: `obsidian://open?vault=…&file=…` (for example
`obsidian://open?vault=Atlas&file=Overview`), GitHub `blob/…/*.md` (a single file) and GitHub `tree/…` (a folder whose
Markdown files appear with `README.md` first and subfolders as groups, skipping hidden folders and `node_modules`, up
to depth 4 and 300 files). A line made only of such links is not repeated in the rendered description; other links stay
in the Links panel. Search (⌘K and `/search`) finds projects and the documents in project trees as well as cards, notes
and research; the list of documents is refreshed at most every 30 seconds. Each word of the query matches the start
of a word (`cairnboar` finds `Cairnboard`; a single letter matches only a whole word), as in `cairn search`. Agents
read the same tree with
`cairn project docs <project>` and one document with `cairn project doc <project> <path|link>` ([CLI](cli.md)).

A document opens at `/projects/<id>/docs/<source>/<path>` in the same frame, with an "On this page" table of contents
on the right (h2 and h3 headings), Obsidian callouts, `[[wikilinks]]` resolved inside the vault, relative links opening
as document pages, and a button to open the file in Obsidian or on GitHub. Document sources are read-only. If a source
is missing on this machine or a linked file does not exist, the tree shows the item as unavailable with its original
link.

With at least two topics and eight jobs, including jobs moved to cards, the document opens one topic at a time.
Choose a topic by its open-job count or select **All**. **Show closed** reveals closed and cancelled jobs.
Press `/` to focus **Find a job** and search every topic by code, title or text, including closed jobs. Press Enter
to open the only matching job or the one whose exact code you typed. For a coded job, copy the link from the
address bar (for example, `#job-orb-3`).

When work begins on a topic in an old external plan, create a card for each open job, linked to the project and
its topic when there are topics. Replace each moved job's checkbox with its card id, for example
`- c-xxxxxx · ORB-10 · …`. The document then counts it as a moved job, so it is counted only once as open work
on the board. There is no migration command. Document sources remain read-only: agents create the cards and
give the owner the replacement lines, and edit the plan only if the owner asks for that edit.
