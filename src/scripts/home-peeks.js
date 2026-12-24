// Opening or closing a Home summary card can move it to another row: scroll by the same distance, so the pressed
// heading stays under the pointer (or the keyboard focus). The browser's own scroll anchoring is off meanwhile, or
// both would move the page.
const page = document.documentElement;
document.addEventListener('click', (event) => {
  const trigger = event.target instanceof Element ? event.target.closest('.home-peek-trigger') : null;
  if (!trigger) return;
  const before = trigger.getBoundingClientRect().top;
  page.style.overflowAnchor = 'none';
  requestAnimationFrame(() => {
    const moved = trigger.getBoundingClientRect().top - before;
    if (moved) window.scrollBy({ top: moved, behavior: 'instant' });
    requestAnimationFrame(() => { page.style.overflowAnchor = ''; });
  });
});
