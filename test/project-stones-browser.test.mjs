import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { launchLiveChromium } from './support/live-browser.mjs';
import { createApp } from '../server/app.mjs';
import { createApi } from '../server/api.mjs';
import { createCards } from '../server/cards.mjs';
import { createEvents } from '../server/events.mjs';
import { createGuard } from '../server/guard.mjs';
import { createRead } from '../server/read.mjs';
import { createWrites } from '../server/writes.mjs';
import { loginUrl, siteHost } from '../server/session.mjs';
import { openContext } from '../core/context.mjs';
import { addCard, moveCard } from '../core/card.mjs';
import { create } from '../core/project.mjs';
import { update } from '../core/entity.mjs';
import { renderMarkdown } from '../core/render.mjs';
import { fixedClock, seedDataDir, tempDir } from './support/env.mjs';
import { liveCleanup, liveUnavailable, integrationUnavailable, appBuildSkip } from './support/live.mjs';

process.env.CAIRN_LANGUAGE = 'tr';
const repo = fileURLToPath(new URL('../', import.meta.url));
const key = Buffer.alloc(32, 14), instance = 'run-bbbbbbbbbbbbbbbb';
const skip = appBuildSkip();

// Record actual Web Animations, even if the test runner cannot inspect the page during their short lifetimes.
function observeStones() {
  const seen = new WeakSet();
  window.stoneSamples = [];
  const sample = () => {
    for (const animation of document.getAnimations()) {
      const target = animation.effect?.target;
      const box = target?.closest('.project-box');
      if (!box || seen.has(animation)) continue;
      seen.add(animation);
      const stones = box.querySelector('[data-stones]');
      window.stoneSamples.push({
        path: stones.dataset.stones, share: stones.dataset.percent,
        text: box.querySelector('[data-stones-count]').textContent,
        target: target.hasAttribute('data-stones-count') ? 'count'
          : target.hasAttribute('data-stone-color') ? 'color' : 'laid',
        frames: animation.effect.getKeyframes(), timing: animation.effect.getTiming(),
      });
      if (window.pauseWaves && animation.effect.getTiming().duration === 332) animation.pause();
      if (window.pauseCounts && target.hasAttribute('data-stones-count')
        && animation.effect.getTiming().duration === 500) {
        animation.pause();
        animation.currentTime = 100;
      }
    }
  };
  const frame = () => { sample(); requestAnimationFrame(frame); };
  requestAnimationFrame(frame);
  // The live event is synchronous with the DOM swap. Sample after all its listeners have run.
  document.addEventListener('live:updated', () => queueMicrotask(sample));
  document.addEventListener('DOMContentLoaded', () => queueMicrotask(sample));
  // When the page was first drawn depends on the machine; the tests say it themselves.
  const entries = performance.getEntriesByType.bind(performance);
  performance.getEntriesByType = (type) => type !== 'paint' ? entries(type)
    : localStorage.getItem('test-drawn-early') ? [{ startTime: performance.now() - 1000 }] : [];
  const set = window.setInterval.bind(window), clear = window.clearInterval.bind(window);
  window.waveIntervals = new Set();
  window.waveBeats = 0;
  window.setInterval = (callback, delay, ...args) => {
    if (delay !== 4800) return set(callback, delay, ...args);
    const id = set(() => { callback(...args); sample(); window.waveBeats++; }, delay);
    window.waveIntervals.add(id);
    return id;
  };
  window.clearInterval = (id) => { window.waveIntervals.delete(id); clear(id); };
}

