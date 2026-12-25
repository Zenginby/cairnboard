import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { constants, homedir, userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { cleanMain, installType, readUpdate, updateAvailable, updateCommands,
  updateNpm, validVersion, writeUpdate } from '../../core/updates.mjs';
import { installedAgentSkills, repoRoot, stableAgentRoot } from '../../core/agent.mjs';
import { loadConfig } from '../../core/config.mjs';
import { CairnError } from '../../core/errors.mjs';
import { realRoot } from '../../core/paths.mjs';
import { findDataDir, initDataDir, stateDir } from '../../core/roots.mjs';
import { oneLine } from '../../core/text.mjs';
import { clean } from '../output.mjs';

export function serverHome(env) {
  // On POSIX, os.homedir() can return the empty HOME it inherited; on Windows it throws when USERPROFILE is empty.
  let home = env.HOME || env.USERPROFILE;
  try { home ||= homedir(); } catch { /* fall back to the account database below */ }
  return home || userInfo().homedir;
}

// Shown once, with the new data folder: the skill is what lets a coding agent find and use this board.
function skillTip(home, root, stdout) {
  if (installedAgentSkills(home).length) return;
  const command = stableAgentRoot(root) ? '`cairn setup`' : '`npm i -g cairnboard`, then `cairn setup`';
  stdout.write(`To let your coding agent use this board, run ${command} in another terminal.\n`);
}

function initDefault(path, settings, language, root, stdout) {
  let created = true;
  try {
    // Reserve the name before initializing so a directory created by someone else is checked first.
    mkdirSync(path, { mode: 0o700 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    created = false;
    try {
      loadConfig(realRoot(path));
    } catch {
      throw new CairnError('validation',
        `The default folder ${path} already exists and is not a Cairnboard data folder. Choose another with --data.`);
    }
  }
  initDataDir(path, { ...settings, language, register: 'if-unset' });
  if (created) {
    stdout.write(`Created the data folder at ${oneLine(clean(path))}. Use --data <path> to choose another.\n`);
    skillTip(settings.home, root, stdout);
  }
}

export function firstLanguage(opts) {
  if (opts.language !== undefined && !['en', 'tr'].includes(opts.language)) {
    throw new CairnError('usage', '--language must be en or tr.');
  }
  return opts.language ?? (Intl.DateTimeFormat().resolvedOptions().locale.startsWith('tr') ? 'tr' : 'en');
}

export async function runStart(ctx, args, opts, io, { root = repoRoot, launch = spawn, npm } = {}) {
  if (opts.json || opts['dry-run']) throw new CairnError('usage', 'Start does not support --json or --dry-run.');
  const language = firstLanguage(opts);
  if (opts.data === '') throw new CairnError('usage', '--data needs a folder path.');
  if (!statSync(join(root, 'dist/app/server/entry.mjs'), { throwIfNoEntry: false })?.isFile()) {
    throw new CairnError('validation', 'The web app is missing. Build it first with npm run build:app.');
  }

  const home = serverHome(io.env);
  const env = { ...io.env, HOME: home, USERPROFILE: home,
    ...(io.env.CAIRN_DATA ? { CAIRN_DATA: resolve(io.cwd, io.env.CAIRN_DATA) } : {}) };
  const settings = { home, env };
  const found = findDataDir({ ...settings, flag: opts.data && resolve(io.cwd, opts.data) });
  if (found.source === 'default') {
    initDefault(found.path, settings, language, root, io.stdout);
  }

  // A separate POSIX process group ensures that only the launcher gets terminal Ctrl-C.
  // On Windows both share the console and Node's child.kill() would forcibly terminate the server.
  const detached = process.platform !== 'win32';
  const dir = stateDir(settings);
  env.CAIRN_DATA = found.path;
  let child, updating = false, stopped = 0;
  const forceStop = () => {
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
    try {
      if (detached) process.kill(-child.pid, 'SIGKILL');
      else child.kill('SIGKILL');
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  };
  const stop = (signal) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      stopped ||= 128 + constants.signals[signal];
      return;
    }
    if (stopped) process.exit(stopped); // The exit handler kills the active process group.
    stopped = 128 + constants.signals[signal];
    if (!detached && signal === 'SIGINT') return; // Windows delivers it to the child too.
    if (updating && detached && child.pid) {
      try { process.kill(-child.pid, signal); } catch (error) { if (error.code !== 'ESRCH') throw error; }
    } else child.kill(signal);
  };
  const interrupt = () => stop('SIGINT');
  const terminate = () => stop('SIGTERM');
  process.on('exit', forceStop);
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', terminate);
  if (detached) process.on('SIGHUP', terminate);
  try {
    let noOpen = opts['no-open'];
    while (true) {
      const started = Date.now();
      child = launch(process.execPath, [join(root, 'server/start.mjs'), ...(noOpen ? ['--no-open'] : [])],
        { cwd: io.cwd, env: { ...env, CAIRN_SUPERVISED: '1' }, stdio: 'inherit', detached, shell: false });
      const [code, signal] = await once(child, 'exit');
      const exit = code ?? 128 + constants.signals[signal];
      if (exit !== 75) return { data: null, stdout: '', exit };
      const request = readUpdate(dir, 'request', { consume: true });
      const at = Date.parse(request?.requestedAt);
      const skipped = () => ({ data: null, stdout: '', exit: stopped || exit });
      if (stopped || !(at >= started && at <= Date.now()) || !validVersion(request?.to)
        || !updateAvailable(request.from, request.to)) return skipped();
      npm ??= updateNpm({ spawnSync, home, env });
      const type = installType(root, npm.globalRoot);
      const commands = updateCommands(type, request.to);
      if (!npm.cli || request.type !== type || !commands.length) return skipped();
      // The launcher can outlive the version it started with.
      try {
        if (request.from !== installedVersion(root)) return skipped();
      } catch {
        io.stderr.write('Cannot read the installed version from package.json. Update skipped.\n');
        return skipped();
      }
      updating = true;
      const updateEnv = { ...env, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' };
      const cwd = type === 'global' ? home : root;
      const result = await install(request, commands, root, io, (command, args) => {
        if (stopped) throw new Error('Update interrupted.');
        if (command === 'npm') {
          command = process.execPath;
          args = [npm.cli, ...args];
        }
        child = launch(command, args, { cwd, env: updateEnv, stdio: ['ignore', 'pipe', 'pipe'],
          detached, shell: false });
        return child;
      });
      try {
        writeUpdate(dir, 'result', result);
      } catch (error) {
        io.stderr.write(oneLine(clean(error.message)) + '\n');
      }
      if (stopped) return { data: null, stdout: '', exit: stopped };
      updating = false;
      noOpen = true;
    }
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', terminate);
    if (detached) process.off('SIGHUP', terminate);
    process.off('exit', forceStop);
    forceStop();
  }
}

function installedVersion(root) {
  const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))?.version;
  if (!validVersion(version)) throw new Error('Invalid version in package.json.');
  return version;
}

// Tee both streams to the terminal and keep only the last 4 KiB for Settings.
async function install({ from, to, type, snapshot }, commands, root, io, launch) {
  let output = Buffer.alloc(0), installed = '', postUpdate = '', ok = false;
  const tail = () => oneLine(clean(stripVTControlCharacters(output.toString('utf8')))).trim();
  async function run([command, ...args]) {
    const child = launch(command, args);
    for (const stream of ['stdout', 'stderr']) {
      child[stream].on('data', (chunk) => {
        io[stream].write(chunk);
        output = Buffer.concat([output, chunk]).subarray(-4096);
      });
    }
    const [code, signal] = await once(child, 'close');
    if (code !== 0) throw new Error(`${command} exited with ${signal ?? code}.`);
  }
  try {
    if (type === 'linked' && !cleanMain(root, spawnSync)) throw new Error('Update needs a clean main branch.');
    for (const command of commands) await run(command);
    if (installedVersion(root) === from) throw new Error(`Installed version stayed at ${from}.`);
    installed = tail();
    output = Buffer.alloc(0);
    await run([process.execPath, join(root, 'cli/cairn.mjs'), 'post-update']);
    postUpdate = tail();
    ok = true;
  } catch (error) {
    io.stderr.write(oneLine(clean(error.message)) + '\n');
    output = Buffer.concat([output, Buffer.from(' ' + error.message)]).subarray(-4096);
  }
  return { ok, from, to, finishedAt: new Date().toISOString(), output: ok ? installed : tail(), postUpdate,
    ...(typeof snapshot === 'string' && { snapshot }) };
}
