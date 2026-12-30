# Board cards: what you owe stands apart, and a filter for it

Status: shipped (#284); approved · 2026-12-30

## Why

A board card shows its title, `now` and `needs` as equal small lines and then a row of chips. What waits for the owner
does not stand out, `next` is not shown at all, "Low" is as loud as "Urgent", and most titles repeat the project name
that a chip shows again.

## Goals

- One look tells which cards wait for the owner and what they ask.
- One press leaves only those cards on the board.
- Each fact is on the card once, and the card's text says more than its chips.

## Non-goals

- No change to card files, the CLI, the Home page, the waiting page or the card's own page (except the filled answer
  below).
- No new column, sort order or saved filter. No answer box on the board itself.

## Approaches

Five faces were built on the real board page with invented cards and compared in four themes and at phone width.

| Approach | Trade-off |
|---|---|
| **Two parts: the work, and under it what it asks of you (picked)** | Clear at a glance; the tallest card, about as tall as today |
| A shelf of requests at the top of each column | Shortest cards; a request is read in one place and its card is in another |
| Rows in a list instead of cards | Calm and dense; stops feeling like a board |
| The request or the next step as the headline | Says what to do; hard to find a card by its name |
| Type and spacing only | Closest to today; requests stand out least |

The filter brings the shelf's advantage, reading all requests together, to the picked face.

## The card

    ● Project / Topic                     3 h ago
    Urgent · Move the keys to the vault  #84
    Now  The test server reads its keys from …
    agent-a, claim ended   1/3 criteria
    ─────────────────────────────────────────────
    Needs you  Store the recovery code in two places.
    [ Done ]  [ Not yet ]

**Upper part, the card link**

1. Project with a small mark in its colour, then the topic when the card has one; the time on the right. A topic that
   does not fit is left out; project and time stay on one line.
2. Title at body size. "Urgent" or "Important" comes before it as a coloured word. "Low" is not written on the card;
   its filter stays. An issue number at the end, `(#84)`, becomes a quiet `#84`.
3. One status line by column role. To do: `next`, two lines, only when nothing is asked. Doing: `now`, two lines, or one
   when something is asked. Done: none.
4. Facts in plain words, only when there are any: the column's name in a grouped lane, the assignee (", claim ended"
   when its lease ran out), and the acceptance count.

**Lower part, only when the card waits for the owner**

- Warning background; no other filled colour is used on a card. "Needs you" and the request, up to five lines.
- The suggested answers as buttons, outside the card link. A card without suggestions gets no buttons. A card where
  several may be chosen gets one button, "See the options".

**Shown title.** A leading project title or alias followed by `:`, `·` or a spaced dash is dropped, whatever its case,
and the next letter is capitalised in the page's language. A title that would become empty stays whole. The file and the
card's own page keep the full title; search still finds a card by its project.

**Agent board.** The same upper part. The assignee takes the project's place and its name is dropped from the title by
the same rule; then the last comment and "running for 11 min" or "took 4 min". It has no lower part and no filter.

**Done and archive.** The title is quieter. Archive and Restore take the time's place on hover and focus and are always
visible on touch.

## When a card waits for the owner

The rule is the waiting page's own (`cardQuestion`): not done or hidden, with a request or the waiting tag, and not
answered yet.

- **An answered card has no lower part and is not counted.** It shows again when an agent changes the card and it still
  asks for something. The status line then follows the rules for a card that asks nothing.
- A card with only the tag shows the waiting page's sentence for a missing question.

## The filter

- "Needs you {n}" is the first button of the toolbar, in the lower part's colours. Each column with such cards has the
  same button with its own count beside its title. Both turn the one filter on and off (`aria-pressed`).
- It combines with search, project, priority and topic. Its count follows the other filters, as the priority
  counts do. "Clear filters" turns it off too.
- While it is on, requests are not cut. An empty column says that nothing needs you there.
- The toolbar button is hidden when no card on the page waits and the filter is off. Live updates keep the filter.
- The archive has no such filter.

## Decided while writing

1. **An answer button opens the card with that answer filled in; "Send answer" sends it.** Everywhere else in the app a
   suggestion only fills a draft. An agent may act on an answer at once, and a press meant to drag or scroll must not
   send one. The button is a link, `/cards/<id>?answer=<n>`, so it also works without scripts. An `answer` that is not
   one of the card's suggestions is ignored.
2. **Topics come first.** Topics on cards (#283) changed the same component first. This face shows the topic
   beside the project on every board, in place of the chip planned there.

## Must keep working

Drag and drop by pointer, touch and Alt + arrows, with both parts moving as one and the ghost showing both; the card
dialog; the highlight of an added or moved card; live updates; one focus ring around the whole card. Answer and archive
buttons never start a drag. Buttons are 36 px high, 44 px on touch. The Cam theme's corner arrow goes away on board
cards. Motion follows `DESIGN.md`, which gets a "Board card" entry; the decision is also recorded in
`design/prototypes/board/README.md`.

## Words

| Key | English | Turkish |
|---|---|---|
| `card.needs` (exists) | Needs you | Senden |
| `board.needsOnly` | Show only what needs you | Yalnız senden beklenenleri göster |
| `board.emptyNeeds` | Nothing needs you here. | Burada senden beklenen iş yok. |
| `board.emptyFiltered` | No card matches the filters. | Süzgece uyan kart yok. |
| `board.seeOptions` | See the options | Seçenekleri gör |

## Checks

- Unit: shown titles (alias, case, Turkish İ/ı, nothing left, issue number); filter counts in every combination.
- Server: an answered card loses the lower part and the count, and gets them back after an agent's change; the board and
  the waiting page agree on the owner's cards.
- Browser: filter by toolbar, column and keyboard; drag from both parts; a filled answer reaches the form and is not
  sent; four themes, 375 px and touch, reduced motion, no horizontal overflow.
