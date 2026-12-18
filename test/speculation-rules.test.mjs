import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { Writable } from 'node:stream';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from '../server/app.mjs';
import { CSP, createGuard, guard } from '../server/guard.mjs';
import { cookieName, mintCookie, siteHost } from '../server/session.mjs';
import {
  SPECULATION_RULES, SPECULATION_RULES_HEADER, SPECULATION_RULES_PATH, SPECULATION_RULES_TYPE,
} from '../server/speculation.mjs';
import { tempDir } from './support/env.mjs';

// Real Node request/response objects let the test run without permission to bind a socket.
async function inProcess(app, path, { method = 'GET', headers = { host: '127.0.0.1:4321' } } = {}) {
  const req = new IncomingMessage(new Socket());
  req.url = path;
  req.method = method;
  req.headers = headers;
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

function fixture(t) {
  const root = tempDir(t);
  mkdirSync(join(root, 'dist/app/client/_astro'), { recursive: true });
  return root;
}

const page = (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end('<!doctype html><title>page</title>');
};

// The CSP forbids an inline <script type="speculationrules">, so the rules travel as a same-origin file.
test('pages name the rule set in a Speculation-Rules header; the file is JSON with the right type', async (t) => {
  const app = createApp({ root: fixture(t), guard, handler: page, api: async () => false });
  const home = await inProcess(app, '/research');
  assert.equal(home.status, 200);
  assert.equal(home.headers['speculation-rules'], SPECULATION_RULES_HEADER);
  assert.equal(SPECULATION_RULES_HEADER, `"${SPECULATION_RULES_PATH}"`);
  assert.equal(SPECULATION_RULES_PATH, '/speculation-rules.json');

  const rules = await inProcess(app, SPECULATION_RULES_PATH);
  assert.equal(rules.status, 200);
  assert.equal(rules.headers['content-type'], SPECULATION_RULES_TYPE);
  assert.equal(Number(rules.headers['content-length']), Buffer.byteLength(rules.body));
  assert.deepEqual(JSON.parse(rules.body), JSON.parse(JSON.stringify(SPECULATION_RULES)));
  assert.equal(rules.headers['speculation-rules'], undefined, 'the rule set is not itself a page');
  const head = await inProcess(app, SPECULATION_RULES_PATH, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.body, '');
  assert.equal(head.headers['content-type'], SPECULATION_RULES_TYPE);
});

test('the rules prefetch same-origin pages on moderate intent and leave out /api, /auth and risky links', () => {
  const [rule, ...others] = JSON.parse(JSON.stringify(SPECULATION_RULES)).prefetch;
  assert.deepEqual(Object.keys(SPECULATION_RULES), ['prefetch'], 'prefetch only, no prerender');
  assert.equal(others.length, 0);
  assert.equal(rule.eagerness, 'moderate');
  const clauses = rule.where.and;
  assert.deepEqual(clauses[0], { href_matches: '/*' }, 'same-origin paths only');
  // Prefetch only from pages with live updates on: AppShell marks the root, and a prefetched page refreshes on its
  // first live connection.
  assert.deepEqual(clauses.at(-1), { selector_matches: '[data-live-updates] a' });
  const excluded = clauses.slice(1, -1).map((clause) => {
    assert.deepEqual(Object.keys(clause), ['not']);
    return clause.not;
  });
  const hrefs = excluded.flatMap((clause) => clause.href_matches ?? []).flat();
  assert.ok(hrefs.includes('/api') && hrefs.includes('/api/*'), '/api is never prefetched');
  assert.ok(hrefs.includes('/auth'), '/auth sets the session cookie');
  assert.ok(hrefs.includes(SPECULATION_RULES_PATH));
  assert.ok(hrefs.includes('/pomodoro') && hrefs.includes('/pomodoro/'));
  // The one GET with an effect: /board?columns= stores the lane choice in a cookie.
  // Astro serves /board and /board/ alike, so both spellings are left out.
  for (const pathname of ['/board', '/board/']) {
    assert.ok(hrefs.some((href) => href.pathname === pathname && href.search === '*columns=*'), pathname);
  }
  // Forms hold the revision they opened at and have no live region, so they always load on the click.
  for (const form of ['/settings', '/settings/*', '/*/new', '/*/*/edit']) assert.ok(hrefs.includes(form), form);
  const selector = excluded.find((clause) => clause.selector_matches).selector_matches;
  for (const attribute of ['[download]', '[target]', '[rel~="nofollow"]', '[data-no-prefetch]']) {
    assert.ok(selector.includes(attribute), `links with ${attribute} are left alone`);
  }
  assert.doesNotMatch(JSON.stringify(rule), /prerender|cross-origin|anonymous/u);
});

test('the header stays off the API, static files and error pages; the CSP is unchanged', async (t) => {
  const app = createApp({ root: fixture(t), guard, handler: page,
    api: async (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{}');
      return true;
    } });
  assert.equal((await inProcess(app, '/api/home')).headers['speculation-rules'], undefined);
  assert.equal((await inProcess(app, '/_astro/missing.js')).headers['speculation-rules'], undefined);
  assert.equal((await inProcess(app, '/%2e%2e/etc')).headers['speculation-rules'], undefined);
  // An inline rule set would be blocked, so the policy keeps script-src 'self' and gains nothing.
  const expected = "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; "
    + "object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
  assert.equal(CSP, expected);
  for (const path of ['/research', SPECULATION_RULES_PATH, '/api/home']) {
    assert.equal((await inProcess(app, path)).headers['content-security-policy'], expected, path);
  }
});

test('behind the session check the rule set needs the cookie like every page', async (t) => {
  const key = Buffer.alloc(32, 7), port = 4321, instance = 'run-cccccccccccccccc';
  const app = createApp({ root: fixture(t), guard: createGuard({ port, key, instance }), handler: page });
  const host = `${siteHost(key)}:${port}`;
  const signedOut = await inProcess(app, SPECULATION_RULES_PATH, { headers: { host } });
  assert.equal(signedOut.status, 401);
  assert.equal(signedOut.headers['speculation-rules'], undefined);
  const cookie = `${cookieName(port)}=${mintCookie(key, port)}`;
  const signedIn = await inProcess(app, SPECULATION_RULES_PATH, { headers: { host, cookie } });
  assert.equal(signedIn.status, 200);
  assert.equal(signedIn.headers['content-type'], SPECULATION_RULES_TYPE);
  const wrongHost = await inProcess(app, SPECULATION_RULES_PATH, { headers: { host: `127.0.0.1:${port}`, cookie } });
  assert.equal(wrongHost.status, 421);
  const post = await inProcess(app, SPECULATION_RULES_PATH, { method: 'POST', headers: { host, cookie } });
  assert.equal(post.status, 405);
});
