import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { Writable } from 'node:stream';
import { createApp } from '../server/app.mjs';
import { createGuard } from '../server/guard.mjs';
import { createProjects } from '../server/projects.mjs';
import { createRead } from '../server/read.mjs';
import { createWrites } from '../server/writes.mjs';
import { cookieName, csrfToken, mintCookie, siteHost } from '../server/session.mjs';
import { openContext } from '../core/context.mjs';
import { renderMarkdown } from '../core/render.mjs';
import * as project from '../core/project.mjs';
import { seedDataDir, tempDir } from './support/env.mjs';
import { appBuildSkip } from './support/live.mjs';

const entry = '../dist/app/server/entry.mjs';
const skip = appBuildSkip();
const { handler } = skip ? {} : await import(entry);
const port = 4333, key = Buffer.alloc(32, 8), instance = 'run-dddddddddddddddd';
const site = `${siteHost(key)}:${port}`;
const copy = {
  en: { starter: '## Goal and scope\n\n## Current decisions\n', add: 'Add a summary',
    hint: 'Write what the project is for and the decisions that hold now. Agents read this first.' },
  tr: { starter: '## Amaç ve kapsam\n\n## Güncel kararlar\n', add: 'Özet ekle',
    hint: 'Projenin amacını ve şu an geçerli kararları yaz. Ajanlar önce bunu okur.' },
};
const documentLink = '- [Plan](obsidian://open?vault=Atlas&file=Plan)\n';

async function call(app, { method = 'GET', path, headers, body }) {
  const req = new IncomingMessage(new Socket());
  const data = body === undefined ? undefined : Buffer.from(body);
  Object.assign(req, { url: path, method,
    headers: { host: site, ...headers, ...(data ? { 'content-length': String(data.length) } : {}) } });
  if (data) req.push(data);
  req.push(null);
  let output = '';
  const res = new ServerResponse(req);
  res.useChunkedEncodingByDefault = false;
  res.assignSocket(new Writable({ write(chunk, encoding, done) { output += chunk.toString(); done(); } }));
  const finished = new Promise((resolve) => res.once('finish', resolve));
  await app(req, res);
  await finished;
  return { status: res.statusCode, headers: res.getHeaders(), body: output.slice(output.indexOf('\r\n\r\n') + 4) };
}

function fixture(t, language = 'en', withoutId = false) {
  process.env.CAIRN_LANGUAGE = language;
  const dataDir = tempDir(t), home = tempDir(t);
  seedDataDir(dataDir, { home, language });
  mkdirSync(join(dataDir, 'vault'));
  writeFileSync(join(dataDir, 'vault/Plan.md'), '# Plan\n');
  const configPath = join(dataDir, '.cairn/config.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  config.documents = { vaults: { Atlas: 'vault' } };
  writeFileSync(configPath, JSON.stringify(config));
  const open = () => openContext({ mode: 'read', dataDir, home, env: {} });
  const openWrite = () => openContext({ mode: 'write', dataDir, home, env: {}, actor: 'web:owner' });
  const projects = createProjects({ key, port, open, openWrite });
  const writes = createWrites({ key, port, routes: projects.routes });
  const read = createRead({ open, render: async (body) => renderMarkdown(body) });
  const cairn = withoutId ? { ...read, async project(id) {
    const result = await read.project(id);
    result.data.id = null;
    return result;
  } } : read;
  const app = createApp({ root: process.cwd(), guard: createGuard({ key, port, instance, writable: writes.writable }),
    writes: writes.handle, handler, locals: { projects, cairn } });
  const cookie = mintCookie(key, port);
  const headers = { cookie: `${cookieName(port)}=${cookie}` };
  const get = (path) => call(app, { path, headers });
  const post = (path, fields) => call(app, { method: 'POST', path,
    body: new URLSearchParams({ csrf: csrfToken(key, port, cookie, 'project'), ...fields }).toString(),
    headers: { ...headers, origin: `http://${site}`, 'sec-fetch-site': 'same-origin',
      'content-type': 'application/x-www-form-urlencoded' } });
  const make = (body) => {
    const { entity } = project.create(openWrite(), { title: 'Atlas', status: 'active' }, body);
    return project.resolve(open(), entity.id);
  };
  return { open, openWrite, get, post, make, read, projects };
}

// HTML's textarea drops its initial newline, while line endings are normalized by the browser.
function textarea(html) {
  const match = html.match(/<textarea id="project-body"[^>]*>\r?\n([\s\S]*?)<\/textarea>/u);
  assert.ok(match, 'the description textarea is present');
  return match[1].replace(/\r\n/gu, '\n').replace(/&amp;/gu, '&');
}

for (const [language, { starter, add, hint }] of Object.entries(copy)) {
  test(`${language}: new project has the starter and stores exactly the submitted text`, { skip }, async (t) => {
    const { get, post, open } = fixture(t, language);
    const page = await get('/projects/new');
    assert.equal(page.status, 200);
    assert.equal(textarea(page.body), starter);
    const hintId = page.body.match(/<textarea id="project-body"[^>]*aria-describedby="([^"]+)"/u)?.[1];
    assert.ok(hintId);
    assert.ok(page.body.includes(`id="${hintId}"`));
    assert.ok(page.body.includes(hint));
    for (const [title, body] of [['Atlas', starter], ['Orbit', '']]) {
      const saved = await post('/projects', { title, body, status: 'active' });
      assert.equal(saved.status, 303);
      assert.equal(project.resolve(open(), saved.headers.location.split('/').at(-1)).body, body);
    }
  });

  test(`${language}: only an empty summary offers the edit link`, { skip }, async (t) => {
    const { make, get, read } = fixture(t, language);
    for (const body of ['', starter, documentLink + '\n' + starter, 'Ship it.\n\n' + starter]) {
      const item = make(body);
      const path = `/projects/${item.id}`;
      const page = await get(path);
      const empty = !body.startsWith('Ship it.');
      assert.equal(page.status, 200);
      assert.equal((await read.project(item.id)).data.summaryEmpty, empty);
      assert.equal(page.body.includes(`href="${path}/edit?summary=1"`), empty);
      assert.equal(page.body.includes(add), empty);
      assert.doesNotMatch(page.body, /<h2[^>]*>(?:Goal and scope|Current decisions|Amaç ve kapsam|Güncel kararlar)/u);
      if (!empty) assert.match(page.body, /Ship it\./u);
      if (body.startsWith(documentLink)) assert.match(page.body, /\/docs\/vault-atlas\/Plan.md/u);
    }
  });
}

