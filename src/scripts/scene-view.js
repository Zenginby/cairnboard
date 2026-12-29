// Scene view: everything but the moving scene leaves the screen while the root has data-scene-view ("scene", or
// "timer" where the Pomodoro page keeps its timer; the rules are in app.css and focus-workspace.css). Nothing is
// unloaded, so typed text stays and the page comes back at the same scroll position.
const AWAKE_MS = 2500; // How long the Back button stays after the last movement.
const root = document.documentElement;
const opener = document.querySelector('[data-scene-view-open]');
const back = document.querySelector('[data-scene-view-close]');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const still = () => reduced.matches || root.dataset.motion === 'less'
  || Boolean(document.querySelector('[data-focus-motion="less"]'));
let view = null;
let origin = null;
let transition = null;
let rest;
let chooseView = () => 'scene';

export const sceneView = () => view;
/** Lets a page say which view the app bar's button opens. */
export function onSceneViewButton(choose) { chooseView = choose; }

// Runs the change inside a view transition; data-scene-swap names it for the CSS while it plays.
function swap(name, apply) {
  transition?.skipTransition();
  if (!document.startViewTransition || still()) { apply(); return; }
  root.dataset.sceneSwap = name;
  const active = transition = document.startViewTransition(apply);
  const done = () => {
    if (transition !== active) return;
    transition = null;
    delete root.dataset.sceneSwap;
  };
  active.ready.catch(() => { /* Skipped: the change itself has been applied. */ });
  active.finished.then(done, done);
}

function wake() {
  back.dataset.awake = '';
  clearTimeout(rest);
  rest = setTimeout(() => { delete back.dataset.awake; }, AWAKE_MS);
}

/** Focuses the first of `nodes` that takes it; a hidden, disabled or removed one does not. */
export const focusFirst = (nodes) => nodes.some((node) => {
  node?.focus({ preventScroll: true });
  return Boolean(node) && document.activeElement === node;
});

/** Opens the view; `apply` makes the page's own changes in the same step. */
export function openSceneView(next, apply = () => {}) {
  if (!back || view === next) { apply(); return; }
  if (!view) origin = { focus: document.activeElement, left: scrollX, top: scrollY };
  view = next;
  swap(`${next}-open`, () => {
    if (view !== next) { apply(); return; } // Closed again before the browser got here.
    root.dataset.sceneView = next;
    back.hidden = false;
    apply();
    wake();
    // The page may have moved focus to a control the view keeps.
    if (!document.activeElement?.checkVisibility?.({ visibilityProperty: true })
      || document.activeElement === document.body) back.focus({ preventScroll: true });
  });
}

/** Closes the view; `atOnce` for a shortcut that needs the page behind it right away. */
export function closeSceneView(apply = () => {}, atOnce = false) {
  if (!view) { apply(); return; }
  const { focus, left, top } = origin;
  const name = `${view}-close`;
  view = null;
  const show = () => {
    if (view) { apply(); return; }
    delete root.dataset.sceneView;
    back.hidden = true;
    clearTimeout(rest);
    apply();
    scrollTo({ left, top, behavior: 'instant' });
    if (document.activeElement !== back && document.activeElement !== document.body) return;
    // The button is not there on a narrow screen; the page itself then takes focus.
    focusFirst([focus === document.body ? null : focus, opener, document.querySelector('main')]);
  };
  if (atOnce) { transition?.skipTransition(); show(); } else swap(name, show);
}

if (opener && back) {
  opener.addEventListener('click', () => openSceneView(chooseView()));
  back.addEventListener('click', () => closeSceneView());
  for (const type of ['pointermove', 'pointerdown', 'keydown']) {
    document.addEventListener(type, () => { if (view) wake(); }, { passive: true });
  }
  document.addEventListener('click', (event) => {
    if (view === 'scene' && !event.target.closest?.('dialog, [data-scene-view-open]')) closeSceneView();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !view || event.defaultPrevented || document.querySelector('dialog[open]')) return;
    event.preventDefault();
    closeSceneView();
  });
}
