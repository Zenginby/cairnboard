import { pauseLive, resumeLive } from './live-pause.js';

// A refused POST draws the waiting page at the action URL. Live reads need its GET address.
if (/^\/cards\/c-[0-9a-hjkmnp-tv-z]{6}\/answer$/u.test(location.pathname)) {
  history.replaceState(history.state, '', '/waiting');
}

const DRAFT_KEY = 'cairn-waiting-drafts';

function saveDrafts(form) {
  try {
    const drafts = [...document.querySelectorAll('[data-waiting-draft]')]
      .filter((field) => field.form !== form && field.value.length > 0)
      .map((field) => ({ id: field.dataset.waitingDraft, text: field.value,
        mark: field.form?.querySelector('[name="mark"]')?.value ?? field.dataset.mark ?? '' }));
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify(drafts));
  } catch { /* Storage is optional. */ }
}

function restoreDrafts() {
  try {
    const drafts = JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? '[]');
    sessionStorage.removeItem(DRAFT_KEY);
    const template = document.querySelector('[data-waiting-unsent]');
    for (const { id, text, mark } of drafts) {
      if (!/^c-[0-9a-hjkmnp-tv-z]{6}$/u.test(id) || typeof text !== 'string' || typeof mark !== 'string') continue;
      const field = document.getElementById(`answer-${id}`);
      if (field && !field.value) {
        field.value = text;
        field.form.querySelector('[name="mark"]').value = mark;
      } else if (template) {
        const fragment = template.content.cloneNode(true);
        const unsent = fragment.querySelector('textarea');
        unsent.dataset.waitingDraft = id;
        unsent.dataset.mark = mark;
        unsent.value = text;
        template.before(fragment);
      }
    }
  } catch { /* Storage is optional. */ }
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
  else {
    saveDrafts(event.target);
    button.disabled = true;
  }
});
window.addEventListener('pageshow', () => {
  for (const button of document.querySelectorAll('[data-waiting-answer] button[type="submit"]')) {
    button.disabled = false;
  }
  checkDrafts();
});
document.addEventListener('live:updated', checkDrafts);
restoreDrafts();
checkDrafts();