test('summary edit appends only missing headings and does not write until sent', { skip }, async (t) => {
  const { make, get, post, open, projects } = fixture(t);
  const body = documentLink + '\n## Goal and scope\nShip it.\n';
  const item = make(body.replace(/\n/gu, '\r\n'));
  const path = `/projects/${item.id}/edit`;
  assert.equal(textarea((await get(path)).body), body);
  const expected = body + '\n## Current decisions\n';
  assert.equal(textarea((await get(path + '?summary=1')).body), expected);
  assert.equal(projects.view('', item.id, { summary: true }).body, expected.replace(/\n/gu, '\r\n'));
  assert.equal(project.resolve(open(), item.id).body, item.body);
  const links = make(documentLink);
  const linksPath = `/projects/${links.id}`;
  const draft = textarea((await get(linksPath + '/edit?summary=1')).body);
  assert.equal(draft, documentLink + '\n' + copy.en.starter);
  const saved = await post(linksPath, { title: links.title, status: 'active', revision: links.revision, body: draft });
  assert.equal(saved.status, 303);
  assert.equal(project.resolve(open(), links.id).body, draft);
});

test('a failed save keeps the posted text on both forms, including the summary edit', { skip }, async (t) => {
  const { get, post, make, open } = fixture(t);
  const item = make(documentLink);
  const path = `/projects/${item.id}`;
  assert.equal((await get(path + '/edit?summary=1')).status, 200);
  for (const body of ['My typed goal.', '']) {
    const failed = await post(path, { title: '', body, status: 'active', revision: item.revision });
    assert.equal(failed.status, 400);
    assert.equal(textarea(failed.body), body);
    assert.match(failed.body, /data-form-error/u);
  }
  const failed = await post('/projects', { title: 'Orbit', body: 'New draft.', status: 'invalid' });
  assert.equal(failed.status, 400);
  assert.equal(textarea(failed.body), 'New draft.');
  assert.equal(project.resolve(open(), item.id).body, documentLink);
});

test('a conflict keeps the draft and the old revision while leaving the newer text alone', { skip }, async (t) => {
  const { open, openWrite, make, post } = fixture(t);
  const item = make('');
  project.update(openWrite(), item.id, {}, { body: 'Newer text.' });
  const failed = await post(`/projects/${item.id}`, { title: item.title, status: 'active',
    body: 'My draft.', revision: item.revision });
  assert.equal(failed.status, 409);
  assert.equal(textarea(failed.body), 'My draft.');
  assert.ok(failed.body.includes(`name="revision" value="${item.revision}"`));
  assert.equal(project.resolve(open(), item.id).body, 'Newer text.');
});

test('a non-document link counts as summary content', { skip }, async (t) => {
  const { get, make, read } = fixture(t);
  const item = make('[Orbit](https://example.com/orbit)\n\n' + copy.en.starter);
  assert.equal((await read.project(item.id)).data.summaryEmpty, false);
  assert.doesNotMatch((await get(`/projects/${item.id}`)).body, /edit\?summary=1/u);
});

test('a project without an id has no summary link', { skip }, async (t) => {
  const { make, get } = fixture(t, 'en', true);
  const item = make('');
  const page = await get(`/projects/${item.id}`);
  assert.equal(page.status, 200);
  assert.doesNotMatch(page.body, /edit\?summary=1|Add a summary/u);
});
