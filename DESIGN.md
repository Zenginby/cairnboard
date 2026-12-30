---
version: alpha
name: Cairnboard Bento
description: Cairnboard Bento theme (light). Same token names as every other theme.
colors:
  canvas: "#f2f2f5"
  surface: "#ffffff"
  surface-inset: "#f5f5f8"
  surface-inset-2: "#ebebf0"
  line: "rgba(16, 16, 30, 0.09)"
  line-strong: "rgba(16, 16, 30, 0.16)"
  material: "rgba(242, 242, 245, 0.72)"
  pill-bg: "#e1e1e5"
  pill-indicator: "#ffffff"
  glass-surface: "#ffffff"
  glass-surface-inset: "#f5f5f8"
  glass-surface-inset-2: "#ebebf0"
  glass-material: "rgba(242, 242, 245, 0.72)"
  glass-pill-bg: "#e1e1e5"
  glass-pill-indicator: "#ffffff"
  glass-column: "#f5f5f8"
  glass-card: "#ffffff"
  glass-rim: "rgba(16, 16, 30, 0.09)"
  glass-highlight: "rgba(16, 16, 30, 0.09)"
  glass-row-hover: "#f5f5f8"
  text: "#1d1d1f"
  text-2: "#45454c"
  text-3: "#64646c"
  link: "#0060c0"
  focus: "#0071e3"
  focus-bg: "#e4effc"
  on-accent: "#ffffff"
  primary: "#0071e3"
  tone-1: "#6e6af0"
  tone-1-text: "#4a45c9"
  tone-1-bg: "#eeedfd"
  tone-2: "#1fa98f"
  tone-2-text: "#0b6b5a"
  tone-2-bg: "#e2f5f0"
  tone-3: "#f0a030"
  tone-3-text: "#8f4c00"
  tone-3-bg: "#fdf0dc"
  tone-4: "#1c9bd1"
  tone-4-text: "#0b5f86"
  tone-4-bg: "#e1f2fb"
  tone-5: "#c45aa8"
  tone-5-text: "#8a3a7a"
  tone-5-bg: "#f8e7f3"
  tone-6: "#d95060"
  tone-6-text: "#a3343f"
  tone-6-bg: "#fce8ea"
  tone-7: "#7a7f8e"
  tone-7-text: "#48506a"
  tone-7-bg: "#e8ebf3"
  tone-8: "#3c9a4a"
  tone-8-text: "#226b2e"
  tone-8-bg: "#e4f3e6"
  done: "#1a7340"
  done-bg: "#e3f4e9"
  doing: "#0060c0"
  doing-bg: "#e4effc"
  planned: "#5c5c66"
  planned-bg: "#ececf1"
  urgent: "#b3261e"
  urgent-bg: "#fde4e1"
  important: "#855400"
  important-bg: "#fff1c7"
  warning: "#8f5a00"
  warning-bg: "#fdf0dc"
  danger: "#b3261e"
  danger-bg: "#fce8e6"
typography:
  hero: { fontFamily: Atkinson Hyperlegible Next Variable, fontSize: 72px, fontWeight: 700,
    lineHeight: 1, letterSpacing: -0.0225em }
  page-title: { fontFamily: Atkinson Hyperlegible Next Variable, fontSize: 46.4px, fontWeight: 700,
    lineHeight: 1.06, letterSpacing: -0.015em }
  display: { fontFamily: Atkinson Hyperlegible Next Variable, fontSize: 32px, fontWeight: 650,
    lineHeight: 1.15, letterSpacing: -0.01em }
  stat: { fontFamily: Atkinson Hyperlegible Next Variable, fontSize: 28px, fontWeight: 700,
    lineHeight: 1.1, letterSpacing: -0.01em }
  project-title: { fontFamily: Atkinson Hyperlegible Next Variable, fontSize: 24px, fontWeight: 700,
    lineHeight: 1.1, letterSpacing: -0.0125em }
  title: { fontFamily: Atkinson Hyperlegible Next Variable, fontSize: 20px, fontWeight: 600,
    lineHeight: 1.3, letterSpacing: -0.005em }
  box-title: { fontFamily: Atkinson Hyperlegible Next Variable, fontSize: 19px, fontWeight: 650,
    lineHeight: 1.25, letterSpacing: -0.0075em }
  lead: { fontFamily: Atkinson Hyperlegible Next Variable, fontSize: 17px, fontWeight: 400, lineHeight: 1.6 }
  body: { fontFamily: Atkinson Hyperlegible Next Variable, fontSize: 16px, fontWeight: 400, lineHeight: 1.7 }
  row: { fontFamily: Atkinson Hyperlegible Next Variable, fontSize: 15.5px, fontWeight: 400, lineHeight: 1.5 }
  ui: { fontFamily: Atkinson Hyperlegible Next Variable, fontSize: 15px, fontWeight: 500, lineHeight: 1.4 }
  small: { fontFamily: Atkinson Hyperlegible Next Variable, fontSize: 14px, fontWeight: 400, lineHeight: 1.45 }
  label: { fontFamily: Atkinson Hyperlegible Next Variable, fontSize: 13px, fontWeight: 550, lineHeight: 1.3 }
  caption: { fontFamily: Atkinson Hyperlegible Next Variable, fontSize: 12px, fontWeight: 500, lineHeight: 1.3 }
  code: { fontFamily: ui-monospace, fontSize: 14px, fontWeight: 400, lineHeight: 1.6 }
