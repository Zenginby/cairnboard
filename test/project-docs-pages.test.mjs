import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { dirname, join } from 'node:path';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { initDataDir } from '../core/roots.mjs';
import { openContext } from '../core/context.mjs';
import { createApp } from '../server/app.mjs';
import { guard } from '../server/guard.mjs';
import { createRead } from '../server/read.mjs';
import { createRenderPool } from '../server/render-pool.mjs';
import { tempDir, fixedClock } from './support/env.mjs';
import { integrationUnavailable } from './support/live.mjs';
import { PLAN } from './support/topics-fixture.mjs';
// The pages below are asserted in Turkish. The interface falls back to English, so this file sets the language
// explicitly, the way the server does at start.
process.env.CAIRN_LANGUAGE = 'tr';

const root = fileURLToPath(new URL('../', import.meta.url));

async function inProcess(app, path) {
  const req = new IncomingMessage(new Socket());
  req.url = path;
  req.method = 'GET';
  req.headers = { host: '127.0.0.1:4321' };
  let output = '';
  const socket = new Writable({ write(chunk, encoding, done) { output += chunk.toString(); done(); } });
  const res = new ServerResponse(req);
  res.useChunkedEncodingByDefault = false;
  res.assignSocket(socket);
  const finished = new Promise((resolve) => res.once('finish', resolve));
  await app(req, res);
  await finished;
  return { status: res.statusCode, headers: res.getHeaders(), body: output.slice(output.indexOf('\r\n\r\n') + 4) };
}

function createSampleStore(t) {
  const dataDir = tempDir(t);
  const home = tempDir(t);
  const clock = fixedClock('2026-11-12T12:00:00Z');
  initDataDir(dataDir, { home, env: {}, clock });
  const put = (path, fields, body = '') => {
    mkdirSync(dirname(join(dataDir, path)), { recursive: true });
    const yaml = Object.entries(fields).map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join('\n');
    writeFileSync(join(dataDir, path), `---\n${yaml}\n---\n${body}`);
  };
  const open = () => openContext({ mode: 'read', dataDir, home, env: {}, clock });
  return { put, open };
}

