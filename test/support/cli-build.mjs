import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));

// Commands such as `agent install` look for the bundled CLI in this repository's dist/. A fresh clone or worktree has
// none, and the build test's own build may not have finished yet, so a test that needs the bundle builds it first.
// The build replaces each file atomically, so building beside another test that builds or runs it is safe.
export function ensureCliBuild() {
  if (existsSync(new URL('../../dist/cairn.mjs', import.meta.url))
    && existsSync(new URL('../../dist/cairn-main.mjs', import.meta.url))) return;
  execFileSync(process.execPath, ['scripts/build-cli.mjs'], { cwd: root, stdio: 'pipe' });
}
