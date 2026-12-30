import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createApp } from '../server/app.mjs';
import { createCards } from '../server/cards.mjs';
import { createGuard } from '../server/guard.mjs';
import { createRead } from '../server/read.mjs';
import { createWrites } from '../server/writes.mjs';
import { cookieName, csrfToken, mintCookie, siteHost } from '../server/session.mjs';
import { openContext } from '../core/context.mjs';
import { addCard, moveCard } from '../core/card.mjs';
import { resolve, update } from '../core/entity.mjs';
import { create } from '../core/project.mjs';
import { renderMarkdown } from '../core/render.mjs';
import { fixedClock, seedDataDir, tempDir } from './support/env.mjs';
import { appBuildSkip } from './support/live.mjs';

process.env.CAIRN_LANGUAGE = 'tr';
const repo = fileURLToPath(new URL('../', import.meta.url));
const port = 4332, key = Buffer.alloc(32, 12), instance = 'run-cccccccccccccccc';
const host = `${siteHost(key)}:${port}`;
const skip = appBuildSkip();

async function fixture(t, { readOnly = false } = {}) {
  const { handler } = await import('../dist/app/server/entry.mjs');
  const dataDir = tempDir(t), home = tempDir(t), clock = fixedClock('2026-11-20T12:00:00Z');
  seedDataDir(dataDir, { home, register: false });
  const options = { dataDir, home, clock, env: {} };
  const open = () => openContext({ ...options, mode: 'read' });
  const actor = (name = 'cli:worker') => openContext({ ...options, mode: 'write', actor: name });
  const cards = createCards({ key, port, open, openWrite: () => actor('web:owner') });
  const writes = createWrites({ key, port, routes: cards.routes });
  const cairn = createRead({ open, render: renderMarkdown });
  const app = createApp({ root: repo, handler, guard: createGuard({ key, port, instance, writable: writes.writable }),
    locals: { cairn, cards: readOnly ? undefined : cards }, writes: writes.handle });
  const session = mintCookie(key, port), token = csrfToken(key, port, session, 'card');
  const page = async (path = '/waiting', fields) => {
    const req = new IncomingMessage(new Socket());
    const headers = { host, cookie: `${cookieName(port)}=${session}` };
    const data = fields && Buffer.from(new URLSearchParams({ csrf: token, ...fields }).toString());
    if (data) {
      Object.assign(headers, { origin: `http://${host}`, 'sec-fetch-site': 'same-origin',
        'content-type': 'application/x-www-form-urlencoded', 'content-length': String(data.length) });
      req.push(data);
    }
    Object.assign(req, { url: path, method: data ? 'POST' : 'GET', headers });
    req.push(null);
    let output = '';
    const res = new ServerResponse(req);
    res.useChunkedEncodingByDefault = false;
    res.assignSocket(new Writable({ write(chunk, encoding, done) { output += chunk.toString(); done(); } }));
    const finished = new Promise((resolve) => res.once('finish', resolve));
    await app(req, res);
    await finished;
    return { status: res.statusCode, headers: res.getHeaders(), body: output.slice(output.indexOf('\r\n\r\n') + 4) };
  };
  const add = (fields) => addCard(actor(), { title: 'Choose a lamp', ...fields }).entity.id;
  const mark = async (id) => (await cairn.waiting()).data.waiting.find((item) => item.id === id).mark;
  const removeId = (id, filename) => {
    const path = join(dataDir, resolve(open(), 'card', id).path);
    writeFileSync(path, readFileSync(path, 'utf8').replace(/^id: .*\n/mu, ''));
    if (filename) renameSync(path, join(dirname(path), filename));
  };
  const copyCard = (id, filename) => {
    const path = join(dataDir, resolve(open(), 'card', id).path);
    writeFileSync(join(dirname(path), filename), readFileSync(path, 'utf8'));
  };
  return { page, add, mark, token, actor, clock, removeId, copyCard };
}

const form = (html, id) => html.match(new RegExp(`<form[^>]*action="/cards/${id}/answer"[^>]*>[^]*?</form>`, 'u'))?.[0];

