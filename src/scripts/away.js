import { activity, AWAY_KEY, readAway, writeAway } from './away-state.js';

let storage;
try { storage = window.localStorage; } catch { /* First visit without storage. */ }
let state = readAway(storage);
let root, cached, failed = false, loading = false, pending = false, timer;
let lastMove = -Infinity, renderedSince, pressedSince, requested, answered;
const freshState = () => storage ? readAway(storage) : state;

function save(next) {
  state = next;
  if (!writeAway(storage, next)) storage = undefined;
}

function touch() {
  const previous = state;
  const current = freshState();
  const next = activity(current, Date.now());
  if (next !== current) save(next);
  else state = next;
  if (previous?.since !== state.since || previous?.dismissed !== state.dismissed) refresh();
}

function flag(name) {
  const current = freshState();
  if (current && current.since === state?.since && !current[name]) save({ ...current, [name]: true });
}

const format = (text, values) => text.replace(/\{(\w+)\}/gu, (_, key) => String(values[key]));
// A first-visit lookback belongs to this page only. Never change the real visit boundary.
let lookback = null;
const boundary = () => state?.since ?? lookback;
const summary = () => cached && cached.key === boundary() ? cached.data : null;

function itemNode(kind, item, texts) {
  const li = document.createElement('li');
  const title = document.createElement(item.href ? 'a' : 'span');
  if (item.href) title.href = item.href;
  title.className = 'row-title';
  title.textContent = item.card?.title ?? item.title ?? item.text;
  li.append(title);
  const meta = document.createElement('p');
  meta.className = 'panel-subtitle';
  if (kind === 'moved') {
    const move = document.createElement('span');
    move.setAttribute('aria-hidden', 'true');
    move.textContent = [item.from, '→', item.to].filter(Boolean).join(' ');
    const spoken = document.createElement('span');
    spoken.className = 'sr-only';
    spoken.textContent = format(item.from ? texts.movedFrom : texts.movedTo, item);
    meta.append(move, spoken);
  } else if (kind === 'decisions') {
    const date = document.createElement('time');
    date.dateTime = item.date;
    date.textContent = new Intl.DateTimeFormat(texts.lang, { dateStyle: 'medium', timeZone: 'UTC' })
      .format(new Date(`${item.date}T12:00:00Z`));
    meta.append(date);
  } else {
    meta.textContent = [item.card?.project, item.card?.column].filter(Boolean).join(' · ');
  }
  if (meta.textContent) li.append(meta);
  return li;
}

