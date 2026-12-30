# Home: requests in brief, projects in equal boxes, and a calendar that shows how busy each day was

Status: draft, waiting for the owner · 2026-12-30

## Why

Home opens with a greeting and four buttons. What waits for the owner is behind a closed box, project boxes differ in
size without a reason, and the same facts come back in several boxes: the count of cards in progress three times, the
newest day twice. The calendar says only whether a day has an entry.

## Goals

- The first screen shows what waits for you, how your projects stand and how busy the month was, without scrolling.
- A request takes one line until you press it; then it opens in place with everything needed to answer.
- How far a project is stays visible as a percentage, on Home and on the Projects page.
- Each fact is on the page once, and a box is only as tall as what it holds.

## Non-goals

- No change to card files, the CLI, the journal page or the board. The waiting page only gets the new Turkish title. The
  Projects page changes its boxes only; groups, order and "New project" stay.
- No new setting. No answer box on Home: answers are sent from the card, as on the board.
- No answering in a project box. It says how many requests wait, nothing more.

## Approaches

Four pages were built with invented content and compared in four themes, at phone width and on a quiet day.

| Approach | Trade-off |
|---|---|
| **Boxes: requests on top, equal project boxes, journal beside them (picked)** | Closest to today; everything at a glance; most boxes |
| One large request in the middle and a queue beside it | Fastest to answer; projects come second; a wrong priority costs the best place |
| One layer for each project | Clear for each project; does not say which request is first; longest page |
| A timeline: now, today, yesterday | Best after an absence; the past takes most of the page |

The owner then asked for three changes: the requests and the queue under them start small and open when pressed; the
percentage stays, on Home and on the Projects page; the boxes do not look like board cards.

For the percentage, eight box faces and then five moving bars were compared: a ring, a cairn, a filled row, a coloured
cover, a trail, a mountain, a capsule, squares; then light, water, stages, **stones (picked)** and a balloon. The owner
picked the row of stones, and its motion may go on while the page is open.

## The page, from the top

    30 December Wednesday   Needs you 9 · 11 in progress · 10 up next · o 89% done         [ Open board ]
    Since yesterday 23:40   3 jobs done, 2 cards moved, 1 decision v                          Got it
    ------------------------------------------------------------------------------------------------
    Waiting for you                                                                          All (9)
    ( - Urgent · The question…  v )   ( - Urgent · The question…  v )   ( - Important · The quest… v )
    Next requests 6   Title · Title · Title · Title                                                v
    ------------------------------------------------------------------------------------------------
    Projects   [On Home 4/6 v]  All projects         |  Journal                  December · 77 days
    [ Name              88% ] [ Name          91% ]  |  five weeks, darker = more jobs
    [ oooooooo.             ] [ ooooooooo         ]  |  Today … Yesterday …
    [ 38/43 cards  Needs 3  ] [ 61/67     Needs 3 ]  |
    Agents                                           |
    ------------------------------------------------------------------------------------------------
    Research                                         |  Recent notes

1. **Heading.** The date is the page's `h1`. The counts beside it cover every project, and end with a small ring and the
   share of all cards that are done. The greeting, the card distribution bar and the "Cards in progress" box go away.
2. **While you were away** is one line under the date. It opens to the names. "Got it" works while it is closed. A
   failed job is named in the line, not counted. The line is drawn when something happened, and in three more cases,
   each with its present button: the first visit ("Show the last 24 hours"), a failed load ("Try again") and a change
   trail that is off ("Open settings"). While it loads, or when nothing changed, there is no line.
3. **Waiting for you**, below.
4. **Projects.** Two columns of equal width, in the order of the picker, a featured project first; its box is no
   longer larger. What a box holds is below.
5. **Journal.** The calendar and the two newest recorded days, up to six jobs each, with "Open day (n)".
6. **Agents**: the cards in the agent board's columns with the doing role, each with its last comment and "running for
   11 min", as on the agent board. A card whose claim ended says so and when it was last heard of, from its last
   update; there is no new limit to set. The other columns keep their counts as plain text beside the link.
