import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { requestKeys, splitRequests } from '../src/components/home-requests.mjs';

const item = (id, project, priority = 'urgent') => ({ id, ref: `@cards/${id}`, projectInfo: { id: project },
  priority });

test('tiles prefer a new project within each priority while the queue keeps waiting order', () => {
  const items = [item('a', 'one'), item('b', 'one'), item('c', 'two'), item('d', 'three', 'important')];
  assert.deepEqual(splitRequests(items), { tiles: [items[0], items[2], items[1]], queue: [items[3]], more: 0 });
  const same = [item('a', 'one'), item('b', 'one'), item('c', 'one'), item('d', 'one')];
  assert.deepEqual(splitRequests(same), { tiles: same.slice(0, 3), queue: same.slice(3), more: 0 });
});

test('requests are disjoint and the overflow counts only items outside tiles and queue', () => {
  for (const [length, more] of [[0, 0], [2, 0], [7, 0], [9, 2]]) {
    const items = Array.from({ length }, (_, i) => item(String(i), 'one'));
    const split = splitRequests(items);
    assert.equal(split.more, more);
    assert.equal(split.tiles.length, Math.min(3, length));
    assert.equal(split.queue.length, Math.max(0, Math.min(4, length - 3)));
    assert.equal(new Set([...split.tiles, ...split.queue]).size, length - more);
  }
});

test('keys use ids, falling back to the file reference for missing or repeated ids', () => {
  const items = [
    { id: 'c-one', ref: '@cards/a' },
    { id: null, ref: '@cards/b [#]"' },
    { id: 'c-one', ref: '@cards/c' },
    { id: 'c-two', ref: '@cards/d' },
  ];
  const keys = requestKeys(items);
  assert.deepEqual([...keys.values()], ['@cards/a', '@cards/b [#]"', '@cards/c', 'c-two']);
  for (const [item, key] of requestKeys([...items].reverse())) assert.equal(key, keys.get(item));
});

test('unidentified projects still have distinct tiles using their resolved references', () => {
  const items = ['@projects/a', '@projects/a', '@projects/b'].map((ref, index) => ({
    id: String(index), priority: 'urgent', projectInfo: { id: null, title: 'Same name', ref },
  }));
  assert.deepEqual(splitRequests(items).tiles, [items[0], items[2], items[1]]);
});

// Exercise the actual disclosure script without a browser, using the same before/after placements as the browser test.
function disclosureFixture() {
  const handlers = new Map(), elements = new Map(), body = {};
  let buttons = [];
  const document = {
    documentElement: { dataset: { motion: 'less' }, style: {} }, activeElement: body,
    addEventListener: (type, handler) => handlers.set(type, handler),
    getElementById: (id) => elements.get(id) ?? null,
    querySelectorAll: (selector) => selector.startsWith('.request-tile')
      ? buttons.filter((button) => button.tile) : buttons,
  };
  class Button {
    constructor(id) {
      this.id = `request-${id}`;
      this.open = false;
      this.panel = { hidden: true, getAnimations: () => [],
        contains: (node) => id === 'queue' && buttons.includes(node) && !node.tile && node !== this };
      elements.set(this.id, this);
      elements.set(`panel-${id}`, this.panel);
    }
    closest() { return this; }
    matches() { return this.tile; }
    getAttribute(name) { return name === 'aria-expanded' ? String(this.open) : this.id.replace('request-', 'panel-'); }
    setAttribute(name, value) { assert.equal(name, 'aria-expanded'); this.open = value === 'true'; }
    getBoundingClientRect() { return { top: 100 }; }
    focus(options) { assert.equal(options.preventScroll, true); document.activeElement = this; }
  }
  const button = (id) => elements.get(`request-${id}`) ?? new Button(id);
  const place = (tiles, rows) => {
    buttons = [...tiles, ...rows, 'queue'].map(button);
    for (const part of buttons) part.tile = tiles.some((id) => part.id === `request-${id}`);
  };
  const click = (id) => handlers.get('click')({ target: button(id) });
  const focus = (id) => { document.activeElement = id ? button(id) : body; };
  const live = (id) => handlers.get('live:updated')({ detail: { focusId: id ? button(id).id : null } });
  runInNewContext(readFileSync(new URL('../src/scripts/home-requests.js', import.meta.url), 'utf8'), {
    document, Element: Button,
  });
  place(['first', 'second', 'third'], ['row']);
  return { button, place, click, focus, live, document, body };
}

test('a pressed request takes focus without scrolling', () => {
  const f = disclosureFixture();
  f.click('third');
  assert.equal(f.document.activeElement, f.button('third'));
});

test('focus keeps the promoted row open even when another tile precedes it', () => {
  const f = disclosureFixture();
  f.click('queue');
  f.click('row');
  f.click('second');
  f.focus('row');
  f.place(['second', 'row', 'first'], ['third']);
  f.live('row');
  assert.equal(f.button('row').open, true);
  assert.equal(f.button('second').open, false);
});

test('a recently pressed tile demoted into a closed queue stays visible without focus', () => {
  const f = disclosureFixture();
  f.click('third');
  f.focus(null);
  f.place(['new', 'first', 'second'], ['third', 'row']);
  f.live();
  assert.equal(f.button('queue').panel.hidden, false);
  assert.equal(f.button('third').panel.hidden, false);
  assert.equal(f.document.activeElement, f.body);
  f.click('queue');
  f.focus(null);
  f.live();
  assert.equal(f.button('queue').panel.hidden, true, 'the last press explicitly closed the queue');
});

test('closing a row remembers the open tile if it moves to a closed queue', () => {
  const f = disclosureFixture();
  f.click('queue');
  f.click('row');
  f.click('third');
  f.click('row');
  f.focus(null);
  f.place(['new', 'first', 'second'], ['third', 'row']);
  f.button('queue').setAttribute('aria-expanded', 'false');
  f.button('queue').panel.hidden = true;
  f.live();
  assert.equal(f.button('queue').panel.hidden, false);
  assert.equal(f.button('third').panel.hidden, false);
});

test('a promoted row does not displace the recently pressed tile without focus', () => {
  const f = disclosureFixture();
  f.click('queue');
  f.click('row');
  f.click('first');
  f.focus(null);
  f.place(['row', 'second', 'first'], ['third']);
  f.live();
  assert.equal(f.button('first').open, true);
  assert.equal(f.button('row').open, false);
  assert.equal(f.document.activeElement, f.body);
});
