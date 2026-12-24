import { pauseLive, resumeLive } from './live-pause.js';

// A refused POST draws the waiting page at the action URL. Live reads need its GET address.
if (/^\/cards\/c-[0-9a-hjkmnp-tv-z]{6}\/answer$/u.test(location.pathname)) {
  history.replaceState(history.state, '', '/waiting');
}

function checkDrafts() {
  const dirty = [...document.querySelectorAll('[data-waiting-draft]')].some((field) => field.value.length > 0);
  if (dirty) pauseLive('waiting-answer');
  else resumeLive('waiting-answer');
}

document.addEventListener('input', (event) => {
  if (event.target.matches('[data-waiting-draft]')) checkDrafts();
});
document.addEventListener('submit', (event) => {
  if (!event.target.matches('[data-waiting-answer]')) return;
  const button = event.target.querySelector('button[type="submit"]');
  if (button.disabled) event.preventDefault();
  else button.disabled = true;
});
window.addEventListener('pageshow', () => {
  for (const button of document.querySelectorAll('[data-waiting-answer] button[type="submit"]')) {
    button.disabled = false;
  }
  checkDrafts();
});
document.addEventListener('live:updated', checkDrafts);
checkDrafts();
