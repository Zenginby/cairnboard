import { isActive, parseState, reset, storageKey } from './focus-state.js';

export function withTimerLock(key, run) {
  return navigator.locks?.request ? navigator.locks.request(key, run) : Promise.resolve().then(run);
}

export function workspaceActive(key) {
  try { return Boolean(key) && isActive(parseState(localStorage.getItem(key))); }
  catch { return false; }
}

export function disableWorkspace(scope) {
  const key = storageKey(scope);
  // The saving tab does not receive its own storage events.
  window.dispatchEvent(new CustomEvent('focus:disabled', { detail: key }));
  return withTimerLock(key, () => {
    try {
      const raw = localStorage.getItem(key);
      if (raw) localStorage.setItem(key, JSON.stringify(reset(parseState(raw))));
      localStorage.setItem(key + ':disabled', String(Date.now()));
    } catch { /* No persistent storage. */ }
  });
}
