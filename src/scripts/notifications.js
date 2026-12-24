// The notification button and panel (#44, Notifications.astro). The server lists what waits for the owner now
// (/api/notifications); this browser keeps the keys it has already shown as read, so the server keeps no state.
// The list refreshes on the live update channel (live-updates.js sends `live:change`), when the tab becomes visible
// and on focus. While the tab is hidden the live stream is closed, so with browser notifications on the list is
// asked for once a minute instead; a closed tab gets nothing.
import { relativeTime } from '../components/relative-time.mjs';
import valid from 'semver/functions/valid.js';

const SEEN = 'cairn-notifications-seen';
const CLEARED = 'cairn-notifications-cleared';
const BROWSER = 'cairn-browser-notifications';
const DISMISSED_UPDATES = 'cairn-updates-dismissed';
const ANNOUNCED_UPDATES = 'cairn-updates-announced';
const UPDATES_URL = '/settings#settings-updates';
const HIDDEN_POLL_MS = 60_000;
const BADGE_MAX = 9;
const LIVE_KINDS = ['card', 'board', 'project', 'update'];

const root = document.querySelector('[data-notify]');
const toggle = root?.querySelector('[data-notify-toggle]');
const panel = root?.querySelector('[data-notify-panel]');

function readKeys(storageKey, storage = 'localStorage') {
  try {
    const value = JSON.parse(window[storage].getItem(storageKey) ?? '[]');
    return new Set(Array.isArray(value) ? value.filter((key) => typeof key === 'string') : []);
  } catch { return new Set(); }
}

function writeKeys(storageKey, keys, storage = 'localStorage') {
  try { window[storage].setItem(storageKey, JSON.stringify([...keys])); } catch { /* Storage may be unavailable. */ }
}

const browserNotificationsOn = () => {
  if (!('Notification' in window) || Notification.permission !== 'granted') return false;
  try { return localStorage.getItem(BROWSER) === 'on'; } catch { return false; }
};

