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

test('Home shows the date, visible card totals and the latest two journal days', { skip }, async (t) => {
  const f = fixture(t);
  f.config.home.featuredProject = 'p-000002';
  writeFileSync(f.path, JSON.stringify(f.config));
  f.put('cards/loose.md', { id: 'c-000005', title: 'Loose job', column: 'queue', needs: 'Choose a map' });
  f.put('journal/2026-12-08.md', { date: '2026-12-08' }, '## First job\n\n## Second job');
  f.put('journal/2026-12-09.md', { date: '2026-12-09' }, '## One job');
  f.put('journal/2026-12-10.md', { date: '2026-12-10' });
  f.put('notes/maps.md', { id: 'n-000001', title: 'Map notes', project: 'p-000001',
    updated: '2026-12-09T12:00:00Z' });
  const { status, body } = await render(f.reader());
  assert.equal(status, 200);
  assert.match(body, /<h1[^>]*><time datetime="2026-12-10">10 Aralık\s*<span[^>]*>Perşembe/u);
  for (const text of ['Senden 1', '2 sürüyor', '2 sırada', '%20 bitti']) assert.ok(body.includes(text), text);
  assert.match(body, /pathLength="100" stroke-dasharray="20 100"/iu);
  assert.equal((body.match(/class="heat-day\b/gu) ?? []).length, 35);
  assert.match(body, /href="\/journal\/2026-12-10"[^>]*aria-current="date"/u);
  assert.match(body, /aria-label="10 Aralık 2026, kayıt var"/u);
  assert.match(body, /aria-label="9 Aralık 2026, 1 iş"/u);
  assert.match(body, /aria-label="8 Aralık 2026, 2 iş"/u);
  assert.match(body, />Bugün</u);
  assert.match(body, />Dün</u);
  assert.match(body, /home-notes[\s\S]*Map notes[\s\S]*card-mark tone-1[\s\S]*Field guide[\s\S]*9 Ara/u);
  assert.doesNotMatch(body, /Earlier work|River survey|Şimdi sürüyor/u);
  const boxes = [...body.matchAll(/<section class="panel project-box[^>]*aria-label="([^"]+)"/gu)];
  assert.deepEqual(boxes.map(([, title]) => title), ['Sky atlas', 'Field guide']);
  assert.ok(body.indexOf('project-grid') < body.indexOf('home-journal'));
  assert.doesNotMatch(body, /<style\b|\bstyle=|project-featured|project-acceptance/u);
});

test('the Home ring stays short of complete while a card remains', { skip }, async (t) => {
  const result = await fixture(t).reader().home();
  result.data.overall = { total: 200, done: 199, doing: 0, todo: 1 };
  const { body } = await render({ home: () => result });
  assert.match(body, /pathLength="100" stroke-dasharray="99 100"/iu);
  assert.match(body, /%99 bitti/u);
  assert.doesNotMatch(body, /<strong>Senden/u);
});

test('Home picks the newest doing job across columns and skips a card named in a visible project box',
  { skip }, async (t) => {
  const f = fixture(t);
  f.put('cards/c.md', { id: 'c-000003', title: 'Check labels', project: 'p-000001', column: 'review',
    updated: '2026-12-10T11:00:00Z', now: 'Checking the scale', next: 'Print the map' });
  const reader = f.reader();
  assert.equal((await reader.home()).data.newestJob.id, 'c-000003');
  assert.doesNotMatch((await render(reader)).body, /Şimdi sürüyor/u);
  f.config.home.hiddenProjects = ['p-000001'];
  writeFileSync(f.path, JSON.stringify(f.config));
  const { body } = await render(reader);
  assert.match(body, /Şimdi sürüyor[\s\S]*Field guide[\s\S]*href="\/cards\/c-000003">Check labels/u);
  assert.match(body, /Checking the scale/u);
  assert.match(body, /Print the map/u);
});

test('Home distinguishes the newest job by file even with missing or repeated ids', { skip }, async (t) => {
  const f = fixture(t);
  f.put('cards/c.md', { title: 'Unnumbered job', project: 'p-000001', column: 'review',
    updated: '2026-12-10T11:00:00Z' });
  const reader = f.reader();
  assert.doesNotMatch((await render(reader)).body, /Şimdi sürüyor/u);
  f.put('cards/c.md', { id: 'c-000001', title: 'Hidden job', project: 'p-000002', column: 'review',
    updated: '2026-12-10T11:00:00Z' });
  f.config.home.hiddenProjects = ['p-000002'];
  writeFileSync(f.path, JSON.stringify(f.config));
  assert.match((await render(reader)).body, /Şimdi sürüyor[\s\S]*Hidden job/u);
});

test('Home shows agent requests even when the owner has no cards', { skip }, async (t) => {
  const f = fixture(t);
  f.config.agents = { project: 'p-000001' };
  writeFileSync(f.path, JSON.stringify(f.config));
  f.put('cards/a.md', { id: 'c-000001', project: 'p-000001', column: 'working', needs: 'Choose a map' });
  const { body } = await render(f.reader());
  assert.match(body, /<p class="home-counts">\s*<strong>Senden 1<\/strong>\s*<\/p>/u);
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
    assert.match(box, /<h3><a class="project-cover-link"/u);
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

test('Home limits journal, agents and recent notes and keeps the pinned rail rule', { skip }, async (t) => {
  const f = fixture(t);
  for (const date of ['2026-12-09', '2026-12-10']) {
    f.put(`journal/${date}.md`, { date },
      Array.from({ length: 8 }, (_, i) => `## Job ${i}`).join('\n\n'));
  }
  const result = await f.reader().home();
  const { data } = result;
  data.agentJobs = Array.from({ length: 8 }, (_, i) => ({
    id: `c-00010${i}`, title: `Agent job ${i}`, assignee: 'reader', lastComment: { text: 'Indexing maps' },
    updated: `2026-12-10T10:0${i}:00Z`, seconds: 660, finished: i === 6, claimEnded: i === 7,
  }));
  data.agents = [{ label: 'Done', role: 'done', count: 310 }, { label: 'Waiting', role: 'todo', count: 2 }];
  const note = { type: 'note', id: null, ref: 'n-1', meta: {}, content: {} };
  data.recentNotes = Array.from({ length: 10 }, (_, i) => ({ ...note, content: { title: `Note ${i}` } }));
  data.pinned = [{ ...note, content: { title: 'Kept note' } }];
  let { body } = await render({ home: () => result });
  const previews = [...body.matchAll(/<ul class="home-journal-jobs">(.*?)<\/ul>/gsu)];
  assert.equal(previews.length, 2);
  for (const [, jobs] of previews) {
    assert.deepEqual([...jobs.matchAll(/<li>(Job \d)/gu)].map(([, job]) => job),
      ['Job 7', 'Job 6', 'Job 5', 'Job 4', 'Job 3', 'Job 2']);
  }
  assert.equal((body.match(/Günü aç \(8\)/gu) ?? []).length, 2);
  const agents = body.match(/<section class="panel agents-box"[\s\S]*?<\/section>/u)[0];
  assert.match(agents, /Done 310 · Waiting 2/u);
  assert.match(agents, /Indexing maps/u);
  assert.match(agents, /11 dk\./u);
  assert.match(agents, /2 iş daha/u);
  assert.deepEqual([...agents.matchAll(/Agent job (\d)/gu)].map(([, i]) => Number(i)), [5, 4, 3, 2, 1, 0]);
  data.agentJobs.splice(0, 2);
  ({ body } = await render({ home: () => result }));
  assert.match(body, /son ses/u);
  const recent = body.match(/<section class="home-notes"[\s\S]*?<\/section>/u)[0];
  assert.equal((recent.match(/<li>/gu) ?? []).length, 4);
  assert.match(recent, /class="quiet-link" href="\/notes">Notları aç/u);
  assert.match(body, /class="panel pinned rail-hidden/u);
  data.pinned.push({ ...note, type: 'card', id: 'c-000001', content: { title: 'Kept card' } });
  ({ body } = await render({ home: () => result }));
  assert.doesNotMatch(body, /rail-hidden/u);
  data.agents = [];
  data.agentJobs = data.agentJobs.filter((job) => job.claimEnded);
  const ended = (await render({ home: () => result })).body;
  assert.match(ended, /class="panel agents-box"/u);
  assert.match(ended, /Agent job 7/u);
  assert.match(ended, /son ses/u);
});

test('Home handles empty journal and project selection without browser storage', { skip }, async (t) => {
  const f = fixture(t);
  rmSync(join(f.data, 'journal'), { recursive: true });
  f.config.home.hiddenProjects = ['p-000001', 'p-000002'];
  writeFileSync(f.path, JSON.stringify(f.config));
  const { status, body } = await render(f.reader());
  assert.equal(status, 200);
  assert.match(body, /Ana sayfada gösterilecek proje seçmedin/u);
  assert.doesNotMatch(body, /home-journal|class="project-box|first-steps-title/u);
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
    if (path === '/') assert.doesNotMatch(body, /home-counts|home-journal|agents-box|home-shelf|data-away=""/u);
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
  const warned = await fixture(t).reader().home();
  warned.warnings.push('journal_unreadable', 'journal_unreadable');
  const warnings = (await render({ home: () => warned })).body.match(/<aside class="warnings"[\s\S]*?<\/aside>/u)[0];
  assert.equal((warnings.match(/<li>/gu) ?? []).length, 1);
  const failed = await render({ home: () => { throw new Error('internal detail'); } });
  assert.equal(failed.status, 500);
  assert.doesNotMatch(failed.body, /internal detail/u);
});

test('Home escapes stored titles and omits missing project and card fields', { skip }, async (t) => {
  const f = fixture(t);
  const result = await f.reader().home();
  result.data.newestJob.content.title = '<img src=x onerror=attack(1)>';
  result.data.newestJob.content.now = '';
  result.data.newestJob.id = null;
  result.data.projects[0].content.title = '" onmouseover="attack(1)';
  result.data.projectCards[result.data.projects[0].path].status = null;
  result.data.projectCards[result.data.projects[0].path].job = null;
  const { body } = await render({ home: () => result });
  assert.match(body, /&lt;img src=x onerror=attack\(1\)&gt;/u);
  assert.doesNotMatch(body, /<img\b|"\s+onmouseover=/u);
  const progress = body.match(/<section class="panel home-newest"[\s\S]*?<\/section>/u)[0];
  assert.doesNotMatch(progress, /<a[^>]+href="\/cards|Şimdi:|Sonra:/u);
  const project = body.match(/<section class="panel project-box[\s\S]*?<\/section>/u)[0];
  assert.doesNotMatch(project, /project-status|project-last-job/u);
});

test('Home renders research box with the newest four links, project, kind and date and omits when empty',
  { skip }, async (t) => {
  const f = fixture(t);
  const emptyRes = await render(f.reader());
  assert.equal(emptyRes.status, 200);
  assert.doesNotMatch(emptyRes.body, /class="research-box"/u);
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
  const box = body.match(/<section class="research-box[^"]*"[\s\S]*?<\/section>/u)?.[0];
  assert.ok(box, 'research box is rendered');
  assert.match(box, /class="quiet-link" href="\/research"/u);
  for (const id of ['r-000006', 'r-000005', 'r-000004', 'r-000003']) {
    assert.match(box, new RegExp(`href="/research/${id}"`, 'u'));
  }
  assert.doesNotMatch(box, /r-000001|r-000002|Oldest survey/u);
  assert.ok(box.indexOf('r-000006') < box.indexOf('r-000005'));
  assert.ok(box.indexOf('r-000005') < box.indexOf('r-000003'));
  assert.match(box, /Saha Notu/u);
  assert.match(box, /Analiz/u);
  assert.match(box, /Field guide/u);
  assert.match(box, /datetime="2026-11-06"/u);
  assert.match(box, /&lt;img src=x&gt;/u);
  assert.doesNotMatch(box, /<img\b/u);
});