test('built project document pages show the tree, the document, its contents and 404s', async (t) => {
  if (!existsSync(join(root, 'dist/app/server/entry.mjs'))) {
    integrationUnavailable(t, 'Astro output missing; run npm run build:app to enable integration coverage.');
    return;
  }
  const dataDir = tempDir(t);
  const home = tempDir(t);
  const vault = tempDir(t);
  const clock = fixedClock('2026-11-12T12:00:00Z');
  initDataDir(dataDir, { home, env: {}, clock });
  const configPath = join(dataDir, '.cairn/config.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  writeFileSync(configPath, JSON.stringify({ ...config, documents: { vaults: { Atlas: vault } } }, null, 2));
  const write = (path, text) => {
    mkdirSync(dirname(join(vault, path)), { recursive: true });
    writeFileSync(join(vault, path), text);
  };
  write('projects/orbit.md', '# Orbit overview\n\nIntro with [[Launch plan]].\n\n## Goals\n\nShip.\n\n'
    + '## Risks\n\n> [!warning] Weather\n> Wind above limits.\n');
  write('plans/launch plan.md', '# Launch plan\n\nCountdown.\n');
  write('guides/README.md', '# Guides\n\nStart here.\n');
  write('guides/plan.md', PLAN);
  write('guides/setup.md', '# Setup\n\nSteps.\n');
  write('guides/R&D.md', '# Research and development');
  write('guides/C#.md', '# Language notes');
  write('guides/100%.md', '# Completion notes');
  write('guides/Literal%23.md', '# Literal percent escape');
  write('guides/one/two/three/four/Deep.md', '# Deep guide');
  mkdirSync(join(dataDir, 'projects'), { recursive: true });
  writeFileSync(join(dataDir, 'projects/orbit.md'), '---\nid: p-000001\ntitle: Orbit\ntone: 3\n---\n'
    + 'Orbit keeps the launch notes.\n\n'
    + 'Docs: [Overview](obsidian://open?vault=Atlas&file=projects%2Forbit) · '
    + '[Guides](obsidian://open?vault=Atlas&file=guides) · [Missing](obsidian://open?vault=Atlas&file=gone)\n\n'
    + '- [Status page](https://status.example.com/orbit)\n');
  const open = () => openContext({ mode: 'read', dataDir, home, env: {}, clock });

  const pool = createRenderPool();
  t.after(() => pool.close());
  const { handler } = await import('../dist/app/server/entry.mjs');
  const app = createApp({ root, guard, handler, locals: { cairn: createRead({ open, render: pool.render }) } });

  const cover = await inProcess(app, '/projects/p-000001');
  assert.equal(cover.status, 200);
  assert.match(cover.body, /class="doc-nav tone-3"/u);
  assert.match(cover.body, /aria-current="page"[^>]*>\s*Genel bakış/u);
  assert.match(cover.body, /href="\/projects\/p-000001\/docs\/vault-atlas\/projects\/orbit\.md"[^>]*>Overview<\/a>/u);
  assert.match(cover.body, /<summary class="doc-nav-summary"><span class="doc-nav-label">Guides<\/span>/u);
  assert.match(cover.body, /href="\/projects\/p-000001\/docs\/vault-atlas\/guides\/one\/two\/three"[^>]*>three<\/a>/u);
  assert.match(cover.body, /class="doc-nav-link is-missing"[^>]*>\s*<span class="doc-nav-label">Missing<\/span>/u);
  // The document line became the tree; the description keeps its own text, the other link stays a link.
  assert.match(cover.body, /Orbit keeps the launch notes\./u);
  assert.doesNotMatch(cover.body, /<p>Docs:/u);
  assert.match(cover.body, /href="https:\/\/status\.example\.com\/orbit"/u);

  const page = await inProcess(app, '/projects/p-000001/docs/vault-atlas/projects/orbit.md');
  assert.equal(page.status, 200);
  assert.match(page.body, /<h1 class="doc-title">Orbit overview<\/h1>/u);
  assert.match(page.body, /aria-current="page"[^>]*>Overview<\/a>/u);
  assert.match(page.body, /href="obsidian:\/\/open\?vault=Atlas&amp;file=projects%2Forbit"[^>]*>Obsidian&#39;da aç/u);
  assert.match(page.body, /data-doc-toc-layout="container"/u);
  assert.match(page.body, /<a class="doc-toc-link" href="#sec-goals">Goals<\/a>/u);
  assert.match(page.body, /<h2 id="sec-risks">Risks<\/h2>/u);
  assert.match(page.body, /<blockquote class="callout callout-warning">/u);
  assert.match(page.body, /href="\/projects\/p-000001\/docs\/vault-atlas\/plans\/launch%20plan\.md"[^>]*>Launch plan/u);

  assert.match(page.body, / data-doc-toc[ >]/u);
  assert.doesNotMatch(page.body, /data-topic-view|data-doc-topics/u);

  const card = join(dataDir, 'cards/cook.md');
  mkdirSync(dirname(card), { recursive: true });
  writeFileSync(card, '---\nid: c-abc123\ntitle: Hire a cook\ncolumn: todo\n---\n');
  const planPath = '/projects/p-000001/docs/vault-atlas/guides/plan.md';
  const { body } = await inProcess(app, planPath);
  assert.ok(body.includes('data-topic-view'));
  assert.ok(body.includes('data-doc-topics'));
  assert.doesNotMatch(body, / data-doc-toc[ >]/u);
  const links = [...body.matchAll(/<a [^>]*data-topic-link="([^"]+)"[^>]*>.*?<\/a>/gsu)];
  assert.deepEqual(links.map(([, anchor]) => anchor),
    ['intro', 'sec-launch', 'sec-ground-team', 'sec-ground-team-2', 'sec-archive', 'all']);
  for (const [tag, anchor] of links) assert.ok(tag.includes(`href="#${anchor}"`));
  for (const [link] of links) assert.doesNotMatch(link, /aria-label=/u);
  assert.match(links[0][0], /<span>Genel<\/span>\s*<\/a>/u);
  assert.match(links[0][0], /aria-current="true"/u);
  assert.ok(links[1][0].includes('<span>Launch</span>'));
  assert.ok(links[1][0].includes('<span aria-hidden="true">3</span>'));
  assert.ok(links[1][0].includes('<span class="sr-only">3 açık</span>'));
  assert.ok(links[5][0].includes('<span>Tümü</span>'));
  assert.ok(links[5][0].includes('<span class="sr-only">4 açık</span>'));
  const finished = body.split('id="topic-finished"')[1].split('</details>')[0];
  assert.match(finished, /Bitenler \(2\)/u);
  assert.ok(finished.includes(links[3][0]) && finished.includes(links[4][0]));
  const content = body.split('data-topic-view')[1].split('</article>')[0];
  assert.equal(content.match(/data-topic-section/gu).length, 7);
  assert.equal(content.match(/data-first/gu).length, 3);
  assert.equal(content.match(/data-job\b/gu).length, 10);
  const topics = body.split('data-doc-topics ')[1].split('</article>')[0];
  assert.equal(topics.match(/ hidden\b/gu).length, 4);
  assert.match(topics, /<div hidden>\s*<label for="topic-find">İş bul<\/label>/u);
  assert.match(topics, /id="topic-find" data-topic-find data-slash-search\s+placeholder="Başlık ya da kod"/u);
  assert.equal(content.match(/data-topic-closed-note hidden/gu).length, 2);
  assert.match(content, /<label hidden>\s*<input [^>]*data-topic-closed[ >]/u);
  for (const text of ['Read this first.', 'Rules', 'Keep it short.', 'Launch', 'Why we launch.', 'Book the pad',
    'Ask the harbour office.', 'Call', 'Pay', 'Fuel order', 'Name the', 'Paint the hull', 'A plain remark',
    'A numbered source', 'Text between jobs.', 'Same code again', 'Quoted job', 'Job in code', 'Ground team',
    'Hire a cook', 'Check the radio', 'Parts', 'Order bolts', 'Loose paragraph.', 'Archive', 'Old job', 'Older job']) {
    assert.ok(content.includes(text), text);
  }
  const job = (id) => content.split(`id="job-${id}"`)[1].split('</li>')[0];
  assert.match(job('orb-1'), /1\/2 adım/u);
  assert.match(job('orb-2'), /Başladı/u);
  assert.doesNotMatch(job('orb-2'), /<details/u);
  assert.match(job('orb-3'), /Kapalı/u);
  assert.match(content.split('data-state="cancelled"')[1].split('</li>')[0], /İptal/u);
  assert.match(job('orb-7'), /href="\/cards\/c-abc123">c-abc123<\/a>/u);
  const ids = [...body.matchAll(/ id="([^"]+)"/gu)].map(([, id]) => id);
  assert.equal(new Set(ids).size, ids.length);

  write('guides/intro.md', '# Title\n\n- [x] Set up the repo\n\n## A\n\n' + '- [ ] Job\n'.repeat(4)
    + '\n## B\n\n' + '- [ ] Job\n'.repeat(4));
  const intro = (await inProcess(app, '/projects/p-000001/docs/vault-atlas/guides/intro.md')).body;
  assert.match(intro, /data-topic-link="intro"[^>]*data-open="0" data-closed="1"/u);
  assert.ok(intro.includes('<span class="sr-only">0 açık</span>'));
  assert.match(intro, /data-topic-link="all"[^>]*data-open="8" data-closed="1"/u);
  assert.match(intro, /data-initial="sec-a"/u);
  assert.match(intro, /id="intro"[^>]*>.*?data-topic-closed-note hidden>Gizlenen kapalı iş: 1</su);

  const moved = '## Crew\n\n4. c-abc123 · ORB-7 · Hire a cook\n   - [ ] Call\n5. A remark\n6. c-abc123 · Ask\n'
    + '\n## Supplies\n\n- c-000001 · Duplicate\n- c-000002 · Project\n' + '- c-abc123 · Food\n'.repeat(4);
  write('guides/moved.md', moved);
  for (const name of ['first', 'second']) {
    writeFileSync(join(dataDir, `cards/${name}.md`), '---\nid: c-000001\ntitle: Duplicate\n---\n');
  }
  writeFileSync(join(dataDir, 'projects/other.md'), '---\nid: c-000002\ntitle: Other\n---\n');
  const movedPath = '/projects/p-000001/docs/vault-atlas/guides/moved.md';
  const movedPage = (await inProcess(app, movedPath)).body;
  assert.ok(movedPage.includes('id="intro"'));
  const ordered = movedPage.match(/<ol [^>]*start="4"[^>]*>.*?<\/ol>/su)[0];
  assert.deepEqual([...ordered.matchAll(/<li [^>]*value="(\d+)"/gu)].map((match) => match[1]), ['4', '5', '6']);
  assert.ok(movedPage.includes('c-000001') && movedPage.includes('c-000002'));
  assert.doesNotMatch(movedPage, /href="\/cards\/c-00000[12]"/u);
  assert.match(ordered, /<li [^>]*>\s*<a [^>]*href="\/cards\/c-abc123">c-abc123<\/a>\s*<details/u);
  const summary = ordered.split('<summary>')[1].split('</summary>')[0];
  assert.doesNotMatch(summary, /<a /u);
  assert.match(summary, /Kartta/u);
  assert.match(summary, /0\/1 adım/u);
  assert.ok(movedPage.includes('<span class="sr-only">karta taşınan: 8</span>'));

  const many = Array.from({ length: 500 }, (_, i) => `- c-${String(i).padStart(6, '0')} · Job\n`);
  write('guides/moved.md', '## First\n\n' + many[0] + many.join('') + '\n## Last\n\n- c-abc123 · Last\n');
  writeFileSync(join(dataDir, 'cards/limit.md'), '---\nid: c-000499\ntitle: Limit\n---\n');
  const limited = (await inProcess(app, movedPath)).body;
  assert.ok(limited.includes('href="/cards/c-000499"'));
  assert.ok(limited.includes('c-abc123') && !limited.includes('href="/cards/c-abc123"'));

  unlinkSync(card);
  const missingCard = await inProcess(app, planPath);
  assert.match(missingCard.body, /c-abc123/u);
  assert.doesNotMatch(missingCard.body, /href="\/cards\/c-abc123"/u);

  const folder = await inProcess(app, '/projects/p-000001/docs/vault-atlas/guides');
  assert.equal(folder.status, 200);
  assert.match(folder.body, /<h1 class="doc-title">Guides<\/h1>/u);
  assert.match(folder.body, /href="\/projects\/p-000001\/docs\/vault-atlas\/guides\/setup\.md"/u);

  const base = '/projects/p-000001/docs/vault-atlas/guides';
  for (const [filename, title] of [
    ['R%26D.md', 'Research and development'], ['C%23.md', 'Language notes'], ['100%25.md', 'Completion notes'],
    ['Literal%2523.md', 'Literal percent escape'],
  ]) {
    const href = `${base}/${filename}`;
    assert.ok(folder.body.includes(`href="${href}"`), href);
    const reserved = await inProcess(app, href);
    assert.equal(reserved.status, 200, href);
    assert.ok(reserved.body.includes(`<h1 class="doc-title">${title}</h1>`), href);
  }

  const deep = await inProcess(app, `${base}/one/two/three`);
  assert.equal(deep.status, 200);
  assert.ok(deep.body.includes(`href="${base}/one/two/three/four/Deep.md"`));

  for (const path of ['/projects/p-000001/docs/vault-atlas/nothing.md', '/projects/p-000001/docs/vault-other/x.md',
    '/projects/p-000001/docs/vault-atlas/%2e%2e/secret.md', '/projects/p-000009/docs/vault-atlas/guides/setup.md']) {
    const missing = await inProcess(app, path);
    assert.equal(missing.status, 404, path);
    assert.match(missing.body, /Belge bulunamadı|bulunamadı/u, path);
  }
  assert.equal((await inProcess(app, `${base}/Bad%FF.md`)).status, 404);
});

test('live updates bind fresh mobile document navs once and remove detached media listeners', () => {
  const document = new EventTarget();
  const listeners = new Set();
  const media = {
    matches: true,
    addEventListener: (type, listener) => listeners.add(listener),
    removeEventListener: (type, listener) => listeners.delete(listener),
  };
  function createNav() {
    const toggle = new EventTarget();
    const nav = new EventTarget();
    const attributes = new Map();
    toggle.setAttribute = (name, value) => attributes.set(name, value);
    toggle.focus = () => { toggle.focused = true; };
    nav.querySelector = () => toggle;
    nav.hasAttribute = (name) => attributes.has(name);
    nav.removeAttribute = (name) => attributes.delete(name);
    nav.setAttribute = (name, value) => attributes.set(name, value);
    nav.isConnected = true;
    return { nav, toggle, attributes };
  }

  const first = createNav();
  const next = createNav();
  let active = first.nav;
  document.querySelectorAll = () => [active];
  const script = readFileSync(join(root, 'src/scripts/doc-site.js'), 'utf8');
  runInNewContext(script, { document, window: { matchMedia: () => media } });
  assert.equal(first.attributes.get('aria-expanded'), 'false');
  assert.equal(listeners.size, 1);
  const [oldListener] = listeners;

  first.nav.isConnected = false;
  active = next.nav;
  document.dispatchEvent(new Event('live:updated'));
  document.dispatchEvent(new Event('live:updated'));
  assert.equal(listeners.size, 1);
  assert.equal(listeners.has(oldListener), false);
  assert.equal(next.attributes.get('aria-expanded'), 'false');
  next.toggle.dispatchEvent(new Event('click'));
  assert.equal(next.attributes.get('aria-expanded'), 'true');
  next.nav.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' }));
  assert.equal(next.attributes.get('aria-expanded'), 'false');
  assert.equal(next.toggle.focused, true);
});