rounded:
  xs: 6px
  sm: 12px
  md: 20px
  lg: 28px
  full: 999px
spacing:
  hairline: 1px
  2xs: 2px
  xs: 4px
  6: 6px
  sm: 8px
  10: 10px
  12: 12px
  14: 14px
  md: 16px
  18: 18px
  lg: 24px
  28: 28px
  xl: 40px
  content-max: 1080px
  page-max: 1152px
  overview-max: 1184px
  header-height: 56px
  header-height-wide: 68px
  nav-height: 48px
  search-width: 240px
  focus-dial: 360px
  focus-dial-small: 200px
  focus-column: 380px
  focus-table: 420px
  focus-dial-stroke: 6px
components:
  glass-box:
    backgroundColor: "{colors.glass-surface}"
    textColor: "{colors.text}"
  glass-box-secondary:
    backgroundColor: "{colors.glass-surface}"
    textColor: "{colors.text-2}"
  glass-box-muted:
    backgroundColor: "{colors.glass-surface}"
    textColor: "{colors.text-3}"
  glass-box-link:
    backgroundColor: "{colors.glass-surface}"
    textColor: "{colors.link}"
  glass-inset:
    backgroundColor: "{colors.glass-surface-inset}"
    textColor: "{colors.text}"
  glass-inset-muted:
    backgroundColor: "{colors.glass-surface-inset-2}"
    textColor: "{colors.text-3}"
  glass-header:
    backgroundColor: "{colors.glass-material}"
    textColor: "{colors.text}"
  glass-pill:
    backgroundColor: "{colors.glass-pill-bg}"
    textColor: "{colors.text}"
  glass-pill-active:
    backgroundColor: "{colors.glass-pill-indicator}"
    textColor: "{colors.text}"
  glass-column:
    backgroundColor: "{colors.glass-column}"
    textColor: "{colors.text-2}"
  glass-card:
    backgroundColor: "{colors.glass-card}"
    textColor: "{colors.text}"
  glass-card-muted:
    backgroundColor: "{colors.glass-card}"
    textColor: "{colors.text-3}"
  glass-row-hover-mark:
    backgroundColor: "{colors.glass-row-hover}"
  glass-rim-mark:
    backgroundColor: "{colors.glass-rim}"
  glass-highlight-mark:
    backgroundColor: "{colors.glass-highlight}"
  page:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.text}"
  page-muted:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.text-3}"
  box:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
  box-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text-2}"
  box-muted:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text-3}"
  box-link:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.link}"
  inset:
    backgroundColor: "{colors.surface-inset}"
    textColor: "{colors.text}"
  inset-muted:
    backgroundColor: "{colors.surface-inset-2}"
    textColor: "{colors.text-3}"
  button-primary:
    backgroundColor: "{colors.focus}"
    textColor: "{colors.on-accent}"
  selected:
    backgroundColor: "{colors.focus-bg}"
    textColor: "{colors.text}"
  tone-1-chip:
    backgroundColor: "{colors.tone-1-bg}"
    textColor: "{colors.tone-1-text}"
  tone-2-chip:
    backgroundColor: "{colors.tone-2-bg}"
    textColor: "{colors.tone-2-text}"
  tone-3-chip:
    backgroundColor: "{colors.tone-3-bg}"
    textColor: "{colors.tone-3-text}"
  tone-4-chip:
    backgroundColor: "{colors.tone-4-bg}"
    textColor: "{colors.tone-4-text}"
  tone-5-chip:
    backgroundColor: "{colors.tone-5-bg}"
    textColor: "{colors.tone-5-text}"
  tone-6-chip:
    backgroundColor: "{colors.tone-6-bg}"
    textColor: "{colors.tone-6-text}"
  tone-7-chip:
    backgroundColor: "{colors.tone-7-bg}"
    textColor: "{colors.tone-7-text}"
  tone-8-chip:
    backgroundColor: "{colors.tone-8-bg}"
    textColor: "{colors.tone-8-text}"
  done-chip:
    backgroundColor: "{colors.done-bg}"
    textColor: "{colors.done}"
  doing-chip:
    backgroundColor: "{colors.doing-bg}"
    textColor: "{colors.doing}"
  planned-chip:
    backgroundColor: "{colors.planned-bg}"
    textColor: "{colors.planned}"
  urgent-chip:
    backgroundColor: "{colors.urgent-bg}"
    textColor: "{colors.urgent}"
  important-chip:
    backgroundColor: "{colors.important-bg}"
    textColor: "{colors.important}"
  warning-chip:
    backgroundColor: "{colors.warning-bg}"
    textColor: "{colors.warning}"
  danger-chip:
    backgroundColor: "{colors.danger-bg}"
    textColor: "{colors.danger}"
  pill:
    backgroundColor: "{colors.pill-bg}"
    textColor: "{colors.text}"
  pill-active:
    backgroundColor: "{colors.pill-indicator}"
    textColor: "{colors.text}"
  header:
    backgroundColor: "{colors.material}"
    textColor: "{colors.text}"
  tone-1-mark:
    backgroundColor: "{colors.tone-1}"
  tone-2-mark:
    backgroundColor: "{colors.tone-2}"
  tone-3-mark:
    backgroundColor: "{colors.tone-3}"
  tone-4-mark:
    backgroundColor: "{colors.tone-4}"
  tone-5-mark:
    backgroundColor: "{colors.tone-5}"
  tone-6-mark:
    backgroundColor: "{colors.tone-6}"
  tone-7-mark:
    backgroundColor: "{colors.tone-7}"
  tone-8-mark:
    backgroundColor: "{colors.tone-8}"
  divider:
    backgroundColor: "{colors.line}"
  divider-strong:
    backgroundColor: "{colors.line-strong}"
