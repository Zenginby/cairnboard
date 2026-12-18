// Keep panels in their grid slots until they have slid behind the timer. CSS transitions can reverse in place.
export function createPanels(root) {
  const columns = root.querySelector('.focus-columns');
  const timer = root.querySelector('.focus-timer');
  const panels = [...root.querySelectorAll('[data-focus-plan], [data-focus-tasks]')];
  let hidden;
  let revision = 0;

  function position() {
    if (panels.some((panel) => panel.hidden)) return;
    for (const panel of panels) {
      const x = timer.offsetLeft + (timer.offsetWidth - panel.offsetWidth) / 2 - panel.offsetLeft;
      const y = timer.offsetTop - panel.offsetTop;
      panel.style.setProperty('--focus-panel-x', x + 'px');
      panel.style.setProperty('--focus-panel-y', y + 'px');
    }
  }

  function finish(version) {
    if (version !== revision) return;
    const animations = panels.flatMap((panel) => panel.getAnimations())
      .filter((animation) => animation.playState !== 'finished');
    if (animations.length) {
      // A resize or a motion preference change may replace a transition while it is in flight.
      void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => finish(version));
    } else if (hidden) {
      for (const panel of panels) panel.hidden = true;
      root.dataset.panelsCollapsed = 'true';
    }
  }

  const resize = new ResizeObserver(position);
  resize.observe(columns);

  return (hide) => {
    if (hide === hidden) return;
    const initial = hidden === undefined;
    hidden = hide;
    const version = ++revision;
    for (const panel of panels) {
      panel.inert = hide;
      panel.setAttribute('aria-hidden', String(hide));
    }
    if (initial) {
      root.dataset.tasksHidden = String(hide);
      root.dataset.panelsCollapsed = String(hide);
      for (const panel of panels) panel.hidden = hide;
      position();
      return;
    }
    if (!hide) {
      root.dataset.panelsCollapsed = 'false';
      for (const panel of panels) panel.hidden = false;
    }
    position();
    // Establish the tucked-away position before revealing panels restored from display:none.
    for (const panel of panels) getComputedStyle(panel).transform;
    root.dataset.tasksHidden = String(hide);
    finish(version);
  };
}
