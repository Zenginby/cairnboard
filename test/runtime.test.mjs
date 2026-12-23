import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CairnError } from '../core/errors.mjs';
import { checkRuntime } from '../core/runtime.mjs';

function unsupported(message, hint) {
  return (error) => {
    assert.ok(error instanceof CairnError);
    assert.equal(error.code, 'runtime_unsupported');
    assert.equal(error.exit, 5);
    assert.equal(error.message, message);
    assert.match(error.details.hint, hint);
    return true;
  };
}
const tooOld = (version) => unsupported(`Cairnboard needs Node.js 24.24.0 or newer; this is ${version}.`,
  /https:\/\/nodejs\.org.*`nvm install 24`/u);
const noSearch = (version) => unsupported(
  `This Node.js ${version} has no working SQLite with full-text search (FTS5).`, /official build/u);

test('old Node versions fail before loading SQLite', async () => {
  for (const nodeVersion of ['20.19.0', '22.23.4', '22.24.0', '24.0.0', '24.23.9']) {
    await assert.rejects(checkRuntime({
      nodeVersion,
      sqlite: () => assert.fail('SQLite must not load on an unsupported Node version'),
    }), tooOld(nodeVersion));
  }
});

test('missing FTS5 fails and closes the in-memory database', async () => {
  let closed = false;
  await assert.rejects(checkRuntime({
    nodeVersion: '24.24.0',
    sqlite: async () => ({
      DatabaseSync: class {
        constructor(path) { assert.equal(path, ':memory:'); }
        exec(sql) {
          assert.match(sql, /CREATE VIRTUAL TABLE .* USING fts5\(/);
          throw new Error('no such module: fts5');
        }
        close() { closed = true; }
      },
    }),
  }), noSearch('24.24.0'));
  assert.equal(closed, true);
});

test('SQLite import and database creation failures become runtime errors', async () => {
  for (const sqlite of [
    async () => { throw new Error('module unavailable'); },
    () => ({ DatabaseSync: class { constructor() { throw new Error('cannot open'); } } }),
  ]) {
    await assert.rejects(checkRuntime({ nodeVersion: '24.24.0', sqlite }), noSearch('24.24.0'));
  }
});

test('supported versions create an FTS5 table and close the database', async () => {
  for (const nodeVersion of ['24.24.0', '24.24.10', '24.25.0', '26.0.0']) {
    const calls = [];
    assert.equal(await checkRuntime({
      nodeVersion,
      sqlite: () => ({
        DatabaseSync: class {
          constructor(path) { calls.push(path); }
          exec(sql) { calls.push(sql); }
          close() { calls.push('close'); }
        },
      }),
    }), undefined);
    assert.equal(calls[0], ':memory:');
    assert.match(calls[1], /CREATE VIRTUAL TABLE .* USING fts5\(/);
    assert.equal(calls[2], 'close');
    assert.equal(calls.length, 3);
  }
});

test('minimum version with real SQLite supports FTS5', async () => {
  assert.equal(await checkRuntime({ nodeVersion: '24.24.0' }), undefined);
});

test('current runtime passes with default options', async () => {
  assert.equal(await checkRuntime(), undefined);
});
