import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/app.mjs';
import { guard } from '../server/guard.mjs';
import { appBuildSkip } from './support/live.mjs';

process.env.CAIRN_LANGUAGE = 'en';
const options = { skip: appBuildSkip() };

async function board() {
  const { handler } = await import('../dist/app/server/entry.mjs');
  const project = { id: 'p-000001', title: 'River', names: ['River'] };
  const card = (id, title, { tags, ...extra } = {}) => ({
    id, project, content: { title, now: 'In progress', next: 'Check map', tags }, ...extra,
  });
  const column = (role, cards) => ({ key: role, label: role, role, cards, total: cards.length });
  const columns = [
    column('todo', [
      card('c-000001', 'River: plan route (#84)', { meta: { priority: 'low' } }),
      card('c-000002', 'Choose route', { question: { needs: '' }, tags: ['waiting'] }),
    ]),
    column('doing', [card('c-000003', 'Scout', {
      question: { needs: 'Approve route' }, meta: { priority: 'urgent', acceptance: { done: 1, total: 3 } },
    })]),
    column('done', [card(null, 'Finish'), card('c-000004', 'Print')]),
  ];
  const cairn = { board: async () => ({ data: { columns, archive: { count: 0 } }, warnings: [] }) };
  const cards = { view: async () => ({ csrf: 'token' }) };
  const root = fileURLToPath(new URL('../', import.meta.url));
  const app = createApp({ root, guard, handler, locals: { cairn, cards } });
  const req = new IncomingMessage(new Socket());
  Object.assign(req, { url: '/board', method: 'GET', headers: { host: '127.0.0.1:4321' } });
  req.push(null);
  let html = '';
  const res = new ServerResponse(req);
  res.useChunkedEncodingByDefault = false;
  res.assignSocket(new Writable({ write(chunk, encoding, done) { html += chunk.toString(); done(); } }));
  const finished = new Promise((resolve) => res.once('finish', resolve));
  await app(req, res);
  await finished;
  assert.equal(res.statusCode, 200);
  return html.match(/<li [^>]*data-board-card[^>]*>[\s\S]*?<\/li>/gu);
}

test('the face shortens the visible title and keeps the original and low priority for filters', options, async () => {
  const [todo] = await board();
  assert.match(todo, /data-card-title="River: plan route \(#84\)"/u);
  assert.match(todo, /data-card-priority="low"/u);
  const text = todo.replace(/<[^>]*>/gu, '');
  assert.equal(text.match(/River/gu)?.length, 1);
  assert.match(text, /Plan route\s+#84/u);
  assert.doesNotMatch(text, /Low/u);
});

test('only an unblocked to-do shows next, doing shows now and done shows neither', options, async () => {
  const [todo, tagged, doing, done] = await board();
  assert.match(todo, /Check map/u);
  assert.doesNotMatch(todo, /In progress|data-card-needs/u);
  assert.match(tagged, /<span>No question was written\. Open the card to see what is needed\.<\/span>/u);
  assert.doesNotMatch(tagged, /Check map|In progress/u);
  assert.match(doing, /In progress/u);
  assert.doesNotMatch(doing, /Check map/u);
  assert.match(done, /<div class="board-card"/u);
  assert.doesNotMatch(done, /Check map|In progress|<(?:a|button|form)\b/u);
});

test('the request describes the link from outside it', options, async () => {
  const cards = await board();
  for (const item of cards.filter((html) => html.includes('data-card-id='))) {
    const link = item.match(/<a class="board-card"[^>]*>([\s\S]*?)<\/a>/u);
    assert.ok(link);
    assert.doesNotMatch(link[1], /<(?:a|button|form)\b|card-ask/u);
  }
  const doing = cards[2];
  assert.match(cards[4], /<\/a>.*<form class="card-quick".*\/cards\/c-000004\/archive/su);
  assert.match(doing, /Urgent · .*Scout.*1\/3 criteria/su);
  assert.match(doing, /data-card-needs/u);
  assert.match(doing, /aria-describedby="board-move-hint card-ask-c-000003"/u);
  assert.match(doing, /<\/a>.*class="card-ask".*id="card-ask-c-000003".*Needs you.*Approve route/su);
});

test('status and request labels keep a space before their text', options, async () => {
  const doing = (await board())[2];
  const lines = [...doing.matchAll(/<p\b[^>]*>(.*?)<\/p>/gsu)]
    .map(([, html]) => html.replace(/<[^>]*>/gu, '').replace(/\s+/gu, ' ').trim());
  assert.deepEqual(lines, ['Now In progress', 'Needs you Approve route']);
});

test('the Needs you button keeps 4.5:1 contrast on hover in every palette', () => {
  const css = readFileSync(new URL('../src/styles/app.css', import.meta.url), 'utf8');
  const hover = css.split('.board-needs-toggle:not([aria-pressed="true"]):hover {')[1].split('}')[0];
  const mix = Number(hover.match(/var\(--color-warning\) (\d+)%/u)[1]) / 100;
  const tokens = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8');
  const palettes = [...tokens.matchAll(/([^{}]+)\{[^{}]*--color-warning: (#\w+);\s*--color-warning-bg: (#\w+);/gu)];
  assert.ok(palettes.length > 0);
  const rgb = (hex) => hex.slice(1).match(/../gu).map((channel) => parseInt(channel, 16) / 255);
  const luminance = (rgb) => rgb.map((c) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
    .reduce((sum, channel, i) => sum + channel * [0.2126, 0.7152, 0.0722][i], 0);
  for (const [, selector, warning, background] of palettes) {
    const fg = rgb(warning);
    const bg = rgb(background).map((channel, i) => fg[i] * mix + channel * (1 - mix));
    const [dark, light] = [luminance(fg), luminance(bg)].sort((a, b) => a - b);
    assert.ok((light + 0.05) / (dark + 0.05) >= 4.5, selector.trim());
  }
});
