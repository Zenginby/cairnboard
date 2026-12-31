import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { dirname, join } from 'node:path';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { openContext } from '../core/context.mjs';
import { packageVersion, renderSkill, TARGETS } from '../core/agent.mjs';
import { initDataDir } from '../core/roots.mjs';
import { revision } from '../core/store.mjs';
import { createApp } from '../server/app.mjs';
import { createGuard } from '../server/guard.mjs';
import { cookieName, csrfToken, mintCookie, siteHost, verifyCsrf } from '../server/session.mjs';
import { createSettings } from '../server/settings.mjs';
import { createWrites } from '../server/writes.mjs';
import { fixedClock, tempDir } from './support/env.mjs';
import { appBuildSkip } from './support/live.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const port = 4333, key = Buffer.alloc(32, 7), instance = 'run-dddddddddddddddd';
const skip = appBuildSkip();

async function fixture(t, language = 'en') {
  const { handler } = await import('../dist/app/server/entry.mjs');
  t.mock.property(process, 'env', { ...process.env, CAIRN_LANGUAGE: language });
  const dataDir = tempDir(t), home = tempDir(t), clock = fixedClock('2026-11-08T12:00:00Z');
  const options = { dataDir, home, env: {}, clock };
  initDataDir(dataDir, options);
  mkdirSync(join(dataDir, 'projects'), { recursive: true });
  for (const [id, title] of [['p-000001', 'Alpha'], ['p-000002', 'Beta <b>'], ['p-000003', 'Gamma']]) {
    writeFileSync(join(dataDir, `projects/${title.slice(0, 5).toLowerCase().replace(/\W/gu, '')}.md`),
      `---\nid: ${id}\ntitle: ${title}\n---\n`);
  }
  const open = () => openContext({ mode: 'read', ...options });
  const openWrite = () => openContext({ mode: 'write', actor: 'web:owner', ...options });
  const settings = createSettings({ key, port, open, openWrite, home });
  const { writable } = createWrites({ key, port, routes: settings.routes });
  const app = createApp({ root: repo, handler, guard: createGuard({ port, key, instance, writable }),
    writes: settings.handle, locals: { settings } });
  const configFile = join(dataDir, '.cairn/config.json');
  const session = mintCookie(key, port);
  const page = async (path = '/settings', fields) => {
    const req = new IncomingMessage(new Socket());
    const host = `${siteHost(key)}:${port}`;
    const headers = { host, cookie: `${cookieName(port)}=${session}` };
    const data = fields && Buffer.from(new URLSearchParams({ csrf: csrfToken(key, port, session),
      revision: revision(readFileSync(configFile)), ...fields }).toString());
    if (data) {
      Object.assign(headers, { origin: `http://${host}`, 'sec-fetch-site': 'same-origin',
        'content-type': 'application/x-www-form-urlencoded', 'content-length': String(data.length) });
      req.push(data);
    }
    Object.assign(req, { url: path, method: data ? 'POST' : 'GET', headers });
    req.push(null);
    let output = '';
    const socket = new Writable({ write(chunk, encoding, done) { output += chunk.toString(); done(); } });
    const res = new ServerResponse(req);
    res.useChunkedEncodingByDefault = false;
    res.assignSocket(socket);
    const finished = new Promise((resolve) => res.once('finish', resolve));
    await app(req, res);
    await finished;
    return { status: res.statusCode, body: output.slice(output.indexOf('\r\n\r\n') + 4) };
  };
  return { configFile, dataDir, home, session, page, setConfig: (patch) => writeFileSync(configFile,
    JSON.stringify({ ...JSON.parse(readFileSync(configFile, 'utf8')), ...patch })) };
}

const form = (body, action) => {
  const found = body.match(new RegExp(`<form method="post" action="${action}"[^>]*>([^]*?)</form>`, 'u'));
  assert.ok(found, action);
  return found[1];
};
const flags = (list) => list.map(([value, selected]) => [value, selected]);
const options = (markup) => [...markup.matchAll(/<option value="([^"]*)"( selected)?>\s*([^]*?)\s*<\/option>/gu)]
  .map((match) => [match[1], Boolean(match[2]), match[3]]);