if (root && toggle && panel) {
  const texts = root.dataset;
  const kinds = JSON.parse(texts.kinds ?? '{}');
  const badge = root.querySelector('[data-notify-badge]');
  const status = root.querySelector('[data-notify-status]');
  const retry = root.querySelector('[data-notify-retry]');
  const groups = root.querySelectorAll('[data-notify-source]');
  const clear = root.querySelector('[data-notify-clear]');
  const close = root.querySelector('[data-notify-close]');
  const settings = document.querySelector('[data-settings-open]');
  const settingsLabel = settings?.getAttribute('aria-label');
  const dot = settings?.querySelector('[data-settings-update-dot]');
  const card = document.querySelector('[data-update-card]');
  const title = card?.querySelector('[data-update-title]');
  const notes = card?.querySelector('[data-update-notes]');
  const dismiss = card?.querySelector('[data-update-dismiss]');
  const announcement = document.querySelector('[data-update-announcement]');
  const settingsDialog = document.querySelector('[data-settings-dialog]');
  const dismissed = new Set();
  const announced = readKeys(ANNOUNCED_UPDATES, 'sessionStorage');
  let version;
  let items = null, failed = false, loading, again = false, pollTimer, lastFocus = 0;
  // The keys of the last answer: a key missing from it is new since then and may become a browser notification.
  let known = null;
  // Items unread when the panel opened keep their "New" mark until it closes.
  let fresh = new Set();

  const isOpen = () => panel.dataset.open === 'true';

  function unreadCount() {
    if (!items) return 0;
    const seen = readKeys(SEEN);
    return items.filter((item) => !seen.has(item.key)).length;
  }

  function renderBadge() {
    const count = isOpen() ? 0 : unreadCount();
    badge.hidden = count === 0;
    badge.textContent = count > BADGE_MAX ? `${BADGE_MAX}+` : String(count);
    const label = count ? texts.labelUnread.replace('{count}', String(count)) : texts.label;
    toggle.setAttribute('aria-label', label);
    toggle.title = label;
  }

  const itemTitle = (item) => item.kind === 'update' ? texts.update.replace('{version}', item.version)
    : item.kind === 'notes' ? texts.notes?.replace('{version}', item.version) ?? ''
      : item.card?.title ?? '';

  function renderUpdateCard() {
    if (!card) return;
    const hidden = !version || dismissed.has(version) || readKeys(DISMISSED_UPDATES).has(version);
    if (hidden && card.contains(document.activeElement)) settings?.focus({ preventScroll: true });
    card.hidden = hidden;
    if (!card.checkVisibility()) {
      announcement.textContent = '';
      return;
    }
    const message = texts.updateReady.replace('{version}', version);
    title.textContent = message;
    notes.href = `https://github.com/Zenginby/cairnboard/releases/tag/v${version}`;
    if (!announced.has(version)) {
      announced.add(version);
      writeKeys(ANNOUNCED_UPDATES, announced, 'sessionStorage');
      announcement.textContent = message;
    } else if (announcement.textContent !== message) {
      announcement.textContent = '';
    }
  }

  function renderUpdate(next) {
    const candidate = next.find((item) => item.kind === 'update')?.version;
    version = typeof candidate === 'string' && /^[0-9][0-9A-Za-z.+-]*$/u.test(candidate) && valid(candidate)
      ? candidate : null;
    if (dot) {
      dot.hidden = version === null;
      settings.href = version ? UPDATES_URL : '/settings';
      const label = version ? texts.settingsUpdate.replace('{version}', version) : settingsLabel;
      settings.setAttribute('aria-label', label);
      settings.title = label;
    }
    renderUpdateCard();
  }

  function itemNode(item) {
    const li = document.createElement('li');
    li.className = 'notify-item';
    const link = document.createElement(item.href ? 'a' : 'div');
    link.className = 'notify-link';
    if (item.href) link.href = item.href;
    if (fresh.has(item.key)) link.dataset.unread = '';
    const top = document.createElement('span');
    top.className = 'notify-top';
    const chip = document.createElement('span');
    chip.className = `notify-kind notify-kind-${item.kind}`;
    chip.textContent = kinds[item.kind] ?? item.kind;
    top.append(chip);
    if (fresh.has(item.key)) {
      const mark = document.createElement('span');
      mark.className = 'notify-new';
      mark.textContent = texts.new;
      top.append(mark);
    }
    const title = document.createElement('span');
    title.className = 'notify-title';
    title.textContent = itemTitle(item);
    const meta = document.createElement('span');
    meta.className = 'notify-meta';
    const parts = [item.card?.project, item.card?.column].filter(Boolean);
    meta.textContent = parts.join(' · ');
    const when = relativeTime(item.at, { locale: texts.lang });
    if (when) {
      const time = document.createElement('time');
      time.dateTime = when.iso;
      time.title = when.full;
      time.textContent = when.text;
      if (parts.length) meta.append(' · ');
      meta.append(time);
    }
    link.append(top, title);
    const lines = item.notes?.[texts.lang] ?? item.notes?.en;
    if (lines?.length) {
      const list = document.createElement('ul');
      list.className = 'update-notes-lines';
      for (const line of lines) {
        const entry = document.createElement('li');
        entry.textContent = line;
        list.append(entry);
      }
      link.append(list);
      // The notes describe the link; as part of its name they would be read out in full on every focus.
      list.id = 'notify-notes-lines';
      top.id = 'notify-notes-top';
      title.id = 'notify-notes-title';
      link.setAttribute('aria-labelledby', `${top.id} ${title.id}`);
      link.setAttribute('aria-describedby', list.id);
    }
    link.append(meta);
    if (item.kind === 'notes' && texts.whatsNew) {
      const more = document.createElement('span');
      more.className = 'notify-whats-new';
      more.textContent = texts.whatsNew;
      link.append(more);
    }
    li.append(link);
    return li;
  }

  function render() {
    renderBadge();
    retry.hidden = !(failed && items === null);
    if (items === null) {
      status.textContent = failed ? texts.error : texts.loading;
      for (const group of groups) group.hidden = true;
      return;
    }
    const cleared = readKeys(CLEARED);
    const visible = items.filter((item) => !cleared.has(item.key));
    const clearFocused = document.activeElement === clear;
    clear.hidden = !isOpen() || !visible.some((item) => !fresh.has(item.key));
    if (clear.hidden && clearFocused) close.focus();
    status.textContent = visible.length ? '' : items.length ? texts.emptyCleared : texts.empty;
    for (const group of groups) {
      const source = group.dataset.notifySource;
      const entries = visible.filter((item) =>
        (item.kind === 'update' || item.kind === 'notes' ? 'updates' : 'cards') === source);
      group.hidden = entries.length === 0;
      group.querySelector('[data-notify-list]').replaceChildren(...entries.map(itemNode));
    }
  }

  function markRead() {
    if (!items) return;
    const seen = readKeys(SEEN);
    for (const item of items) seen.add(item.key);
    writeKeys(SEEN, seen);
  }

  function showBrowserNotification(title, options, onClick) {
    try {
      const note = new Notification(title, options);
      note.onclick = () => {
        window.focus();
        note.close();
        onClick();
      };
    } catch { /* A browser that refuses the constructor simply shows nothing. */ }
  }

  function notifyBrowser(added) {
    if (!added.length || !browserNotificationsOn() || (isOpen() && document.visibilityState === 'visible')) return;
    const individuals = added.length > 3 ? 2 : added.length;
    for (const item of added.slice(0, individuals)) {
      showBrowserNotification(kinds[item.kind] ?? item.kind, { body: itemTitle(item), tag: item.key }, () => {
        if (item.href) location.assign(item.href);
      });
    }
    const remaining = added.length - individuals;
    if (remaining) {
      showBrowserNotification(texts.label, { body: texts.more.replace('{count}', String(remaining)) }, () => {
        if (!isOpen()) toggle.click();
      });
    }
  }

  async function load() {
    if (loading) { again = true; return loading; }
    loading = (async () => {
      do {
        again = false;
        try {
          const response = await fetch('/api/notifications', { credentials: 'same-origin' });
          if (!response.ok) throw new Error(String(response.status));
          const body = await response.json();
          const next = body?.data?.items;
          if (!Array.isArray(next)) throw new Error('Notifications missing');
          const seen = readKeys(SEEN);
          const added = known ? next.filter((item) => !known.has(item.key) && !seen.has(item.key)) : [];
          known = new Set(next.map((item) => item.key));
          // Forget keys that left a complete list, so a card that comes back is new again; a key past the cap stays.
          if (body.data.total === next.length) {
            for (const [storageKey, keys] of [[SEEN, seen], [CLEARED, readKeys(CLEARED)]]) {
              const kept = new Set([...keys].filter((key) => known.has(key)));
              if (kept.size !== keys.size) writeKeys(storageKey, kept);
            }
          }
          const first = items === null;
          items = next;
          renderUpdate(next);
          failed = false;
          if (isOpen()) {
            // Opened before the first answer: what is unread in it is new to the owner too.
            for (const item of first ? next.filter((entry) => !seen.has(entry.key)) : added) fresh.add(item.key);
            markRead();
          }
          notifyBrowser(added);
        } catch {
          failed = true;
        }
        render();
      } while (again);
    })().finally(() => { loading = undefined; });
    return loading;
  }

  // A closed panel is `hidden` once its closing fade ends, so its status line leaves the accessibility tree.
  let hideTimer;
  function open() {
    const seen = readKeys(SEEN);
    fresh = new Set(items ? items.filter((item) => !seen.has(item.key)).map((item) => item.key) : []);
    clearTimeout(hideTimer);
    panel.hidden = false;
    void panel.offsetWidth;
    panel.inert = false;
    panel.dataset.open = 'true';
    toggle.setAttribute('aria-expanded', 'true');
    markRead();
    render();
    void load();
  }

  function shut({ focus = false } = {}) {
    if (!isOpen()) return;
    panel.dataset.open = 'false';
    panel.inert = true;
    toggle.setAttribute('aria-expanded', 'false');
    fresh = new Set();
    render();
    if (focus) toggle.focus();
    const duration = Math.max(...getComputedStyle(panel).transitionDuration.split(',')
      .map((part) => Number.parseFloat(part) * (part.trim().endsWith('ms') ? 1 : 1000) || 0));
    hideTimer = setTimeout(() => { if (!isOpen()) panel.hidden = true; }, duration);
  }

  toggle.addEventListener('click', () => { if (isOpen()) shut(); else open(); });
  dismiss?.addEventListener('click', () => {
    if (!version) return;
    dismissed.add(version);
    const stored = readKeys(DISMISSED_UPDATES);
    stored.add(version);
    writeKeys(DISMISSED_UPDATES, stored);
    renderUpdateCard();
  });
  if (card) {
    // The overlays hide the card in CSS, including during the bell panel's closing fade.
    const overlays = new MutationObserver(renderUpdateCard);
    overlays.observe(panel, { attributeFilter: ['hidden'] });
    if (settingsDialog) overlays.observe(settingsDialog, { attributeFilter: ['open'] });
  }
  clear.addEventListener('click', () => {
    const cleared = readKeys(CLEARED);
    for (const item of items) {
      if (!fresh.has(item.key)) cleared.add(item.key);
    }
    writeKeys(CLEARED, cleared);
    render();
  });
  close.addEventListener('click', () => shut({ focus: true }));
  retry.addEventListener('click', () => { failed = false; render(); void load(); });
  panel.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); shut({ focus: true }); }
  });
  toggle.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && isOpen()) { event.preventDefault(); shut(); }
  });
  document.addEventListener('pointerdown', (event) => {
    if (isOpen() && !root.contains(event.target)) shut();
  });
  document.addEventListener('focusin', (event) => {
    if (isOpen() && !root.contains(event.target)) shut();
  });

  document.addEventListener('live:change', (event) => {
    const changed = event.detail?.kinds;
    if (!Array.isArray(changed) || changed.some((kind) => LIVE_KINDS.includes(kind))) void load();
  });
  function schedule() {
    clearInterval(pollTimer);
    pollTimer = undefined;
    if (document.visibilityState === 'hidden' && browserNotificationsOn()) {
      pollTimer = setInterval(() => { if (browserNotificationsOn()) void load(); }, HIDDEN_POLL_MS);
    }
  }
  document.addEventListener('visibilitychange', () => {
    schedule();
    if (document.visibilityState === 'visible') void load();
  });
  window.addEventListener('focus', () => {
    if (Date.now() - lastFocus < 1000) return;
    lastFocus = Date.now();
    void load();
  });
  window.addEventListener('storage', (event) => {
    if (event.key === DISMISSED_UPDATES || event.key === null) renderUpdateCard();
    if (event.key === BROWSER || event.key === null) schedule();
    if (event.key === CLEARED || event.key === null) render();
    else if (event.key === SEEN) renderBadge();
  });
  schedule();
  render();
  void load();
}
