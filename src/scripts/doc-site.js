// Project document site: below 50rem the document tree folds behind its "Page menu" button. Escape closes the open
// menu and returns focus to the button. Without this script the tree simply stays open.

const NARROW = '(max-width: 49.99rem)';

function bind(nav) {
  const toggle = nav.querySelector('[data-doc-nav-toggle]');
  if (!toggle) return;
  const media = window.matchMedia?.(NARROW);
  const set = (open) => {
    if (open) nav.removeAttribute('data-collapsed');
    else nav.setAttribute('data-collapsed', '');
    toggle.setAttribute('aria-expanded', String(open));
  };
  // A narrow screen starts with the menu closed; a wide one always shows it.
  const sync = () => set(!media?.matches);
  sync();
  media?.addEventListener?.('change', sync);
  toggle.addEventListener('click', () => set(nav.hasAttribute('data-collapsed')));
  nav.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !media?.matches || nav.hasAttribute('data-collapsed')) return;
    event.preventDefault();
    set(false);
    toggle.focus();
  });
}

if (typeof document !== 'undefined') {
  for (const nav of document.querySelectorAll('[data-doc-nav]')) bind(nav);
}
