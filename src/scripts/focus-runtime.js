import { advance, formatClock, initialState, parseState, remaining, reset, storageKey,
  updatePrefs } from './focus-state.js';
import { toast } from './toast.js';
import { createAlerts } from './focus-alerts.js';
import { STORAGE_KEY as compactKey, parseState as parseCompact, reset as resetCompact } from './pomodoro-state.js';

let client = null;
export function getTimer() {
  if (client) return client;
  const context = document.querySelector('[data-focus-runtime]');
  if (!context) return null;
  const texts = context.dataset;
  const key = storageKey(texts.scope);
  const subscribers = new Set();
  let memory = initialState();
  let unsaved = false;
  let storageAvailable = true;
  let disabled = false;
  const alerts = createAlerts({ key, texts, state: () => memory, changed: () => emit(), active: () => !disabled });
  const unique = () => crypto.randomUUID();
  const phaseName = (phase) => texts[phase];

  function read() {
    if (unsaved) return memory;
    try {
      memory = parseState(localStorage.getItem(key));
      storageAvailable = true;
    } catch { storageAvailable = false; }
    return memory;
  }

  function stopCompactTimer() {
    try {
      const compact = parseCompact(localStorage.getItem(compactKey));
      if (compact.phase === 'focus' || compact.phase === 'break') {
        localStorage.setItem(compactKey, JSON.stringify(resetCompact(compact)));
      }
    } catch { /* A storage warning is already shown by the workspace. */ }
  }

  function save(next) {
    memory = next;
    if (next.status === 'running') stopCompactTimer();
    try {
      localStorage.setItem(key, JSON.stringify(next));
      unsaved = false;
      storageAvailable = true;
    } catch { unsaved = true; storageAvailable = false; }
  }

  function emit() {
    for (const listener of subscribers) listener(memory, { storageAvailable, disabled, audio: alerts.status() });
    const badge = document.querySelector('[data-focus-nav-clock]');
    if (badge) {
      badge.hidden = memory.status !== 'running' && memory.status !== 'paused';
      badge.textContent = formatClock(remaining(memory, Date.now()));
    }
  }

  function desktop(title) {
    if (!('Notification' in window) || Notification.permission !== 'granted') {
      toast(texts.notificationFailed);
      return false;
    }
    try {
      const note = new Notification(title, { body: texts.notificationBody, tag: 'cairn-focus-' + texts.scope });
      note.onclick = () => { window.focus(); note.close(); };
      note.onerror = () => toast(texts.notificationFailed);
      return true;
    } catch { toast(texts.notificationFailed); return false; }
  }

  async function comment(ended) {
    if (!ended.taskId || !texts.csrf) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    const options = { credentials: 'same-origin', referrerPolicy: 'same-origin', signal: controller.signal };
    let saved = false;
    try {
      const page = await fetch('/pomodoro', options);
      const doc = new DOMParser().parseFromString(await page.text(), 'text/html');
      const scope = doc.querySelector('[data-focus-workspace]')?.dataset.scope;
      const present = [...doc.querySelectorAll('[data-focus-task]')].some((row) => row.dataset.taskId === ended.taskId);
      if (!page.ok || scope !== texts.scope || !present) throw new Error('Card or data folder changed.');
      const result = await fetch('/cards/' + encodeURIComponent(ended.taskId) + '/comment', {
        ...options, method: 'POST',
        body: new URLSearchParams({ csrf: texts.csrf,
          text: texts.commentText.replace('{n}', String(ended.minutes)) }),
      });
      const target = new URL(result.url);
      saved = result.ok && result.redirected && target.origin === location.origin
        && target.pathname === '/cards/' + ended.taskId;
    } catch { /* Never retry an ambiguous write: the original may have succeeded. */ }
    finally { clearTimeout(timeout); }
    toast(saved ? texts.commentSaved : texts.commentFailed);
  }

  function announce(ended, state) {
    const title = phaseName(ended.phase) + ' · ' + texts.done;
    toast(title);
    if (state.prefs.sound) alerts.ring(ended);
    if (state.prefs.notifications) desktop(title);
    if (ended.phase === 'focus' && state.prefs.comment && storageAvailable && navigator.locks?.request) {
      void comment(ended);
    }
    window.dispatchEvent(new CustomEvent('focus:complete', { detail: ended }));
  }

  function locked(run) {
    return navigator.locks?.request ? navigator.locks.request(key, run) : Promise.resolve().then(run);
  }

  async function update(change = (s) => s) {
    if (disabled) return;
    return locked(() => {
      const fresh = read();
      const settled = advance(fresh, Date.now(), unique());
      const next = change(settled.state, Date.now());
      if (next !== fresh || unsaved) save(next);
      else memory = next;
      emit();
      if (settled.ended) announce(settled.ended, settled.state);
    });
  }

  async function enableNotifications() {
    if (!('Notification' in window)) return false;
    let permission = Notification.permission;
    if (permission === 'default') {
      try { permission = await Notification.requestPermission(); } catch { permission = 'denied'; }
    }
    const granted = permission === 'granted';
    await update((s) => updatePrefs(s, { notifications: granted }));
    return granted;
  }

  function tick() {
    if (disabled) return;
    const current = read();
    if (current.status === 'running' && current.endsAt <= Date.now()) void update();
    else emit();
  }

  client = {
    get state() { return memory; },
    get disabled() { return disabled; },
    update, prepareAudio: alerts.prepare, enableNotifications,
    testSound: alerts.testSound,
    testNotification: () => {
      const requested = desktop(texts.title);
      if (requested) toast(texts.notificationTested);
      return requested;
    },
    subscribe(listener) {
      subscribers.add(listener);
      listener(memory, { storageAvailable, disabled, audio: alerts.status() });
      return () => subscribers.delete(listener);
    },
  };
  read();
  if (memory.status === 'running') stopCompactTimer();
  try { localStorage.removeItem(key + ':disabled'); } catch { /* No persistent storage. */ }
  const interval = setInterval(tick, 1000);
  addEventListener('storage', (event) => {
    if (event.key === key + ':disabled' && event.newValue !== null) {
      disabled = true;
      clearInterval(interval);
      memory = reset(memory);
      emit();
      toast(texts.disabled);
    } else if (event.key === null || event.key === key) tick();
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
  addEventListener('pageshow', tick);
  tick();
  return client;
}

getTimer();
