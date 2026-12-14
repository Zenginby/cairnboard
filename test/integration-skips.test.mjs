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

// A plain t.skip for these reasons would stay a silent pass in CI; they go through integrationUnavailable,
// requireIntegration or appBuildSkip in test/support/live.mjs.
test('test files skip for a missing browser or app build only through the live.mjs helpers', () => {
  const dir = new URL('./', import.meta.url);
  const reasons = /astro output|build:app|not built|build not present|browser|chromium/iu;
  const found = [];
  for (const name of readdirSync(dir).filter((file) => file.endsWith('.test.mjs'))) {
    const text = readFileSync(new URL(name, dir), 'utf8');
    const where = (index) => `${name}:${text.slice(0, index).split('\n').length}`;
    const constants = new Map([...text.matchAll(/\bconst (\w+) = (['"`][^\n]*)/gu)].map((m) => [m[1], m[2]]));
    // The reason may follow on the next line or sit in a constant of the same file.
    for (const call of text.matchAll(/\b(?:t\.skip\(|liveUnavailable\(\s*t,)\s*(['"`][^\n]*|\w+)/gu)) {
      const reason = /^\w+$/u.test(call[1]) ? constants.get(call[1]) ?? '' : call[1];
      if (reasons.test(reason)) found.push(where(call.index));
    }
    // A `skip` test option computed from the build output, as `{ skip }` on each test.
    for (const option of text.matchAll(/\bskip\b[^;]*dist\/app/gu)) found.push(where(option.index));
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

test('pull request CI runs npm test on the lowest supported Node and on a newer pinned major on ubuntu', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const match = pkg.engines.node.match(/(\d+\.\d+\.\d+)/u);
  assert.ok(match, 'engines.node names an x.y.z floor');
  const floor = match[1];
  const workflow = parse(readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8'));
  const jobs = Object.values(workflow.jobs)
    .filter((job) => (job.steps ?? []).some((step) => step.run === 'npm test'))
    .filter((job) => !job.if || /pull_request/u.test(job.if))
    .map((job) => ({
      ubuntu: String(job['runs-on']).startsWith('ubuntu'),
      node: String(job.steps.find((step) => step.uses?.startsWith('actions/setup-node@'))?.with?.['node-version']),
    }));
  assert.ok(jobs.some((job) => job.ubuntu && job.node === floor), `ci.yml runs npm test on Node ${floor} on ubuntu`);
  const floorMajor = Number(floor.split('.')[0]);
  // A pinned version, not 'lts/*', so moving to the next LTS is a reviewed change.
  const newer = jobs.filter((job) => job.ubuntu && /^\d+(\.\d+){0,2}$/u.test(job.node))
    .filter((job) => Number(job.node.split('.')[0]) > floorMajor);
  assert.ok(newer.length > 0, `ci.yml runs npm test on ubuntu on a pinned Node major newer than ${floorMajor}`);
});

test('the macOS runner retry covers every workflow with a macos job', () => {
  const dir = new URL('../.github/workflows/', import.meta.url);
  const retry = parse(readFileSync(new URL('macos-runner-retry.yml', dir), 'utf8'));
  const watched = retry.on.workflow_run.workflows;
  for (const file of readdirSync(dir).filter((name) => /\.ya?ml$/u.test(name))) {
    const workflow = parse(readFileSync(new URL(file, dir), 'utf8')) ?? {};
    // runs-on may be one label, a list of labels or { group, labels }.
    const labels = (runsOn) => [runsOn?.labels ?? runsOn].flat().map((label) => String(label).toLowerCase());
    const macos = Object.entries(workflow.jobs ?? {})
      .filter(([, job]) => labels(job['runs-on']).some((label) => label.startsWith('macos')));
    if (macos.length === 0) continue;
    assert.ok(watched.includes(workflow.name),
      `${file}: workflow "${workflow.name}" is retried when no macOS runner starts`);
    // The retry step looks the job up by the name "macos".
    for (const [key, job] of macos) assert.equal(job.name ?? key, 'macos', `${file} ${key}: macOS job is named macos`);
  }
});
