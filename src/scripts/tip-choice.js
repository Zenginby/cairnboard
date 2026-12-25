// Settings: tips in the notification panel (#152), kept per browser as `cairn-notification-tips` and on by default.
const KEY = 'cairn-notification-tips';

let show = true;
try { show = localStorage.getItem(KEY) !== 'off'; } catch { /* Tips default to on. */ }

export const tipsOn = () => show;

const inputs = document.querySelectorAll('input[data-tips-value]');
function sync() {
  for (const input of inputs) input.checked = input.value === (show ? 'on' : 'off');
  document.dispatchEvent(new Event('notify:tips'));
}

for (const input of inputs) {
  input.addEventListener('change', () => {
    if (!input.checked) return;
    show = input.value === 'on';
    try {
      if (show) localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, 'off');
    } catch { /* The choice still applies to this page. */ }
    sync();
  });
}
sync();

window.addEventListener('storage', (event) => {
  if (event.key !== KEY && event.key !== null) return;
  show = event.newValue !== 'off';
  sync();
});
