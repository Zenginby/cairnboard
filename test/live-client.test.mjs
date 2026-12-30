import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { setImmediate } from 'node:timers/promises';
import { pauseLive, resumeLive } from '../src/scripts/live-pause.js';

function fixture(visibility = 'visible', {
  notReady = false, delivery, dispatched, kept, disclosures = [], expanded = [], links = [], nextLinks = [],
} = {}) {
  const documentEvents = {}, windowEvents = {}, requests = [], sources = [], timers = new Map();
  let now = 100_000, timerId = 0, html = 'new content', replacements = 0, probeStatus = 200, pageText;
  const status = { textContent: '', dataset: { paused: 'Live updates paused', updated: 'Updated' } };
  const focused = { id: 'card-link', isConnected: true, getAttribute: () => '/cards/c-000001',
    focus(options) { this.restored = options.preventScroll; } };
  let currentLinks = links;
  const region = { dataset: { live: 'card project board' }, innerHTML: 'old content', contains: () => true,
    querySelectorAll: (selector) => {
      if (selector === '[data-live-keep][id]') return kept ? [kept] : [];
      if (selector === 'details[data-live-open][id]') return disclosures;
      if (selector === '[data-live-expanded][id]') return expanded;
      if (selector === '[href]') return currentLinks;
      return [];
    },
    querySelector: (selector) => selector === '[data-not-ready]' && notReady ? {} : null,
    replaceChildren: (...nodes) => { replacements++; region.innerHTML = nodes.join(''); currentLinks = nextLinks; } };
  const document = { documentElement: { dataset: {} }, visibilityState: visibility, activeElement: focused,
    querySelector: (selector) => selector === '[data-live]' ? region : status,
    getElementById: () => focused, addEventListener: (type, handler) => { documentEvents[type] = handler; },
    ...(dispatched ? { dispatchEvent: (event) => dispatched.push(event) } : {}) };
  const window = { scrollX: 10, scrollY: 120, scrollTo(options) { this.restored = options; },
    addEventListener: (type, handler) => { windowEvents[type] = handler; } };
  class EventSource {
    static CLOSED = 2;
    constructor(url) { assert.equal(url, '/api/events'); this.handlers = new Map(); this.readyState = 0; sources.push(this); }
    addEventListener(type, handler) { this.handlers.set(type, handler); }
    close() { this.readyState = EventSource.CLOSED; this.closed = true; }
  }
  class DOMParser {
    parseFromString(text) {
      const next = { innerHTML: text, get childNodes() { return [this.innerHTML]; },
        querySelectorAll: (selector) => {
          if (selector === '[data-live-keep][id]' && kept) return [{ id: kept.id, replaceWith(clone) {
            next.innerHTML = text.replace('empty box', clone.innerHTML);
          } }];
          if (selector === 'details[data-live-open][id]') return disclosures.map(({ id }) => ({
            id,
            set open(value) {
              next.innerHTML = next.innerHTML.replace(new RegExp(`<details id="${id}"(?: open)?>`, 'u'),
                `<details id="${id}"${value ? ' open' : ''}>`);
            },
          }));
          if (selector === '[data-live-expanded][id]') return expanded.filter(({ id }) =>
            text.includes(`id="${id}"`)).map(({ id, panel }) => ({
            id,
            getAttribute: () => panel,
            setAttribute(name, value) {
              assert.equal(name, 'aria-expanded');
              next.innerHTML = next.innerHTML.replace(`id="${id}" aria-expanded="false"`,
                `id="${id}" aria-expanded="${value}"`);
            },
          }));
          return [];
        } };
      return { title: 'Updated board', querySelector: () => next, getElementById: (id) =>
        text.includes(`id="${id}"`) ? { set hidden(value) {
          if (!value) next.innerHTML = next.innerHTML.replace(`id="${id}" hidden`, `id="${id}"`);
        } } : null };

    }
  }
  const fetch = async (url, options) => {
    requests.push({ url, options });
    if (options?.method === 'HEAD') return { status: probeStatus };
    return { ok: true, text: async () => pageText ? pageText() : html };
  };
  runInNewContext(readFileSync(new URL('../src/scripts/live-updates.js', import.meta.url), 'utf8'), {
    performance: { getEntriesByType: (type) => type === 'navigation' ? [{ deliveryType: delivery }] : [] },
    document, window, location: { href: 'http://example.test/board' }, EventSource, DOMParser, fetch,
    Date: { now: () => now },
    ...(dispatched ? { CustomEvent: class {
      constructor(type, init) { this.type = type; this.detail = init?.detail; }
    } } : {}),
    setTimeout(callback, delay) { const id = ++timerId; timers.set(id, { callback, at: now + delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
  });
  const emit = async (type, data, source = sources.at(-1)) => {
    if (type === 'open') source.readyState = 1;
    source.handlers.get(type)?.({ data: JSON.stringify(data) });
    await setImmediate();
  };
  const advance = async (ms) => {
    const end = now + ms;
    for (;;) {
      const next = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      now = next[1].at;
      timers.delete(next[0]);
      next[1].callback();
      await setImmediate();
    }
    now = end;
  };
  const visible = async (state) => { document.visibilityState = state; documentEvents.visibilitychange(); await setImmediate(); };
  return { status, requests, document, window, focused, emit, advance, visible, sources, region,
    setPageText: (read) => { pageText = read; }, setHTML: (text) => { html = text; },
    setProbe: (status) => { probeStatus = status; },
    documentEvents, windowEvents, replacements: () => replacements };
}

test('live client replaces only affected content, preserving focus and scroll without navigation', async () => {
  const f = fixture();
  await f.emit('change', { kinds: ['journal'] });
  assert.equal(f.requests.length, 0);
  await f.emit('change', { kinds: ['card'], ids: ['c-000001'] });
  assert.equal(f.replacements(), 1);
  assert.equal(f.requests[0].url, 'http://example.test/board');
  assert.equal(f.requests[0].options.credentials, 'same-origin');
  assert.equal(f.focused.restored, true);
  assert.equal(f.window.restored.top, 120);
  assert.equal(f.window.restored.left, 10);
  assert.equal(f.window.restored.behavior, 'instant');
  assert.equal(f.status.textContent, 'Updated');
});

test('focus falls back to the region when the replacement with the same id is hidden', async () => {
  const f = fixture();
  const replacement = { checkVisibility: () => false, focus() {} };
  const body = {};
  const replace = f.region.replaceChildren;
  f.region.replaceChildren = (...nodes) => {
    replace(...nodes);
    f.focused.isConnected = false;
    f.document.activeElement = body;
  };
  f.document.getElementById = () => replacement;
  f.region.focus = () => { f.document.activeElement = f.region; };
  await f.emit('change', { kinds: ['card'] });
  assert.equal(f.document.activeElement, f.region);
});

test('focus returns to a replacement made visible by live:updated', async () => {
  const f = fixture('visible', { dispatched: [] });
  let visible = false;
  const replacement = { checkVisibility: () => visible,
    focus() { if (visible) f.document.activeElement = this; } };
  f.document.getElementById = () => replacement;
  f.document.dispatchEvent = (event) => { if (event.type === 'live:updated') visible = true; };
  await f.emit('change', { kinds: ['card'] });
  assert.equal(f.document.activeElement, replacement);
});

test('every change is passed on to the page as live:change, whether or not it touches the region', async () => {
  const dispatched = [];
  const f = fixture('visible', { dispatched });
  await f.emit('change', { kinds: ['journal'], ids: [] });
  await f.emit('change', { kinds: ['update'], ids: [] });
  assert.equal(f.requests.length, 0, 'notification-only changes do not fetch the main region');
  await f.emit('change', { kinds: ['card'], ids: ['c-000001'] });
  const changes = dispatched.filter((event) => event.type === 'live:change');
  assert.equal(JSON.stringify(changes.map((event) => event.detail.kinds)), '[["journal"],["update"],["card"]]');
});

test('initial connection reconciles without refetching, swapping or announcing', async () => {
  const f = fixture();
  await f.emit('open');
  assert.deepEqual(f.requests.map(({ url }) => url), ['/api/reconcile']);
  assert.equal(f.replacements(), 0);
  assert.equal(f.focused.restored, undefined);
  assert.equal(f.status.textContent, '');
});

test('a not-ready page refetches after its first connection, in case the data appeared before it', async () => {
  const f = fixture('visible', { notReady: true });
  await f.emit('open');
  assert.deepEqual(f.requests.map(({ url }) => url), ['/api/reconcile', 'http://example.test/board']);
  assert.equal(f.replacements(), 1);
});

test('a page delivered from a prefetch refetches once after its first connection, then stays quiet', async () => {
  const f = fixture('visible', { delivery: 'navigational-prefetch' });
  await f.emit('open');
  assert.deepEqual(f.requests.map(({ url }) => url), ['/api/reconcile', 'http://example.test/board']);
  assert.equal(f.replacements(), 1);
  await f.emit('open');
  assert.equal(f.replacements(), 1, 'a later connection does not refetch again by itself');
});

test('a page loaded the ordinary way does not refetch on connect', async () => {
  const f = fixture('visible', { delivery: '' });
  await f.emit('open');
  assert.deepEqual(f.requests.map(({ url }) => url), ['/api/reconcile']);
  assert.equal(f.replacements(), 0);
});

test('automatic reconnect reports three failures then refreshes missed content', async () => {
  const f = fixture();
  await f.emit('error');
  await f.emit('error');
  assert.equal(f.status.textContent, '');
  await f.emit('error');
  assert.equal(f.status.textContent, 'Live updates paused');
  await f.emit('open');
  assert.equal(f.status.textContent, 'Updated');
  assert.equal(f.sources.length, 1, 'CONNECTING errors use EventSource reconnect');
  assert.equal(f.replacements(), 1);
});

test('hidden tabs close streams, cancel retries and reopen with one reconcile and refresh', async () => {
  const f = fixture();
  const first = f.sources[0];
  await f.visible('hidden');
  assert.equal(first.closed, true);
  f.windowEvents.focus();
  assert.equal(f.requests.length, 0);
  await f.emit('error', undefined, first);
  await f.advance(60_000);
  assert.equal(f.sources.length, 1);
  await f.visible('visible');
  assert.equal(f.sources.length, 2);
  f.windowEvents.focus();
  await f.emit('open');
  assert.equal(f.requests.filter(({ url }) => url === '/api/reconcile').length, 1);
  assert.equal(f.replacements(), 1);
  const hidden = fixture('hidden');
  assert.equal(hidden.sources.length, 0);
});

test('terminal SSE failures immediately pause and retry with capped backoff', async () => {
  const f = fixture();
  for (const delay of [2000, 5000, 15_000, 60_000, 60_000]) {
    const count = f.sources.length;
    f.sources.at(-1).readyState = 2;
    await f.emit('error');
    assert.equal(f.status.textContent, 'Live updates paused');
    await f.advance(delay - 1);
    assert.equal(f.sources.length, count);
    await f.advance(1);
    assert.equal(f.sources.length, count + 1);
  }
  await f.emit('open');
  assert.equal(f.replacements(), 1);
  f.sources.at(-1).readyState = 2;
  await f.emit('error');
  const count = f.sources.length;
  await f.visible('hidden');
  await f.advance(60_000);
  assert.equal(f.sources.length, count, 'hidden tabs do not retry');
});

test('unchanged content is not swapped and update announcements clear and can repeat', async () => {
  const f = fixture();
  f.setHTML(f.region.innerHTML);
  await f.emit('change', { kinds: ['card'] });
  assert.equal(f.replacements(), 0);
  assert.equal(f.status.textContent, '');
  f.setHTML('changed');
  await f.emit('change', { kinds: ['card'] });
  assert.equal(f.status.textContent, 'Updated');
  await f.advance(3000);
  assert.equal(f.status.textContent, '');
  await f.emit('change', { kinds: ['card'] });
  assert.equal(f.replacements(), 1);
  assert.equal(f.status.textContent, '');
  f.setHTML('changed again');
  await f.emit('change', { kinds: ['card'] });
  assert.equal(f.status.textContent, 'Updated');
  assert.equal(f.replacements(), 2);
});

test('a 404 on the stream (live updates switched off) stops the retries for good', async () => {
  const f = fixture();
  f.setProbe(404);
  f.sources.at(-1).readyState = 2;
  await f.emit('error');
  assert.equal(f.status.textContent, 'Live updates paused');
  await f.advance(2000);
  assert.equal(f.sources.length, 1, 'no new connection');
  assert.equal(f.status.textContent, '', 'the paused notice is not left behind');
  await f.advance(10 * 60_000);
  assert.equal(f.sources.length, 1);
  assert.deepEqual(f.requests.map(({ options }) => options?.method), ['HEAD'], 'one probe, then silence');
  assert.equal(f.requests[0].url, '/api/events');
});

test('a failed probe or a non-404 answer keeps retrying with the usual backoff', async () => {
  const f = fixture();
  f.setProbe(503);
  f.sources.at(-1).readyState = 2;
  await f.emit('error');
  await f.advance(2000);
  assert.equal(f.sources.length, 2);
  f.sources.at(-1).readyState = 2;
  await f.emit('error');
  await f.advance(5000);
  assert.equal(f.sources.length, 3);
});

test('paused live updates coalesce into one refresh after a move resumes', async () => {
  const f = fixture();
  f.document.documentElement.dataset.livePaused = 'true';
  await f.emit('change', { kinds: ['card'] });
  await f.emit('change', { kinds: ['board'] });
  assert.equal(f.requests.length, 0);
  assert.equal(f.replacements(), 0);
  delete f.document.documentElement.dataset.livePaused;
  f.documentEvents['live:resume']();
  await setImmediate();
  assert.equal(f.requests.length, 1);
  assert.equal(f.replacements(), 1);
});

test('a page fetch already in flight cannot replace the board after a drag pauses it', async () => {
  const f = fixture();
  let release;
  f.setPageText(() => new Promise((done) => { release = done; }));
  await f.emit('change', { kinds: ['card'] });
  assert.equal(f.requests.length, 1);
  f.document.documentElement.dataset.livePaused = 'true';
  release('stale page');
  await setImmediate();
  assert.equal(f.replacements(), 0);
  f.setPageText(null);
  f.setHTML('fresh page');
  delete f.document.documentElement.dataset.livePaused;
  f.documentEvents['live:resume']();
  await setImmediate();
  assert.equal(f.requests.length, 2);
  assert.equal(f.region.innerHTML, 'fresh page');
});

test('per-owner live pause stays active until every owner resumes', () => {
  const events = [];
  const doc = {
    documentElement: { dataset: {} },
    dispatchEvent(event) { events.push(event.type); },
  };
  pauseLive('A', doc);
  pauseLive('B', doc);
  assert.equal(doc.documentElement.dataset.livePaused, 'true');
  assert.equal(doc.documentElement.dataset.livePausedBy, 'A B');

  resumeLive('A', doc);
  assert.equal(doc.documentElement.dataset.livePaused, 'true');
  assert.equal(doc.documentElement.dataset.livePausedBy, 'B');
  assert.deepEqual(events, []);

  resumeLive('B', doc);
  assert.equal(doc.documentElement.dataset.livePaused, undefined);
  assert.equal(doc.documentElement.dataset.livePausedBy, undefined);
  assert.deepEqual(events, ['live:resume']);
});

test('a pause flag cleared from outside does not leave a stale owner holding the pause', () => {
  const doc = { documentElement: { dataset: { livePaused: 'true' } }, dispatchEvent() {} };
  pauseLive('A', doc);
  resumeLive('A', doc);
  assert.equal(doc.documentElement.dataset.livePaused, 'true');
  delete doc.documentElement.dataset.livePaused;
  pauseLive('B', doc);
  assert.equal(doc.documentElement.dataset.livePausedBy, 'B');
  resumeLive('B', doc);
  assert.equal(doc.documentElement.dataset.livePaused, undefined);
  assert.equal(doc.documentElement.dataset.livePausedBy, undefined);
});

test('client-rendered live content does not cause a swap until the server content changes', async () => {
  const kept = { id: 'away-line', cloneNode(deep) {
    assert.equal(deep, true);
    return { innerHTML: 'drawn box' };
  } };
  const f = fixture('visible', { kept });
  f.region.innerHTML = 'board drawn box';
  f.setHTML('board empty box');
  await f.emit('change', { kinds: ['card'] });
  assert.equal(f.replacements(), 0);
  assert.equal(f.status.textContent, '');
  f.setHTML('changed board empty box');
  await f.emit('change', { kinds: ['card'] });
  assert.equal(f.replacements(), 1);
  assert.equal(f.region.innerHTML, 'changed board drawn box');
});


test('live updates preserve both open and closed disclosures before deciding whether to swap', async () => {
  const f = fixture('visible', { disclosures: [{ id: 'home-picker', open: true },
    { id: 'second-details', open: false }] });
  const current = '<details id="home-picker" open>picker</details><details id="second-details">waiting</details>';
  const server = '<details id="home-picker">picker</details><details id="second-details" open>waiting</details>';
  f.region.innerHTML = current;
  f.setHTML(server);
  await f.emit('change', { kinds: ['card'] });
  assert.equal(f.replacements(), 0);
  assert.equal(f.status.textContent, '');
  f.setHTML(server.replace('>waiting<', '>changed<'));
  await f.emit('change', { kinds: ['card'] });
  assert.equal(f.replacements(), 1);
  assert.equal(f.region.innerHTML, current.replace('>waiting<', '>changed<'));
});

test('href focus returns to the corresponding visible match, or the first visible match if it vanished', async () => {
  const link = (visible) => ({
    getAttribute: () => '/cards/c-000001', checkVisibility: () => visible,
    focus() { this.restored = true; },
  });
  for (const hasSecond of [true, false]) {
    const active = link(true), hidden = link(false), first = link(true), second = link(true);
    const f = fixture('visible', { links: [link(false), link(true), active],
      nextLinks: [hidden, first, ...(hasSecond ? [second] : [])] });
    f.document.activeElement = active;
    await f.emit('change', { kinds: ['card'] });
    assert.equal(hidden.restored, undefined);
    assert.equal(first.restored, hasSecond ? undefined : true);
    assert.equal(second.restored, hasSecond ? true : undefined);
  }
});

test('href focus keeps the first match fallback when visibility checks are unavailable', async () => {
  const link = () => ({ getAttribute: () => '/cards/c-000001', focus() { this.restored = true; } });
  const active = link(), first = link(), second = link();
  const f = fixture('visible', { links: [link(), active], nextLinks: [first, second] });
  f.document.activeElement = active;
  await f.emit('change', { kinds: ['card'] });
  assert.equal(first.restored, true);
  assert.equal(second.restored, undefined);
});

test('live updates preserve expanded buttons and panels before comparing the page', async () => {
  const id = 'request-%40cards%2Fa%20%5B%23%5D', panel = 'panel-a';
  const f = fixture('visible', { expanded: [{ id, panel,
    getAttribute: () => 'true' }] });
  const closed = `<button id="${id}" aria-expanded="false"></button><div id="${panel}" hidden>question</div>`;
  const open = closed.replace('expanded="false"', 'expanded="true"').replace(' hidden', '');
  f.region.innerHTML = open;
  f.setHTML(closed);
  await f.emit('change', { kinds: ['card'] });
  assert.equal(f.replacements(), 0);
  f.setHTML(closed.replace('question', 'changed'));
  await f.emit('change', { kinds: ['card'] });
  assert.equal(f.region.innerHTML, open.replace('question', 'changed'));
});

test('a removed request leaves while another stays expanded and focus returns to the live region', async () => {
  const f = fixture('visible', { expanded: [
    { id: 'request-gone', panel: 'panel-gone', getAttribute: () => 'true' },
    { id: 'request-stays', panel: 'panel-stays', getAttribute: () => 'true' },
  ] });
  f.focused.id = 'request-gone';
  f.document.getElementById = () => null;
  const replace = f.region.replaceChildren;
  f.region.replaceChildren = (...nodes) => {
    replace(...nodes);
    f.focused.isConnected = false;
  };
  f.region.focus = () => { f.document.activeElement = f.region; };
  f.region.innerHTML = '<button id="request-gone" aria-expanded="true"></button><div id="panel-gone"></div>'
    + '<button id="request-stays" aria-expanded="true"></button><div id="panel-stays"></div>';
  f.setHTML('<button id="request-stays" aria-expanded="false"></button><div id="panel-stays" hidden></div>');
  await f.emit('change', { kinds: ['card'] });
  assert.equal(f.region.innerHTML,
    '<button id="request-stays" aria-expanded="true"></button><div id="panel-stays"></div>');
  assert.equal(f.document.activeElement, f.region);
});
