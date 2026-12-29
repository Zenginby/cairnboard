# Pomodoro workspace


Enable **Pomodoro workspace** under **Features** on Settings. The `extensions.focusWorkspace` switch defaults to off.
The existing compact Pomodoro remains available when the workspace is disabled.
Turning it off cancels the active timer, including in other open tabs when browser storage is available.

The workspace keeps timer state, theme choices, and hidden task/project IDs in browser storage, scoped to an opaque
identifier for the data folder. It does not store task titles, note bodies, search text or authentication tokens.
Filters and project visibility only change this browser view; cards and board columns are untouched.
Comments, sound, desktop notifications and automatic phase transitions are off by default.
Comments use the existing protected card form, after checking the current folder and card again, and are never retried
automatically. A closed browser cannot deliver an alert: the deadline is reconciled when a page is opened again.
Desktop notifications need both browser permission and the operating system's notification permission.
The sound setting includes a three-strike local bell, volume, and a test button. After a page reload, the first
interaction unlocks audio again; an inline status explains if audio is blocked or muted. When several tabs are open,
a ready tab can ring for another tab's completion, with a shared lock preventing duplicate bells.
On macOS, allow Google Chrome under System Settings → Notifications and select a banner/alert style; Focus can
suppress delivery even when the browser permission is granted. A test request is not proof of system delivery.

The Pomodoro page places today's plan on the left, the dial in the center, and the task list on the right. The list is
grouped by board column, cards in progress first, and shows five tasks per column until **Show more** is pressed.
**Add to today** puts a task in the plan immediately. Both side panels hide while any phase is running and return
on pause, reset/cancellation or completion, respecting the saved manual panel visibility preference. Small screens
stack the dial, plan and library. The plan has no visible date heading or refresh control.
Starting or resuming a phase also hides the rest of the page: only the background and a small box with the dial, the
time left and **Pause** stay (on a break also **Skip break**). Pause, or a phase that ends without the next one
starting, brings the page back. Esc or **Back** returns to the page while the timer keeps running, and the mountain
button in the header shows only the timer again. **Show only the timer while it runs** in the timer settings turns the
automatic opening off.
**Timer settings** below the dial opens timer preferences, including the option to hide the task panels; the header's
settings icon opens the app settings. Search stays visible; sorting, the project, status and priority filters and
project visibility open with the **Filter** button. Active filters show as chips that can be removed one by one.
Task-row navigation and hiding buttons, the separate current-task/series summary and task dragging are omitted.

**Today's plan** is separate from persistent filters. Press a task in the plan to open its options: a target of 1–24
Pomodoros, complete, move up and remove. Unless a phase is running or paused, this also puts an open task on the timer;
a completed or unavailable task cannot be chosen. The first task added goes on the timer by itself. A completed linked
focus increments that day's count once; pauses, resets and breaks do not. A session crossing midnight counts toward its
start day.
Reaching a target turns the plan item green. After the break, the next focus stays on that task while it has a remaining
allocation, then selects the next unfinished task in plan order. The first planned task is selected on start if none
is linked. Automatic phase transitions use the same queue, and no further focus starts when every target is filled.
**Skip break** starts the next planned focus immediately, before starting a break or during a running or paused
short or long break. Skipping never adds a completed focus or changes a task's progress.
**Complete card** asks before moving the real card into the first visible done column; cancelling the dialog changes
nothing. Completing a card during a paused focus cancels that unfinished session without adding a completed Pomodoro.
Completed cards remain in the plan with a separate status and are skipped by the queue. The protected card write
checks the data folder again; failures are reported without automatic retries.
Tasks of hidden projects remain in the daily plan until removed explicitly. A new local calendar day starts empty; old
plans do not carry over automatically. The last seven planned dates are retained in scoped browser storage as IDs,
order,
targets, completion counts and availability flags.
Closing the browser or clearing its storage removes or interrupts browser-only capabilities; there is no cloud sync.
