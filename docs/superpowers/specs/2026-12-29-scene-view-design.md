# Scene view: only the background, or only the timer

Status: shipped (#280); approved 2026-12-29, with a smaller timer than in the first trial.

## Why

The Cam scene is worth looking at, but the boxes cover most of it, and while a Pomodoro runs the app bar and the timer's
own controls still ask for attention.

## Approaches

| Approach | Trade-off |
|---|---|
| **Hide everything on the same page (picked)** | Smooth, and nothing is unloaded: typed text and the scroll position stay |
| A page of its own | Typed text can be lost, and the timer would be built twice |
| The browser's full screen | Hides the tabs too, but the browser's own change of size interrupts the fade |

## Behavior

- A button beside the theme button hides everything except the scene. Esc, a click anywhere or the **Back** button
  brings the page back as it was. Back shows when the view opens and whenever the pointer moves or a key is pressed,
  and fades away after a short rest. A narrow phone screen has no room for the button.
- On the Pomodoro page the timer opens the same view by itself when a phase starts or resumes: a small box with the
  dial, the time left, when it ends and **Pause** (on a break also **Skip break**). It closes when the timer is paused
  or reset or a phase ends without the next one starting.
- Esc or Back leaves the view while the timer keeps running; the button in the app bar opens it again. A click on the
  scene does not, so a stray click cannot end it.
- **Show only the timer while it runs** in the timer settings turns the automatic opening off. It is on by default.
- Opening a page never starts in this view.

## How

- `data-scene-view="scene"` or `"timer"` on the root; CSS hides the rest with `visibility`, which also takes it out of
  the tab order and the accessibility tree. Dialogs stay usable (⌘K, new card, notes).
- The change is a view transition: the page fades over the unchanged scene, and the timer box, dial and time move and
  shrink as shared elements. With reduced motion, "Motion: less" or without view transitions it happens at once.

## Not included

Full screen, a cursor that hides, and the compact timer panel that other pages show when the Pomodoro workspace is off.