---
# Cairnboard

## Overview

Cairnboard's look is called **Bento**: a light grey canvas, white boxes with large rounded corners, one soft tone per
project and Atkinson Hyperlegible Next for all text. Chrome around the content is quiet (low-contrast lines and
pills); content itself is high-contrast and easy to read. Boxes are used on overview screens (home, projects, project
cover); document pages are plain surfaces with no box inside a box.

Themes: a theme is a family with a light and a dark palette. This file is the light palette of the default family,
Bento. Every other palette lives in `design/themes/<family>.md` (light) or `design/themes/<family>-dark.md` (dark)
with exactly the same color token names and is linted on its own. Families: `bento`, `paper` (warm) and `graphite`
(cool grey). The page picks a family with `data-theme` and a mode with `data-mode` (`light`, `dark`, or absent to
follow the system). A theme changes colors and shadows only. Shape, spacing, typography and motion are defined here
and nowhere else.

## Colors

Neutral surfaces step from `canvas` (page) to `surface` (box) to `surface-inset` and `surface-inset-2` (wells inside a
box). Text has three levels: `text`, `text-2` for secondary copy, `text-3` for metadata. `focus` is the single accent:
links, the focus ring, the primary button and the selected state. Projects get one of eight tones (`tone-1` … `tone-8`),
each with a drawing color, a text color (`-text`) and a soft fill (`-bg`); tones are assigned by project order and
never carry meaning on their own. Status colors (`done`, `doing`, `planned`, `urgent`, `important`, `warning`,
`danger`) are always shown with a word, never by color alone.

