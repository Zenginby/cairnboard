import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkArchitecture, formatViolation } from '../scripts/check-architecture.mjs';

const script = fileURLToPath(new URL('../scripts/check-architecture.mjs', import.meta.url));

function fixture(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'arch-check-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  return root;
}

const runFixture = (root, options = {}) => checkArchitecture({
  root,
  exceptions: [],
  envExceptions: [],
  ...options,
});

test('allowed imports across layers, built-ins, and packages pass', (t) => {
  const root = fixture(t, {
    'core/a.mjs': "import { readFileSync } from 'node:fs';\nimport yaml from 'yaml';\nexport const a = 1;\n",
    'core/b.mjs': "import { a } from './a.mjs';\nexport const b = a;\n",
    'cli/cmd.mjs': "import { b } from '../core/b.mjs';\nexport const c = b;\n",
    'server/api.mjs': "import { b } from '../core/b.mjs';\nexport const s = b;\n",
    'src/pages/index.astro': "---\nimport '../scripts/app.js?url';\n---\n<main></main>\n",
    'src/scripts/app.js': "export const ok = true;\n",
  });
  const result = runFixture(root);
  assert.deepEqual(result.violations, []);
  assert.equal(result.filesScanned, 6);
  assert.equal(result.importsChecked, 6);
});

test('core importing server fails with file:line', (t) => {
  const root = fixture(t, {
    'core/bad.mjs': "export const x = 1;\n\nimport { api } from '../server/api.mjs';\n",
    'server/api.mjs': 'export const api = {};\n',
  });
  const result = runFixture(root);
  assert.equal(result.violations.length, 1);
  assert.equal(
    formatViolation(result.violations[0]),
    'core/bad.mjs:3: layer-import (core -> server) ../server/api.mjs',
  );
});

test('re-exports and side-effect imports are checked', (t) => {
  const root = fixture(t, {
    'core/reexport.mjs': "export { api } from '../server/api.mjs';\nimport '../cli/cmd.mjs';\n",
    'server/api.mjs': 'export const api = {};\n',
    'cli/cmd.mjs': 'export const cmd = 1;\n',
  });
  const result = runFixture(root);
  assert.deepEqual(result.violations.map(formatViolation), [
    'core/reexport.mjs:1: layer-import (core -> server) ../server/api.mjs',
    'core/reexport.mjs:2: layer-import (core -> cli) ../cli/cmd.mjs',
  ]);
});

test('dynamic literal import is caught against layer rules', (t) => {
  const root = fixture(t, {
    'core/lazy.mjs': "export async function load() {\n  return import('../server/api.mjs');\n}\n",
    'server/api.mjs': 'export const api = {};\n',
  });
  const result = runFixture(root);
  assert.equal(result.violations.length, 1);
  assert.equal(
    formatViolation(result.violations[0]),
    'core/lazy.mjs:2: layer-import (core -> server) ../server/api.mjs',
  );
});

test('non-literal dynamic import is reported', (t) => {
  const root = fixture(t, {
    'cli/dynamic.mjs': [
      'export async function load(name) {',
      '  await import(name);',
      '  return import(`./${name}.mjs`);',
      '}',
      '',
    ].join('\n'),
  });
  const result = runFixture(root);
  assert.deepEqual(result.violations.map(formatViolation), [
    'cli/dynamic.mjs:2: dynamic-import-non-literal name',
    'cli/dynamic.mjs:3: dynamic-import-non-literal `./${name}.mjs`',
  ]);
});

test('commented-out imports and imports inside strings or regexes are ignored', (t) => {
  const root = fixture(t, {
    'core/clean.mjs': [
      "// import { x } from '../server/api.mjs';",
      "/* import('../server/api.mjs'); */",
      "/** @type {import('../server/api.mjs').Api} */",
      "const quoted = \"import '../server/api.mjs'\";",
      'const templated = `import(dynamicVar)`;',
      "const regex = /['\"`]/gu;",
      'const url = import.meta.url;',
      'export const ok = [quoted, templated, regex, url];',
      '',
    ].join('\n'),
  });
  const result = runFixture(root);
  assert.deepEqual(result.violations, []);
  assert.equal(result.importsChecked, 0);
});

test('astro frontmatter and script blocks are scanned with exact line numbers', (t) => {
  const root = fixture(t, {
    'src/pages/demo.astro': [
      '---',
      "import { secret } from '../../server/api.mjs';",
      '---',
      '<!-- <script>import "../../cli/ignored.mjs";</script> -->',
      '<main></main>',
      '<script>',
      "  import { helper } from '../../core/helper.mjs';",
      '</script>',
      '',
    ].join('\n'),
  });
  const result = runFixture(root);
  assert.deepEqual(result.violations.map(formatViolation), [
    'src/pages/demo.astro:2: layer-import (src -> server) ../../server/api.mjs',
    'src/pages/demo.astro:7: layer-import (src -> core) ../../core/helper.mjs',
  ]);
});

test('matched import exception passes and stale exception fails', (t) => {
  const root = fixture(t, {
    'server/api.mjs': "import { helper } from '../cli/views.mjs';\nexport const api = helper;\n",
    'cli/views.mjs': 'export const helper = 1;\n',
  });
  const valid = runFixture(root, {
    exceptions: [{ from: 'server/api.mjs', to: 'cli/views.mjs', reason: 'Shared view helper.' }],
  });
  assert.deepEqual(valid.violations, []);

  const stale = runFixture(root, {
    exceptions: [
      { from: 'server/api.mjs', to: 'cli/views.mjs', reason: 'Shared view helper.' },
      { from: 'server/old.mjs', to: 'cli/unused.mjs', reason: 'Removed import.' },
    ],
  });
  assert.deepEqual(stale.violations.map(formatViolation), [
    'server/old.mjs:0: stale-exception cli/unused.mjs',
  ]);
});

test('process.env in core fails unless listed, and stale env exception fails', (t) => {
  const root = fixture(t, {
    'core/env-bad.mjs': "// process.env.IGNORED\nexport const v = process.env.SECRET;\n",
    'core/env-ok.mjs': 'export const v = process.env.ALLOWED;\n',
  });
  const failed = runFixture(root, {
    envExceptions: [{ file: 'core/env-ok.mjs', reason: 'Allowed fixture.' }],
  });
  assert.deepEqual(failed.violations.map(formatViolation), [
    'core/env-bad.mjs:2: core-process-env process.env',
  ]);

  const staleEnv = runFixture(root, {
    envExceptions: [
      { file: 'core/env-bad.mjs', reason: 'Allowed fixture.' },
      { file: 'core/env-ok.mjs', reason: 'Allowed fixture.' },
      { file: 'core/none.mjs', reason: 'No longer reads env.' },
    ],
  });
  assert.deepEqual(staleEnv.violations.map(formatViolation), [
    'core/none.mjs:0: stale-env-exception process.env',
  ]);
});

test('architecture script exits 0 on the real repository', () => {
  const result = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^architecture: clean \(\d+ files scanned, \d+ imports checked\)\r?\n$/u);
});
