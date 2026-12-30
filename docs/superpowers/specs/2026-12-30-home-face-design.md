# Home: requests in brief, projects in equal boxes, and a calendar that shows how busy each day was

Status: draft, waiting for the owner · 2026-12-30

## Why

Home opens with a greeting and four buttons. What waits for the owner is behind a closed box, project boxes differ in
size without a reason, and the same facts come back in several boxes: the count of cards in progress three times, the
newest day twice. The calendar says only whether a day has an entry.

## Goals

- The first screen shows what waits for you, how your projects stand and how busy the month was, without scrolling.
- A request takes one or two lines until you press it; then it opens in place with everything needed to answer.
- Each fact is on the page once, and a box is only as tall as what it holds.

## Non-goals

- No change to card files, the CLI, the journal page or the board. The waiting page only gets the new Turkish title.
- No new setting. No answer box on Home: answers are sent from the card, as on the board.

## Approaches

Four pages were built with invented content and compared in four themes, at phone width and on a quiet day.

| Approach | Trade-off |
|---|---|
| **Boxes: requests on top, equal project boxes, journal beside them (picked)** | Closest to today; everything at a glance; most boxes |
| One large request in the middle and a queue beside it | Fastest to answer; projects come second; a wrong priority costs the best place |
| One layer for each project | Clear for each project; does not say which request is first; longest page |
| A timeline: now, today, yesterday | Best after an absence; the past takes most of the page |

The owner asked for one change to the picked page: the requests and the queue under them start small and open when
pressed.

## The page, from the top

    30 December Wednesday   Needs you 9 · 11 in progress · 10 up next                 [ Open board ]
    Since yesterday 23:40   3 jobs done, 2 cards moved, 1 decision v                          Got it
    ------------------------------------------------------------------------------------------------
    Waiting for you                                                                          All (9)
    [ Project          3 h ago v ]   [ Project       2 days ago v ]   [ Project    35 min ago v ]
    [ Urgent · Title             ]   [ Urgent · Title             ]   [ Important · Title       ]
    [ Needs you  One line of the…]   [ Needs you  One line of the…]   [ Needs you  One line of…  ]
    Next requests 6   Title · Title · Title · Title                                                v
    ------------------------------------------------------------------------------------------------
    Projects   [On Home 4/6 v]  All projects         |  Journal                  December · 77 days
    [ project ] [ project ]                          |  five weeks, darker = more jobs
    [ project ] [ project ]                          |  Today … Yesterday …
    Agents                                           |
    ------------------------------------------------------------------------------------------------
    Research                                         |  Recent notes

1. **Heading.** The date is the page's `h1`. The counts beside it cover every project. The greeting, the card
   distribution bar, the progress rings and the "Cards in progress" box go away.
2. **While you were away** is one line under the date. It opens to the names. "Got it" works while it is closed. A
   failed job is named in the line, not counted. The line is drawn when something happened, and in three more cases,
   each with its present button: the first visit ("Show the last 24 hours"), a failed load ("Try again") and a change
   trail that is off ("Open settings"). While it loads, or when nothing changed, there is no line.
3. **Waiting for you**, below.
4. **Projects.** Two columns of equal width, in the order of the picker, a featured project first; its box is no
   longer larger. A box says: name, done count, "3 in progress · 2 up next", then one line: the newest job in progress
   that asks nothing, else the next one, else the newest journal entry of the project (today's "last job"), else its
   description. A project with requests ends in one warm line, "Needs you 3" and the first title, which opens that
   request in the box. The project's colour is a small mark only. The project's own status line is no longer on Home.
5. **Journal.** The calendar and the two newest recorded days, up to six jobs each, with "Open day (n)".
6. **Agents**: the cards in the agent board's columns with the doing role, each with its last comment and "running for
   11 min", as on the agent board. A card whose claim ended says so and when it was last heard of, from its last
   update; there is no new limit to set. The other columns keep their counts as plain text beside the link.
7. **Research** and **Recent notes**, four lines each. **Pinned** keeps today's rule: the side panel replaces it only
   when the panel is open and lists the same notes; otherwise it is a short section at the end.

A section with nothing in it is not drawn. When nothing waits for the owner, the newest job in progress gets a box of
its own above the projects, unless a project box already names it.

## Requests

**Which ones.** The waiting page's own list and order. The first three by priority become tiles; at the same priority a
project that has no tile yet goes first. The next four are in "Next requests"; the rest is behind "n more" and "All".

**Closed.** A tile has the project, the time, the title on one line and one line of the request on the warm background.
"Next requests" is one line with its count and the first titles. This is how the page always opens.

**Open.** Pressing a tile opens a panel under the row, at full width. The three tiles stay where they are.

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
3. **The same request may be in a tile and in its project's box**, there only as a title until it is opened.

## Order of work and other branches

Built after topics on cards (`feat/card-topics`) and the board card (`feat/board-card-face`), in that order. It uses the
board card's shown title, its request data and the filled answer.

- Topics do not change a Home component, `src/pages/index.astro`, `server/away.mjs` or the Home part of
  `server/read.mjs`. In `homeView` (`cli/views.mjs`) they only move the project references to a shared function. The
  other shared files are the two language files and `app.css`, in other places.
- The waiting list gets the fields a tile needs (`now`, `next`, holder, acceptance, project id and colour, shown title);
  the board card's plan adds its own data to board cards only.
- The third topics step (starter text for a new project) does not touch Home either.
- New styles go to `src/styles/home.css`, so `app.css` only loses the rules of the removed boxes.

## Must keep working

The project picker and its conflict check; first steps on an empty board; the pinned panel; warnings; the away summary's
memory of the last visit; live updates; `/api/home` keeps its present fields. Home must not become slower to open:
measured before and after with a year of journal days. `DESIGN.md` gets a "Home" entry, and `docs/web-interface.md` with
its Turkish copy describes the new page.

## Words

| Key | English | Turkish |
|---|---|---|
| `waiting.title` (Turkish changes) | Waiting for you | Senden beklenenler |
| `card.needs` (exists) | Needs you | Senden |
| `home.nextRequests` | Next requests | Sıradaki istekler |
| `home.moreRequests` | {count} more | {count} istek daha |
| `home.answersReady` | Answers ready | Hazır cevap |
| `home.openCard` | Open card | Kartı aç |
| `home.inProgressNow` | In progress now | Şimdi sürüyor |
| `home.agentSilent` | last heard {time} | son ses {time} |
| `home.heatLess`, `home.heatMore` | less, more | az, çok |
| `home.dayJobs` | {day}, {count} jobs | {day}, {count} iş |

## Checks

- Unit: which three requests become tiles; the job a project box names; the steps of the calendar with no, few and many
  days; five weeks across a new year.
- Server: Home and the waiting page agree on the requests; an answered card leaves Home; counts cover hidden projects.
- Browser: open and close by pointer and keyboard, one tile at a time, tiles do not move; open parts survive a live
  update; a filled answer reaches the form and is not sent; four themes, 1100 and 390 px, touch, reduced motion, no
  horizontal overflow; with scripts off every request can be read.
