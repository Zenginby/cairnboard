import { parseState, reset, storageKey } from './focus-state.js';
const context = document.querySelector('[data-focus-off]');
if (context) {
  try {
    const key = storageKey(context.dataset.scope);
    const raw = localStorage.getItem(key);
    if (raw) localStorage.setItem(key, JSON.stringify(reset(parseState(raw))));
    localStorage.setItem(key + ':disabled', String(Date.now()));
  } catch { /* No active timer while disabled, even if browser storage is unavailable. */ }
}