Glass layers (`glass-surface`, `glass-surface-inset`, `glass-surface-inset-2`, `glass-material`, `glass-pill-bg`,
`glass-pill-indicator`, `glass-column`, `glass-card`, `glass-row-hover`, with `glass-rim` and `glass-highlight` for
the edge light) exist in every theme. In an opaque theme they repeat the plain tokens; in the Cam theme they are
translucent and sit over the theme's scene (`src/styles/scene/`, a base image and its cloud, water, mist and star
layers, built by `npm run design:scene`, and a frosted copy of the base built by `npm run design:frost`), while the
plain tokens keep the opaque fallback for missing backdrop blur, reduced transparency and more contrast.

## Copy

- Address the reader as "sen" in Turkish, including accessible labels.
- Use a verb and an explicit object for action buttons ("Kartı ekle", "Notu kaydet").
- Write empty, loading and error messages for the specific screen; give one clear next action.
- State what the screen knows; avoid slogans and promotional copy.
- Use varied, plausible fictional data; never use "örnek", "demo" or "acme" as sample content.

## Typography

Atkinson Hyperlegible Next (variable) for everything except code: its letters and digits are drawn to be told apart
(`I l 1`, `O 0`, `B 8`). `src/styles/fonts.css` scales it with `size-adjust` because its lower case is smaller than
most interface fonts. Body text is 16px with a 1.7 line height; labels are 13px and slightly heavier. Headings use
tighter letter spacing. Numbers in tables and counters use tabular figures.

## Layout

A 16px base gap between boxes; 24px padding inside large boxes and 16px inside small ones. Content width for prose is
46rem. At 375px the side gutter is 16px and nothing scrolls horizontally except the board.

On a phone the app bar shows the mark without the name, so all its buttons fit beside it. A phone held sideways (at
least 35rem wide and up to 30rem tall) gets one row: mark, tabs, buttons. Its floating buttons are round and sit at the
bottom edge, in one row with the timer.

## Elevation & Depth

Boxes sit on the canvas with a very soft two-layer shadow; a hovered or lifted box uses the raised shadow. In dark
themes the shadow becomes a 1px light outline.

```yaml
shadow-box: 0 1px 2px rgba(16, 16, 30, 0.04), 0 8px 24px rgba(16, 16, 30, 0.06)
shadow-box-raised: 0 2px 4px rgba(16, 16, 30, 0.05), 0 18px 40px rgba(16, 16, 30, 0.1)
shadow-indicator: 0 1px 3px rgba(0, 0, 0, 0.12)
```

## Shapes

`lg` (28px) for hero boxes, `md` (20px) for regular boxes and cards, `sm` (12px) for inputs, menus and small cards,
`full` for pills and badges.

## Motion

Motion explains where something came from or confirms that an action happened; it is never decoration. Movement
uses only `transform` and `opacity`. Besides those, these properties may transition, always with `duration-quick` or
`duration-fast` and a token easing:

- **Colour on state change:** `color`, `background-color`, `border-color`, `fill`, `stroke` and
  `text-decoration-color` on hover, focus, selection, pin, "stuck" toolbars and scrolled headers.
- **Shadow on lift:** a box's shadow changes with `ease-default` while it lifts on hover (`distance-lift`,
  `distance-lift-card`, `scale-hover`); the same for a dragged card's ghost.
- **Soft focus:** `filter` with `blur-small` (or `saturate-material`) as a short fade on entering or leaving
  elements: toasts, menus, pickers, a sticky toolbar becoming stuck, a column header while its column collapses.
- **Collapse:** a column or panel animates `grid-template-rows` from `0fr` to `1fr`.
- **Drawing:** the tab pill's `background-size`, and `stroke-dashoffset` for a check mark or ring drawing itself.
- **Theme reveal:** `clip-path`, described below.

