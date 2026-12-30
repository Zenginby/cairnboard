import { pauseLive, resumeLive } from './live-pause.js';

function checkPicker() {
  const picker = document.getElementById('home-picker');
  if (picker && !picker.open) picker.querySelector('form')?.reset();
  const dirty = picker?.open && [...picker.querySelectorAll('input[type="checkbox"]')]
    .some((box) => box.checked !== box.defaultChecked);
  if (dirty) pauseLive('home-picker');
  else resumeLive('home-picker');
}

document.addEventListener('change', (event) => {
  if (event.target.matches('#home-picker input[type="checkbox"]')) checkPicker();
});
document.addEventListener('toggle', (event) => {
  if (event.target.id === 'home-picker') checkPicker();
}, true);
document.addEventListener('live:updated', checkPicker);
window.addEventListener('pageshow', checkPicker);
checkPicker();
