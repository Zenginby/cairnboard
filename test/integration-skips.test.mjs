import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';

const script = `
  import { integrationUnavailable } from './test/support/live.mjs';
  integrationUnavailable({ skip(reason) { process.stdout.write('skipped: ' + reason); } }, process.argv[1]);
`;

function run(reason, extra) {
  const env = { ...process.env };
  delete env.CAIRN_REQUIRE_INTEGRATION;
  delete env.CAIRN_LIVE_STRICT;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script, reason], {
    env: { ...env, ...extra }, encoding: 'utf8', timeout: 15_000,
  });
  assert.equal(child.error, undefined);
  return child;
}

test('a missing browser or app build skips locally', () => {
  const child = run('Browser unavailable', {});
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout, 'skipped: Browser unavailable');
});

test('CAIRN_REQUIRE_INTEGRATION=1 turns a missing browser or app build into a failure', () => {
  for (const reason of ['Browser unavailable', 'Astro output missing; run npm run build:app.']) {
    const child = run(reason, { CAIRN_REQUIRE_INTEGRATION: '1' });
    assert.equal(child.status, 1);
    assert.equal(child.stdout, '');
    assert.ok(child.stderr.includes(reason), child.stderr);
    assert.ok(child.stderr.includes('CAIRN_REQUIRE_INTEGRATION'), child.stderr);
  }
  assert.equal(run('Browser unavailable', { CAIRN_REQUIRE_INTEGRATION: '0' }).status, 0);
});

test('strict live acceptance still fails on a missing browser', () => {
  const child = run('Browser unavailable', { CAIRN_LIVE_STRICT: '1' });
  assert.equal(child.status, 1);
  assert.ok(child.stderr.includes('Browser unavailable'));
});

// A plain t.skip for these reasons would stay a silent pass in CI; they go through integrationUnavailable.
test('test files skip for a missing browser or app build only through integrationUnavailable', () => {
  const dir = new URL('./', import.meta.url);
  const reasons = /astro output|build:app|not built|build not present|browser|chromium/iu;
  const found = [];
  for (const name of readdirSync(dir).filter((file) => file.endsWith('.test.mjs'))) {
    const lines = readFileSync(new URL(name, dir), 'utf8').split('\n');
    lines.forEach((line, index) => {
      if (/(?:\bt\.skip|\bliveUnavailable)\(/u.test(line) && reasons.test(line)) found.push(`${name}:${index + 1}`);
    });
  }
  assert.deepEqual(found, []);
});

test('every CI and Nightly job that runs npm test installs Chromium and requires the browser tests', () => {
  for (const file of ['ci.yml', 'nightly.yml']) {
    const workflow = parse(readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), 'utf8'));
    for (const [name, job] of Object.entries(workflow.jobs)) {
      const steps = job.steps ?? [];
      const testIndex = steps.findIndex((step) => step.run === 'npm test');
      if (testIndex === -1) continue;
      const installIndex = steps.findIndex((step) => /playwright-core install chromium/u.test(step.run ?? ''));
      assert.ok(installIndex !== -1 && installIndex < testIndex, `${file} ${name}: Chromium installed before npm test`);
      const env = { ...workflow.env, ...job.env, ...steps[testIndex].env };
      assert.equal(env.CAIRN_REQUIRE_INTEGRATION, '1', `${file} ${name}: npm test sets CAIRN_REQUIRE_INTEGRATION=1`);
    }
  }
});