Layout properties (`width`, `height`, `top`, `left`, `margin`, `padding`, `inset`, `font-size`) never animate. The
header material's `blur-material` and `saturate-material` stay a static backdrop filter. Every animation can be
interrupted (transitions, not keyframes, for state changes; the project stones below are scripted instead, and a new
change starts from the number on screen).
Closing is one step shorter than opening and uses `ease-out`. Things opened by keyboard shortcut appear without
animation. Stagger is used only on first load, at most `stagger-max-items` items, and in the wave
below. With `prefers-reduced-motion: reduce` or the "Motion: less" setting, movement (`transform`, `grid-template-rows`,
`background-size`, `stroke-dashoffset`, `clip-path`) is removed; only short opacity and colour fades remain, and blur is
dropped. `ease-spring` and `ease-spring-bouncy` fall back to `ease-spring-fallback` where `linear()` is not supported.
Opening a page fades the new page in over the old one with `duration-quick` and `ease-out`
(a cross-document view transition: opacity only, the app bar is the one named element and only while it runs, so it
stays still); with reduced motion or "Motion: less" content swaps instantly. Besides that, only the tab pill slides
and a home box may grow into its page title. Never give long content a view-transition name.
The scene view hides the page and leaves only the scene, or on the Pomodoro page the scene and a small timer
(a view transition: the page fades out with `duration-slow` and back in with `duration-medium`, both `ease-out`, over a
scene that never dims). The timer box, dial and time are the named elements and only while it runs; they change size
as pictures with `duration-very-slow` and `ease-settle`, and return with `duration-slow` and `ease-out`. With reduced
motion, "Motion: less" or the timer's own "Less motion" it switches at once.
Theme changes reveal the new palette as a circle growing from the control that changed it (a view transition on
the root, `clip-path` from radius 0 to the farthest corner, `duration-theme-reveal` with `ease-out-quart`). During it nothing else transitions, and without view
transition support, with reduced motion or with "Motion: less" the theme changes instantly.

The scene is drawn at two screen pixels per scene pixel, and a larger window shows more of it: more hills and lake to
the sides, more sky and meadow above and below. It only grows past 2560px wide or 1920px tall. On a phone, upright or
sideways, it is drawn at one screen pixel per scene pixel, so the mountains, the lake and the cairn are in view.

The ambient scene behind a glass theme is one of two places where a finished page keeps repeating an animation. Its
clouds and mist drift sideways in steps finer than a scene pixel (one full turn per `duration-scene-drift-near` for the
near clouds and `duration-scene-drift` for the rest; `ease-scene-drift-near`, `-far` and `ease-scene-mist` take 12, 6
and 4 steps a second), and the lake and the night stars each play eight drawn frames (`duration-scene-water`,
`duration-scene-stars`, `ease-scene-frames`, no fade). By day a few far birds cross once per `duration-scene-birds`.
Everything slides
`background-position`: a transform would land between pixels and blur the picture. All steps fall on the same twelfth
of a second, so the layers repaint together, and each duration divides one hour, so `--scene-clock` (set from the time
by `theme-boot.js`) lets a new page pick the scene up where the last one left it. On touch screens, where every large
box blurs live, the lake and stars stand still, no birds pass and the clouds and mist take about one whole-pixel step a
second (`ease-scene-drift`). Apart from the birds nothing slides faster than 3 scene pixels a second, nothing flashes,
and nothing in front of the scene moves with it. It runs only with `data-scene-motion="on"`: the reader's "Background
motion" choice in Settings, which follows the system's reduced motion unless they pick on or off. "Motion: less" always
stops it. When it is off the scene is the same picture, standing still.

The second is the wave along project stones on Home and Projects: a project whose stones move is being worked on.
Every `duration-wave` one timer starts a short lift along the laid stones, in the scene's beat of twelve steps a
second (`duration-wave-step`). Only boxes in view with a card in progress and a finished one take part, and the page
rests between waves.
A box settling on arrival or showing a change skips the wave. It stops while the tab is hidden, with reduced motion,
with "Motion: less" and with "Background motion" off: a movement without an end needs a switch in the app.

