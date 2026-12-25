# Pomodoro workspace (Pomodoro)

The optional `/pomodoro` screen (Settings → Extensions → Pomodoro workspace, #209). It was built and merged before
this prototype existed. The plan, the dial and the settings are frozen from the screen as merged (#220); the task list
is the owner's new layout, decided on 2026-12-22 (#248), and the screen follows it.
Preview: `http://127.0.0.1:4391/prototypes/pomodoro/`.

- **Layout:** today's plan on the left, the dial in the centre, the grouped task list on the right
  (`--space-focus-column` and `--space-focus-table`). Below 1100px the dial sits on top with the plan and the list side
  by side; below 650px everything stacks. The page has a "Pomodoro" tab, and the tab shows the remaining time while a
  phase runs.
- **Dial:** clockwise from noon; one turn is one hour, and up to three coats of the same colour show 61–180 minutes. A
  click stays within the current hour; dragging winds on across noon. Keyboard: arrows ±1, Page Up/Down ±5, Home 1,
  End the phase's maximum. The minutes field and the 25, 40 and 50 presets set the same value. Odak, Mola and Uzun
  mola switch the phase while no phase runs.
- **Timer:** Odağı başlat, Duraklat, Devam et, Sayacı sıfırla. While a phase runs both side panels slide behind the
  dial (`--motion-duration-very-slow`, `--motion-ease-settle`), become inert and are hidden; they return on pause, reset
  or completion. A finished phase stops at 00:00 with "OTURUM TAMAMLANDI"; after a focus the selected task's count goes
  up and the button offers Molayı başlat (every fourth focus a long break). Molayı atla starts the next planned focus
  at once and never counts as a finished focus. Phases, presets and task selection are locked while a phase runs or
  is paused; presets only apply to Odak, and Mola and Uzun mola cap the dial at 60 and 90 minutes. When every planned
  target is reached the start button reads "Plan tamamlandı" and is disabled. The end time is shown while running.
- **Plan:** "Bugün" lists the day's tasks, one short row each: title, then "done/target pomodoro" and the project.
  "Bugüne ekle" in the task list adds a task. The timer's task is chosen only here: it carries a filled
  dot, a tint and the word "Sayaçta". With none chosen, the first task added becomes it, and a hint asks for a choice
  while the plan has open tasks. Removing the chosen task clears the choice, unless a phase is active.
  - Pressing a row puts its task on the timer (unless a phase is active) and opens its options; pressing it again
    closes them. One row is open at a time. The options are written out: the target (1–24, − and +), Kartı tamamla, Yukarı taşı and Bugünden
    çıkar. Kartı tamamla asks first; the row then reads "Kart tamamlandı" and leaves the timer.
  - A reached target reads "Hedef doldu" with a green dot. The heading's summary is "done/target pomodoro · minutes dk",
    where minutes is the planned targets times the focus length.
  - The panel is at most as wide as the timer and sits next to it, so the dial stays centred.
- **List:** only the search (title and project) stays in view. **Filtre** opens project, status, priority, sorting with
  a reverse button, project visibility and "Gizlenenleri göster". The button shows how many filters are on, and each
  one is a removable chip under the search while the panel is closed too; hidden projects share one chip
  ("2 proje gizli"), and sorting is not counted as a filter.
  - Cards are grouped by status: Sürüyor first, then Yapılacak, in board order unless another sorting is chosen. A
    group shows its first five tasks and "N görev daha göster"; opening moves focus to the first new task.
  - A row has the title, its project and priority in small text, and one action: "Bugüne ekle", which reads "✓ Bugün"
    once added and then removes it.
  - The count reads "n görev · m gizli"; an empty result offers Filtreleri temizle.
- **Settings dialog:** "Sayaç ayarları" under the timer opens it. Lengths, long-break interval and the two automatic
  switches drive the timer; dial and hand colour use the eight tones; "Görev panellerini gizle" hides both panels the
  same way a running phase does; Animasyon switches the panels' motion.
- **States:** dolu, boş, yükleniyor, hata, sayaç çalışıyor (a focus running with the panels hidden), 100 açık kart and uzun metin.
  The real page has no empty or loading state and shows the generic page error when the board cannot be read; the
  boş, yükleniyor and hata texts here follow the prototype convention. The page writes only through Kartı tamamla (completing a
  card), which asks first, so it has no locked or 409 conflict state.
- **Motion:** OS reduced motion, "Hareket: az" and Animasyon "Hareketi azalt" keep the panels' fade but drop their
  movement, and the hand moves without a transition.

## Not in the prototype

Sound, desktop notifications, the card comment and the cross-tab lock are browser capabilities of the real screen;
their controls (Bitişte ses çal, Ses seviyesi, Sesi dene, Masaüstü bildirimleri, Bildirimi dene, the card comment) are
shown, but nothing rings or is sent, and their status lines show one fixed text. Timer, plan and filters
stay in this page's memory; the real screen keeps them in browser storage scoped to the data folder. The Araçlar tab
appears as in the other prototypes; the real app shows it only when the data folder has tool snapshots.

## Data model

Tasks are the board's cards in a visible `todo` or `doing` column (`src/pages/pomodoro.astro`):
`{ id, title, role, status, priority, projectId, project }`, priority one of `urgent`, `important`, `low` or none.
The plan is `{ taskId, target, done }` per task, as in `src/scripts/focus-plan.js`; the fixture writes it as
`{ id, target, done }`. The fixture adds invented cards to the shared sample in `data.json`.
