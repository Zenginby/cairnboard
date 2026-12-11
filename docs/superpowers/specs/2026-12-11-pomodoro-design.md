# Pomodoro timer and the Extensions settings section (#33)

Status: draft for the maintainer's approval · 2026-12-11

## Intent

A small focus timer for working through cards without leaving Cairnboard. It is optional and off by default. It is
the first item in a new **Extensions** section of Settings, which collects optional add-ons that are switched on and
off from one place. Later, with the desktop app, extensions may be downloaded before they are switched on; this
design only prepares the place, not the download.

Notifications (#44) were set aside: they matter once agents are run from Cairnboard, which is not yet the case.

## Goals

- Settings gets an **Extensions** section, below Features, with Pomodoro as its first row. Off by default.
- With Pomodoro on, a timer button sits on every page that shows the floating buttons, **directly above the Quick note
  button**.
- The button shows the current time of day when no timer is set, and the phase and remaining time when one is.
- Clicking the button expands it into a panel with the details. The panel can be minimized back into the button and
  opened again at any time.
- Focus and break lengths are adjustable.
- The timer can be linked to a card from a To do or Doing column. When a focus session ends, an optional short
  comment is added to that card through the existing comment path.

## Non-goals

- Anything that runs while no Cairnboard tab is open, and system notifications for anything other than the timer's
  own phase end (#44). The timer's own desktop notification is in scope (see "Alerts").
- Long breaks every N rounds, break routines, movement reminders, daily goals and history. (#47)
- Time tracking per card as a data field; a new data type or card field of any kind.
- A timer on the server, or any server process for it.
- Downloading, installing or listing third-party extensions.
- A keyboard shortcut to start the timer (can be added later; C and N are taken by New card and Quick note).

## Anti-goals (would make it a failure even if it works)

- Any trace of the timer in the interface while the extension is off: no button, no script, no empty space.
- A timer that loses or gains time on reload, on switching tabs or after the computer sleeps.
- Two comments for one finished focus session (for example with two tabs open).
- A timer that interrupts: no panel opening by itself, no sound unless the owner turned it on, no motion with reduced
  motion or "Motion: less".

## Constraints

- `AGENTS.md`: tokens from `DESIGN.md` only; every visible string in `src/i18n/en.json` and `src/i18n/tr.json`;
  a CHANGELOG `[Unreleased]` line; no private names anywhere.
- Motion follows `DESIGN.md` → Motion: `transform` and `opacity` only, `duration-quick`/`duration-fast`, token
  easings, nothing with `prefers-reduced-motion: reduce` or "Motion: less".
- Keyboard usable throughout; visible focus; works at 375 px.
- Existing `features` (Change trail, Change content, Live updates, Mentions) default to **on**, and the settings state
  in `core/settings.mjs` assumes exactly four of them. Extensions therefore do **not** go into `features`.

## Approaches considered

1. **Browser-only timer, state in `localStorage`, comment through the existing card comment route.** Chosen. The
   state stores the moment the phase ends, not a counter, so reloads, tab switches and sleep do not change it. Server
   changes are limited to the setting and to handing the shell the card form token (see "Comment on the card").
2. **Timer kept on the server.** Ruled out in #33; a server restart would lose it, and it gains nothing for one owner
   in one browser.
3. **Service worker with background notifications.** Covers the "tab closed" case, which is out of scope, and adds a
   lot of moving parts.

## Design

### Extensions setting

- `config.json` gets an optional `extensions` object: `{ "pomodoro": true|false }`. Absent or missing key means off.
  Unknown keys are a validation error, as with `features`: a parallel `extensions(config)` validator in
  `core/config.mjs`, called from `validate()`.
- The change goes through the existing generic `setConfig` path in `core/settings.mjs`, as a new field
  `extensions` (in `FIELDS`, `FIELD_NAMES` and `digests`), like `language` or `leaseMinutes`: one `config.change`
  event naming the changed field, a revision check, and hand edits seen by the existing drift check. It does **not**
  touch `features` or `lastChange`; existing state files stay valid because a missing digest is baselined (as the
  code already does for fields added later).
- Pages read it through a new `Astro.locals.settings.extensions()`; when `settings` is missing or the read fails,
  every extension counts as **off** (the opposite of `liveUpdates`, on purpose).
- Settings page: a new section `extensions` after `features` (`src/components/settings-sections.mjs`), heading
  "Extensions" / "Eklentiler", subtitle "Optional add-ons. Off until you turn them on." /
  "İsteğe bağlı eklentiler. Sen açana kadar kapalı kalır.", one row per extension in the same switch row markup as
  Features (title, one-line description, on/off state, switch).
- Write: `POST /settings/extension` with `name`, `value` (`on`/`off`) and `revision`, guarded like
  `/settings/feature` (form token `settings`, revision check, actor `web:owner`), recorded as a configuration change
  event naming the extension. A CLI equivalent (`cairn config` or the existing settings command) is left to the
  builder if it is one line; otherwise not in this change.
- The setting belongs to the data folder (like Features), so it applies to every browser that opens the board. The
  timer's own state stays in each browser.

### Where the timer sits

```
                                   ┌──────────┐
                                   │ ⏱ 14:32  │   ← timer button (clock when idle)
                                   └──────────┘
                     [+ New card]  [✎ Quick note]
```

- The timer is **not** inside the "Quick add" region (`.quick-fabs`, `role="region"`), which holds only add actions.
  A new fixed wrapper holds the timer above that region, right-aligned so the timer sits directly above Quick note;
  the wrapper takes over the group's position and offsets (pinned rail, safe areas), so both move together. The timer
  has its own landmark label ("Pomodoro timer").
- On pages that hide the floating buttons (`quickNoteFab = false`), the timer is hidden too.
- Below 40rem the New card and Quick note buttons are icon-only; the timer button keeps its text (the time is its
  content) in the same height.

### The button (minimized state)

| Timer state | Button shows | Accessible name |
|---|---|---|
| No timer set | current time, `HH:MM` in the interface locale, updated on the minute | "Pomodoro timer, 14:32" |
| Focus running | "Focus 18:42" (`mm:ss`) | "Pomodoro timer, focus, 18 minutes left" |
| Break running | "Break 04:10" | same pattern |
| Paused | phase and time, with a pause mark | "…, paused" |
| Phase ended | "Focus done" / "Break done", highlighted | "…, focus done" |

- The visible time ticks each second while running; the accessible name is not a live region (no per-second
  announcements). Phase changes are announced once through the app toast.

### The panel (expanded state)

```
┌ Pomodoro ─────────────────────── [–] ┐
│  Focus                    18:42       │
│                                       │
│  Card   [ Add cards from any page ▾ ] │
│  Length (●) 25/5  ( ) 50/10  ( ) Own  │
│         Focus [25] min  Break [5] min │
│  ☑ Comment on the card when focus ends│
│  ☐ Play a sound when a phase ends     │
│                                       │
│  [ Pause ]  [ Reset ]                 │
└───────────────────────────────────────┘
```

- Clicking the button expands it into the panel, which grows from the button's corner (scale and opacity,
  `duration-fast`; instant with reduced motion). It is **not modal**: the page stays usable behind it.
- The minimize button (–) or Esc (while focus is inside the panel) collapses it; focus returns to the timer button.
  The open/minimized state is remembered across pages and reloads.
- Below 40rem the panel spans the screen width above the floating buttons.
- **Card**: a select listing cards in columns whose role is `todo` or `doing` (from `/api/board`, which returns each
  column's role; hidden columns excluded, so a Review column with role `doing` counts), grouped by column label, plus
  "No card".
  Loaded when the panel opens. A linked card that has since left those columns stays selected and shown by title.
- **Length**: presets 25/5 and 50/10, or Own with two number fields (focus 1–180 min, break 1–60 min). Lengths can be
  changed only while no timer runs (idle or after Reset); while running they are shown but disabled.
- **Comment on the card when focus ends**: available only with a card linked; on by default once a card is chosen.
- **Sound**: off by default; a short tone made with Web Audio, no audio file, no network.
- **Buttons**: Start focus / Pause / Resume / Reset; after a phase ends, "Start break" or "Start focus" replaces
  Start. Breaks never start on their own.

### Timer behaviour

```
idle ──Start focus──▶ focus ⇄ paused
                        │ time up
                        ▼
                   focus done ──Start break──▶ break ⇄ paused
                                                 │ time up
                                                 ▼
                                            break done ──Start focus──▶ focus …
Reset from any state ──▶ idle
```

- State in `localStorage` (key `cairn:pomodoro`): phase, `endsAt` (epoch ms) while running, `remainingMs` while
  paused, lengths, linked card id and title, comment and sound choices, panel open or minimized. Invalid or unknown
  stored data falls back to idle.
- All tabs show the same timer: they listen to the `storage` event.
- When a phase ends, whatever the tab was doing (hidden, asleep, closed and reopened later), the next tab that sees
  `endsAt` in the past moves the timer to "done". Exactly one tab does that transition and its side effects (toast,
  sound, comment): inside `navigator.locks.request('cairn-pomodoro', …)` the tab re-reads the state and acts only if
  that phase's completion id is not yet marked done, then marks it. The server listens on localhost, which is a
  secure context, so the lock API is available; without it (very old browser) the stored completion id alone guards,
  and the comment is skipped rather than risk a second one.
- The timer logic lives in a small module without DOM access, so it can be tested in Node.

### Comment on the card

- On a finished focus session with a linked card and the option on: `POST /cards/<id>/comment` with
  `text = "Pomodoro: 25 min focus"` / `"Pomodoro: 25 dk odak"` (the length that was set) and the card form token.
  The `card` form token today lives only in `server/cards.mjs` (`writes.token(cookie, 'card')`); expose it to pages
  through a new `locals` hook (like `Astro.locals.notes.token`) and render it on the timer only when the extension is
  on. The post follows the same fetch pattern as `src/scripts/card-dialog.js`: success is a same-origin redirect to
  `/cards/<id>#comments`; anything else is a failure. No new route, no JSON response.
- Success: the toast says "Focus done · comment added". Failure (card gone, server down; an archived card still
  takes the comment): the toast says the
  comment could not be added; the timer still moves on. No retry queue.

### Alerts

- Phase end: the button switches to its highlighted "done" look and the app toast says "Focus done. Time for a break."
  / "Break done." Sound only if turned on. The panel does not open by itself.
- **Desktop notification** (added 2026-12-11 at the owner's request): a panel option "Send a desktop notification
  when a phase ends" / "Bir aşama bitince masaüstüne bildirim gönder", off by default and stored in the timer state.
  Ticking it calls `Notification.requestPermission()`; if the answer is not `granted` the box unticks and a short hint
  says notifications are blocked in this browser. Already `denied` ⇒ the box is disabled with that hint. On phase end
  the one tab that handles it (the same lock as the comment) shows `new Notification(title, { body, tag:
  'cairn-pomodoro' })` with the same text as the toast; clicking it focuses that tab. Works while a Cairnboard tab is
  open, also in the background; nothing when every tab is closed. The site runs on `*.cairnboard.localhost`, a secure
  context, so the API is available; without `Notification` in the browser the option is hidden.

## Files likely touched

`core/config.mjs`, `core/settings.mjs`, `server/settings.mjs`, `server/guard.mjs` (write path),
`server/cards.mjs` and the place that fills `Astro.locals` (card token, extensions read),
`src/components/settings-sections.mjs`, `src/components/SettingsPanel.astro`, `src/layouts/AppShell.astro`,
new `src/components/PomodoroTimer.astro`, new `src/scripts/pomodoro.js` and `src/scripts/pomodoro-state.js`,
`src/styles/app.css`, `src/i18n/en.json`, `src/i18n/tr.json`, `docs/settings.md`, `docs/web-interface.md`,
`CHANGELOG.md`, `ROADMAP.md` (Now entry), tests.

## Tests

- Extension off: no timer button, no timer script, no extra markup on any page; Settings shows the row as off.
- Extension on/off through the form, with the revision check and the configuration event.
- State module: start, pause, resume, reset, phase end, lengths, invalid stored data.
- Browser (headless shell, fake clock): idle clock shows the time; start and minimize show the countdown; reload keeps
  it; phase end shows done and a toast; one comment is written with two tabs open; Esc and minimize return focus;
  375 px layout; reduced motion has no transition.

## Left to the builder

- Exact markup and class names, icon choice, and how the group stacks the timer above the row.
- Whether a one-line CLI switch for extensions fits the existing settings command.
- Wording of strings beyond those given here, in both languages.
