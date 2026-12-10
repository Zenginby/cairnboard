// Scrolls a newly added board card into view, focuses its link and highlights it for ~2 seconds.
import { toast } from './toast.js';

const CARD_ID = /^c-[0-9a-hjkmnp-tv-z]{6}$/u;
const HIGHLIGHT_MS = 2000;
const WAIT_MS = 5000;
const timers = new WeakMap();

const lessMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  || Boolean(document.querySelector('[data-motion="less"]'));

function highlight(card) {
  if (!card || card.hidden) return;
  const link = card.querySelector('a.board-card');
  const target = link || card;
  if (!lessMotion()) void card.offsetWidth;
  card.classList.add('board-card-added');
  clearTimeout(timers.get(card));
  timers.set(card, setTimeout(() => {
    card.classList.remove('board-card-added');
    timers.delete(card);
  }, HIGHLIGHT_MS));
  target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: lessMotion() ? 'instant' : 'smooth' });
  if (link && !document.querySelector('dialog[open]')) {
    card.dataset.cardRevealing = '';
    link.focus({ preventScroll: true });
    delete card.dataset.cardRevealing;
  }
}

/** "Card added: <title> · Open", with the strings the card dialog's status line carries. */
export function announceAdded(id, title) {
  const status = document.querySelector('[data-card-dialog-status]');
  const text = status?.dataset.added || 'Card added: {title}';
  const message = text.includes('{title}') ? text.replace('{title}', () => title) : `${text} ${title}`;
  toast(message.trim(), { href: `/cards/${id}`, label: status?.dataset.open || 'Open' });
}

/**
 * @param {string} id
 * @param {(card: Element) => void} [found]
 */
export function revealCard(id, found) {
  if (!CARD_ID.test(id)) return;
  const find = () => document.getElementById(`card-${id}`);
  const show = (card) => { highlight(card); found?.(card); };
  const existing = find();
  if (existing) { show(existing); return; }
  const root = document.querySelector('main') || document.querySelector('.board') || document.body;
  if (!root || typeof MutationObserver !== 'function') return;
  let timer;
  const observer = new MutationObserver(() => {
    const card = find();
    if (!card) return;
    observer.disconnect();
    clearTimeout(timer);
    show(card);
  });
  observer.observe(root, { childList: true, subtree: true });
  timer = setTimeout(() => observer.disconnect(), WAIT_MS);
}

if (typeof location !== 'undefined' && typeof document !== 'undefined') {
  const url = new URL(location.href);
  const added = url.searchParams.get('added');
  if (added) {
    url.searchParams.delete('added');
    history.replaceState(history.state, '', `${url.pathname}${url.search}${url.hash}`);
    // After a reload (no live updates) the dialog is gone: announce the card here, with its title from the board.
    revealCard(added, (card) => announceAdded(added, card.querySelector('h3')?.textContent.trim() ?? ''));
  }
}
