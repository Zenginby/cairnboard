import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const oku = (yol) => readFileSync(new URL(`../${yol}`, import.meta.url), 'utf8');

test('package.json is publishable, ESM, MIT, Node >= 22.23.4 with exactly pinned dependencies', () => {
  const p = JSON.parse(oku('package.json'));
  assert.equal(Object.hasOwn(p, 'private'), false);
  assert.deepEqual(p.bin, { cairn: 'dist/cairn.mjs', cairnboard: 'dist/cairnboard.mjs' });
  assert.equal(p.type, 'module');
  assert.equal(p.engines.node, '>=22.23.4');
  assert.equal(p.license, 'MIT');
  assert.ok(Array.isArray(p.files));
  assert.ok(!p.files.includes('scripts/build-app.mjs'));
  // The built app is in dist/app; of its sources only the interface texts are read at run time.
  assert.deepEqual(p.files.filter((path) => path.startsWith('src')), ['src/i18n/']);
  assert.ok(!Object.hasOwn(p.scripts, 'prepack'));
  // Names only: a new package needs a test change, a version update from Dependabot does not (#160).
  assert.deepEqual(Object.keys(p.dependencies).sort(), ['@astrojs/node', 'astro', 'chokidar', 'rehype-sanitize',
    'rehype-stringify', 'remark-gfm', 'remark-parse', 'remark-rehype', 'semver', 'unified', 'yaml']);
  assert.deepEqual(Object.keys(p.devDependencies).sort(), ['@google/design.md', '@types/node', 'axe-core', 'esbuild',
    'playwright-core', 'typescript']);
  for (const version of [...Object.values(p.dependencies), ...Object.values(p.devDependencies)]) {
    assert.match(version, /^\d+\.\d+\.\d+$/);
  }
});

test('.npmrc disables install scripts', () => {
  assert.match(oku('.npmrc'), /^ignore-scripts=true$/m);
});

test('app builds disable telemetry before importing Astro and never invoke its binary', () => {
  const { scripts } = JSON.parse(oku('package.json'));
  for (const script of Object.values(scripts)) assert.doesNotMatch(script, /\bastro(?:\.cmd)?(?:\s|$)/u);
  assert.equal(scripts['build:app'], 'node scripts/build-app.mjs');
  assert.equal(scripts.start, 'node server/start.mjs --build');
  const source = oku('scripts/build-app.mjs');
  const setting = source.indexOf("process.env.ASTRO_TELEMETRY_DISABLED = '1'");
  const importing = source.indexOf("await import('astro')");
  assert.ok(setting >= 0 && importing > setting);
  assert.doesNotMatch(source, /^import(?!\s*\().*['"]astro['"]/mu);
  assert.ok(source.indexOf('await build(', importing) > importing);
});

test('license and readme', () => {
  assert.equal(oku('LICENSE').split('\n')[0], 'MIT License');
  assert.match(oku('README.md'), /\]\(README\.tr\.md\)/);
  assert.match(oku('README.tr.md'), /\]\(README\.md\)/);
});

test('.gitignore keeps local data and secrets out', () => {
  const g = oku('.gitignore').split('\n');
  for (const s of ['node_modules/', '.env*', '*.local.*', '.cairn/', 'dist/', '.DS_Store']) assert.ok(g.includes(s), s);
});

test('AGENTS.md carries the privacy rule', () => {
  assert.match(oku('AGENTS.md'), /Never write private project, person, organisation or machine names into files, commit messages or PR descriptions/);
});
