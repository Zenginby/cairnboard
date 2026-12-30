import { pauseLive, resumeLive } from './live-pause.js';
import { ANSWER_GUARD_MS } from './answer-guard.js';

const fromSuggestion = /^\/cards\/[^/]+$/u.test(location.pathname)
  && new URLSearchParams(location.search).has('answer');
const answerGuardUntil = fromSuggestion ? performance.now() + ANSWER_GUARD_MS : 0;
if (fromSuggestion) {
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.repeat
      && event.target.matches('.card-answer [data-answer-form] button[type="submit"]')) event.preventDefault();
  });
  document.addEventListener('submit', (event) => {
    if (event.target.matches('.card-answer [data-answer-form]') && performance.now() < answerGuardUntil) {
      event.preventDefault();
    }
  }, true);
}

// Suggestions only fill a draft. Keep the user's own text available when comparing options.
const customDrafts = new WeakMap();
function showSelection(field) {
  const lines = field.value.split('\n');
  for (const box of field.form.querySelectorAll('[data-answer-option]')) {
    box.checked = lines.includes(`• ${box.value}`);
  }
  const group = field.form?.querySelector('.waiting-choices');
  if (!group) return;
  const choices = [...group.querySelectorAll('[data-choice]')];
  const selected = choices.find((button) => button.dataset.choice === field.value);
  for (const button of choices) button.setAttribute('aria-pressed', String(button === selected));
  group.querySelector('[data-custom-answer]').setAttribute('aria-pressed', String(!selected && Boolean(field.value)));
  if (!selected) customDrafts.set(field, field.value);
}

document.addEventListener('click', (event) => {
  const button = event.target.closest('.waiting-choices button');
  if (!button) return;
  const field = button.form.elements.namedItem('text');
  showSelection(field);
  field.value = button.dataset.choice ?? customDrafts.get(field) ?? '';
  field.dispatchEvent(new Event('input', { bubbles: true }));
  if (button.hasAttribute('data-custom-answer')) field.focus();
});

// Only the editable answer is sent. A check adds a line and unchecking removes that exact line.
document.addEventListener('change', (event) => {
  const box = event.target;
  if (!box.matches('[data-answer-option]')) return;
  const field = box.form.elements.namedItem('text');
  const line = `• ${box.value}`;
  if (box.checked) {
    const next = field.value ? `${field.value}\n${line}` : line;
    if (next.length > field.maxLength) {
      box.checked = false;
      field.setCustomValidity(box.closest('fieldset').dataset.limit);
      field.reportValidity();
      field.setCustomValidity('');
      return;
    }
    field.value = next;
  } else {
    field.value = field.value.split('\n').filter((entry) => entry !== line).join('\n');
  }
  field.dispatchEvent(new Event('input', { bubbles: true }));
});

function sync(field) {
  showSelection(field);
  if (field.closest('.card-answer') && !field.closest('dialog')) {
    if (field.value) pauseLive('card-answer');
    else resumeLive('card-answer');
  }
}

document.addEventListener('input', (event) => {
  if (event.target.matches('[data-answer-form] textarea')) sync(event.target);
});
function restore() {
  for (const field of document.querySelectorAll('[data-answer-form] textarea')) sync(field);
}
// The card's own page sends its answer once; the card dialog and the waiting page have their own guard.
document.addEventListener('submit', (event) => {
  if (event.defaultPrevented || !event.target.matches('.card-answer [data-answer-form]')) return;
  event.target.querySelector('button[type="submit"]').disabled = true;
});
window.addEventListener('pageshow', () => {
  for (const button of document.querySelectorAll('.card-answer [data-answer-form] button[type="submit"]')) {
    button.disabled = false;
  }
  restore();
});
document.addEventListener('live:updated', restore);