function updateText(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

function render() {
  if (!root) return;
  const active = document.activeElement;
  const focused = root.contains(active);
  const href = focused ? active.getAttribute('href') : null;
  const texts = root.dataset;
  const key = boundary();
  const data = summary();
  const recent = state?.since == null && lookback !== null;
  const responding = requested !== undefined && requested === key;
  const entries = (kind) => data?.trail && !responding && (data.jobs[kind] ?? data[kind]);
  const groups = [...root.querySelectorAll('[data-away-group]')];
  const hasEntries = groups.some(({ dataset }) => entries(dataset.awayGroup)?.count > 0);
  const first = key == null;
  const trailOff = data?.trail === false && !failed && !responding;
  const awaiting = !first && !data && !failed && !root.hidden;
  root.hidden = Boolean(state?.dismissed || !(first || failed || trailOff || hasEntries
    || responding || awaiting || (answered !== undefined && answered === key)));
  // An empty result is as conclusive as a visible list; loading does not acknowledge a visit.
  if (!state?.dismissed && (first || failed || (data && !responding))) renderedSince = state?.since ?? null;
  if (root.hidden) {
    if (data && !state?.dismissed && !recent && document.visibilityState === 'visible') flag('shown');
    if (focused) document.getElementById('main')?.focus({ preventScroll: true });
    return;
  }
  const since = root.querySelector('[data-away-since]');
  updateText(since, !hasEntries ? '' : recent ? texts.recent : format(texts.last, {
    date: new Intl.DateTimeFormat(texts.lang, { dateStyle: 'medium', timeStyle: 'short' })
      .format(new Date(data.since ?? state.since)),
  }));
  const number = new Intl.NumberFormat(texts.lang);
  const counts = JSON.parse(texts.counts);
  const parts = [];
  let names = '';
  for (const group of groups) {
    const kind = group.dataset.awayGroup;
    const groupEntries = entries(kind);
    group.hidden = !groupEntries?.count;
    if (group.hidden) continue;
    if (kind === 'failed') {
      const titles = groupEntries.items.slice(0, 2).map((item) => item.card?.title ?? item.title ?? item.text);
      names = format(texts.failedNames, { titles: titles.join(', ') });
      if (groupEntries.count > titles.length) {
        names += ` ${format(texts.more, { count: number.format(groupEntries.count - titles.length) })}`;
      }
    } else {
      parts.push(format(counts[kind], { count: number.format(groupEntries.count) }));
    }
    const items = groupEntries.items.slice(0, 5);
    const list = group.querySelector('ul');
    const nodes = items.map((item) => itemNode(kind, item, texts));
    if (list.children.length !== nodes.length || nodes.some((node, i) => !node.isEqualNode(list.children[i]))) {
      list.replaceChildren(...nodes);
    }
    const remaining = groupEntries.count - items.length;
    updateText(group.querySelector('[data-away-more]'), remaining > 0
      ? format(texts.more, { count: number.format(remaining) }) : '');
  }
  updateText(root.querySelector('[data-away-failed]'), names);
  updateText(root.querySelector('[data-away-count]'), (names && parts.length ? ' · ' : '') + parts.join(' · '));
  const message = first ? texts.first : responding || awaiting ? texts.loading
    : failed ? (hasEntries ? ' · ' : '') + texts.error
      : trailOff ? texts.trail : hasEntries ? '' : recent ? texts.recentEmpty : texts.empty;
  updateText(root.querySelector('[data-away-state]'), message);
  const toggle = root.querySelector('#away-summary');
  toggle.hidden = !hasEntries;
  if (!hasEntries) {
    toggle.setAttribute('aria-expanded', 'false');
    root.querySelector('#away-groups').hidden = true;
  }
  root.querySelector('[data-away-recent]').hidden = !first;
  root.querySelector('[data-away-settings]').hidden = !trailOff;
  root.querySelector('[data-away-retry]').hidden = !failed || responding;
  if (focused && (!active.isConnected || active.closest('[hidden]'))) {
    const same = href && [...root.querySelectorAll('[data-away-group]:not([hidden]) a')]
      .find((link) => link.getAttribute('href') === href);
    (same || (toggle.hidden ? root.querySelector('#away-message') : toggle)).focus({ preventScroll: true });
  }
  if (data && !recent && !responding && document.visibilityState === 'visible') flag('shown');
}

// One request at a time, with a trailing refresh for changes that arrived during it.
function schedule() {
  if (!root || !state || boundary() == null || state.dismissed || document.visibilityState !== 'visible') return;
  pending = true;
  if (!loading && !timer) timer = setTimeout(load, 200);
}

async function load() {
  timer = undefined;
  pending = false;
  if (!root || !state || boundary() == null || state.dismissed || document.visibilityState !== 'visible') return;
  const key = boundary();
  const explicit = requested === key;
  loading = true;
  try {
    const response = await fetch(`/api/away?since=${encodeURIComponent(new Date(key).toISOString())}`,
      { credentials: 'same-origin' });
    const body = await response.json();
    if (!response.ok || !body.ok || !body.data) throw new Error(String(response.status));
    if (boundary() === key) {
      if (explicit) {
        requested = undefined;
        answered = key;
      }
      cached = { key, data: body.data };
      failed = false;
      render();
    }
  } catch {
    if (boundary() === key) {
      if (explicit) requested = undefined;
      failed = true;
      render();
    }
  } finally {
    loading = false;
    if (pending) schedule();
  }
}

function refresh() {
  root = document.querySelector('[data-away]');
  failed = false;
  render();
  schedule();
}

for (const event of ['pointerdown', 'keydown', 'wheel']) {
  window.addEventListener(event, (input) => {
    if (event === 'pointerdown' || event === 'keydown' && ['Enter', ' '].includes(input.key)) {
      pressedSince = input.target.closest?.('[data-away-dismiss]') ? renderedSince : undefined;
    }
    touch();
  }, { passive: true });
}
window.addEventListener('pointermove', () => {
  const now = Date.now();
  if (now >= lastMove && now - lastMove < 1000) return;
  lastMove = now;
  touch();
}, { passive: true });
window.addEventListener('focus', () => { touch(); schedule(); });
window.addEventListener('pageshow', (event) => { if (event.persisted) { touch(); schedule(); } });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { touch(); render(); schedule(); }
});
window.addEventListener('storage', (event) => {
  if (event.key !== AWAY_KEY && event.key !== null) return;
  const previous = state;
  state = readAway(storage);
  if (previous?.since !== state?.since || previous?.dismissed !== state?.dismissed) refresh();
});
document.addEventListener('click', (event) => {
  if (event.target.closest('[data-away-dismiss]')) {
    const since = pressedSince === undefined ? renderedSince : pressedSince;
    pressedSince = undefined;
    const current = freshState() ?? activity(null, Date.now());
    if (current.since === since) {
      save({ ...current, dismissed: true });
      render();
    } else {
      state = current;
      refresh();
    }
  }
  if (event.target.closest('[data-away-recent]') && state && state.since === null) {
    lookback = Date.now() - 24 * 60 * 60_000;
    requested = boundary();
    refresh();
  }
  if (event.target.closest('[data-away-retry]')) {
    requested = boundary();
    failed = false;
    render();
    schedule();
  }
  const toggle = event.target.closest('#away-summary');
  if (toggle) {
    const expanded = toggle.getAttribute('aria-expanded') !== 'true';
    toggle.setAttribute('aria-expanded', String(expanded));
    root.querySelector('#away-groups').hidden = !expanded;
  }
});
document.addEventListener('live:updated', () => {
  const next = document.querySelector('[data-away]');
  if (root !== next) {
    root = next;
    render();
    if (!summary() || failed) schedule();
  }
});
document.addEventListener('live:change', (event) => {
  if (event.detail?.kinds?.some((kind) => ['card', 'journal', 'board'].includes(kind))) schedule();
});
touch();
refresh();
