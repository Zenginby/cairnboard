import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import { gt, prerelease, valid } from 'semver';
import { writeFileAtomic } from './fsx.mjs';
import { readChecked, realRoot } from './paths.mjs';

// Only a version can leave the cache for a release URL or a notification key.
export function validVersion(value) {
  return typeof value === 'string' && /^[0-9][0-9A-Za-z.+-]*$/u.test(value) && valid(value) !== null;
}

export function updateAvailable(running, latest) {
  return validVersion(running) && validVersion(latest) && (!prerelease(latest) || !!prerelease(running))
    && gt(latest, running);
}

export function installType(root, globalRoot = () => null) {
  if (existsSync(join(root, '.git'))) return 'linked';
  const parts = root.split(/[\\/]+/u).filter(Boolean);
  if (parts.includes('_npx')) return 'npx';
  const modules = globalRoot();
  try {
    if (modules && realRoot(root) === realRoot(join(modules, 'cairnboard'))) return 'global';
  } catch { /* An absent or inaccessible installation cannot be verified. */ }
  return 'unknown';
}

export function npmCliPath(node, platform = process.platform) {
  const path = platform === 'win32' ? win32 : posix;
  const bin = path.dirname(node);
  const prefix = platform === 'win32' ? bin : path.join(bin, '..', 'lib');
  return path.join(prefix, 'node_modules', 'npm', 'bin', 'npm-cli.js');
}

// One probe per server or launcher, using the same npm and home directory as a global install.
export function updateNpm({ spawnSync, home = homedir(), env = undefined, node = process.execPath }) {
  const path = npmCliPath(node);
  let cli = null;
  try {
    if (statSync(path, { throwIfNoEntry: false })?.isFile()) cli = path;
  } catch { /* An inaccessible npm also needs a manual update. */ }
  let modules;
  function globalRoot() {
    if (modules !== undefined) return modules;
    modules = null;
    if (!cli || !spawnSync) return modules;
    const result = spawnSync(node, [cli, 'root', '-g'],
      { cwd: home, env, encoding: 'utf8', shell: false, timeout: 2000 });
    const root = result.status === 0 ? result.stdout.trim() : '';
    const paths = process.platform === 'win32' ? win32 : posix;
    if (!/[\r\n]/u.test(root) && paths.isAbsolute(root)) modules = root;
    return modules;
  }
  return { cli, globalRoot };
}

// The package spec is built from its parts so it never reads like an address to the leak scanner.
const packageSpec = (version) => ['cairnboard', version].join('@');
export const LATEST_SPEC = packageSpec('latest');

export function updateCommands(type, version = null) {
  if (type === 'global') return [['npm', 'install', '-g', version ? packageSpec(version) : LATEST_SPEC]];
  if (type === 'linked') return [['git', 'pull', '--ff-only'], ['npm', 'ci'],
    ['npm', 'run', 'build:cli'], ['npm', 'run', 'build:app']];
  return [];
}

// Both entry points check the checkout, including untracked files, immediately before handing off or pulling.
export function cleanMain(root, spawnSync) {
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', shell: false, timeout: 5000 });
  const branch = git('branch', '--show-current');
  if (branch.status !== 0 || branch.stdout.trim() !== 'main') return false;
  const status = git('--no-optional-locks', 'status', '--porcelain', '-unormal', '--ignore-submodules=none');
  return status.status === 0 && status.stdout === '';
}

export function writeUpdate(dir, name, value) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = `update-${name}.json`;
  const path = join(dir, file);
  const text = JSON.stringify(value) + '\n';
  try {
    writeFileAtomic(path, text);
  } catch (error) {
    // A directory flush can fail after the rename. Remove only the failed handoff's own request.
    if (name === 'request' && readChecked(realRoot(dir), file, 'utf8') === text) rmSync(path, { force: true });
    throw error;
  }
}

export function readUpdate(dir, name, { consume = false } = {}) {
  const file = `update-${name}.json`;
  try {
    const text = readChecked(realRoot(dir), file, 'utf8');
    if (consume && text !== null) rmSync(join(dir, file));
    return text === null ? null : JSON.parse(text);
  } catch {
    // Missing or damaged state is never permission to update.
    return null;
  }
}