test('General gives the page and dialog their own labeled tip choice, on by default, in both languages', { skip },
  async (t) => {
    const f = await fixture(t);
    for (const [language, label] of [['en', 'Show tips'], ['tr', 'İpuçlarını göster']]) {
      process.env.CAIRN_LANGUAGE = language;
      const { status, body } = await f.page();
      assert.equal(status, 200);
      const chosen = [...body.matchAll(/<input type="radio" name="cairn-tips-([^"]+)" value="on" checked[^>]*>/gu)];
      assert.equal(new Set(chosen.map(([, group]) => group)).size, 2);
      for (const [, group] of chosen) assert.ok(body.includes(`<h3 id="tips-choice-label-${group}">${label}</h3>`));
    }
  });

test('Updates shows the app and installed skill versions in both languages', { skip }, async (t) => {
  const f = await fixture(t);
  const versions = async () => {
    const { status, body } = await f.page();
    assert.equal(status, 200);
    assert.doesNotMatch(body.match(/<header class="screen-heading"[^]*?<\/header>/u)[0], /settings-versions/u);
    return body.match(/<section id="settings-updates"[^]*?<\/section>/u)[0].replace(/\s+/gu, ' ');
  };
  const empty = await versions();
  assert.ok(empty.includes(`<h3>Running Cairnboard ${packageVersion}</h3>`));
  assert.doesNotMatch(empty, /Agent skills/u);

  const oldVersion = `${packageVersion}-old`;
  const stamps = [['claude', oldVersion], ['agents', packageVersion], ['antigravity-cli', `${packageVersion}\x1B`]];
  for (const [target, version] of stamps) {
    const path = join(f.home, TARGETS[target].path.slice(2));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, target === 'claude' ? renderSkill({ version, invocation: 'node "/install/dist/cairn.mjs"',
      actor: 'claude', commands: [] }) : `---\nname: cairnboard\n---\n<!-- cairnboard-skill ${version} -->\n`);
    if (version === packageVersion) {
      writeFileSync(join(dirname(path), 'commands.md'), `<!-- cairnboard-skill ${version} -->\n`);
    }
  }
  const refresh = '<code>cairn post-update</code>';
  const install = '<code>cairn agent install --target antigravity-cli</code>';
  const badge = (status, label) => `<span class="chip status-${status}">${label}</span>`;
  const assertSkills = (markup, heading, current, outdated, unknown, run) => {
    assert.ok(markup.includes(`<h3>${heading}</h3>`));
    const rows = [...markup.matchAll(/<li class="settings-item settings-info settings-versions">([^]*?)<\/li>/gu)];
    assert.equal(rows.length, 1);
    assert.deepEqual([...rows[0][1].matchAll(/<p class="panel-subtitle">([^]*?)<\/p>/gu)]
      .map((match) => match[1].trim()), [
      `claude ${oldVersion} ${badge('warning', outdated)} (${run(refresh)})`,
      `agents ${packageVersion} ${badge('done', current)}`,
      `antigravity-cli ${unknown} ${badge('warning', outdated)} (${run(install)})`,
    ]);
  };
  assertSkills(await versions(), 'Agent skills', 'current', 'outdated', 'unknown version',
    (command) => `run ${command}`);
  process.env.CAIRN_LANGUAGE = 'tr';
  assertSkills(await versions(), 'Ajan yetenekleri', 'güncel', 'eski sürüm', 'sürüm bilinmiyor',
    (command) => `${command} komutunu çalıştır`);
});

