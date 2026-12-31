// The notification button and panel (#44, Notifications.astro). The server lists what waits for the owner now
// (/api/notifications); this browser keeps the keys it has already shown as read, so the server keeps no state.
// The list refreshes on the live update channel (live-updates.js sends `live:change`), when the tab becomes visible
// and on focus. While the tab is hidden the live stream is closed, so with browser notifications on the list is
// asked for once a minute instead; a closed tab gets nothing.
import { relativeTime } from '../components/relative-time.mjs';
import { tipsOn } from './tip-choice.js';
import valid from 'semver/functions/valid.js';

const SEEN = 'cairn-notifications-seen';
const CLEARED = 'cairn-notifications-cleared';
const BROWSER = 'cairn-browser-notifications';
const DISMISSED_TIPS = 'cairn-notification-tips-dismissed';
const DISMISSED_UPDATES = 'cairn-updates-dismissed';
const ANNOUNCED_UPDATES = 'cairn-updates-announced';
const UPDATES_URL = '/settings#settings-updates';
const HIDDEN_POLL_MS = 60_000;
const BADGE_MAX = 9;
const LIVE_KINDS = ['card', 'board', 'project', 'update'];

// The tab an item belongs to.
const sourceOf = (item) => item.kind === 'update' || item.kind === 'notes' ? 'updates'
  : item.kind === 'warning' ? 'warnings' : 'cards';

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