7. **Research** and **Recent notes**, four lines each. **Pinned** keeps today's rule: the side panel replaces it only
   when the panel is open and lists the same notes; otherwise it is a short section at the end.

A section with nothing in it is not drawn. When nothing waits for the owner, the newest job in progress gets a box of
its own above the projects, unless a project box already names it.

## The project box

The same box on Home and on the Projects page, `ProjectBox.astro`.

- **First line:** the name, and the percentage in the project's ink at the right.
- **The stones:** ten pebbles in a row, each a tenth of the cards. Laid stones have the project's colour in three close
  shades, the stone being laid is filled as far as the work goes, the rest are pale.
- **Third line:** "38/43 cards · 3 in progress" at the left, "Needs you 3" at the right in the warm colour. With nothing
  in progress it says "2 up next" instead. "Needs you" is plain text; without requests it is not drawn.
- **Then on Home** one line: the newest job in progress that asks nothing, else the next one, else the newest journal
  entry of the project (today's "last job"), else its description. The project's status line is no longer on Home.
- **Then on the Projects page** what it says today: description, status line and last job.

**The number.** 100% only when every card is done and 0% only when none is; everything between is rounded and kept
within 1 and 99. A project without cards has pale stones, a dash and "No cards yet". The stones are one image whose
label says the same: "38 of 43 cards done, 88%". The percentage is written as the interface language writes it (88%,
%88).

### How the stones move

1. **Settling.** On the first visit in a tab the laid stones drop into place in five steps and the number counts up. On
   later visits they are already there.
2. **A card was finished.** By live update, or since the last visit in this tab: the stone being laid fills from the
   old share to the new one with one small hop, and the number follows. A lower share, after cards were added or
   archived, moves back the same way without the hop.
3. **The wave.** Every 4.8 seconds a lift of three pixels runs along the laid stones and ends at the one being laid. It
   goes from box to box, and only where a card is in progress: a project whose stones move is being worked on.

The wave is made of short animations started by one timer, not endless ones, so between two waves the page is at rest.
It moves in the scene's beat, twelve steps a second, runs only on boxes in view, and stops while the tab is hidden. In
the example, without a graphics card, this used 14% of one processor core in Cam and 2% in Bento; the same wave drawn at
sixty steps a second used 26% and 5%.

With reduced motion or "Motion: less" nothing moves; a changed number fades in. Only `transform` and `opacity` animate.

`DESIGN.md` says today that the scene is the one place that loops. It gets this second one, with its reason (work is in
progress), and the wave's step and pause as motion tokens.

## Requests

**Which ones.** The waiting page's own list and order. The first three by priority become tiles; at the same priority a
project that has no tile yet goes first. The next four are in "Next requests"; the rest is behind "n more" and "All".

**Closed.** A tile is one line in a rounded glass pill: the project's colour mark, the priority in words, and the
request itself, cut where the line ends. The project's name is read aloud. "Next requests" is one line with its count
and the first titles. This is how the page always opens.

**Open.** Pressing a tile opens a panel under the row, at full width. The three tiles stay where they are; the open one
shows the card's title, because the request now stands in full below it.

- The panel says the whole request, with its suggested answers beside it; below, "Now", "Next", who holds the card, the
  acceptance count and "Open card".
- One of the three tiles is open at a time; pressing it again closes it. A warm bridge joins the open tile to the panel.
- "Next requests" opens to one row for each request. A row opens the same panel under itself. Rows open and close on
  their own, because closing another one would move the row that was just pressed.
- On a phone the panel opens right under its tile.

**Answers.** An answer button is the board card's link, `/cards/<id>?answer=<n>`: it opens the card with the answer
filled in and sends nothing. A request without suggestions gets no buttons.

**Keyboard and reading aloud.** The tile is a button inside the card's `h3`, with `aria-expanded` and `aria-controls`;
the panel follows it in the document. Focus stays on the pressed tile.

**Live updates** keep what is open. A request that was answered or closed elsewhere leaves the page with its panel.

**Without scripts** the panels are open, so every request can be read and answered.

## The calendar

- One colour in four steps by the number of jobs written that day; a day without an entry has only an outline. Today has
  a ring.
- The steps follow the owner's own pace: the quarters of the recorded days of the last 12 weeks. With fewer than eight
  recorded days the steps start at 1, 3, 6 and 10 jobs.
- The number is never only a colour: "20 December, 15 jobs" is the day's label, and shows on hover and focus. A small
  key says "less" and "more".
- A recorded day is a link to that day.

## Decided while writing

1. **The calendar shows the last five weeks, not the calendar month.** It looks the same, but a month is empty on its
   first days. The example shows December, where the two are almost equal.
2. **One tile open at a time.** In the first try a tile grew in its own column: a long request became a tall narrow
   card with an empty area beside it, and pushed the projects further down.
3. **A request is in one place.** The project box no longer opens a request, so nothing is on the page twice.
4. **The stones settle once for each tab, not at every visit.** Home is opened many times a day.
5. **Only projects with work in progress move.** If every row moved all the time, the motion would say nothing.

## Order of work and other branches

Built after topics on cards (`feat/card-topics`) and the board card (`feat/board-card-face`), in that order. It uses the
board card's shown title, its request data and the filled answer.

- Topics do not change a Home component, `src/pages/index.astro`, `server/away.mjs` or the Home part of
  `server/read.mjs`. In `homeView` (`cli/views.mjs`) they only move the project references to a shared function. The
  other shared files are the two language files and `app.css`, in other places.
- The waiting list gets the fields a tile needs (`now`, `next`, holder, acceptance, project id and colour, shown title);
  the board card's plan adds its own data to board cards only.
- `projectCardSummary` already gives the box `done`, `total`, `doing` and `todo`; it gains `waiting`, counted as the
  waiting page counts it, because the Projects page has no request list of its own.
- The third topics step (starter text for a new project) does not touch Home either.
- New styles go to `src/styles/home.css`, so `app.css` only loses the rules of the removed boxes.

## Must keep working

The project picker and its conflict check; first steps on an empty board; the pinned panel; warnings; the away
summary's memory of the last visit; live updates; `/api/home` keeps its present fields. Home must not become slower to
open: measured before and after with a year of journal days. The wave is measured in a real browser and tried on a
real phone in Cam before merging; if it is heavy there, the pause gets longer on touch screens. `DESIGN.md` gets a
"Home" entry, and `docs/web-interface.md` with its Turkish copy describes the new page.

## Words

| Key | English | Turkish |
|---|---|---|
| `waiting.title` (Turkish changes) | Waiting for you | Senden beklenenler |
| `card.needs` (exists) | Needs you | Senden |
| `home.nextRequests` | Next requests | Sıradaki istekler |
| `home.moreRequests` | {count} more | {count} istek daha |
| `home.openCard` | Open card | Kartı aç |
| `home.inProgressNow` | In progress now | Şimdi sürüyor |
| `home.overallDone` | {percent} done | {percent} bitti |
| `home.progressLabel` (changes) | {done} of {total} cards done, {percent} | {total} karttan {done} tanesi bitti, {percent} |
| `home.boxDoing`, `home.boxTodo` | {count} in progress, {count} up next | {count} sürüyor, {count} sırada |
| `home.noCards` | No cards yet | Henüz kart yok |
| `home.agentSilent` | last heard {time} | son ses {time} |
| `home.heatLess`, `home.heatMore` | less, more | az, çok |
| `home.dayJobs` | {day}, {count} jobs | {day}, {count} iş |

## Checks

- Unit: which three requests become tiles; the job a project box names; the steps of the calendar with no, few and many
  days; five weeks across a new year; the percentage at 0, 1 of 200, 199 of 200, all and no cards.
- Server: Home and the waiting page agree on the requests; an answered card leaves Home; counts cover hidden projects.
- Stones: both pages show the same percentage; a finished card moves the number and the stone; quick changes one after
  another end at the right share; no wave on a project without work in progress, with reduced motion, or in a hidden
  tab; no project box has a button.
- Browser: open and close by pointer and keyboard, one tile at a time, tiles do not move; open parts survive a live
  update; a filled answer reaches the form and is not sent; four themes, 1100 and 390 px, touch, reduced motion, no
  horizontal overflow; with scripts off every request can be read.
