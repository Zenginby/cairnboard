import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

const root = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const npmEntry = () => parse(read('.github/dependabot.yml')).updates.find((u) => u['package-ecosystem'] === 'npm');

test('Dependabot checks npm dependencies on a schedule', () => {
  const entry = npmEntry();
  assert.ok(entry, '.github/dependabot.yml has no npm entry');
  assert.equal(entry.directory, '/');
  assert.ok(entry.schedule?.interval, 'the npm entry needs a schedule interval');
});

test('Dependabot groups only minor and patch version updates', () => {
  const groups = Object.entries(npmEntry().groups ?? {});
  assert.ok(groups.length > 0, 'npm updates are grouped');
  for (const [name, group] of groups) {
    // Security updates stay one pull request per advisory; majors stay one pull request per package.
    assert.equal(group['applies-to'], 'version-updates', `group ${name} must not collect security updates`);
    assert.deepEqual([...group['update-types']].sort(), ['minor', 'patch'], `group ${name} must leave majors out`);
  }
});

test('@types/node follows the lowest supported Node version', () => {
  const pkg = JSON.parse(read('package.json'));
  const engineMajor = pkg.engines.node.match(/(\d+)/)[1];
  const typesMajor = pkg.devDependencies['@types/node'].match(/(\d+)/)[1];
  assert.equal(typesMajor, engineMajor, '@types/node major matches engines.node');
  const ignored = (npmEntry().ignore ?? []).find((rule) => rule['dependency-name'] === '@types/node');
  assert.deepEqual(ignored?.['update-types'], ['version-update:semver-major']);
});

test('the release checklist reviews dependencies and records accepted advisories', () => {
  const releasing = read('docs/releasing.md');
  for (const command of ['npm outdated', 'npm audit --omit=dev']) {
    assert.ok(releasing.includes(command), `docs/releasing.md mentions ${command}`);
  }
  assert.match(releasing, /^## Dependencies$/m);
  assert.match(releasing, /^### Accepted advisories$/m);
});