function tipDismissals() {
  try {
    const value = JSON.parse(localStorage.getItem(DISMISSED_TIPS) ?? '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}

const browserNotificationsOn = () => {
  if (!('Notification' in window) || Notification.permission !== 'granted') return false;
  try { return localStorage.getItem(BROWSER) === 'on'; } catch { return false; }
};

if (root && toggle && panel) {
  const texts = root.dataset;
  const kinds = JSON.parse(texts.kinds ?? '{}');
  const warningTexts = JSON.parse(texts.warningTexts ?? '{}');
  const tipTexts = JSON.parse(texts.tipTexts ?? '{}');
  const badge = root.querySelector('[data-notify-badge]');
  const status = root.querySelector('[data-notify-status]');
  const retry = root.querySelector('[data-notify-retry]');
  const groups = root.querySelectorAll('[data-notify-source]');
  const tabs = [...root.querySelectorAll('[data-notify-tab]')];
  const content = root.querySelector('[data-notify-content]');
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
  let tips = [], dismissedHere = {};
  // The keys of the last answer: a key missing from it is new since then and may become a browser notification.
  let known = null;
  // Items first shown while the panel is open keep their "New" mark until it closes.
  let fresh = new Set();
  // The tab shown, and whether the owner picked it since the panel opened.
  let source = 'cards', picked = false;

  const isOpen = () => panel.dataset.open === 'true';

  function unread() {
    const seen = readKeys(SEEN);
    return (items ?? []).filter((item) => !seen.has(item.key));
  }

  const badgeText = (count) => count > BADGE_MAX ? `${BADGE_MAX}+` : String(count);

  function renderCounts() {
    const waiting = unread();
    for (const tab of tabs) {
      const count = waiting.filter((item) => sourceOf(item) === tab.dataset.notifyTab).length;
      const mark = tab.querySelector('[data-notify-tab-count]');
      mark.hidden = count === 0;
      mark.textContent = badgeText(count);
      if (count) {
        tab.setAttribute('aria-label', texts.tabUnread.replace('{name}', tab.dataset.label)
          .replace('{count}', String(count)));
      } else tab.removeAttribute('aria-label');
    }
    const count = waiting.length;
    badge.hidden = count === 0;
    badge.textContent = badgeText(count);
    const label = count ? texts.labelUnread.replace('{count}', String(count)) : texts.label;
    toggle.setAttribute('aria-label', label);
    toggle.title = label;
  }

  const itemTitle = (item) => item.kind === 'update' ? texts.update.replace('{version}', item.version)
    : item.kind === 'notes' ? texts.notes?.replace('{version}', item.version) ?? ''
      : item.kind === 'tip' ? tipTexts[item.tip].title : item.card?.title ?? '';

  function currentTip() {
    if (!tipsOn() || items.some((item) => item.kind === 'warning')) return null;
    const dismissals = { ...tipDismissals(), ...dismissedHere };
    if (Object.values(dismissals).includes(new Date().toDateString())) return null;
    return tips.find((item) => !Object.hasOwn(dismissals, item.key)) ?? null;
  }

  function tipButton(item) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'action-link notify-dismiss-tip';
    button.textContent = texts.dismissTip;
    button.setAttribute('aria-label', texts.dismissTipLabel.replace('{title}', itemTitle(item)));
    button.addEventListener('click', () => {
      dismissedHere[item.key] = new Date().toDateString();
      try {
        localStorage.setItem(DISMISSED_TIPS, JSON.stringify({ ...tipDismissals(), ...dismissedHere }));
      } catch { /* The tip stays dismissed on this page. */ }
      close.focus({ preventScroll: true });
      render();
    });
    return button;
  }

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
    li.dataset.notifyKey = item.key;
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
    if (when && item.kind !== 'warning') {
      const time = document.createElement('time');
      time.dateTime = when.iso;
      time.title = when.full;
      time.textContent = when.text;
      if (parts.length) meta.append(' · ');
      meta.append(time);
    }
    if (item.kind !== 'tip') link.append(top);
    link.append(title);
    const detailText = item.kind === 'tip' ? tipTexts[item.tip].detail
      : warningTexts[item.check]?.replace('{when}', when?.text ?? '');
    if (detailText) {
      const detail = document.createElement('span');
      detail.className = 'notify-detail';
      detail.textContent = detailText;
      link.append(detail);
    }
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
    if (item.kind !== 'tip') link.append(meta);
    if (item.kind === 'notes' && texts.whatsNew) {
      const more = document.createElement('span');
      more.className = 'notify-whats-new';
      more.textContent = texts.whatsNew;
      link.append(more);
    }
    li.append(link);
    if (item.kind === 'tip') li.append(tipButton(item));
    return li;
  }

  function renderGroup(group, entries) {
    const list = group.querySelector('[data-notify-list]');
    const active = document.activeElement;
    const key = list.contains(active) ? active.closest('[data-notify-key]')?.dataset.notifyKey : null;
    const nodes = entries.map(itemNode);
    list.replaceChildren(...nodes);
    group.hidden = entries.length === 0;
    if (key && isOpen()) {
      const control = nodes.find((node) => node.dataset.notifyKey === key)
        ?.querySelector(active.matches('button') ? 'button' : 'a');
      (control ?? close).focus({ preventScroll: true });
    }
  }

  function render() {
    renderCounts();
    for (const tab of tabs) {
      const selected = tab.dataset.notifyTab === source;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      if (selected) content.setAttribute('aria-labelledby', tab.id);
    }
    retry.hidden = !(failed && items === null);
    if (items === null) {
      status.textContent = failed ? texts.error : texts.loading;
      for (const group of groups) group.hidden = true;
      return;
    }
    const cleared = readKeys(CLEARED);
    const listed = items.filter((item) => sourceOf(item) === source);
    const visible = listed.filter((item) => !cleared.has(item.key));
    const tip = source === 'cards' ? currentTip() : null;
    const clearFocused = document.activeElement === clear;
    clear.hidden = !isOpen() || !visible.some((item) => !fresh.has(item.key));
    if (clear.hidden && clearFocused) close.focus();
    const empty = { cards: texts.empty, updates: texts.emptyUpdates, warnings: texts.emptyWarnings };
    status.textContent = visible.length || tip ? '' : listed.length ? texts.emptyCleared : empty[source];
    for (const group of groups) {
      const name = group.dataset.notifySource;
      renderGroup(group, name === source ? visible : name === 'tips' && tip ? [tip] : []);
    }
  }

  // Only the tab shown is read; the other tabs and the bell keep counting what the owner has not looked at.
  function markRead() {
    const seen = readKeys(SEEN);
    for (const item of unread()) {
      if (sourceOf(item) !== source) continue;
      fresh.add(item.key);
      seen.add(item.key);
    }
    writeKeys(SEEN, seen);
  }

  // The panel opens on the first tab with something new.
  function chooseTab() {
    const waiting = new Set(unread().map(sourceOf));
    source = tabs.map((tab) => tab.dataset.notifyTab).find((name) => waiting.has(name)) ?? 'cards';
  }

  function pickTab(tab) {
    picked = true;
    source = tab.dataset.notifyTab;
    markRead();
    render();
    content.scrollTop = 0;
    tab.focus({ preventScroll: true });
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
          const listed = body?.data?.items;
          if (!Array.isArray(listed)) throw new Error('Notifications missing');
          const next = listed.concat(body.data.warnings ?? []);
          tips = body.data.tips ?? [];
          const seen = readKeys(SEEN);
          const added = known ? next.filter((item) => !known.has(item.key) && !seen.has(item.key)) : [];
          known = new Set(next.map((item) => item.key));
          // Warnings are complete even when the list of cards and updates is capped.
          const complete = body.data.total === listed.length;
          for (const [storageKey, keys] of [[SEEN, seen], [CLEARED, readKeys(CLEARED)]]) {
            const kept = new Set([...keys].filter((key) =>
              known.has(key) || (!complete && !key.startsWith('warning:'))));
            if (kept.size !== keys.size) writeKeys(storageKey, kept);
          }
          const first = items === null;
          items = next;
          renderUpdate(next);
          failed = false;
          if (isOpen()) {
            // Opened before the first answer: only now is it known which tab has something new.
            if (first && !picked) chooseTab();
            markRead();
          }
          notifyBrowser(added.filter((item) => item.kind !== 'warning'));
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
    fresh = new Set();
    picked = false;
    chooseTab();
    clearTimeout(hideTimer);
    panel.hidden = false;
    void panel.offsetWidth;
    panel.inert = false;
    panel.dataset.open = 'true';
    toggle.setAttribute('aria-expanded', 'true');
    markRead();
    render();
    content.scrollTop = 0;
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
      if (sourceOf(item) === source && !fresh.has(item.key)) cleared.add(item.key);
    }
    writeKeys(CLEARED, cleared);
    render();
  });
  for (const [index, tab] of tabs.entries()) {
    tab.addEventListener('click', () => pickTab(tab));
    tab.addEventListener('keydown', (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      pickTab(tabs[(next + tabs.length) % tabs.length]);
    });
  }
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
  document.addEventListener('notify:tips', render);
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
    if (event.key === CLEARED || event.key === DISMISSED_TIPS || event.key === null) render();
    else if (event.key === SEEN) renderCounts();
  });
  schedule();
  render();
  void load();
}
