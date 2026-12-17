import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import * as fs from '../core/fsx.mjs';
import { loadConfig } from '../core/config.mjs';
import { openContext } from '../core/context.mjs';
import { initDataDir } from '../core/roots.mjs';
import { readEvents } from '../core/events.mjs';
import { revision } from '../core/store.mjs';
import { previewConfig, readSettings, setConfig, WIKI_STALE_DAYS_MAX, wikiRules, wikiStaleDays }
  from '../core/settings.mjs';
import { PRESETS } from '../core/presets.mjs';
import { fixedClock, tempDir } from './support/env.mjs';

function fixture(t) {
  const root = tempDir(t), home = tempDir(t), clock = fixedClock('2026-12-16T12:00:00Z');
  initDataDir(root, { home, env: {}, clock });
  const ctx = openContext({ mode: 'write', dataDir: root, home, env: {}, clock, actor: 'cli:owner' });
  const file = join(root, '.cairn/config.json');
  const bytes = () => fs.readFileSync(file);
  const edit = (patch) => fs.writeFileSync(file, JSON.stringify({ ...loadConfig(root), ...patch }));
  const set = (changes) => setConfig(ctx, { changes, expectedRevision: revision(bytes()) });
  const refused = (changes, field, reason) => {
    const before = bytes(), count = readEvents(ctx).length;
    assert.throws(() => set(changes), (error) => {
      assert.equal(error.code, 'validation');
      assert.deepEqual(error.details, reason ? { field, reason } : { field });
      return true;
    }, JSON.stringify(changes));
    assert.deepEqual(bytes(), before);
    assert.equal(readEvents(ctx).length, count);
  };
  return { ctx, root, bytes, edit, set, refused, config: () => loadConfig(root) };
}

test('the stale days default to 180, store 0 to 3650 and the default removes the property', (t) => {
  const f = fixture(t);
  assert.equal(readSettings(f.ctx, { stats: false }).wikiStaleDays, 180);
  f.edit({ lint: { orphan: 'off' } });
  assert.deepEqual(f.set({ wikiStaleDays: 0 }).fields, ['lint.staleDays']);
  assert.deepEqual(f.config().lint, { orphan: 'off', staleDays: 0 });
  assert.equal(readSettings(f.ctx, { stats: false }).wikiStaleDays, 0);
  f.set({ wikiStaleDays: WIKI_STALE_DAYS_MAX });
  assert.equal(f.config().lint.staleDays, 3650);
  // 180 is the default: it is removed, and the other lint settings stay.
  assert.deepEqual(f.set({ wikiStaleDays: 180 }).fields, ['lint.staleDays']);
  assert.deepEqual(f.config().lint, { orphan: 'off' });
  assert.equal(f.set({ wikiStaleDays: 180 }).changed, false);
  for (const days of [-1, 3651, 1.5, '30', null]) f.refused({ wikiStaleDays: days }, 'lint.staleDays',
    'wiki_stale_days_range');
});

test('a hand-written stale day count outside the web range still reads and lint uses it', (t) => {
  const f = fixture(t);
  f.edit({ lint: { staleDays: 9000 } });
  assert.equal(readSettings(f.ctx, { stats: false }).wikiStaleDays, 9000);
  assert.equal(wikiStaleDays({ lint: { staleDays: 'x' } }), 180);
  assert.equal(wikiStaleDays({ lint: null }), 180);
  // Writing another field leaves it as it is.
  f.set({ leaseMinutes: 30 });
  assert.equal(f.config().lint.staleDays, 9000);
});

test('rule severities: set, back to default with null, and the rules object goes when empty', (t) => {
  const f = fixture(t);
  const severities = () => readSettings(f.ctx, { stats: false }).wikiRules
    .map(({ name, stored, severity }) => [name, stored, severity]);
  assert.deepEqual(severities(), [['required', null, 'warn'], ['sources', null, 'warn'], ['links', null, 'warn'],
    ['filename', null, 'off']]);
  assert.deepEqual(f.set({ wikiRules: { links: 'error', sources: 'off' } }).fields, ['rules']);
  assert.deepEqual(f.config().rules, { links: 'error', sources: 'off' });
  assert.deepEqual(severities()[1], ['sources', 'off', 'off']);
  assert.deepEqual(severities()[2], ['links', 'error', 'error']);
  assert.equal(f.set({ wikiRules: { links: 'error' } }).changed, false);
  f.set({ wikiRules: { links: null } });
  assert.deepEqual(f.config().rules, { sources: 'off' });
  f.set({ wikiRules: { sources: null } });
  assert.equal(Object.hasOwn(f.config(), 'rules'), false);
  assert.equal(f.set({ wikiRules: { sources: null } }).changed, false);
  for (const [rules, reason] of [[{ links: 'info' }, 'rule_severity'], [{ links: 'ERROR' }, 'rule_severity'],
    [{ spelling: 'warn' }, 'rule_unknown'], [{}, undefined], [[], undefined], ['warn', undefined]]) {
    f.refused({ wikiRules: rules }, 'rules', reason);
  }
});

test('the filename rule defaults to the schema: info in the Turkish wiki template, off elsewhere', () => {
  const base = { formatVersion: 1, language: 'tr', leaseMinutes: 120, columns: [] };
  assert.equal(wikiRules(base).find(({ name }) => name === 'filename').default, 'off');
  const tr = wikiRules({ ...base, schema: PRESETS['tr-wiki'] }).find(({ name }) => name === 'filename');
  assert.deepEqual(tr, { name: 'filename', stored: null, severity: 'info', default: 'info' });
  // A malformed stored value falls back to the default rather than being shown as set.
  assert.equal(wikiRules({ ...base, rules: { links: 'loud' } })[2].stored, null);
});

test('previewConfig reports the wiki fields without writing', (t) => {
  const f = fixture(t);
  const before = f.bytes();
  const { config, fields } = previewConfig(f.config(), { wikiStaleDays: 30, wikiRules: { required: 'error' } });
  assert.deepEqual(fields, ['lint.staleDays', 'rules']);
  assert.deepEqual([config.lint, config.rules], [{ staleDays: 30 }, { required: 'error' }]);
  assert.deepEqual(f.bytes(), before);
});