test('waiting lists cards with native answer forms and escapes titles, questions and drafts', { skip }, async (t) => {
  const f = await fixture(t);
  const project = create(f.actor(), { title: 'Reading room' }).entity.id;
  const id = f.add({ title: 'Choose <lamp>', project, needs: 'Pick <b>blue</b> & green', priority: 'urgent' });
  const tagged = f.add({ title: 'Order a chair', tags: ['waiting'] });
  const unidentified = f.add({ title: 'Unnumbered card', needs: 'Choose a shelf' });
  f.removeId(unidentified, 'My idea.md');
  const { status, body, headers } = await f.page();
  assert.equal(status, 200);
  assert.equal(headers['referrer-policy'], 'same-origin');
  assert.match(body, /<meta name="referrer" content="same-origin"/u);
  assert.match(body, /Senden beklenenler/u);
  assert.match(body, /Choose &lt;lamp&gt;/u);
  assert.match(body, /Pick &lt;b&gt;blue&lt;\/b&gt; &amp; green/u);
  assert.match(body, /Reading room/u);
  assert.match(body, /priority-urgent[^>]*>\s*Acil/u);
  assert.match(body, /Soru yazılmamış/u);
  assert.ok(form(body, tagged));
  assert.match(body, /<h2>Unnumbered card<\/h2>/u);
  assert.match(body, /Kartın henüz kimliği yok/u);
  assert.equal(form(body, unidentified), undefined);
  const answer = form(body, id);
  assert.ok(answer);
  assert.ok(answer.includes(`name="csrf" value="${f.token}"`));
  assert.ok(answer.includes(`name="mark" value="${await f.mark(id)}"`));
  assert.ok(answer.includes(`for="answer-${id}"`));
  assert.match(answer, /maxlength="2000"/u);
  assert.match(answer, /rows="2"/u);
  assert.match(body, new RegExp(`<h2 id="answer-${id}-title">`, 'u'));
  assert.equal(answer.match(new RegExp(`aria-describedby="answer-${id}-title"`, 'gu')).length, 2);
  assert.match(answer, /Cevabı gönder/u);
  f.add({ title: 'Choose a table', needs: 'Pick a size' });
  const home = await f.page('/');
  assert.equal(home.headers['referrer-policy'], 'no-referrer');
  assert.doesNotMatch(home.body, /<meta name="referrer" content="same-origin"/u);
  assert.match(home.body, /id="away-line" data-live-keep data-away hidden/u);
  assert.match(home.body, /id="away-summary"[^>]*aria-expanded="false" hidden/u);
  assert.match(home.body, /id="away-recent"[^>]*data-away-recent hidden>\s*Son 24 saati göster/u);
  assert.match(home.body, /id="away-retry"[^>]*data-away-retry hidden/u);
  const section = home.body.match(/<section class="panel home-requests"[^>]*>[^]*?<\/section>/u)[0];
  assert.equal((section.match(/class="request-tile"/gu) ?? []).length, 3);
  assert.equal((section.match(/class="request-row"/gu) ?? []).length, 1);
  assert.match(section, /id="request-c-[0-9a-z]+"/u);
  const key = encodeURIComponent('@cards/My idea');
  assert.ok(section.includes(`id="request-${key}"`));
  assert.ok(section.includes(`aria-controls="request-panel-${key}"`));
  assert.ok(section.includes(`id="request-panel-${key}" hidden`));
  assert.ok(section.includes(`id="request-question-${key}"`));
  assert.match(section, /href="\/waiting">Hepsi \(4\)/u);
  assert.match(section, /Soru yazılmamış/u);
  assert.match(section, /Kartın henüz kimliği yok/u);
  assert.match(section, /Choose &lt;lamp&gt;/u);
  assert.doesNotMatch(section, /<form/u);

});

test('Home duplicate request ids have distinct encoded file keys for answer groups', { skip }, async (t) => {
  const f = await fixture(t);
  const id = f.add({ title: 'Choose a lamp', needs: 'Pick a color', choices: ['Blue', 'Green'] });
  f.copyCard(id, 'My idea.md');
  const { body } = await f.page('/');
  const key = encodeURIComponent('@cards/My idea');
  assert.ok(body.includes(`id="request-${key}"`));
  assert.ok(body.includes(`aria-controls="request-panel-${key}"`));
  assert.ok(body.includes(`id="request-panel-${key}" hidden`));
  assert.ok(body.includes(`id="request-question-${key}"`));
  assert.ok(body.includes(`aria-labelledby="request-question-${key}"`));
  assert.ok(!body.includes(`id="request-${id}"`));
});

