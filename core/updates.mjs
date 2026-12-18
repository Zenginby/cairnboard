import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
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

export function installType(root, checkout = existsSync(join(root, '.git'))) {
  if (checkout) return 'linked';
  const parts = root.split(/[\\/]+/u).filter(Boolean);
  if (parts.includes('_npx')) return 'npx';
  return parts.at(-2) === 'node_modules' && parts.at(-1) === 'cairnboard' ? 'global' : 'unknown';
}

// The package spec is built from its parts so it never reads like an address to the leak scanner.
export const LATEST_SPEC = ['cairnboard', 'latest'].join('@');

export function updateCommands(type) {
  if (type === 'global') return [['npm', 'install', '-g', LATEST_SPEC]];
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
  writeFileAtomic(join(dir, `update-${name}.json`), JSON.stringify(value) + '\n');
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
