import { accessSync, constants, mkdirSync, statSync } from 'node:fs';
import { delimiter, dirname, join, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  HOOK_FILES, cliInvocation, codexReview, prepareHook, prepareSetupSkills, repoRoot, stableAgentRoot,
} from '../../core/agent.mjs';
import { loadConfig } from '../../core/config.mjs';
import { checkData } from '../../core/doctor.mjs';
import { CairnError } from '../../core/errors.mjs';
import { samePath } from '../../core/paths.mjs';
import { checkWritableDirectory, findDataDir, initDataDir, inspectDataDir } from '../../core/roots.mjs';
import { oneLine } from '../../core/text.mjs';
import { requireTerminal, shellWord } from '../confirm.mjs';
import { clean } from '../output.mjs';
import { readConfiguredFeatures } from './config.mjs';
import { firstLanguage, serverHome } from './start.mjs';

const safe = (text) => oneLine(clean(text));

function onPath(command, { env, cwd }) {
  const windows = process.platform === 'win32';
  const extensions = windows ? (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';') : [''];
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    for (const extension of extensions) {
      const path = resolve(cwd, dir, command + extension);
      try {
        if (!statSync(path, { throwIfNoEntry: false })?.isFile()) continue;
        accessSync(path, constants.X_OK);
        return true;
      } catch { /* An inaccessible PATH entry is not evidence of an installation. */ }
    }
  }
  return false;
}

function detectAgents(home, io) {
  const { env, cwd } = io;
  const candidates = [
    ['Claude Code', 'claude', 'claude', env.CLAUDE_CONFIG_DIR || join(home, '.claude')],
    ['Codex', 'agents', 'codex', env.CODEX_HOME || join(home, '.codex')],
    ['Gemini CLI', 'agents', 'gemini', join(home, '.gemini/settings.json')],
    ['Cursor', 'agents', 'cursor-agent', join(home, '.cursor')],
    ['Antigravity CLI', 'antigravity-cli', 'agy', join(home, '.gemini/antigravity-cli')],
  ];
  return candidates.filter(([, , command, path]) => {
    if (onPath(command, io)) return true;
    try {
      const entry = statSync(resolve(cwd, path), { throwIfNoEntry: false });
      return command === 'gemini' ? entry?.isFile() : entry?.isDirectory();
    } catch { return false; }
  }).map(([name, target]) => ({ name, target }));
}

function dataStep({ data, language }, { home, env, cwd }, short) {
  if (data === '') throw new CairnError('usage', '--data needs a folder path.');
  const options = { home, env: { ...env, CAIRN_DATA: env.CAIRN_DATA && resolve(cwd, env.CAIRN_DATA) } };
  const { path, source } = findDataDir({ ...options, flag: data && resolve(cwd, data) });
  const saved = () => findDataDir({ home, env: { ...env, CAIRN_DATA: undefined } });
  const previous = saved();
  const register = previous.source === 'default';
  const inspect = () => inspectDataDir(path, options, previous, source);
  let recorded = source === 'state';
  let before;
  try {
    before = inspect();
    recorded = !register && samePath(before.saved, before.actual);
    if (before.config !== null) language = loadConfig(before.actual).language;
    else if (recorded) {
      throw new CairnError('validation', 'Missing config.');
    }
  } catch {
    if (recorded) throw new CairnError('validation',
      `The recorded data folder is missing or inaccessible: ${short(path)}.`);
    throw new CairnError('validation',
      `Cannot use ${short(path)} as a Cairnboard data folder. Check permissions or choose another with --data.`);
  }
  const status = before.config === null ? 'create' : register ? 'change' : 'unchanged';
  const description = `data folder (${language === 'tr' ? 'Turkish' : 'English'})`
    + (register ? ', remembered as default' : '');
  const otherDefault = register || recorded ? undefined : previous.path;
  const apply = () => {
    let current;
    try { if (isDeepStrictEqual(saved(), previous)) current = inspect(); }
    catch { /* An inaccessible destination is no longer the one reviewed. */ }
    if (!isDeepStrictEqual(current, before)) {
      throw new CairnError('conflict', 'Data folder changed during setup.');
    }
    if (status === 'unchanged') return;
    if (!before.identity && source === 'default') mkdirSync(path, { mode: 0o700 });
    initDataDir(path, { ...options, language, register: 'if-unset' });
  };
  return { target: 'data', path, status, description, otherDefault, apply };
}

