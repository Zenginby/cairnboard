import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { Writable } from 'node:stream';
import { mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../server/app.mjs';
import { guard } from '../server/guard.mjs';
import { createRead } from '../server/read.mjs';
import { openContext } from '../core/context.mjs';
import { tempDir, fixedClock, seedDataDir } from './support/env.mjs';
import { appBuildSkip } from './support/live.mjs';
// The pages below are asserted in Turkish. The interface falls back to English, so this file sets the language
// explicitly, the way the server does at start.
process.env.CAIRN_LANGUAGE = 'tr';

const root = fileURLToPath(new URL('../', import.meta.url));
const skip = appBuildSkip();

async function render(cairn, path = '/') {
  const { handler } = await import('../dist/app/server/entry.mjs');
  const req = new IncomingMessage(new Socket());
  Object.assign(req, { url: path, method: 'GET', headers: { host: '127.0.0.1:4321' } });
  let output = '';
  const res = new ServerResponse(req);
  res.useChunkedEncodingByDefault = false;
  res.assignSocket(new Writable({ write(chunk, encoding, done) { output += chunk.toString(); done(); } }));
  const finished = new Promise((resolve) => res.once('finish', resolve));
  await createApp({ root, guard, handler, locals: { cairn } })(req, res);
  await finished;
  return { status: res.statusCode, body: output.slice(output.indexOf('\r\n\r\n') + 4) };
}

function fixture(t) {
  const data = tempDir(t), home = tempDir(t), clock = fixedClock('2026-12-10T12:00:00Z');
  seedDataDir(data, { home, env: {}, clock });
  const path = join(data, '.cairn/config.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  config.columns = [{ key: 'queue', label: 'Queue', role: 'todo' },
    { key: 'working', label: 'Work', role: 'doing' }, { key: 'review', label: 'Review', role: 'doing' },
    { key: 'finished', label: 'Finished', role: 'done' }];
  config.home = { featuredProject: 'p-000001' };
  writeFileSync(path, JSON.stringify(config));
  const put = (path, fields, body = '') => {
    mkdirSync(dirname(join(data, path)), { recursive: true });
    writeFileSync(join(data, path), `---\n${Object.entries(fields)
      .map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join('\n')}\n---\n${body}`);
  };
  put('projects/field.md', { id: 'p-000001', title: 'Field guide', description: 'A guide to river plants' });
  put('projects/sky.md', { id: 'p-000002', title: 'Sky atlas' });
  put('cards/a.md', { id: 'c-000001', title: 'Map the bank', project: 'p-000001', column: 'working',
    now: 'Drawing the east bank', tags: ['mapping', 'field'] });
  put('cards/b.md', { id: 'c-000002', title: 'Gather seeds', project: 'p-000001', column: 'queue' });
  put('cards/c.md', { id: 'c-000003', title: 'Check labels', project: 'p-000001', column: 'review' });
  put('cards/d.md', { id: 'c-000004', title: 'Choose scale', project: 'p-000001', column: 'finished' });
  put('journal/2026-10-01.md', { date: '2026-10-01' }, '## Earlier work\n\n- Read\n');
  put('journal/2026-11-03.md', { date: '2026-11-03' }, '## Plant list\n\n- Read\n');
  put('journal/2026-11-08.md', { date: '2026-11-08' },
    '## River survey · desk\n\n<!-- cairn:project p-000001 -->\n\n- Done\n\n## Label review\n\n- Done\n');
  return { data, path, config, put, reader: () => createRead({
    open: () => openContext({ mode: 'read', dataDir: data, home, env: {}, clock }),
    render: () => ({ html: '' }),
  }) };
}

test('Home renders stored board, project and newest journal data through the server', { skip }, async (t) => {
  const f = fixture(t);
  const result = await f.reader().home();
  assert.equal(result.data.inProgress.length, 1, 'review is not the in-progress column');
  assert.deepEqual(result.data.distribution.map((column) => column.total), [1, 1, 1, 1]);
  const { status, body } = await render(f.reader());
  assert.equal(status, 200);
  for (const text of ['1 kart yapılıyor, 1 kart sırada', '2026-12-10',
    '1/4 kart · 2 sürüyor', 'Map the bank', 'River survey', '2026-11-08', 'mapping', '4 kart']) {
    assert.ok(body.includes(text), text);
  }
  assert.match(body, /href="\/journal\/2026-11-08">Son kayıt/u);
  const calendar = body.match(/<div class="month-grid"[\s\S]*?<\/div>/u)[0];
  assert.equal((calendar.match(/has-entry/gu) ?? []).length, 2);
  assert.match(calendar, /is-latest[^>]*href="\/journal\/2026-11-08"/u);
  assert.match(calendar, /aria-label="8 Kasım 2026, kayıt var, Son kayıt"/u);
  assert.match(calendar, /href="\/journal\/2026-11-03"/u);
  const project = body.match(/<section class="panel project-box[^>]*aria-label="Field guide"[\s\S]*?<\/section>/u)[0];
  assert.match(project, /class="project-box-job">Map the bank<\/p>/u);
  assert.doesNotMatch(project, /project-status|project-last-job|Drawing the east bank|A guide to river plants/u);
  assert.match(project, /class="project-cover-link" href="\/projects\/p-000001"/u);
  const progress = body.match(/<section class="panel ongoing"[\s\S]*?<\/section>/u)[0];
  assert.match(progress, /href="\/cards\/c-000001">Map the bank/u);
  assert.doesNotMatch(progress, /Check labels|Gather seeds|Choose scale|field</u);
  const distribution = body.match(/<dl class="home-column-counts">[\s\S]*?<\/dl>/u)[0];
  for (const label of ['Queue', 'Work', 'Review', 'Finished']) {
    assert.match(distribution, new RegExp(`<dt>${label}</dt><dd>1</dd>`, 'u'));
  }
  assert.match(body, /<ul class="home-day-jobs"><li>Label review<\/li><li>River survey<\/li><\/ul>/u, 'newest first');
  assert.match(body, /Panoda gör \(1\)/u);
  assert.match(body, /Günü aç \(2\)/u);
  assert.ok(body.indexOf('calendar-box') < body.indexOf('project-grid'));
  assert.ok(body.indexOf('project-grid') < body.indexOf('panel ongoing'));
  assert.doesNotMatch(body, /<style\b|\bstyle=|project-featured|project-acceptance/u);
});

test('Home and Projects share stones and show their own project details', { skip }, async (t) => {
  const f = fixture(t);
  const longTitle = 'R'.repeat(90);
  f.put('projects/loose.md', { title: longTitle, status: 'archived' });
  const reader = f.reader();
  const path = 'projects/field.md';
  const home = await reader.home();
  const projects = await reader.projects();
  for (const result of [home, projects]) {
    Object.assign(result.data.projectCards[path], { total: 43, done: 38, doing: 3, todo: 2, waiting: 3 });
  }
  home.data.projectCards[path].job = { kind: 'journal', title: 'River survey', date: '2026-11-08' };
  const cairn = { home: () => home, projects: () => projects };
  const boxes = (body) => [...body.matchAll(/<section class="panel project-box[^>]*>[\s\S]*?<\/section>/gu)]
    .map(([box]) => box);
  const homeBoxes = boxes((await render(cairn)).body);
  const projectBoxes = boxes((await render(cairn, '/projects')).body);
  const clips = (box) => [...box.matchAll(/<clipPath id="([^"]+)"/gu)].map(([, id]) => id);
  assert.deepEqual(clips(homeBoxes[0]), clips(projectBoxes[0]));
  assert.equal(new Set(projectBoxes.flatMap(clips)).size, projectBoxes.length * 10);
  for (const box of [homeBoxes[0], projectBoxes[0]]) {
    assert.match(box, /data-stones-count[^>]*aria-hidden="true"[^>]*>%88<\/span>/u);
    assert.match(box, /role="img"[^>]*aria-label="43 karttan 38 tanesi bitti, %88"/u);
    assert.match(box, /data-stones="projects\/field.md" data-percent="88" data-working/u);
    assert.equal((box.match(/<g data-stone[\s>]/gu) ?? []).length, 10);
    assert.match(box, /<clipPath id="[^"]+-8">\s*<rect x="213" y="2" width="26" height="20" rx=/u);
    const offsets = [...box.matchAll(/data-stone-color transform="translate\((-?[\d.]+) 0\)"/gu)]
      .map(([, x]) => Number(x));
    assert.ok(Math.abs(offsets[8] + 5.2) < 1e-9);
    assert.match(box, /38\/43 kart · 3 sürüyor/u);
    assert.match(box, /<span class="project-box-waiting">Senden 3<\/span>/u);
    assert.doesNotMatch(box, /2 sırada|<(?:button|form)\b/u);
  }
  assert.match(homeBoxes[0], /Son iş[^<]*<time datetime="2026-11-08">8 Kas<\/time>\s*River survey/u);
  assert.doesNotMatch(homeBoxes[0], /href="\/journal|Drawing the east bank|A guide to river plants/u);
  assert.match(projectBoxes[0], /class="project-box-description">A guide to river plants/u);
  assert.match(projectBoxes[0], /class="project-status">Drawing the east bank/u);
  assert.match(projectBoxes[0], /href="\/journal\/2026-11-08"/u);
  assert.equal(homeBoxes[1].match(/Henüz kart yok/gu).length, 1, 'said once, not by the stones too');
  assert.match(homeBoxes[1], /<svg class="project-stones"[^>]*aria-hidden="true"/u);
  assert.match(homeBoxes[1], /data-stones-count[^>]*>–<\/span>/u);
  assert.match(projectBoxes.at(-1), new RegExp(`href="/board\\?project=[^"]+">${longTitle}</a>`, 'u'));
  assert.doesNotMatch(homeBoxes[1], /project-box-waiting|project-box-job/u);
  assert.deepEqual([...homeBoxes[1].matchAll(/data-stone-color transform="translate\((-?[\d.]+) 0\)"/gu)]
    .map(([, x]) => Number(x)), [-26, -23, -25, -22, -27, -23, -25, -22, -26, -24]);

  const stats = home.data.projectCards[path];
  Object.assign(stats, { doing: 0, waiting: 0, job: null });
  let [box] = boxes((await render(cairn)).body);
  assert.match(box, /38\/43 kart · 2 sırada/u);
  assert.match(box, /class="project-box-job">A guide to river plants/u);
  assert.doesNotMatch(box, /data-working|project-box-waiting/u);

  Object.assign(stats, { total: 9, done: 9, todo: 0 });
  [box] = boxes((await render(cairn)).body);
  assert.match(box, />9\/9 kart<\/span>/u);
});

test('Home shortens long lists to five rows and says how many there are', { skip }, async (t) => {
  const f = fixture(t);
  const result = await f.reader().home();
  const { data } = result;
  data.inProgress = Array.from({ length: 7 }, (_, i) => ({ ...data.inProgress[0], content: { title: `Card ${i}` } }));
  data.latestDay.jobs = Array.from({ length: 8 }, (_, i) => `Job ${i}`);
  const note = { type: 'note', id: null, ref: 'n-1', meta: {}, content: {} };
  data.recentNotes = Array.from({ length: 10 }, (_, i) => ({ ...note, content: { title: `Note ${i}` } }));
  data.pinned = [{ ...note, content: { title: 'Kept note' } }];
  const box = (body, name) => body.match(new RegExp(`<section class="panel ${name}[^>]*>[\\s\\S]*?</section>`, 'u'))[0];
  const rows = (html) => (html.match(/<li>/gu) ?? []).length;
  let { body } = await render({ home: () => result });
  assert.equal(rows(box(body, 'ongoing')), 5);
  assert.match(box(body, 'ongoing'), /panel-count">7<[\s\S]*Panoda gör \(7\)/u);
  const day = box(body, 'latest-day');
  assert.deepEqual([...day.matchAll(/<li>(Job \d)/gu)].map((match) => match[1]),
    ['Job 7', 'Job 6', 'Job 5', 'Job 4', 'Job 3']);
  assert.match(day, /Günü aç \(8\)/u);
  const recent = box(body, 'recent');
  assert.equal(rows(recent), 5);
  assert.doesNotMatch(recent, /panel-count|class="chip"/u);
  assert.match(recent, /href="\/notes">Notları aç/u);
  assert.match(box(body, 'pinned'), /class="panel pinned rail-hidden/u, 'the open rail replaces a notes-only box');
  data.pinned.push({ ...note, type: 'card', id: 'c-000001', content: { title: 'Kept card' } });
  ({ body } = await render({ home: () => result }));
  assert.doesNotMatch(body, /rail-hidden/u, 'the rail does not list a pinned card');
});

test('Home handles empty journal and project selection without browser storage', { skip }, async (t) => {
  const f = fixture(t);
  rmSync(join(f.data, 'journal'), { recursive: true });
  f.config.home.hiddenProjects = ['p-000001', 'p-000002'];
  writeFileSync(f.path, JSON.stringify(f.config));
  const { status, body } = await render(f.reader());
  assert.equal(status, 200);
  assert.match(body, /0 günde kayıt var/u);
  assert.match(body, /Ana sayfada gösterilecek proje seçmedin/u);
  assert.doesNotMatch(body, /has-entry|is-latest|class="project-box|Son kayıt|home-day-jobs|first-steps-title/u);
  assert.match(body, /Henüz kayıtlı gün yok/u);
});

test('Home and Board guide a workspace with no projects and hide the guide after its first project',
  { skip }, async (t) => {
  const dataDir = tempDir(t), home = tempDir(t), clock = fixedClock('2026-12-10T12:00:00Z');
  seedDataDir(dataDir, { home, env: {}, clock });
  const cairn = createRead({
    open: () => openContext({ mode: 'read', dataDir, home, env: {}, clock }),
    render: () => ({ html: '' }),
  });
  const paths = ['/', '/board'];
  for (const path of paths) {
    const { status, body } = await render(cairn, path);
    assert.equal(status, 200, path);
    const guide = body.match(/<section class="panel first-steps"[\s\S]*?<\/section>/u)?.[0];
    assert.ok(guide, path);
    assert.match(guide, /<h2 id="first-steps-title">İlk adımlar<\/h2>/u);
    assert.equal((guide.match(/<li>/gu) ?? []).length, 3);
    assert.match(guide, /href="\/projects\/new">İlk projeni ekle<\/a>/u);
    assert.match(guide, /value="cairn setup" readonly/u);
    assert.match(guide, /Komutu kopyala/u);
    assert.match(guide, /Ajana bir kart ver/u);
  }

  mkdirSync(join(dataDir, 'projects'), { recursive: true });
  const projectPath = join(dataDir, 'projects/field.md');
  const project = '---\nid: p-000001\ntitle: Field guide\n';
  for (const status of ['active', 'paused', 'archived']) {
    writeFileSync(projectPath, `${project}status: ${status}\n---\n`);
    for (const path of paths) {
      const response = await render(cairn, path);
      assert.equal(response.status, 200, path);
      assert.doesNotMatch(response.body, /id="first-steps-title"/u, `${path} with a project that is ${status}`);
    }
  }

  rmSync(projectPath);
  const configPath = join(dataDir, '.cairn/config.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  const agentsId = 'p-000002';
  config.agents = { project: agentsId };
  writeFileSync(configPath, JSON.stringify(config));
  for (const path of paths) {
    const { status, body } = await render(cairn, path);
    assert.equal(status, 200, path);
    assert.match(body, /id="first-steps-title"/u, `${path} with a missing configured agents project`);
  }

  writeFileSync(join(dataDir, 'projects/agents.md'), `---\nid: ${agentsId}\ntitle: Agent work\n---\n`);
  assert.deepEqual((await cairn.projects()).data.projects, []);
  for (const path of paths) {
    const { status, body } = await render(cairn, path);
    assert.equal(status, 200, path);
    assert.doesNotMatch(body, /id="first-steps-title"/u, `${path} with an agents project`);
  }
});

test('Home keeps safe unavailable and failure states', { skip }, async (t) => {
  t.mock.method(console, 'error', () => {});
  const unavailable = await render(createRead({ open: () => { throw new Error('unavailable'); } }));
  assert.equal(unavailable.status, 409);
  const failed = await render({ home: () => { throw new Error('internal detail'); } });
  assert.equal(failed.status, 500);
  assert.doesNotMatch(failed.body, /internal detail/u);
});

test('Home escapes stored titles and omits missing project and card fields', { skip }, async (t) => {
  const f = fixture(t);
  const result = await f.reader().home();
  result.data.inProgress[0].content.title = '<img src=x onerror=attack(1)>';
  result.data.inProgress[0].content.now = '';
  result.data.inProgress[0].content.tags = [];
  result.data.projects[0].content.title = '" onmouseover="attack(1)';
  result.data.projectCards[result.data.projects[0].path].status = null;
  result.data.projectCards[result.data.projects[0].path].job = null;
  const { body } = await render({ home: () => result });
  assert.match(body, /&lt;img src=x onerror=attack\(1\)&gt;/u);
  assert.doesNotMatch(body, /<img\b|"\s+onmouseover=/u);
  const progress = body.match(/<section class="panel ongoing"[\s\S]*?<\/section>/u)[0];
  assert.doesNotMatch(progress, /row-detail|class="chip"/u);
  const project = body.match(/<section class="panel project-box[\s\S]*?<\/section>/u)[0];
  assert.doesNotMatch(project, /project-status|project-last-job/u);
});

test('Home renders research box with total, newest 5 links, badges, dates and omits when empty',
  { skip }, async (t) => {
  const f = fixture(t);
  const emptyRes = await render(f.reader());
  assert.equal(emptyRes.status, 200);
  assert.doesNotMatch(emptyRes.body, /class="panel research-box"/u);
  assert.match(emptyRes.body, /data-live="[^"]*\bresearch\b[^"]*"/u);

  const putResearch = (name, fields) => {
    mkdirSync(join(f.data, 'research'), { recursive: true });
    writeFileSync(join(f.data, 'research', name), `---\n${Object.entries(fields)
      .map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join('\n')}\n---\nBody.\n`);
  };
  putResearch('r1.md', { id: 'r-000001', title: 'Oldest survey', kind: 'source', date: '2026-11-01' });
  putResearch('r2.md', { id: 'r-000002', title: 'Second analysis', kind: 'analysis', date: '2026-11-02' });
  putResearch('r3.md', { id: 'r-000003', title: 'Third review', kind: 'review', date: '2026-11-03' });
  putResearch('r4.md', { id: 'r-000004', title: 'Fourth source', kind: 'source', date: '2026-11-04',
    project: 'p-000001' });
  putResearch('r5.md', { id: 'r-000005', title: '<img src=x>', kind: 'review', category: 'Saha Notu',
    date: '2026-11-05' });
  putResearch('r6.md', { id: 'r-000006', title: 'Newest research', kind: 'analysis', date: '2026-11-06' });

  const { status, body } = await render(f.reader());
  assert.equal(status, 200);
  const box = body.match(/<section class="panel research-box[^"]*"[\s\S]*?<\/section>/u)?.[0];
  assert.ok(box, 'research box is rendered');
  assert.match(box, /<h2[^>]*><a href="\/research">Araştırmalar<\/a><\/h2>/u);
  assert.match(box, /<span class="panel-count">6<\/span>/u);
  assert.match(box, /class="action-link" href="\/research"/u);
  for (const id of ['r-000006', 'r-000005', 'r-000004', 'r-000003', 'r-000002']) {
    assert.match(box, new RegExp(`href="/research/${id}"`, 'u'));
  }
  assert.doesNotMatch(box, /r-000001|Oldest survey/u);
  assert.ok(box.indexOf('r-000006') < box.indexOf('r-000005'));
  assert.ok(box.indexOf('r-000005') < box.indexOf('r-000002'));
  assert.match(box, /Saha Notu/u);
  assert.match(box, /Analiz/u);
  assert.match(box, /Field guide/u);
  assert.match(box, /datetime="2026-11-06"/u);
  assert.match(box, /&lt;img src=x&gt;/u);
  assert.doesNotMatch(box, /<img\b/u);
});