```yaml
duration-stagger: 40ms
duration-press: 120ms
duration-quick: 150ms
duration-fast: 250ms
duration-medium: 350ms
duration-slow: 400ms
duration-very-slow: 500ms
duration-highlight: 700ms
duration-theme-reveal: 800ms
duration-pulse: 2400ms
duration-wave: 4800ms
duration-wave-step: 83ms
duration-scene-water: 2000ms
duration-scene-stars: 6000ms
duration-scene-birds: 200000ms
duration-scene-drift-near: 600000ms
duration-scene-drift: 1200000ms
stagger-max-items: 5
ease-smooth-out: cubic-bezier(0.22, 1, 0.36, 1)
ease-out: ease-out
ease-in-out: ease-in-out
ease-default: ease
ease-settle: cubic-bezier(0.15, 1, 0.3, 1)
ease-out-quart: cubic-bezier(0.25, 1, 0.5, 1)
ease-spring: linear(0, 0.038, 0.125, 0.233, 0.345, 0.451, 0.547, 0.63, 0.701, 0.76, 0.809, 0.849, 0.881, 0.906, 0.927, 0.943, 0.956, 0.966, 0.973, 0.979, 0.984, 0.988, 0.991, 0.993, 1)
ease-spring-bouncy: linear(0, 0.051, 0.17, 0.319, 0.471, 0.611, 0.73, 0.826, 0.899, 0.952, 0.988, 1.01, 1.023, 1.028, 1.028, 1.026, 1.022, 1.018, 1.013, 1.01, 1.007, 1.004, 1.002, 1.001, 1)
ease-spring-fallback: cubic-bezier(0.22, 1, 0.36, 1)
ease-scene-drift: steps(1280)
ease-scene-drift-near: steps(7200)
ease-scene-drift-far: steps(7200)
ease-scene-mist: steps(4800)
ease-scene-birds: steps(1200)
ease-scene-frames: steps(8, jump-none)
ease-wave-step: steps(1, jump-end)
distance-lift-card: 2px
distance-lift: 3px
distance-micro: 4px
distance-base: 8px
distance-medium: 12px
scale-press: 0.97
scale-press-box: 0.98
scale-hover: 1.012
scale-enter: 0.96
blur-small: 2px
blur-medium: 3px
blur-large: 8px
blur-edge: 14px
blur-material: 20px
saturate-material: 180%
```

Drag and drop on the board: the card's old place drops to 40% opacity, a 2px line marks the drop point, the dropped
card settles with FLIP over `duration-fast` and `ease-settle`, then its background glows for `duration-highlight`.
Every card also has a "Move…" menu (WCAG 2.5.7), and each move is announced in one persistent `aria-live` region.

## Components

Boxes (`box`), wells (`inset`), pills, badges, the primary button, tone chips and status chips are defined in the
front matter so their contrast is checked in every theme.

### Board card

- Keep the work above the request, in one card. Press the upper part or the request to open the card.
- First line: project mark and name, then topic if present and it fits, then update time if known.
  Keep the heading on one line and truncate long names. On the agent board use the assignee in place of the project
  and show claim ended after the name when the lease lapses, with the lease end time in the tooltip.
- Title at body size, preceded by Urgent or Important in its status color. Low stays in the priority filter.
  Shorten a matching project or agent prefix only if a title remains. Show a trailing issue number quietly.
- Show one status line when there is text: Now for Doing (two lines, one with a request), Next for other unfinished
  cards without a request. Finished cards omit it and have quieter titles. Agent cards show the last comment instead.
- Last line: grouped column name, assignee and ended claim, or agent elapsed time, then acceptance count, as available.
  Agent elapsed time says took when the clock has stopped and running for while it runs.
- The lower part appears only for an unanswered owner request, using the waiting page's rule.
  Reserve `warning-bg` and `warning` on the board for Needs you and its filter. Use the waiting fallback for a missing
  question. Keep the request text outside the card link in the markup, limited to five lines unless Needs you is active.
- Suggested answers are links outside the card link, opening the card with an editable draft. Multiple-choice requests
  offer See the options. Omit answers without choices, CSRF or a card ID. Only Send answer sends an answer.
- The toolbar and column headers share one Needs you filter state, counts following search, project and priority.
  Topic selection limits the board before filtering. Keep the toolbar toggle while active, even at zero.
  Clear filters turns it off, live updates keep it, and empty columns explain the active filter.
- Answer, archive, restore and Needs you controls are at least 36px high, 44px on touch. Smallest text is 12px.
  Archive and Restore replace the time on hover or focus and remain visible below the card text on touch.
- Drag the whole card, from either part, including both in the ghost. Answer and archive controls never start a drag.
  Keep keyboard moves and the full-card focus ring. Keep forms outside the card link. Without scripts, card links,
  answer links and archive forms still work.
  The agent board and archive have no Needs you filter or request part.

### Home

- Put owner requests first after the date, overall card counts and away line, then projects and what happened.
  Counts cover the owner's board even for projects hidden on Home.