function buildPlan(detected, answers, commands, io, root, opts) {
  const { home, env } = io;
  const short = (path) => path === home ? '~'
    : safe(path.startsWith(home + sep) ? '~' + path.slice(home.length) : path);
  const data = dataStep(answers, io, short);
  const steps = [data];
  const targets = detected.map(({ target }) => target);
  const features = readConfiguredFeatures({ data: data.path }, io);
  for (const skill of prepareSetupSkills({ home, repoRoot: root, targets, commands, features })) {
    const names = detected.filter(({ target }) => target === skill.target).map(({ name }) => name);
    const description = skill.reason ? `review with cairn agent install --target ${skill.target}`
      : `skill for ${names.join(', ') || skill.target}`;
    steps.push({ ...skill, description });
  }
  for (const { name, target } of detected) {
    const agent = HOOK_FILES[target];
    if (!answers.hooks || agent.name !== name) continue;
    const invocation = cliInvocation(resolve(root));
    let hook;
    try {
      hook = prepareHook({ home, invocation, target, io: { env, clock: io.clock },
        kinds: ['session'], preserveCustom: true, detected: true });
    } catch (error) {
      throw new CairnError(error instanceof CairnError ? error.code : 'validation', error.message,
        { hint: `Fix ${agent.label} or run \`${setupCommand(opts)} --no-hooks\`.` });
    }
    const [entry] = hook.data;
    const status = entry.status === 'manual' ? 'kept'
      : { new: 'create', changed: 'change', unchanged: 'unchanged' }[hook.status];
    steps.push({ target: entry.target, path: hook.path, status, apply: hook.apply,
      description: entry.hint ?? 'board summary at session start' + (status === 'change' ? ' (backup kept)' : '') });
  }
  for (const { target, path, status } of steps) {
    if (target === 'data' || status === 'unchanged' || status === 'kept') continue;
    const dir = target.endsWith('-session-hook') ? dirname(path) : path;
    try {
      checkWritableDirectory(dir);
    } catch {
      throw new CairnError('validation', `Cannot write to ${short(dir)}.`);
    }
  }
  const found = detected.map(({ name }) => name);
  const lines = [found.length ? 'Found: ' + found.join(', ')
    : 'No coding agent found. Run `cairn setup` again after installing an agent.'];
  if (data.otherDefault) {
    lines.push(`Agents will use ${short(data.otherDefault)}. Run cairn init --set-default to change the default.`);
  }
  const visible = steps.filter(({ status }) => status !== 'unchanged');
  const changes = visible.some(({ status }) => status !== 'kept');
  if (changes) lines.push('', 'Cairnboard will:');
  const width = Math.max(...visible.map(({ path }) => short(path).length));
  for (const { status, path, description } of visible) {
    lines.push(`  ${status.padEnd(6)}  ${short(path).padEnd(width)}   ${description}`);
  }
  io.stderr.write(lines.join('\n') + (changes ? '\n\n' : '\n'));
  return { found, steps, prompt: changes && 'Apply these changes?' };
}

function setupCommand(opts) {
  const words = ['cairn setup'];
  for (const [key, value] of Object.entries(opts)) {
    if (key === 'maxBytesSet' || (key === 'max-bytes' && !opts.maxBytesSet)) continue;
    words.push('--' + key);
    if (value !== true) words.push(shellWord(safe(String(value)), process.platform));
  }
  return words.join(' ');
}

export function prepareSetup(commands, opts, io, root = repoRoot) {
  if (!stableAgentRoot(root)) throw new CairnError('usage', 'Install with npm i -g cairnboard, then run cairn setup.');
  if (!opts['dry-run']) requireTerminal(io, setupCommand(opts));
  const home = serverHome(io.env);
  const detected = detectAgents(home, io);
  const answers = { language: firstLanguage(opts), hooks: !opts['no-hooks'], data: opts.data };
  return buildPlan(detected, answers, commands, { ...io, home }, root, opts);
}

export function runSetup(ctx, args, opts, io, { found, steps, prompt }) {
  const data = { found, steps: steps.map(({ apply, ...step }) => step), checks: [] };
  if (opts['dry-run']) {
    if (steps.every(({ status }) => status === 'unchanged')) io.stderr.write('Everything is up to date.\n');
    return opts.json ? { data } : { stdout: '' };
  }
  const completed = [];
  try {
    for (const step of steps) {
      step.apply?.();
      if (step.status !== 'unchanged' && step.status !== 'kept') completed.push(step.target);
    }
  } catch (error) {
    throw new CairnError(error instanceof CairnError ? error.code : 'validation',
      `${error.message} Completed: ${completed.join(', ') || 'none'}.`,
      { hint: `Run \`${setupCommand(opts)}\` again to finish the remaining steps.` });
  }
  const check = () => checkData({ dataDir: steps[0].path, home: serverHome(io.env),
    env: io.env, cwd: io.cwd, clock: io.clock, skipHooks: opts['no-hooks'] });
  data.checks = check();
  let failed = data.checks.filter(({ ok }) => !ok);
  // The first check may itself have brought an externally edited board up to date.
  if (failed.some(({ name }) => name === 'index_fresh')) {
    data.checks = check();
    failed = data.checks.filter(({ ok }) => !ok);
  }
  const kept = steps.some(({ status }) => status === 'kept');
  const human = () => failed.length ? [prompt ? 'Changes applied.' : 'Nothing was changed.',
    ...failed.map(({ name, hint }) => `fail  ${name}: ${safe(hint)}`)].join('\n')
    : prompt ? 'Done, checks passed. Restart open agent sessions. Run `cairnboard` to open your board.'
      : kept ? 'Nothing was changed. Checks passed.' : 'Everything is up to date; nothing was changed. Checks passed.';
  const review = completed.includes('codex-session-hook') ? '\n' + codexReview : '';
  return { data, human: () => human() + review, exit: failed.length ? 5 : 0 };
}
