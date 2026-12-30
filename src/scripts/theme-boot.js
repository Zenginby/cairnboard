(() => {
  const root = document.documentElement;
  let saved, glass, rail, sceneMotion;
  try {
    saved = localStorage.getItem('cairn-mode');
    glass = localStorage.getItem('cairn-glass');
    rail = localStorage.getItem('cairn-pinned-rail');
    sceneMotion = localStorage.getItem('cairn-scene-motion');
  } catch { /* Storage may be unavailable. */ }
  root.dataset.mode = saved === 'light' || saved === 'dark' ? saved
    : matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  // Glass themes fall back to opaque surfaces when the reader asks for less transparency or more contrast, unless
  // they chose glass on or off in Settings (glass-choice.js). Read here rather than in a media query so engines
  // that do not know the feature still get glass.
  const plain = matchMedia('(prefers-reduced-transparency: reduce), (prefers-contrast: more)');
  root.dataset.glass = glass === 'on' || glass === 'off' ? glass : plain.matches ? 'off' : 'on';
  // The Cam scene drifts unless the reader asks their system for less motion, or chose on or off in Settings
  // (scene-motion-choice.js). Without this script the scene stands still.
  root.dataset.sceneMotion = sceneMotion === 'on' || sceneMotion === 'off' ? sceneMotion
    : matchMedia('(prefers-reduced-motion: reduce)').matches ? 'off' : 'on';
  // Every scene layer's turn divides one hour, so this one delay puts them all where the clock says and the clouds do
  // not jump back when a page opens. It is set again when the motion starts later (switched on in Settings).
  const setSceneClock = () => root.style.setProperty('--scene-clock', `${-(Date.now() % 3_600_000) || 0}ms`);
  setSceneClock();
  addEventListener('animationstart', (event) => {
    if (event.target.classList?.contains('scene-clouds-far')) setSceneClock();
  });
  root.dataset.pinnedRail = rail === 'closed' ? 'closed' : 'open';
  // Opening a page is a cross-document view transition (app.css). Both pages mark the root while it runs, so the app
  // bar is named only then; a page restored without one (back and forward cache) clears a mark left behind.
  // "Motion: less" skips the transition entirely, so the UA's own group animation never runs either.
  addEventListener('pageswap', (event) => {
    if (root.dataset.motion === 'less') { event.viewTransition?.skipTransition(); return; }
    if (event.viewTransition) root.dataset.pageNav = '';
  });
  addEventListener('pagereveal', (event) => {
    const transition = event.viewTransition;
    // The browser may give the transition up, for example when the page was drawn before it could start: no error then.
    transition?.ready.catch(() => {});
    if (!transition || root.dataset.motion === 'less') {
      delete root.dataset.pageNav;
      transition?.skipTransition();
      return;
    }
    root.dataset.pageNav = '';
    const done = () => { delete root.dataset.pageNav; };
    transition.finished.then(done, done);
  });
})();