test('Settings sections follow the documented order, with the section list outside the shared panel', { skip },
  async (t) => {
    const f = await fixture(t);
    const { status, body } = await f.page();
    assert.equal(status, 200);
    const order = ['settings-general', 'settings-board', 'settings-agents', 'settings-wiki', 'settings-features',
      'settings-updates'];
    const positions = order.map((id) => body.indexOf(`<section id="${id}"`));
    assert.ok(positions.every((position, index) => position > 0 && (index === 0 || position > positions[index - 1])),
      order.join(' < '));
    for (const id of order) {
      assert.doesNotMatch(body.match(new RegExp(`<section id="${id}"[^>]*>`, 'u'))[0], /\bhidden\b/u, id);
    }
    // Links from before the sections were merged keep a target inside the section that took them over.
    for (const [id, section] of [['look', 'general'], ['language', 'general'], ['home', 'general'],
      ['extensions', 'features'], ['shadow', 'features'], ['danger', 'features']]) {
      assert.equal([...body.matchAll(new RegExp(`id="settings-${id}"`, 'gu'))].length, 1, id);
      const next = positions[order.indexOf(`settings-${section}`) + 1];
      const at = body.indexOf(`id="settings-${id}"`);
      assert.ok(at > positions[order.indexOf(`settings-${section}`)] && at < next, `${id} is inside ${section}`);
    }
    const nav = body.match(/<nav class="settings-nav" aria-label="Settings sections">([^]*?)<\/nav>/u)?.[1];
    assert.ok(nav, 'the section list renders');
    assert.deepEqual([...nav.matchAll(/href="#([^"]+)"/gu)].map((match) => match[1]), order);
    assert.match(nav, /<a class="action-link" href="#settings-general">General<\/a>/u);
    assert.match(nav, /<ol>/u);
    // The notification panel in the header has tabs of its own.
    const main = body.match(/<main[^]*<\/main>/u)[0];
    assert.match(main, /class="settings-nav"/u);
    assert.doesNotMatch(main, /role="tab(?:list|panel)?"/u, 'the server renders section links and stacked cards');
    const panel = body.match(/<div class="settings" data-settings-panel>[^]*<section id="settings-updates"/u)[0];
    assert.doesNotMatch(panel, /settings-nav/u, 'the dialog gets no list');
    assert.ok(body.indexOf('class="settings-nav"') < body.indexOf('data-settings-panel'));
    // The look card carries the mode row before glass, and stays hidden until script shows it.
    const look = body.match(/<div[^>]*id="settings-look"[^]*?<\/ul>/u)[0];
    assert.match(look, /data-glass-choice hidden/u);
    const radios = [...look.matchAll(/name="(cairn-[a-z-]+)" value="([a-z]+)"/gu)];
    assert.deepEqual(radios.map((match) => match.slice(1, 3).join(':')),
      ['cairn-mode-page:system', 'cairn-mode-page:light', 'cairn-mode-page:dark', 'cairn-glass-page:system',
        'cairn-glass-page:on', 'cairn-glass-page:off', 'cairn-scene-motion-page:system', 'cairn-scene-motion-page:on',
        'cairn-scene-motion-page:off', 'cairn-browser-notify-page:on', 'cairn-browser-notify-page:off',
        'cairn-tips-page:on', 'cairn-tips-page:off']);
    assert.ok(look.indexOf('cairn-mode-page') < look.indexOf('cairn-glass-page'));
    assert.doesNotMatch(body, /<style\b|\sstyle=/u, 'no inline styles: the CSP stays as it is');
    assert.doesNotMatch(body, /<script(?![^>]*src=)/u, 'no inline script: the CSP stays as it is');
  });

test('Settings lists Extensions inside Features with Pomodoro off', { skip }, async (t) => {
  const f = await fixture(t, 'tr');
  const { status, body } = await f.page();
  assert.equal(status, 200);
  assert.match(body, /<h3 id="settings-extensions-title">Eklentiler<\/h3>/u);
  const markup = form(body, '/settings/extension');
  assert.match(markup, /<h3>Pomodoro sayacı<\/h3>/u);
  assert.match(markup, /data-state="off">Kapalı<\/p>/u);
  assert.match(markup, /role="switch" aria-checked="false"/u);
  assert.match(markup, /name="name" value="pomodoro"/u);
  assert.match(markup, /name="value" value="on"/u);
  const saved = await f.page('/settings?saved=extension-pomodoro');
  assert.match(saved.body, /data-settings-saved-for="settings-features">Kaydedildi: Pomodoro sayacı/u);
});

test('The Agents and Home cards post one project choice each, with the stored one selected', { skip }, async (t) => {
  const f = await fixture(t);
  f.setConfig({ agents: { project: 'p-000001' }, home: { featuredProject: 'p-000003' } });
  const { body } = await f.page();
  const current = revision(readFileSync(f.configFile));
  const agents = form(body, '/settings/agents/project'), home = form(body, '/settings/home/featured');
  for (const markup of [agents, home]) {
    assert.ok(verifyCsrf(key, port, f.session, markup.match(/name="csrf" value="([^"]+)"/u)[1]));
    assert.ok(markup.includes(`<input type="hidden" name="revision" value="${current}"`));
    assert.deepEqual([...markup.matchAll(/\bname="([^"]+)"/gu)].map((match) => match[1]),
      ['csrf', 'revision', 'project']);
    assert.match(markup, /<button type="submit" class="action-link">/u);
  }
  assert.match(agents, /<select name="project" aria-labelledby="settings-agents-project">/u);
  assert.match(home, /<select name="project" aria-labelledby="settings-home-title">/u);
  const none = 'No project chosen';
  assert.deepEqual(options(agents), [['', false, none], ['p-000001', true, 'Alpha'],
    ['p-000002', false, 'Beta &lt;b&gt;'], ['p-000003', false, 'Gamma']]);
  // Home never offers the agents project.
  const auto = 'Automatic';
  assert.deepEqual(options(home),
    [['', false, auto], ['p-000002', false, 'Beta &lt;b&gt;'], ['p-000003', true, 'Gamma']]);
  assert.match(body, /<a href="\/">Choose which projects Home shows<\/a>/u);
  assert.ok(agents.includes('cards and notes move off your own boards onto the Agents board.'));
  assert.ok(home.includes('Automatic picks the one with the most open cards.'));
});

test('Without a stored project the empty option is selected, and a vanished one gets a missing option', { skip },
  async (t) => {
    const f = await fixture(t);
    const unset = await f.page();
    assert.deepEqual(flags(options(form(unset.body, '/settings/agents/project'))),
      [['', true], ['p-000001', false], ['p-000002', false], ['p-000003', false]]);
    assert.equal(options(form(unset.body, '/settings/home/featured'))[0][1], true);
    f.setConfig({ agents: { project: 'p-000009' }, home: { featuredProject: 'p-000008' } });
    const { body } = await f.page();
    const agents = options(form(body, '/settings/agents/project'));
    assert.deepEqual(flags(agents.slice(0, 2)), [['', false], ['p-000009', true]]);
    assert.equal(agents[1][2], 'The chosen project no longer exists. Pick another or clear it.');
    assert.equal(agents.filter(([, selected]) => selected).length, 1);
    const home = options(form(body, '/settings/home/featured'));
    assert.deepEqual(flags(home.slice(0, 2)), [['', false], ['p-000008', true]]);
    assert.equal(home[1][2], 'The chosen project no longer exists. Pick another or use automatic.');
    assert.equal(home.filter(([, selected]) => selected).length, 1);
    // A hand edit can make the featured project the agents project: it stays selected, so saving keeps it.
    f.setConfig({ agents: { project: 'p-000001' }, home: { featuredProject: 'p-000001' } });
    const same = options(form((await f.page()).body, '/settings/home/featured'));
    assert.deepEqual(flags(same), [['', false], ['p-000001', true], ['p-000002', false], ['p-000003', false]]);
  });

test('Saved notices for the agents and Home choices, and the headings in English and Turkish', { skip }, async (t) => {
  const f = await fixture(t);
  for (const [language, nav, picker, agents, home, saved, general] of [
    ['en', 'Settings sections', 'Settings section', 'Agents', 'Home project', 'Saved', 'General'],
    ['tr', 'Ayar bölümleri', 'Ayarlar bölümü', 'Ajanlar', 'Ana sayfa projesi', 'Kaydedildi', 'Genel'],
  ]) {
    process.env.CAIRN_LANGUAGE = language;
    const { body } = await f.page();
    assert.ok(body.includes(`<nav class="settings-nav" aria-label="${nav}">`), language);
    const field = body.match(/<div class="panel card-field settings-section-picker" hidden>([^]*?)<\/div>/u)?.[1];
    assert.match(field,
      new RegExp(`<label for="settings-section">${picker}</label>\\s*<select id="settings-section">`, 'u'));
    assert.ok(body.includes(`<h2 id="settings-agents-title">${agents}</h2>`), language);
    assert.ok(body.includes(`<h3 id="settings-home-title">${home}</h3>`), language);
    assert.ok(body.includes(`href="#settings-agents">${agents}</a>`), language);
    assert.ok(body.includes(`href="#settings-general">${general}</a>`), language);
    for (const [name, title, section] of [['agents', agents, 'agents'], ['home', home, 'general']]) {
      assert.match((await f.page(`/settings?saved=${name}`)).body,
        new RegExp(`role="status" data-settings-saved-for="settings-${section}">${saved}: ${title}`, 'u'),
        `${language} ${name}`);
    }
  }
  process.env.CAIRN_LANGUAGE = 'en';
  for (const [saved, section] of [['board', 'board'], ['language', 'general'], ['mentions', 'features'],
    ['updateCheck', 'updates'], ['shadow', 'features']]) {
    const { body } = await f.page(`/settings?saved=${saved}`);
    assert.ok(body.includes(`data-settings-saved-for="settings-${section}"`));
  }
  assert.doesNotMatch((await f.page('/settings?saved=other')).body, /Saved:/u);
});

test('The section list and the new cards are absent when settings are not ready', { skip }, async (t) => {
  const f = await fixture(t);
  writeFileSync(f.configFile, '{}');
  const invalid = await f.page();
  assert.match(invalid.body, /Invalid configuration/u);
  assert.doesNotMatch(invalid.body, /class="settings-nav"|id="settings-agents"|id="settings-home"|<form\b/u);
});

test('The Agents card has an archive days form with the stored value and a saved notice', { skip }, async (t) => {
  const f = await fixture(t);
  f.setConfig({ agents: { archiveAfterDays: 14 } });
  const { body } = await f.page();
  const markup = form(body, '/settings/agents/archive-days');
  assert.ok(verifyCsrf(key, port, f.session, markup.match(/name="csrf" value="([^"]+)"/u)[1]));
  assert.ok(markup.includes(`<input type="hidden" name="revision" value="${revision(readFileSync(f.configFile))}"`));
  assert.match(markup, /<input type="number" name="days" value="14" min="0" max="365" step="1" required/u);
  assert.ok(body.includes('<h3>Archive after days</h3>'));
  assert.ok(body.includes('0 turns it off.'));
  assert.ok(form(body, '/settings/agents/project'));
  assert.ok((await f.page('/settings?saved=agents')).body.includes('Saved: Agents'));
  f.setConfig({ agents: {} });
  assert.match(form((await f.page()).body, '/settings/agents/archive-days'), /name="days" value="0" min="0"/u);
});

test('The Wiki checks card has a stale days form and a severity choice per write rule', { skip }, async (t) => {
  const f = await fixture(t);
  let markup = form((await f.page()).body, '/settings/wiki/stale-days');
  assert.match(markup, /<input type="number" name="days" value="180" min="0" max="3650" step="1" required/u);
  f.setConfig({ lint: { staleDays: 30 }, rules: { links: 'error' } });
  const { body } = await f.page();
  markup = form(body, '/settings/wiki/stale-days');
  assert.ok(verifyCsrf(key, port, f.session, markup.match(/name="csrf" value="([^"]+)"/u)[1]));
  assert.ok(markup.includes(`<input type="hidden" name="revision" value="${revision(readFileSync(f.configFile))}"`));
  assert.match(markup, /name="days" value="30" min="0"/u);
  assert.match(body, /<h2 id="settings-wiki-title">Wiki<\/h2>/u);
  const links = form(body, '/settings/wiki/rules/links');
  assert.match(links, /<option value="error" selected>/u);
  assert.match(links, /<option value="default">Default: Warning<\/option>/u);
  const sources = form(body, '/settings/wiki/rules/sources');
  assert.match(sources, /<option value="default" selected>/u);
  for (const name of ['required', 'filename']) assert.ok(form(body, `/settings/wiki/rules/${name}`), name);
  assert.ok((await f.page('/settings?saved=wiki')).body.includes('Saved: Wiki'));
});

for (const [language, label] of [['en', 'Secret text'], ['tr', 'Gizli bilgi']]) {
  test(`Settings shows the secret text control without its suspected value (${language})`, { skip }, async (t) => {
    const fakeKey = 'ghp' + '_' + 'Ab3d'.repeat(9);
    const path = '/settings/wiki/lint/secret_text';
    const f = await fixture(t, language);
    mkdirSync(join(f.dataDir, 'cards'), { recursive: true });
    writeFileSync(join(f.dataDir, 'cards', 'setup.md'), `# Setup\n${fakeKey}\n`);
    const { body } = await f.page();
    assert.equal(body.includes(fakeKey), false);
    const markup = form(body, path);
    assert.ok(markup.includes(label));
    assert.match(markup, /<option value="default" selected>/u);
    assert.equal((await f.page(path, { severity: 'off' })).status, 303);
    const saved = (await f.page()).body;
    assert.equal(saved.includes(fakeKey), false);
    assert.match(form(saved, path), /<option value="off" selected>/u);
  });
}

test('The Agents card has a stalled days form, 7 until set', { skip }, async (t) => {
  const f = await fixture(t);
  const markup = form((await f.page()).body, '/settings/agents/stale-days');
  assert.match(markup, /<input type="number" name="days" value="7" min="0" max="365" step="1" required/u);
  f.setConfig({ agents: { staleAfterDays: 0 } });
  const { body } = await f.page();
  assert.match(form(body, '/settings/agents/stale-days'), /name="days" value="0" min="0"/u);
  assert.ok(body.includes('<h3>Stalled after days</h3>'));
});
