// Settings: browser notifications for the notification panel (#44), kept per browser as `cairn-browser-notifications`.
// Turning them on asks the browser for permission; a refusal, or a browser without notifications, leaves them off
// and says why. notifications.js reads the stored choice each time it would show one.
const KEY = 'cairn-browser-notifications';
const supported = typeof window !== 'undefined' && 'Notification' in window;

function stored() {
  try { return localStorage.getItem(KEY) === 'on' ? 'on' : 'off'; } catch { return 'off'; }
}

function store(value) {
  try {
    if (value === 'on') localStorage.setItem(KEY, 'on');
    else localStorage.removeItem(KEY);
  } catch { /* Without storage the choice lasts only for this page. */ }
}

function sync(blocked = false) {
  const denied = supported && Notification.permission === 'denied';
  const on = stored() === 'on' && supported && Notification.permission === 'granted';
  for (const input of document.querySelectorAll('input[data-browser-notify-value]')) {
    input.checked = input.value === (on ? 'on' : 'off');
    if (input.value === 'on') input.disabled = !supported;
  }
  for (const note of document.querySelectorAll('[data-browser-notify-denied]')) note.hidden = !(denied || blocked);
  for (const note of document.querySelectorAll('[data-browser-notify-unsupported]')) note.hidden = supported;
}

for (const input of document.querySelectorAll('input[data-browser-notify-value]')) {
  input.addEventListener('change', async () => {
    if (!input.checked) return;
    if (input.value === 'off' || !supported) { store('off'); sync(); return; }
    let answer = Notification.permission;
    if (answer === 'default') {
      try { answer = await Notification.requestPermission(); } catch { answer = Notification.permission; }
    }
    store(answer === 'granted' ? 'on' : 'off');
    sync(answer === 'denied');
  });
}
sync();