test('changed suggestions require confirmation again and preserve the draft', { skip }, async (t) => {
  const f = await fixture(t);
  const id = f.add({ needs: 'Pick a color', choices: ['Blue', 'Green'] });
  const mark = await f.mark(id);
  update(f.actor(), 'card', id, { choices: ['Green', 'Blue'] });
  const result = await f.page(`/cards/${id}/answer`, { text: 'Blue', mark });
  assert.equal(result.status, 409);
  assert.match(result.body, />\s*Blue<\/textarea>/u);
  assert.notEqual(await f.mark(id), mark);
});

test('empty, answered, and validated success states render without another answer form', { skip }, async (t) => {
  const f = await fixture(t);
  const empty = await f.page();
  assert.match(empty.body, /Şu anda senden cevap bekleyen kart yok/u);
  assert.match(empty.body, /href="\/board"/u);
  const home = await f.page('/');
  assert.doesNotMatch(home.body, /id="away-line"|class="panel home-requests"/u);
  const project = create(f.actor(), { title: 'Reading room' }).entity.id;
  const id = f.add({ project, needs: 'Pick a color' });
  const result = await f.page(`/cards/${id}/answer`, { text: 'Blue <green>', mark: await f.mark(id) });
  assert.equal(result.status, 303);
  assert.equal(result.headers.location, `/waiting?answered=${id}`);
  const answered = await f.page(result.headers.location);
  assert.match(answered.body, /role="status">Cevabın karta eklendi\./u);
  assert.match(answered.body, /Cevapladıkların \(1\)/u);
  const question = '<p class="waiting-needs"><strong>Senden:</strong> Pick a color</p>';
  const answerText = `<strong>Cevabın:</strong> <span data-waiting-answered="${id}">Blue &lt;green&gt;</span>`;
  assert.ok(answered.body.includes(question));
  assert.ok(answered.body.includes(answerText));
  assert.ok(answered.body.indexOf(answerText) > answered.body.indexOf(question));
  const tagged = f.add({ title: 'Tagged card', tags: ['waiting'] });
  await f.page(`/cards/${tagged}/answer`, { text: 'Proceed', mark: await f.mark(tagged) });
  const updated = await f.page();
  const row = updated.body.match(/<li class="waiting-row">[^]*?<\/li>/gu)
    .find((item) => item.includes('Tagged card'));
  assert.doesNotMatch(row, /class="waiting-needs"/u);
  assert.match(row, /<strong>Cevabın:<\/strong> <span[^>]*>Proceed/u);
  const homeAfter = await f.page('/');
  assert.match(homeAfter.body, /id="away-line"/u);
  assert.doesNotMatch(homeAfter.body, /class="panel home-requests"/u);
  assert.equal(form(answered.body, id), undefined);
  const invalid = await f.page('/waiting?answered=%3Cimg%3E');
  assert.doesNotMatch(invalid.body, /Cevabın karta eklendi\.|<img>/u);
});