test('project stones settle, follow live changes, and wave only while work is in view', { skip, timeout: 150_000 },
  async (t) => {
    const cleanup = liveCleanup(t);
    const { browser, unavailable } = await launchLiveChromium();
    if (!browser) return integrationUnavailable(t, unavailable);
    cleanup(() => browser.close());
    const server = createServer();
    cleanup(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); });
    try {
      await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    } catch (error) {
      if (!['EPERM', 'EACCES'].includes(error.code)) throw error;
      return liveUnavailable(t, 'Loopback listen unavailable');
    }
    const port = server.address().port;
    const dataDir = tempDir(t), home = tempDir(t), clock = fixedClock(new Date().toISOString());
    seedDataDir(dataDir, { register: false });
    const options = { dataDir, home, clock, env: {} };
    const open = () => openContext({ mode: 'read', ...options });
    const agent = () => openContext({ mode: 'write', ...options, actor: 'cli:worker' });
    const openWrite = () => openContext({ mode: 'write', ...options, actor: 'web:owner' });
    const project = create(agent(), { title: 'Reading room' }).entity;
    const quiet = create(agent(), { title: 'Garden', status: 'paused' }).entity;
    const empty = create(agent(), { title: 'Workshop' }).entity;
    const ids = Array.from({ length: 10 }, (_, i) =>
      addCard(agent(), { title: `Task ${i}`, project: project.id }).entity.id);
    for (const id of ids.slice(0, 3)) moveCard(agent(), id, { column: 'done' });
    moveCard(agent(), ids[9], { column: 'doing' });
    const quietCard = addCard(agent(), { title: 'Plant a tree', project: quiet.id }).entity.id;
    moveCard(agent(), quietCard, { column: 'done' });
    const watcher = new EventEmitter();
    watcher.reconcile = async () => {};
    const events = createEvents(watcher);
    cleanup(() => events.close());
    const cards = createCards({ key, port, open, openWrite });
    const writes = createWrites({ key, port, routes: cards.routes });
    const { handler } = await import('../dist/app/server/entry.mjs');
    server.on('request', createApp({ root: repo, handler,
      guard: createGuard({ port, key, instance, writable: writes.writable }), writes: writes.handle,
      api: createApi({ open, events, render: renderMarkdown }),
      locals: { cards, cairn: createRead({ open, render: renderMarkdown }) } }));

    const context = await browser.newContext({ viewport: { width: 1400, height: 1000 },
      reducedMotion: 'no-preference' });
    cleanup(() => context.close());
    await context.addInitScript(observeStones);
    const page = await context.newPage(), errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    const origin = `http://${siteHost(key)}:${port}`;
    const box = page.locator('.project-box').filter({ has: page.getByRole('heading', { name: 'Reading room' }) });
    const stones = box.locator('[data-stones]');
    const number = box.locator('[data-stones-count]');
    const path = project.path;
    const samples = () => page.evaluate((path) => window.stoneSamples.filter((s) => s.path === path), path);
    const clearSamples = () => page.evaluate(() => { window.stoneSamples.length = 0; });
    const waitAtRest = async (share) => {
      await page.waitForFunction(({ path, share }) => {
        const svg = [...document.querySelectorAll('[data-stones]')].find((s) => s.dataset.stones === path);
        const box = svg?.closest('.project-box');
        return svg?.dataset.percent === String(share)
          && box.querySelector('[data-stones-count]').textContent === `%${share}`
          && !document.getAnimations().some((a) => box.contains(a.effect?.target));
      }, { path, share });
    };
    const checkServerBoxes = async () => {
      assert.equal(await page.evaluate(async () => {
        const html = await (await fetch(location.href)).text();
        const server = new DOMParser().parseFromString(html, 'text/html');
        const boxes = (root) => [...root.querySelectorAll('.project-box')].map((b) => b.outerHTML);
        return JSON.stringify(boxes(document)) === JSON.stringify(boxes(server));
      }), true);
    };
    const change = async (id, column, share) => {
      clock.advance(1000);
      moveCard(agent(), id, { column });
      watcher.emit('change', { kinds: ['card'] });
      await page.waitForFunction(({ path, share }) => [...document.querySelectorAll('[data-stones]')]
        .some((s) => s.dataset.stones === path && s.dataset.percent === String(share)), { path, share });
    };
    const nextBeat = async () => {
      const beat = await page.evaluate(() => window.waveBeats);
      await page.waitForFunction((beat) => window.waveBeats > beat, beat, { timeout: 10_000 });
    };

    const connected = page.waitForResponse((res) => res.url().endsWith('/api/events'));
    await page.goto(loginUrl(port, key, instance));
    await page.waitForURL(origin + '/');
    await connected;
    await page.waitForFunction((path) => window.stoneSamples.some((s) =>
      s.path === path && s.target === 'count' && s.timing.duration === 700), path);
    const settled = await samples();
    assert.equal(settled.filter((s) => s.target === 'laid' && s.timing.duration === 400).length, 3);
    assert.ok(Number(settled.find((s) => s.target === 'count').text.slice(1)) < 30, 'the number counts up');
    await waitAtRest(30);
    await checkServerBoxes();
    assert.equal(await page.evaluate((path) => JSON.parse(sessionStorage.getItem('cairn-stones'))[path], path), 30);

    await page.reload();
    await waitAtRest(30);
    assert.equal((await samples()).filter((s) => s.timing.duration === 700).length, 0);

    // Stones that were on screen for a while before the script ran are not taken away to settle.
    await page.evaluate(() => {
      localStorage.setItem('test-drawn-early', '1');
      sessionStorage.removeItem('cairn-stones');
    });
    await page.reload();
    await waitAtRest(30);
    assert.equal((await samples()).filter((s) => s.timing.duration === 700).length, 0);
    await page.evaluate(() => localStorage.removeItem('test-drawn-early'));
    const projectsConnected = page.waitForResponse((res) => res.url().endsWith('/api/events'));
    await page.goto(origin + '/projects');
    await projectsConnected;
    await waitAtRest(30);
    assert.equal((await samples()).filter((s) => s.timing.duration === 700).length, 0);
    assert.equal(await page.evaluate(() => new Set([...document.querySelectorAll('clipPath[id]')].map((n) => n.id))
      .size === document.querySelectorAll('clipPath[id]').length), true);
    await clearSamples();
    await page.evaluate(() => { window.pauseCounts = true; });
    await change(ids[3], 'done', 40);
    await page.waitForFunction((path) => window.stoneSamples.some((s) =>
      s.path === path && s.share === '40' && s.target === 'count'), path);
    const changed = (await samples()).filter((s) => s.share === '40');
    assert.equal(changed.find((s) => s.target === 'count').text, '%30');
    assert.equal(changed.filter((s) => s.target === 'laid' && s.timing.duration === 400).length, 1);
    const colors = changed.filter((s) => s.target === 'color' && s.timing.duration === 500);
    assert.equal(colors.length, 1);
    assert.match(colors[0].frames[0].transform, /^translateX\(-/u);
    assert.equal(colors[0].frames[1].transform, 'translateX(0px)');

    // Interrupt each count while it is still running, using its animation's timeline.
    for (const [id, share] of [[ids[4], 50], [ids[5], 60], [ids[6], 70]]) {
      const start = (await samples()).find((s) => s.share === String(share - 10) && s.target === 'count').text;
      const shown = await number.evaluate(async (node) => {
        const count = document.getAnimations().find((a) => a.effect?.target === node);
        await count.ready;
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return { text: node.textContent, progress: count.effect.getComputedTiming().progress };
      });
      const old = Number(start.slice(1)), target = share - 10;
      assert.equal(shown.text, `%${Math.round(old + (target - old) * shown.progress)}`);
      if (share === 70) await page.evaluate(() => { window.pauseCounts = false; });
      await change(id, 'done', share);
      await page.waitForFunction(({ path, share }) => window.stoneSamples.some((s) =>
        s.path === path && s.share === String(share) && s.target === 'count'), { path, share });
      assert.equal((await samples()).find((s) => s.share === String(share) && s.target === 'count').text, shown.text);
    }
    await waitAtRest(70);
    await checkServerBoxes();
    await clearSamples();
    await change(ids[6], 'backlog', 60);
    await waitAtRest(60);
    const lower = (await samples()).filter((s) => s.share === '60');
    const slidingOut = lower.find((s) => s.target === 'color' && s.timing.duration === 500);
    assert.equal(slidingOut.frames[0].transform, 'translateX(0px)');
    assert.match(slidingOut.frames[1].transform, /^translateX\(-/u);
    assert.equal(lower.filter((s) => s.target === 'laid' && s.timing.duration === 400).length, 0);
    await checkServerBoxes();

    await box.evaluate((node) => { window.drawnBox = node; });
    const refreshed = page.waitForResponse((res) => res.url() === origin + '/projects');
    watcher.emit('change', { kinds: ['card'] });
    const response = await refreshed;
    await response.finished();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.waitForFunction(() => !document.querySelector('[data-live-status]').textContent);
    assert.equal(await box.evaluate((node) => node === window.drawnBox), true);

    await stones.scrollIntoViewIfNeeded();
    await page.evaluate(() => { window.pauseWaves = true; });
    await clearSamples();
    await page.waitForFunction((path) => window.stoneSamples.some((s) =>
      s.path === path && s.timing.duration === 332), path, { timeout: 10_000 });
    const waves = await page.evaluate(() => window.stoneSamples.filter((s) => s.timing.duration === 332));
    assert.equal(waves.length, 6);
    assert.ok(waves.every((s) => s.path === path));
    assert.deepEqual(waves.map((s) => s.timing.delay), [0, 83, 166, 249, 332, 415]);
    assert.deepEqual(waves[0].frames.map((f) => f.offset), [0, 0.25, 0.75, 1]);
    assert.ok(waves[0].frames.slice(0, 3).every((f) => /^steps\(1(?:, jump-end)?\)$/u.test(f.easing)));
    assert.equal(await page.evaluate(() => window.waveIntervals.size), 1);

    // Turning background motion off cancels even a wave that has already started.
    const stopped = await page.evaluate(async () => {
      window.pauseWaves = false;
      const waves = document.getAnimations().filter((a) => a.effect.getTiming().duration === 332);
      for (const wave of waves) wave.pause();
      document.documentElement.dataset.sceneMotion = 'off';
      await Promise.resolve();
      return { before: waves.length, after: waves.filter((wave) => wave.playState !== 'idle').length };
    });
    assert.ok(stopped.before > 0);
    assert.equal(stopped.after, 0);
    await page.evaluate(() => { document.documentElement.dataset.sceneMotion = 'on'; });

    // A box whose number is still running is left out of the beat.
    await page.evaluate(() => { window.pauseCounts = true; });
    await change(ids[6], 'done', 70);
    await page.waitForFunction((path) => window.stoneSamples.some((s) =>
      s.path === path && s.share === '70' && s.target === 'count'), path);
    await page.evaluate(() => { document.documentElement.dataset.sceneMotion = 'off'; });
    assert.equal(await number.evaluate((node) => node.getAnimations().some((a) => a.playState === 'paused')), true);
    await page.evaluate(() => { document.documentElement.dataset.sceneMotion = 'on'; });
    await clearSamples();
    await nextBeat();
    assert.equal((await samples()).filter((s) => s.timing.duration === 332).length, 0);
    await page.evaluate(() => {
      window.pauseCounts = false;
      for (const animation of document.getAnimations()) if (animation.playState === 'paused') animation.finish();
    });
    await waitAtRest(70);
    await change(ids[6], 'backlog', 60);
    await waitAtRest(60);

    // A page kept by the browser for the back button has no timer; coming back starts one.
    const timers = (name) => page.evaluate((name) => {
      window.dispatchEvent(new PageTransitionEvent(name, { persisted: true }));
      return window.waveIntervals.size;
    }, name);
    assert.deepEqual([await timers('pagehide'), await timers('pageshow'), await timers('pageshow')], [0, 1, 1]);

    await page.evaluate(() => Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }));
    await clearSamples();
    await nextBeat();
    assert.equal((await samples()).filter((s) => s.timing.duration === 332).length, 0);
    await page.evaluate(() => { delete document.hidden; });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await clearSamples();
    await nextBeat();
    assert.equal((await samples()).filter((s) => s.timing.duration === 332).length, 0);
    await change(ids[6], 'done', 70);
    await waitAtRest(70);
    assert.ok((await samples()).some((s) => s.target === 'count' && s.timing.duration === 150
      && s.frames[0].opacity === '0'));
    assert.ok((await samples()).every((s) => s.target === 'count'));
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(() => { document.documentElement.dataset.motion = 'less'; });
    await clearSamples();
    await nextBeat();
    assert.equal((await samples()).length, 0);
    await change(ids[6], 'backlog', 60);
    await waitAtRest(60);
    assert.ok((await samples()).some((s) => s.target === 'count' && s.timing.duration === 150));
    await page.evaluate(() => { delete document.documentElement.dataset.motion; });
    await checkServerBoxes();

    // "Background motion: off" in Settings keeps the stones still as well.
    await page.evaluate(() => { document.documentElement.dataset.sceneMotion = 'off'; });
    await clearSamples();
    await nextBeat();
    assert.equal((await samples()).length, 0);
    await page.evaluate(() => { document.documentElement.dataset.sceneMotion = 'on'; });

    // Moving out of view is enough to skip a beat.
    await page.setViewportSize({ width: 390, height: 200 });
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForFunction((path) => [...document.querySelectorAll('[data-stones]')]
      .find((s) => s.dataset.stones === path).closest('.project-box').getBoundingClientRect().bottom <= 0, path);
    await clearSamples();
    await nextBeat();
    assert.equal((await samples()).length, 0);
    await page.setViewportSize({ width: 1400, height: 1000 });

    await page.goBack();
    await waitAtRest(60);
    await page.goForward();
    await waitAtRest(60);
    await stones.scrollIntoViewIfNeeded();
    assert.equal(await page.evaluate(() => window.waveIntervals.size), 1);
    await clearSamples();
    await nextBeat();
    assert.equal((await samples()).filter((s) => s.timing.duration === 332).length, 6);
    await checkServerBoxes();

    // A new project with no memory stays at rest.
    await clearSamples();
    const newProject = create(agent(), { title: 'Library' }).entity;
    const newCard = addCard(agent(), { title: 'Find books', project: newProject.id }).entity.id;
    moveCard(agent(), newCard, { column: 'done' });
    watcher.emit('change', { kinds: ['project', 'card'] });
    await page.getByRole('heading', { name: 'Library' }).waitFor();
    assert.equal(await page.evaluate((path) => window.stoneSamples.some((s) => s.path === path),
      newProject.path), false);

    const zero = addCard(agent(), { title: 'Find tools', project: empty.id }).entity.id;
    const emptyBox = page.locator('.project-box').filter({ has: page.getByRole('heading', { name: 'Workshop' }) });
    watcher.emit('change', { kinds: ['card'] });
    await page.waitForFunction((path) => [...document.querySelectorAll('[data-stones]')]
      .some((s) => s.dataset.stones === path && s.dataset.percent === '0'), empty.path);
    await page.evaluate(() => { window.pauseCounts = true; });
    update(agent(), 'card', zero, { project: null });
    watcher.emit('change', { kinds: ['card'] });
    await page.waitForFunction((path) => [...document.querySelectorAll('[data-stones]')]
      .some((s) => s.dataset.stones === path && s.dataset.percent === ''), empty.path);
    assert.equal(await emptyBox.locator('[data-stones-count]').textContent(), '–');
    assert.equal(await page.evaluate((path) => JSON.parse(sessionStorage.getItem('cairn-stones'))[path],
      empty.path), null);
    await page.evaluate(() => { window.pauseCounts = false; });

    // A project with no cards starts from zero when its first card is completed.
    const first = addCard(agent(), { title: 'Find tools', project: empty.id }).entity.id;
    moveCard(agent(), first, { column: 'done' });
    watcher.emit('change', { kinds: ['card'] });
    await page.waitForFunction((path) => window.stoneSamples.some((s) =>
      s.path === path && s.target === 'count' && s.text === '%0'), empty.path);
    await page.waitForFunction((path) => [...document.querySelectorAll('[data-stones]')]
      .find((s) => s.dataset.stones === path).closest('.project-box')
      .querySelector('[data-stones-count]').textContent === '%100', empty.path);
    await checkServerBoxes();

    // A page that opened without any box still moves the first one a live update brings.
    const setAside = async (status) => {
      clock.advance(1000);
      for (const { id } of [project, empty, newProject]) update(agent(), 'project', id, { status });
    };
    await setAside('paused');
    const homeConnected = page.waitForResponse((res) => res.url().endsWith('/api/events'));
    await page.goto(origin + '/');
    await homeConnected;
    assert.equal(await page.locator('.project-box').count(), 0);
    await setAside('active');
    watcher.emit('change', { kinds: ['project'] });
    await waitAtRest(60);
    await clearSamples();
    await change(ids[6], 'done', 70);
    await page.waitForFunction((path) => window.stoneSamples.some((s) =>
      s.path === path && s.share === '70' && s.target === 'count'), path);
    await waitAtRest(70);

    // Storage that can be read but no longer written must not replay old movement on every page.
    await page.evaluate((path) => sessionStorage.setItem('cairn-stones', JSON.stringify({ [path]: 10 })), path);
    await page.addInitScript(() => { Storage.prototype.setItem = () => { throw new DOMException('Full'); }; });
    await page.reload();
    await waitAtRest(70);
    assert.equal((await samples()).filter((s) => s.target === 'count').length, 0);

    await page.addInitScript(() => Object.defineProperty(window, 'sessionStorage', {
      get() { throw new DOMException('Storage disabled', 'SecurityError'); },
    }));
    await page.reload();
    await waitAtRest(70);
    assert.equal((await samples()).filter((s) => s.timing.duration === 700).length, 0);
    await page.goto(origin + '/');
    await waitAtRest(70);
    assert.equal((await samples()).filter((s) => s.timing.duration === 700).length, 0);
    assert.deepEqual(errors, []);
  });
