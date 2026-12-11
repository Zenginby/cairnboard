// The new-card form's empty-title message: ours, in the page language, instead of the browser's own bubble.
// The form carries `required` for the script-free page; with scripts its own check replaces the native one.
const fieldOf = (form) => form.querySelector('input[name="title"]');
const messageOf = (form) => form.querySelector('[data-card-title-error]');

/** Hides the message and the field's invalid state. */
export function clearTitleError(form) {
  const field = fieldOf(form);
  const message = messageOf(form);
  if (message) message.hidden = true;
  field?.removeAttribute('aria-invalid');
  if (message && field?.getAttribute('aria-describedby') === message.id) field.removeAttribute('aria-describedby');
}

/**
 * Refuses an empty or whitespace-only title: shows the message under the field, marks it invalid and focuses it.
 * Returns true when the form must not be sent.
 * @param {HTMLFormElement} form
 */
export function refuseEmptyTitle(form) {
  const field = fieldOf(form);
  const message = messageOf(form);
  if (!field || !message || field.value.trim()) return false;
  message.hidden = false;
  field.setAttribute('aria-invalid', 'true');
  field.setAttribute('aria-describedby', message.id);
  field.focus();
  return true;
}

/** Turns the native check off and ours on, for a form that is not inside the card dialog. */
export function guardTitle(form) {
  form.noValidate = true;
  form.addEventListener('submit', (event) => { if (refuseEmptyTitle(form)) event.preventDefault(); });
  form.addEventListener('input', (event) => {
    if (event.target === fieldOf(form)) clearTitleError(form);
  });
}