- Above 64rem, projects and agents share the left column and the journal sits at the right. Below, stack projects,
  agents and journal in that order. Research, recent notes and Pinned follow; omit empty lists.
- Up to three request tiles show one line each: project mark, Urgent or Important if applicable, and question.
  Choose by priority, giving a different project a tile first within a priority.
- Open one tile at a time in place, below the row or directly below its tile on a phone. Show its title on the tile.
  Use the warm bridge with `color-warning-bg` over `color-glass-card`; keep focus on the pressed button.
- Next requests opens the next four rows, with a link to the rest. Each row may open independently.
  Keep open requests on live updates; without scripts, show the panels.
- Show the full question, suggested answers, Now, Next, assignee and claim state, acceptance count and Open card
  where available. Answer links follow the board card rule; send answers from the card or waiting page.
- Show In progress now only when nothing waits and no shown project box already names the newest doing card.
- The away line names failures and counts other changes. Open for details; dismiss it open or closed. Hide during first
  steps, initial automatic loading or no changes. Show first visit, retry, lookback and trail-off states.
- The five-week calendar uses four increasing steps from `color-tone-1-bg` through mixes with `color-tone-1` to
  `color-tone-1-text`. Use the last 12 weeks' recorded-day quartiles, or cuts of 2, 5 and 9 jobs with fewer than 8 days.
- Use `color-tone-1-text`, `color-text` and `color-canvas` for the numbers on successively stronger fills: at least
  4.5:1 contrast. Unrecorded days are outlined, future days unfilled and today has a `color-focus` ring.
- Link recorded days, including zero-job days, and tell the date and job count (or that it has an entry) on hover, on
  focus and to screen readers. Show the two newest recorded days below, up to six jobs each.
- Show at most six agent jobs, running first, with last comment, elapsed time or ended claim and last update.
- Use the date as `h1`, section titles as `h2` and item headings as `h3`. End linked headings with a `quiet-link`.
- Cam keeps text off the scene: the heading, requests, projects heading and shelf are panels only in that theme.

### Project box

- Use the same box on Home and Projects, with equal-width columns and the featured project first on Home.
- Name at the left and localized percent at the right in `project-ink`. Ten stones each represent ten percent,
  with partial fill and three shades of `project-tone` mixed with `project-ink` and `project-wash`.
- Count only cards in visible columns. Show done/total, then in progress or, if none, up next.
  Show Needs you with its count in `color-warning` when positive; project boxes offer no answer controls.
- On Home name the newest doing card without a request, else the next such to-do card, last journal job or description.
  On Projects show description, status and last job.
- Round the share within 1–99 unless none or all are done: 199 of 200 is 99%. Without cards, show a dash,
  pale stones and No cards yet. Label the row of stones with the done count, total and percentage.
- Settle laid stones and count up once per tab when session memory is available and the script starts promptly.
  On a changed share fill or empty the affected stones and update the number; hop only on an increase.
- Wave only along laid stones in visible boxes with work in progress, and not with Background motion off. Timing and
  hidden tabs are as in Motion. With reduced motion the stones stay still and a changed number may fade.

## Do's and Don'ts

- Do read colors, spacing, radii, durations and easings only from `tokens.css`; add a token here before using a new value.
- Do show status with a word as well as a color.
- Don't put text on a translucent color other than a `glass-*` layer; the design.md contrast lint reads alpha as
  opaque, so glass text pairs are checked by `test/glass-contrast.test.mjs` over every scene color. Text never sits
  on the bare scene.
- Do keep focus rings visible: 2px ring, 2px offset, at least 3:1 against the surface.
- Don't animate layout properties (width, height, top, left) or start anything from `scale(0)`.
- Don't put a box inside a box on document pages.
- Don't add theme-specific shapes or motion; a theme is colors and shadows only. The one exception is Cam's
  `src/styles/glass.css`: the scene layer and its slow drift, glass boxes drawn as their tint over the scene's frosted
  copy (live backdrop blur stays on the app bar, dialogs and small floating items, because a blur per large box is
  too slow where the browser composites in software), edge light, glass bands that keep text off the scene, and its
  chevron links. It switches glass on only with `data-glass="on"` (set by `theme-boot.js` from
  the reader's Settings choice, or from their system's reduced transparency and contrast) and where backdrop blur is
  supported.