test('a refused answer preserves the draft with a linked alert, even if the card leaves the list',
  { skip }, async (t) => {
    const f = await fixture(t);
    const id = f.add({ needs: 'Pick a color' }), mark = await f.mark(id);
    const draft = '\n</textarea><script>bad()</script> & blue';
    f.clock.advance(1000);
    update(f.actor(), 'card', id, { needs: 'Pick a size' });
    const refused = await f.page(`/cards/${id}/answer`, { text: draft, mark });
    assert.equal(refused.status, 409);
    const answer = form(refused.body, id);
    assert.ok(answer.includes(`id="answer-${id}-error" role="alert"`));
    assert.ok(answer.includes(`aria-describedby="answer-${id}-title answer-${id}-error"`));
    const textarea = answer.match(/<textarea[^>]*>/u)[0];
    assert.match(textarea, /autofocus/u);
    assert.match(textarea, /aria-invalid="true"/u);
    assert.match(answer, /Sen yazarken kart değişti/u);
    assert.match(answer, /\n\n&lt;\/textarea&gt;&lt;script&gt;bad\(\)&lt;\/script&gt; &amp; blue/u);
    assert.ok(answer.includes(`name="mark" value="${await f.mark(id)}"`));
    moveCard(f.actor(), id, { column: 'done' });
    const missing = await f.page(`/cards/${id}/answer`, { text: draft, mark });
    assert.equal(missing.status, 409);
    assert.match(missing.body, /id="waiting-unsent"/u);
    const unsent = missing.body.match(/<textarea[^>]*id="waiting-unsent"[^>]*>/u)[0];
    assert.match(unsent, /autofocus/u);
    assert.match(unsent, /aria-invalid="true"/u);
    assert.match(unsent, /aria-describedby="waiting-unsent-error"/u);
    assert.match(missing.body, /id="waiting-unsent-error" role="alert"/u);
    assert.match(missing.body, /&lt;\/textarea&gt;&lt;script&gt;bad\(\)&lt;\/script&gt;/u);
    assert.equal(form(missing.body, id), undefined);
});

test('a card and the waiting page share a question, and a card answer returns to the card', { skip }, async (t) => {
  const f = await fixture(t);
  const id = f.add({ needs: 'Which rooms?', choices: ['Hall', 'Office'], multiChoice: true });
  const path = `/cards/${id}`;
  const card = form((await f.page(path)).body, id);
  assert.ok(card);
  assert.equal((card.match(/type="checkbox"/gu) ?? []).length, 2);
  assert.match(card, /name="returnTo" value="card"/u);
  const previous = await f.mark(id);
  update(f.actor(), 'card', id, { choices: ['Hall', 'Office'] });
  assert.notEqual(await f.mark(id), previous);
  const changed = form((await f.page(path)).body, id);
  assert.match(changed, /data-choice="Hall"/u);
  assert.doesNotMatch(changed, /type="checkbox"/u);
  const result = await f.page(`${path}/answer`, { text: 'Hall', mark: await f.mark(id), returnTo: 'card' });
  assert.equal(result.status, 303);
  assert.equal(result.headers.location, `${path}#comments`);
  assert.equal(form((await f.page(path)).body, id), undefined);
});

test('card panel handles open questions, waiting tags and saved replies', { skip }, async (t) => {
  const f = await fixture(t);
  const id = f.add({ needs: 'Which day?' });
  const path = `/cards/${id}`;
  const panel = async () => (await f.page(path)).body;
  assert.ok(form(await panel(), id));
  const result = await f.page(`${path}/answer`, { text: 'Friday', mark: await f.mark(id), returnTo: 'card' });
  assert.equal(result.status, 303);
  const saved = await panel();
  assert.equal(form(saved, id), undefined);
  assert.match(saved, /class="waiting-answer-text">.*Friday/u);
  f.clock.advance(1000);
  update(f.actor(), 'card', id, { needs: 'Which time?' });
  assert.ok(form(await panel(), id));
  moveCard(f.actor(), id, { column: 'done' });
  assert.equal(form(await panel(), id), undefined);
  for (const [tags, expected] of [[['waiting'], true], [['failed', 'waiting'], false], [[], false]]) {
    const tagged = f.add({ tags });
    assert.equal(Boolean(form((await f.page(`/cards/${tagged}`)).body, tagged)), expected);
  }
});

