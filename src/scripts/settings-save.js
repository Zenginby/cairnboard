// Settings save as you go: a choice saves when it is picked, and a text or number field shows its Save button once its
// value differs from the stored one. Without script every form keeps its button (settings.css, `scripting: enabled`).
// Arrow keys change a closed list or a radio group on every press, so a choice made with the keyboard waits for Save.
let keyboard = false;
addEventListener('keydown', () => { keyboard = true; }, true);
addEventListener('pointerdown', () => { keyboard = false; }, true);

const saves = (target) => target.closest?.('form[data-settings-save]');

function changed(form) {
  return [...form.elements].some((field) => {
    if (field instanceof HTMLSelectElement) {
      return [...field.options].some((option) => option.selected !== option.defaultSelected);
    }
    if (!(field instanceof HTMLInputElement) || field.type === 'hidden') return false;
    return field.type === 'radio' ? field.checked !== field.defaultChecked : field.value !== field.defaultValue;
  });
}
const mark = (form) => form.toggleAttribute('data-changed', changed(form));

document.addEventListener('input', (event) => {
  const form = saves(event.target);
  if (form) mark(form);
});
document.addEventListener('change', (event) => {
  const form = saves(event.target);
  if (!form) return;
  mark(form);
  const choice = event.target instanceof HTMLSelectElement || event.target.type === 'radio';
  if (!choice || keyboard || !form.hasAttribute('data-changed')) return;
  // Saving redraws every form. A value still being edited in another one would be lost, so the choice waits for Save.
  const edited = [...form.closest('[data-settings-panel]').querySelectorAll('form[data-changed]')];
  if (edited.every((other) => other === form)) form.requestSubmit();
});
// The browser may restore edited fields after Back or a reload.
addEventListener('pageshow', () => document.querySelectorAll('form[data-settings-save]').forEach(mark));
