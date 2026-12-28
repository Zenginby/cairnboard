import { activity, AWAY_KEY, readAway, writeAway } from './away-state.js';

let storage;
try { storage = window.localStorage; } catch { /* First visit without storage. */ }
let state = readAway(storage);
let root, cached, failed = false, loading = false, pending = false, timer;
let lastMove = -Infinity, renderedSince, pressedSince;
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

function render() {
  if (!root) return;
  const active = document.activeElement;
  const focused = root.contains(active);
  const href = focused ? active.getAttribute('href') : null;
  root.hidden = Boolean(state?.dismissed);
  if (root.hidden) {
    if (focused) document.getElementById('main')?.focus();
    return;
  }
  const texts = root.dataset;
  const data = summary();
  // "Seen" acknowledges a visit only once its result is on screen, not while it is still loading.
  if (state?.since == null || data || failed) renderedSince = state?.since ?? null;
  const since = root.querySelector('[data-away-since]');
  const recent = state?.since == null && lookback !== null;
  root.querySelector('[data-away-recent]').hidden = boundary() != null;
  since.textContent = recent ? texts.recent : state?.since == null ? '' : format(texts.last, {
    date: new Intl.DateTimeFormat(texts.lang, { dateStyle: 'medium', timeStyle: 'short' })
      .format(new Date(data?.since ?? state.since)),
  });
  const counts = JSON.parse(texts.counts);
  const parts = [];
  for (const group of root.querySelectorAll('[data-away-group]')) {
    const kind = group.dataset.awayGroup;
    const entries = data?.trail && (data.jobs[kind] ?? data[kind]);
    group.hidden = !entries?.count;
    if (group.hidden) continue;
    const number = new Intl.NumberFormat(texts.lang);
    const count = number.format(entries.count);
    parts.push(format(counts[kind], { count }));
    const items = entries.items.slice(0, 5);
    const list = group.querySelector('ul');
    const nodes = items.map((item) => itemNode(kind, item, texts));
    if (list.children.length !== nodes.length || nodes.some((node, i) => !node.isEqualNode(list.children[i]))) {
      list.replaceChildren(...nodes);
    }
    const remaining = entries.count - items.length;
    group.querySelector('[data-away-more]').textContent = remaining > 0
      ? format(texts.more, { count: number.format(remaining) }) : '';
  }
  root.querySelector('[data-away-status]').textContent = boundary() == null ? texts.first
    : failed ? texts.error : !data ? texts.loading : !data.trail ? texts.trail
      : parts.join(' · ') || (recent ? texts.recentEmpty : texts.empty);
  root.querySelector('[data-away-about]').hidden = parts.length > 0;
  root.querySelector('[data-away-settings]').hidden = data?.trail !== false;
  root.querySelector('[data-away-retry]').hidden = !failed;
  if (focused && (!active.isConnected || active.closest('[hidden]'))) {
    const same = href && [...root.querySelectorAll('[data-away-group]:not([hidden]) a')]
      .find((link) => link.getAttribute('href') === href);
    (same || root.querySelector('#away-summary')).focus();
  }
  if (data && !recent && document.visibilityState === 'visible') flag('shown');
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
  loading = true;
  try {
    const response = await fetch(`/api/away?since=${encodeURIComponent(new Date(key).toISOString())}`,
      { credentials: 'same-origin' });
    const body = await response.json();
    if (!response.ok || !body.ok || !body.data) throw new Error(String(response.status));
    if (boundary() === key) { cached = { key, data: body.data }; failed = false; render(); }
  } catch {
    if (boundary() === key) { failed = true; render(); }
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
    root.querySelector('summary').focus({ preventScroll: true });
    refresh();
  }
  if (event.target.closest('[data-away-retry]')) { failed = false; render(); schedule(); }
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