test('an answer number fills the current single-choice draft without writing anything', { skip }, async (t) => {
  const f = await fixture(t);
  const id = f.add({ needs: 'Pick a color', choices: ['Green', 'Blue & <white>'] });
  const path = `/cards/${id}`;
  const before = resolve(f.actor(), 'card', id);
  const mark = await f.mark(id);
  const selected = await f.page(`${path}?answer=2`);
  assert.equal(selected.status, 200);
  const answer = form(selected.body, id);
  assert.match(answer, /data-choice="Green"[^>]*aria-pressed="false"/u);
  assert.match(answer, /data-choice="Blue &amp; <white>"[^>]*aria-pressed="true"/u);
  assert.match(answer, /<textarea[^>]*>\nBlue &amp; &lt;white&gt;<\/textarea>/u);
  for (const query of ['', '0', '9', 'x', '01', '1.0', '%201', '1&answer=2', '2&answer=2']) {
    const page = await f.page(`${path}?answer=${query}`);
    assert.equal(page.status, 200, query);
    const empty = form(page.body, id);
    assert.match(empty, /<textarea[^>]*>\n<\/textarea>/u, query);
    assert.doesNotMatch(empty, /aria-pressed="true"/u, query);
  }
  assert.deepEqual(resolve(f.actor(), 'card', id), before);
  assert.equal(await f.mark(id), mark);
  update(f.actor(), 'card', id, { choices: ['Green'] });
  assert.match(form((await f.page(`${path}?answer=2`)).body, id), /<textarea[^>]*>\n<\/textarea>/u);
  update(f.actor(), 'card', id, { choices: ['Green', 'Blue'], multiChoice: true });
  assert.match(form((await f.page(`${path}?answer=2`)).body, id), /<textarea[^>]*>\n<\/textarea>/u);
  const result = await f.page(`${path}/answer`, { text: 'Blue', mark: await f.mark(id), returnTo: 'card' });
  assert.equal(result.status, 303);
  assert.equal(form((await f.page(`${path}?answer=2`)).body, id), undefined);
});

test('board suggestions are links in stored order, outside the title link, for writable cards only', { skip },
  async (t) => {
    const f = await fixture(t);
    const long = 'A much longer option '.repeat(7).trim();
    const single = f.add({ needs: 'Pick a color', choices: ['Green', long] });
    const multi = f.add({ needs: 'Pick rooms', choices: ['Hall', 'Office'], multiChoice: true });
    const plain = f.add({ needs: 'Pick a day' });
    const marked = (html, id) => html.match(new RegExp(`<li id="card-${id}"[^]*?</li>`, 'u'))?.[0];
    const { body } = await f.page('/board');
    const item = marked(body, single);
    assert.match(item, /<\/a>[^]*class="card-answers"/u);
    for (const id of [single, multi]) {
      const card = marked(body, id);
      assert.match(card, new RegExp(`<p id="card-ask-${id}">`, 'u'));
      assert.match(card, new RegExp(`class="card-answers" role="group" aria-labelledby="card-ask-${id}"`, 'u'));
    }
    const links = [...item.matchAll(/<a class="card-answer-link"[^>]*href="([^"]+)"[^>]*>/gu)];
    assert.deepEqual(links.map((link) => link[1]), [`/cards/${single}?answer=1`, `/cards/${single}?answer=2`]);
    assert.ok(links[1][0].includes(`title="${long}"`));
    assert.match(marked(body, multi), new RegExp(`href="/cards/${multi}"[^>]*>Seçenekleri gör</a>`, 'u'));
    assert.doesNotMatch(marked(body, plain), /card-answer-link/u);
    const home = (await f.page('/')).body;
    assert.match(home, new RegExp(`id="request-panel-${single}" hidden`, 'u'));
    const homeLinks = [...home.matchAll(/<a class="card-answer-link"[^>]*href="([^"]+)"[^>]*>/gu)]
      .map((link) => link[1]);
    assert.deepEqual(homeLinks.filter((href) => href.startsWith(`/cards/${single}?`)),
      [`/cards/${single}?answer=1`, `/cards/${single}?answer=2`]);
    assert.ok(homeLinks.includes(`/cards/${multi}`));
    assert.equal(homeLinks.some((href) => href.startsWith(`/cards/${multi}?`)), false);
    const readOnly = await fixture(t, { readOnly: true });
    const readOnlyId = readOnly.add({ needs: 'Pick a color', choices: ['Green', 'Blue'] });
    const readOnlyBoard = await readOnly.page('/board');
    assert.match(marked(readOnlyBoard.body, readOnlyId), /data-card-needs/u);
    assert.doesNotMatch(marked(readOnlyBoard.body, readOnlyId), /card-answer-link/u);
    assert.doesNotMatch((await readOnly.page('/')).body, /class="card-answer-link"/u);
  });
