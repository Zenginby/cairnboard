const tileSelector = '.request-tile [data-live-expanded]';
const panelFor = (button) => document.getElementById(button.getAttribute('aria-controls'));
const isOpen = (button) => button.getAttribute('aria-expanded') === 'true';
let lastPressedId;

function setOpen(button, open) {
  button.setAttribute('aria-expanded', String(open));
  const panel = panelFor(button);
  if (panel) {
    if (!open) for (const animation of panel.getAnimations()) animation.cancel();
    panel.hidden = !open;
  }
}

function animateOpening(panel) {
  const root = document.documentElement;
  if (!panel || root.dataset.motion === 'less' || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const tokens = getComputedStyle(root);
  const distance = tokens.getPropertyValue('--space-xs').trim();
  const duration = parseFloat(tokens.getPropertyValue('--motion-duration-quick'));
  const easing = tokens.getPropertyValue('--motion-ease-out').trim();
  panel.animate([{ transform: `translateY(-${distance})`, opacity: 0 },
    { transform: 'none', opacity: 1 }], { duration, easing });
}

document.addEventListener('click', (event) => {
  const button = event.target instanceof Element
    ? event.target.closest('.home-requests [data-live-expanded]') : null;
  if (!button) return;
  button.focus({ preventScroll: true });
  const root = document.documentElement;
  const before = button.getBoundingClientRect().top;
  const anchor = root.style.overflowAnchor;
  root.style.overflowAnchor = 'none';
  const open = !isOpen(button);
  if (open || button.id === 'request-queue') lastPressedId = button.id;
  if (open && button.matches(tileSelector)) {
    for (const tile of document.querySelectorAll(tileSelector)) {
      if (tile !== button && isOpen(tile)) setOpen(tile, false);
    }
  }
  setOpen(button, open);
  const moved = button.getBoundingClientRect().top - before;
  if (moved) window.scrollBy({ top: moved, behavior: 'instant' });
  root.style.overflowAnchor = anchor;
  if (open) animateOpening(panelFor(button));
});

document.addEventListener('live:updated', (event) => {
  const tiles = [...document.querySelectorAll(tileSelector)].filter(isOpen);
  // The live client restores focus after this event; use the replacement of the previously focused control.
  const active = document.getElementById(event.detail?.focusId) ?? document.activeElement;
  const queue = document.getElementById('request-queue');
  const focused = [...document.querySelectorAll('.home-requests [data-live-expanded]')]
    .find((button) => button !== queue && (button === active || panelFor(button)?.contains(active)));
  const remembered = document.getElementById(lastPressedId);
  const preferred = focused ?? (remembered && isOpen(remembered) ? remembered : null);
  if (queue && preferred && panelFor(queue)?.contains(preferred) && !isOpen(queue)) setOpen(queue, true);
  if (tiles.length < 2) return;
  const keep = tiles.includes(preferred) ? preferred : tiles[0];
  for (const tile of tiles) {
    if (tile !== keep) setOpen(tile, false);
  }
});
