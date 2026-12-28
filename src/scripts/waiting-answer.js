import { pauseLive, resumeLive } from './live-pause.js';

// A refused POST draws the waiting page at the action URL. Live reads need its GET address.
if (/^\/cards\/c-[0-9a-hjkmnp-tv-z]{6}\/answer$/u.test(location.pathname)) {
  history.replaceState(history.state, '', '/waiting');
}

const words = (text) => text.replace(/\s+/gu, ' ').trim();
const DRAFT_KEY = 'cairn-waiting-drafts';

function saveDrafts(form) {
  try {
    const drafts = [...document.querySelectorAll('[data-waiting-draft]')]
      .filter((field) => field.value.length > 0)
      .map((field) => ({ id: field.dataset.waitingDraft, text: field.value,
        mark: field.form?.querySelector('[name="mark"]')?.value ?? field.dataset.mark ?? '',
        sent: field.form === form }));
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify(drafts));
  } catch { /* Storage is optional. */ }
}

function restoreDrafts() {
  try {
    const drafts = JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? '[]');
    sessionStorage.removeItem(DRAFT_KEY);
    const template = document.querySelector('[data-waiting-unsent]');
    const answered = new URLSearchParams(location.search).get('answered');
    for (const { id, text, mark, sent } of drafts) {
      if (!/^c-[0-9a-hjkmnp-tv-z]{6}$/u.test(id) || typeof text !== 'string' || typeof mark !== 'string') continue;
      // The sent answer comes back only when no page confirmed it or handed its text back.
      const saved = document.querySelector(`[data-waiting-answered="${id}"]`)?.textContent;
      if (sent && (id === answered || saved && words(saved) === words(text))) continue;
      if ([...document.querySelectorAll(`[data-waiting-draft="${id}"]`)]
        .some((shown) => sent ? shown.value : shown.value === text)) continue;
      const field = document.getElementById(`answer-${id}`);
      if (field && !field.value) {
        field.value = text;
        if (mark) field.form.querySelector('[name="mark"]').value = mark;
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
  if (event.target.matches('[data-waiting-draft]')) {
    checkDrafts();
  }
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
// The confirmation belongs to this visit only; left in the address it would vouch for a later answer to the same card.
if (new URLSearchParams(location.search).has('answered')) history.replaceState(history.state, '', '/waiting');
checkDrafts();
