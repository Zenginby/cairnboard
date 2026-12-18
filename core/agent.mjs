import { createHash } from 'node:crypto';
import { basename, dirname, isAbsolute, join, posix, resolve, sep, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as fs from './fsx.mjs';
import { CairnError } from './errors.mjs';
import { openForRead } from './paths.mjs';
import { oneLine, stripHidden } from './text.mjs';

export const repoRoot = fileURLToPath(new URL('../', import.meta.url));
export const packageVersion = typeof __CAIRN_VERSION__ === 'undefined'
  ? JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version : __CAIRN_VERSION__;
const skillTemplate = typeof __CAIRN_SKILL__ === 'undefined'
  ? fs.readFileSync(new URL('../agents/skill-template.md', import.meta.url), 'utf8') : __CAIRN_SKILL__;
const agentsTemplate = typeof __CAIRN_AGENTS__ === 'undefined'
  ? fs.readFileSync(new URL('../agents/agents-md-template.md', import.meta.url), 'utf8') : __CAIRN_AGENTS__;
const MAX_SKILL_BYTES = 24 * 1024;
// The stamp after the front matter. `post-update` may overwrite a skill only while its seal (the first 16 hex digits of
// the SHA-256 of the file with the seal removed) still matches, so a hand-edited skill is never replaced silently.
const STAMP = new RegExp(String.raw`^(\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n<!-- cairnboard-skill [^\s<>]+)`
  + String.raw`(?: sha256:([0-9a-f]{16}))?( -->\r?\n)`, 'u');
const digest = (text) => createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);

export const TARGETS = {
  claude: { path: '~/.claude/skills/cairnboard/SKILL.md', actor: 'claude' },
  agents: { path: '~/.agents/skills/cairnboard/SKILL.md', actor: null },
  // The Antigravity CLI reads machine-wide skills from ~/.gemini/config/skills/.
  'antigravity-cli': { path: '~/.gemini/config/skills/cairnboard/SKILL.md', actor: 'antigravity' },
};

const unquotable = () => new CairnError('validation',
  'The repository path contains characters that cannot be quoted safely; move the clone.');

export function cliInvocation(root, platform = process.platform) {
  // cmd and PowerShell still expand `%`, `!`, `$` and backticks inside double quotes; such a clone path is refused.
  if (/[\r\n]/u.test(root) || (platform === 'win32' && /[%!$`^]/u.test(root))) {
    throw unquotable();
  }
  if (platform !== 'win32') return `node "${posix.join(root, 'dist', 'cairn.mjs').replace(/["$`\\]/gu, '\\$&')}"`;
  return `node "${windowsCommandPath(win32.join(root, 'dist', 'cairn.mjs'))}"`;
}

// Claude Code runs hooks in Git Bash on Windows, where `\\` inside double quotes is one backslash: a UNC path
// `\\server\share` would reach Node as `\server\share`. Node, Git Bash and PowerShell all read `//server/share` as the
// same UNC path. A `\\?\` or `\\.\` prefix before a drive or UNC root is dropped; other device paths are refused.
// Drive-letter paths keep their backslashes: after one, Git Bash only acts on `"`, `$`, `\\` or a backtick, and none
// of those can follow it here.
function windowsCommandPath(path) {
  const plain = path.replace(/^\\\\[?.]\\(?:UNC\\|(?=[a-z]:\\))/iu, (prefix) => (/UNC/iu.test(prefix) ? '\\\\' : ''));
  if (!plain.startsWith('\\\\')) return plain;
  if (/^\\\\[?.]\\/u.test(plain)) throw unquotable();
  return plain.replaceAll('\\', '/');
}

export function requireStableAgentRoot(root = repoRoot) {
  const path = resolve(root);
  const parts = (process.platform === 'win32' ? path.toLowerCase() : path).split(sep);
  const [cache, hash, modules, name] = parts.slice(-4);
  if (cache === '_npx' && /^[a-f0-9]{16}$/u.test(hash) && modules === 'node_modules' && name === 'cairnboard') {
    throw new CairnError('usage',
      'Agent setup needs a stable CLI path. Install globally (npm i -g cairnboard), then run cairn agent install.');
  }
}

function fill(template, values) {
  return template.replace(/\{\{(\w+)\}\}/gu, (match, key) => values[key] ?? match);
}

function commandLine(command, invocation, actor) {
  const [type] = command.name.split(' ');
  const ref = `<${type}-id>`;
  const args = command.args.map((arg) => {
    if (arg === '<ref>') return ref;
    if (arg === '<note>') return '<note-id>';
    if (arg === '<date|ref>') return '<date>';
    if (arg === '<q>') return "'<query>'";
    if (arg === '<project>') return '<project-id>';
    if (arg === '<id>') return '<trash-id>';
    if (arg === '[column]') return '<column>';
    if (arg === '<text>' || arg === '[text]') return "'<text>'";
    if (arg === '[path]') return '"<path>"';
    if (arg === '[command...]') return 'card list';
    if (arg === '<path|->') return '- --path <target-path>';
    if (arg === '<path|link>') return "'<doc-path>'";
    return arg;
  });
  if (/ (?:add|update)$/u.test(command.name) && type !== 'journal') args.push('--title', "'<text>'");
  if (command.name === 'journal add') args.push('--title', "'<text>'", '--label', "'<text>'", '--date', '<date>', '--item', "'<text>'");
  if (command.name === 'ingest') args.push('--title', "'<text>'", '--body', '-');
  if (command.name === 'card done') args.push('--if-revision', '<revision>');
  // Agents read the board; writing board.md is left to a human.
  if (command.name === 'export board') args.push('--stdout');
  if (command.mode === 'write' && command.actor !== false) args.push('--actor', actor);
  if (command.name.endsWith(' list')) args.push('--compact');
  args.push('--json');
  return `${invocation} ${command.name} ${args.join(' ')}`;
}

export function renderSkill({ version, invocation, actor, commands, features = undefined }) {
  const name = actor ?? '<actor>';
  const mentionsOff = features?.mentions === false;
  const reference = commands.filter((command) => !command.hidden && command.agentVisible !== false
    && (!mentionsOff || command.name !== 'mentions')).map((command) => {
    const line = commandLine(command, invocation, name);
    return command.dangerous === true
      ? `${command.summary} Human runs: ${line}\n`
      : `${command.summary}${command.dangerous ? ` Only a human runs it with --${command.dangerous.option}; agents run it without.` : ''}\n\n\`\`\`sh\n${line}\n\`\`\`\n`;
  }).join('\n');
  const template = mentionsOff
    ? skillTemplate
      .replace(/\r?\n<!-- feature:mentions -->[\s\S]*?<!-- \/feature:mentions -->\r?\n/gu, '')
      .replace(/<!-- feature:mentions -->[\s\S]*?<!-- \/feature:mentions -->/gu, '')
    : skillTemplate.replace(/<!-- \/?feature:mentions -->\r?\n?/gu, '');
  const plain = fill(template, { version, invocation, actor: name, reference,
    actorGuide: actor ? `Use \`--actor ${actor}\` for every write.`
      : 'Replace `<actor>` with your own tool name: codex, gemini, cursor, antigravity. Pass it as `--actor` on every write.' });
  const text = plain.replace(STAMP, (match, head, seal, tail) => `${head} sha256:${digest(plain)}${tail}`);
  if (Buffer.byteLength(text, 'utf8') > MAX_SKILL_BYTES) {
    throw new CairnError('validation', 'The generated skill exceeds 24 KB; move the clone to a shorter path and rebuild before installing.');
  }
  return text;
}

export function renderAgentsMd({ version, invocation, commands }) {
  return fill(agentsTemplate, { version, invocation });
}

const DEFAULT_TARGETS = ['claude', 'agents'];

// Without --target: the default targets plus any other target that already has a skill file, so a plain install
// also refreshes an Antigravity CLI copy that doctor would otherwise keep reporting as stale (#120).
function selected(targets, home) {
  if (targets === undefined) {
    const extra = Object.keys(TARGETS).filter((target) => !DEFAULT_TARGETS.includes(target) && installed(home, target));
    return [...DEFAULT_TARGETS, ...extra];
  }
  if (targets.some((name) => !Object.hasOwn(TARGETS, name))) throw new CairnError('usage', 'Unknown agent target.');
  return [...new Set(targets)];
}

function installed(home, target) {
  try { return fs.statSync(targetPath(home, target), { throwIfNoEntry: false })?.isFile() === true; }
  catch (error) { if (error?.code === 'unsafe_path') return false; throw error; }
}

// Resolve the trusted HOME once. The agent's own root (`~/.claude`) may be a symlink, as dotfile managers
// and relocated homes make it; it must resolve to a directory the user owns. Symlinks below it are rejected.
function targetPath(home, target) {
  if (!home) throw new CairnError('usage', 'HOME or USERPROFILE is required.');
  if (fs.lstatSync(home).isSymbolicLink()) throw new CairnError('unsafe_path', 'Agent home is a symlink.');
  const [first, ...parts] = TARGETS[target].path.slice(2).split('/');
  let path = join(fs.realpathSync(home), first);
  if (fs.lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
    const real = fs.statSync(path, { throwIfNoEntry: false });
    const owned = process.platform === 'win32' || real?.uid === process.getuid();
    if (!real?.isDirectory() || !owned) throw new CairnError('unsafe_path', 'Agent root symlink does not lead to your own directory.');
    path = fs.realpathSync(path);
  }
  for (const part of parts) {
    path = join(path, part);
    if (fs.lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new CairnError('unsafe_path', 'Agent target contains a symlink.');
    }
  }
  return path;
}

function readSkill(path) {
  try { return fs.readFileSync(path, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function diffLines(before, text, safe) {
  if (before === text) return '';
  const old = before.split('\n'), next = text.split('\n');
  let start = 0, endOld = old.length, endNext = next.length;
  while (start < endOld && start < endNext && old[start] === next[start]) start++;
  while (endOld > start && endNext > start && old[endOld - 1] === next[endNext - 1]) { endOld--; endNext--; }
  const a = old.slice(start, endOld), b = next.slice(start, endNext), out = [];
  if (!a.length) return b.map((line) => `+${safe(line)}\n`).join('');
  if (!b.length) return a.map((line) => `-${safe(line)}\n`).join('');
  const width = b.length + 1, lcs = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i * width + j] = a[i] === b[j] ? 1 + lcs[(i + 1) * width + j + 1]
        : Math.max(lcs[(i + 1) * width + j], lcs[i * width + j + 1]);
    }
  }
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    if (i < a.length && j < b.length && a[i] === b[j]) { i++; j++; }
    else if (i < a.length && (j === b.length || lcs[(i + 1) * width + j] >= lcs[i * width + j + 1])) {
      out.push(`-${safe(a[i++])}\n`);
    } else out.push(`+${safe(b[j++])}\n`);
  }
  return out.join('');
}

export { diffLines as _diffLines };

function writeDiff(stderr, before, text, safe) {
  stderr?.write(diffLines(before, text, safe));
}

function requireSkillCli(root) {
  requireStableAgentRoot(root);
  if (!fs.statSync(join(root, 'dist/cairn.mjs'), { throwIfNoEntry: false })?.isFile()) {
    throw new CairnError('validation', 'Build the CLI first: npm run build:cli', { reason: 'cli_missing' });
  }
}

function targetSkill(root, target, commands, features) {
  return renderSkill({
    version: packageVersion, invocation: cliInvocation(resolve(root)), actor: TARGETS[target].actor,
    commands, features,
  });
}

export function prepareInstall({ home, repoRoot: root = repoRoot, targets, commands, stderr, features = undefined }) {
  requireSkillCli(root);
  const names = selected(targets, home);
  const plans = names.map((target) => {
    const path = targetPath(home, target);
    const before = readSkill(path);
    const text = targetSkill(root, target, commands, features);
    const status = before === null ? 'new' : before === text ? 'unchanged' : 'changed';
    return { target, path, before, text, status };
  });
  // A tampered SKILL.md must not drive the terminal (escape sequences) while a human reads the diff.
  const safe = (line) => oneLine(stripHidden(line).text);
  for (const { target, path, before, text, status } of plans) {
    stderr?.write(`${target}: ${safe(path)} (${status})\n`);
    if (status === 'changed') writeDiff(stderr, before, text, safe);
  }
  const apply = () => writeSkills(home, plans.filter(({ status }) => status !== 'unchanged'));
  return { data: plans.map(({ target, path, status }) => ({ target, path, status })), apply };
}

function copySkillBytes(source, destination) {
  const buffer = Buffer.alloc(64 * 1024);
  for (let bytes; (bytes = fs.readSync(source, buffer, 0, buffer.length, null)) > 0;) {
    fs.writeFileSync(destination, buffer.subarray(0, bytes));
  }
  fs.syncFile(destination);
}

function writeSkills(home, plans) {
  for (const { target, path, before, text, fingerprint, backup } of plans) {
    // A re-pointed agent root symlink must not move the write away from the reviewed path.
    const recheck = () => {
      if (targetPath(home, target) !== path) {
        throw new CairnError('conflict', 'Agent target moved during installation.');
      }
    };
    if (!fingerprint) {
      recheck();
      fs.mkdirSync(dirname(path), { recursive: true });
    }
    recheck();
    const checkOriginal = () => {
      recheck();
      const changed = fingerprint ? skillSnapshot(path, target).fingerprint !== fingerprint
        : readSkill(path) !== before;
      if (changed) throw new CairnError('conflict', 'Agent skill changed during installation.');
    };
    let createdBackup;
    try {
      fs.writeFileAtomic(path, text, () => {
        checkOriginal();
        if (!backup) return;
        const source = openForRead(dirname(path), basename(path));
        try {
          const backupPath = `${path}.bak-${Date.now()}`;
          const destination = fs.openSync(backupPath, fs.constants.O_WRONLY | fs.constants.O_CREAT
            | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0), 0o600);
          createdBackup = backupPath;
          try {
            copySkillBytes(source, destination);
          } finally {
            fs.closeSync(destination);
          }
        } finally {
          fs.closeSync(source);
        }
        checkOriginal();
      });
    } catch (error) {
      if (createdBackup) {
        try { fs.unlinkSync(createdBackup); }
        catch (cleanupError) { if (cleanupError.code !== 'ENOENT') throw cleanupError; }
      }
      throw error;
    }
  }
}

// After an update: re-render every skill that is already installed. A skill whose seal still matches was not edited by
// hand and is overwritten; an edited or unsealed one (installed before seals existed) is kept and reported, so the user
// can review it with `agent install`. No skill is created for a target that has none.
export function prepareRefresh({ home, repoRoot: root = repoRoot, commands, features = undefined }) {
  requireSkillCli(root);
  const plans = [];
  for (const target of Object.keys(TARGETS)) {
    let path = null, before;
    try {
      path = targetPath(home, target);
      before = readSkill(path);
    } catch (error) {
      if (error?.code !== 'unsafe_path' && !fs.isFilesystemError(error)) throw error;
      plans.push({ target, path, status: 'skipped', reason: error.code });
      continue;
    }
    if (before === null) continue;
    const text = targetSkill(root, target, commands, features);
    const seal = skillSeal(before);
    if (before === text) plans.push({ target, path, status: 'unchanged' });
    else if (seal === 'intact') plans.push({ target, path, before, text, status: 'refreshed' });
    else plans.push({ target, path, status: 'kept', reason: seal });
  }
  const apply = () => writeSkills(home, plans.filter(({ status }) => status === 'refreshed'));
  return { data: plans.map(({ before, text, ...plan }) => plan), apply };
}

export function installAgent(options) {
  const plan = prepareInstall(options);
  if (!options.dryRun) plan.apply();
  return plan.data;
}

/** `intact` when the seal matches, `edited` when it does not, `unsealed` without a stamp or with an unsealed one. */
export function skillSeal(text) {
  const match = text?.match(STAMP);
  if (!match?.[2]) return 'unsealed';
  return digest(text.replace(STAMP, '$1$3')) === match[2] ? 'intact' : 'edited';
}

const skillRefresh = (text) => skillSeal(text) === 'intact' ? 'post-update' : 'agent-install';

export function skillRefreshCommands(skills) {
  const commands = [];
  if (skills.some(({ refresh }) => refresh === 'post-update')) commands.push('cairn post-update');
  const manual = skills.filter(({ refresh }) => refresh === 'agent-install');
  if (manual.length) commands.push(`cairn agent install ${manual.map(({ target }) => `--target ${target}`).join(' ')}`);
  return commands;
}

function skillVersion(text) {
  const stamp = text?.match(STAMP)?.[1].match(/<!-- cairnboard-skill ([^\s<>]+)$/u)?.[1];
  return stamp && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u.test(stamp) ? stamp : null;
}

// Keep the Settings read bounded. Include file identity and change time so edits beyond the prefix of an
// oversized skill also invalidate the form. Such a file always requires confirmation and a full byte copy.
function skillSnapshot(path, target) {
  const fd = openForRead(dirname(path), basename(path));
  try {
    const stat = fs.fstatSync(fd, { bigint: true });
    const buffer = Buffer.alloc(MAX_SKILL_BYTES);
    const bytes = fs.readSync(fd, buffer, 0, buffer.length, 0);
    const text = buffer.toString('utf8', 0, bytes);
    const installed = skillVersion(text);
    if (installed === packageVersion) return { installed };
    const identity = [target, path, stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String);
    const fingerprint = createHash('sha256').update(JSON.stringify(identity))
      .update(buffer.subarray(0, bytes)).digest('hex');
    return { installed, fingerprint, refresh: stat.size > bytes ? 'agent-install' : skillRefresh(text) };
  } finally {
    fs.closeSync(fd);
  }
}

export function refreshAgentSkill({ home, repoRoot: root = repoRoot, target, fingerprint, confirmed,
  commands, features }) {
  if (!Object.hasOwn(TARGETS, target)) throw new CairnError('usage', 'Unknown agent target.');
  try {
    requireSkillCli(root);
    const path = targetPath(home, target);
    const skill = skillSnapshot(path, target);
    if (!skill.fingerprint || skill.fingerprint !== fingerprint) {
      throw new CairnError('conflict', 'Agent skill changed since it was displayed.');
    }
    const backup = skill.refresh === 'agent-install';
    if (backup && !confirmed) return 'confirm';
    const text = targetSkill(root, target, commands, features);
    writeSkills(home, [{ target, path, fingerprint, backup, text }]);
    return 'refreshed';
  } catch (error) {
    if (error.code === 'ENOENT') throw new CairnError('not_found', 'Agent skill is not installed.');
    if (fs.isFilesystemError(error)) throw new CairnError('validation', 'Could not refresh the agent skill.');
    throw error;
  }
}

// `fingerprint` is for the Settings refresh form only; CLI output keeps its documented shape without it.
export function installedAgentSkills(home, { fingerprint: withFingerprint = false } = {}) {
  const skills = [];
  if (!home) return skills;
  for (const target of Object.keys(TARGETS)) {
    try {
      const { fingerprint, ...skill } = skillSnapshot(targetPath(home, target), target);
      skills.push({ target, current: packageVersion, ...skill,
        ...(withFingerprint && fingerprint ? { fingerprint } : {}) });
    } catch {
      // An absent or unreadable skill must not interfere with other targets.
    }
  }
  return skills;
}

export function checkAgents({ home = process.env.HOME ?? process.env.USERPROFILE, includeRefresh = false } = {}) {
  return Object.keys(TARGETS).map((target) => {
    let path;
    try { path = targetPath(home, target); }
    catch (error) {
      // One unsafe destination (such as a symlinked ~/.gemini/config) must not hide the other targets' results.
      if (error?.code !== 'unsafe_path') throw error;
      return { target, installed: null, current: packageVersion, invocationOk: false, ok: false, error: error.message };
    }
    const text = readSkill(path);
    const installed = skillVersion(text);
    const match = text?.match(/^node "((?:\\.|[^"\r\n])*)" /mu);
    const invocationPath = match && (process.platform === 'win32' ? match[1] : match[1].replace(/\\(["$`\\])/gu, '$1'));
    const invocationOk = !!invocationPath && fs.statSync(invocationPath, { throwIfNoEntry: false })?.isFile() === true;
    const ok = installed === packageVersion && invocationOk;
    return { target, path, installed, current: packageVersion, invocationOk, ok,
      ...(includeRefresh && text !== null && !ok ? { refresh: skillRefresh(text) } : {}) };
  });
}

// Claude Code's PreToolUse write hook (wiki spec §10) and SessionStart context hook live in the user's settings.json,
// which belongs to the user: only the cairnboard entries are added or replaced, the old file is backed up first, and
// anything unexpected is refused.
export const HOOKS = {
  write: { target: 'claude-hook', event: 'PreToolUse', matcher: 'Write|Edit', suffix: ' wiki hook' },
  session: { target: 'claude-session-hook', event: 'SessionStart', matcher: 'startup|clear|compact',
    suffix: ' context --hook session-start' },
};
const plain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const safeLine = (line) => oneLine(stripHidden(line).text);
// The command `cliInvocation` writes for the session hook, from any clone path (quotes and backslashes escaped on
// POSIX; Windows paths with backslashes, or forward slashes for a UNC path).
const INSTALLED_SESSION_HOOK = /^node "(?:[^"\\]|\\.)*[\\/]dist[\\/]cairn\.mjs" context --hook session-start$/u;
const manualSessionHint = 'A manual or customized Claude Code session hook was found. Review it in Claude settings.';

// `CLAUDE_CONFIG_DIR` wins; otherwise `~/.claude`, which may be a symlink to a directory the user owns (as for skills).
function settingsPath(home, env = {}) {
  let dir;
  if (env.CLAUDE_CONFIG_DIR) {
    if (!isAbsolute(env.CLAUDE_CONFIG_DIR)) throw new CairnError('validation', 'CLAUDE_CONFIG_DIR must be an absolute path.');
    dir = resolve(env.CLAUDE_CONFIG_DIR);
  } else {
    if (!home) throw new CairnError('usage', 'HOME or USERPROFILE is required.');
    if (fs.lstatSync(home).isSymbolicLink()) throw new CairnError('unsafe_path', 'Agent home is a symlink.');
    dir = join(fs.realpathSync(home), '.claude');
  }
  if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) {
    const real = fs.statSync(dir, { throwIfNoEntry: false });
    const owned = process.platform === 'win32' || real?.uid === process.getuid();
    if (!real?.isDirectory() || !owned) throw new CairnError('unsafe_path', 'Agent root symlink does not lead to your own directory.');
    dir = fs.realpathSync(dir);
  }
  const path = join(dir, 'settings.json');
  if (fs.lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw new CairnError('unsafe_path', 'Claude settings.json is a symlink.');
  return path;
}

// Only the events of the requested hooks are validated, so an odd entry elsewhere does not block the other hook.
function readSettings(path, kinds) {
  const text = readSkill(path);
  if (text === null) return { text: null, settings: {} };
  let settings;
  try { settings = JSON.parse(text.replace(/^﻿/u, '')); } catch { settings = undefined; }
  if (!plain(settings)) throw new CairnError('validation', 'Claude settings.json is not a valid JSON object; fix it first.');
  const { hooks } = settings;
  const events = kinds.map((kind) => HOOKS[kind].event);
  const invalid = (groups) => groups !== undefined && (!Array.isArray(groups)
    || groups.some((group) => !plain(group) || (group.hooks !== undefined && !Array.isArray(group.hooks))));
  if (hooks !== undefined && (!plain(hooks) || events.some((event) => invalid(hooks[event])))) {
    throw new CairnError('validation', 'Claude settings.json has an unexpected hooks section; fix it first.');
  }
  return { text, settings };
}

const groupHooks = (group) => group.hooks ?? [];

function inspectHooks(groups, spec, command) {
  const session = spec.event === 'SessionStart';
  let manual = false;
  const found = [];
  for (const group of groups) {
    for (const hook of groupHooks(group)) {
      if (!plain(hook) || typeof hook.command !== 'string') continue;
      if (!session) {
        if (hook.command.startsWith('node "') && hook.command.endsWith(spec.suffix)) found.push({ group, hook });
      } else if (hook.type === 'command' && hook.args === undefined
        && (hook.command === command || INSTALLED_SESSION_HOOK.test(hook.command))) {
        // Only the installer's own form proves ownership: `node "<clone>/dist/cairn.mjs" context --hook
        // session-start`, from this clone or an earlier path. Other invocations may be user wrappers.
        found.push({ group, hook });
      } else if (hook.type === 'command') {
        const args = Array.isArray(hook.args) ? hook.args.filter((arg) => typeof arg === 'string') : [];
        const line = [hook.command, ...args].join(' ');
        if (/(?:^|[\s"'])context(?:[\s"']|$)/u.test(line)
          && /(?:^|[\s"'])--hook(?:=|["']?\s+)["']?session-start(?:[\s"']|$)/u.test(line)) {
          manual = true;
        }
      }
    }
  }
  const matches = ({ group, hook }) => hook.type === 'command' && hook.command === command
    && group.matcher === spec.matcher;
  const primary = found.find(matches) ?? found[0];
  const current = !manual && found.length === 1 && matches(primary);
  return { found, primary, current, manual };
}

export function hookStatus({ home = process.env.HOME ?? process.env.USERPROFILE, invocation = cliInvocation(repoRoot),
  env = process.env, kind = 'write' } = {}) {
  const spec = HOOKS[kind];
  const { settings } = readSettings(settingsPath(home, env), [kind]);
  const { found, current, manual } = inspectHooks(settings.hooks?.[spec.event] ?? [], spec, invocation + spec.suffix);
  return { installed: found.length > 0 || manual, current, ...(manual ? { hint: manualSessionHint } : {}) };
}

function withHook(settings, invocation, kind) {
  const spec = HOOKS[kind];
  const { event, matcher, suffix } = spec;
  const groups = settings.hooks?.[event] ?? [];
  const command = invocation + suffix;
  const { found, primary, current, manual } = inspectHooks(groups, spec, command);
  if (manual) return { settings, status: 'manual', hint: manualSessionHint };
  if (current) return { settings, status: 'unchanged' };

  const owned = new Set(found.map(({ hook }) => hook));
  const replacement = { ...primary?.hook, type: 'command', command };
  const groupForHook = { matcher, hooks: [replacement] };
  const next = groups.flatMap((group) => {
    const previous = groupHooks(group);
    if (!previous.some((hook) => owned.has(hook))) return [group];
    const hooks = previous.flatMap((hook) => {
      if (!owned.has(hook)) return [hook];
      return hook === primary.hook && group.matcher === matcher ? [replacement] : [];
    });
    if (group === primary.group && group.matcher !== matcher) {
      return hooks.length ? [groupForHook, { ...group, hooks }] : [{ ...group, ...groupForHook }];
    }
    return hooks.length ? [{ ...group, hooks }] : [];
  });
  if (!primary) next.push(groupForHook);
  return { settings: { ...settings, hooks: { ...settings.hooks, [event]: next } },
    status: primary ? 'changed' : 'new' };
}

// Reserve each backup exclusively: even two installs with the same clock must preserve the original bytes.
function backupSettings(path, stamp, text) {
  for (let n = 0; ; n++) {
    const backup = join(dirname(path), `settings.json.cairnboard-${stamp}${n ? `-${n}` : ''}.bak`);
    let fd;
    try {
      fd = fs.openSync(backup, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
    } catch (error) {
      if (error.code === 'EEXIST') continue;
      throw error;
    }
    try {
      fs.writeFileSync(fd, text);
      fs.syncFile(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.syncDirectory(dirname(path));
    return;
  }
}

function writeHookSettings({ home, env, path, before, text, clock = { now: () => new Date() } }) {
  const recheck = () => {
    if (settingsPath(home, env) !== path) {
      throw new CairnError('conflict', 'Claude settings moved during installation.');
    }
    if (readSkill(path) !== before) throw new CairnError('conflict', 'Claude settings changed during installation.');
  };
  recheck();
  fs.mkdirSync(dirname(path), { recursive: true });
  if (before !== null) {
    const stamp = clock.now().toISOString().replace(/\D/gu, '').slice(0, 14);
    backupSettings(path, stamp, before);
  }
  fs.writeFileAtomic(path, text, recheck);
}

/**
 * @param {{ home: string, invocation: string, dryRun?: boolean, kinds?: string[],
 *   io?: { env?: NodeJS.ProcessEnv, stderr?: { write: (text: string) => unknown },
 *     clock?: { now: () => Date } } }} options
 */
export function prepareHook({ home, invocation, io = {}, dryRun = false, kinds = ['write'] }) {
  const env = io.env ?? {};
  const path = settingsPath(home, env);
  const { text: before, settings } = readSettings(path, kinds);
  // Each hook reports its own status; both share the one settings file, written once.
  let next = settings;
  const data = kinds.map((kind) => {
    const { settings: updated, ...result } = withHook(next, invocation, kind);
    next = updated;
    return { target: HOOKS[kind].target, path, ...result };
  });
  const status = next === settings ? 'unchanged' : before === null ? 'new' : 'changed';
  const text = `${JSON.stringify(next, null, 2)}\n`;
  const diff = status === 'unchanged' ? '' : diffLines(before ?? '', text, safeLine);
  const preview = data.map(({ target, status, hint }) =>
    `${target}: ${safeLine(path)} (${status})\n${hint ? `${hint}\n` : ''}`).join('');
  io.stderr?.write(preview + diff);
  const apply = () => {
    if (status === 'unchanged' || dryRun) return;
    writeHookSettings({ home, env, path, before, text, clock: io.clock });
  };
  return { path, diff, status, data, apply };
}

export function installHook(options) {
  const plan = prepareHook(options);
  plan.apply();
  return { path: plan.path, diff: plan.diff, status: plan.status };
}

function isInstallerHook(group, { matcher, suffix }) {
  const [hook] = groupHooks(group);
  if (group.matcher !== matcher || Object.keys(group).length !== 2 || groupHooks(group).length !== 1
    || !plain(hook) || hook.type !== 'command' || Object.keys(hook).length !== 2
    || typeof hook.command !== 'string' || !hook.command.endsWith(suffix)) return false;

  // Reconstruct the command with the installer's quoting and entry point, without relying on the old path existing.
  const invocation = hook.command.slice(0, -suffix.length);
  const quoted = /^node "((?:[^"\\\r\n]|\\[^\r\n])*)"$/u.exec(invocation)?.[1];
  if (!quoted) return false;
  const windows = !posix.isAbsolute(quoted);
  const paths = windows ? win32 : posix;
  const path = windows ? quoted : quoted.replace(/\\(["$`\\])/gu, '$1');
  if (!paths.isAbsolute(path) || (windows && /[%!$`^]/u.test(path))) return false;
  return invocation === cliInvocation(paths.dirname(paths.dirname(path)), windows ? 'win32' : 'linux');
}

// Plan from one settings snapshot. Automatic repair changes only the command in an installer-shaped group.
/** @param {{ home: string, invocation: string, io?: { env?: NodeJS.ProcessEnv,
 *   clock?: { now: () => Date } } }} options */
export function prepareHookRepair({ home, invocation, io = {} }) {
  const env = io.env ?? {};
  let path, snapshot;
  try {
    path = settingsPath(home, env);
    snapshot = readSettings(path, Object.keys(HOOKS));
  } catch (error) {
    return { data: [{ target: 'claude-hooks', path: null, status: 'skipped', reason: error?.code ?? 'error' }],
      apply: () => {} };
  }
  const { text: before, settings } = snapshot;
  const data = [];
  for (const spec of Object.values(HOOKS)) {
    const { target, event, suffix } = spec;
    const groups = settings.hooks?.[event] ?? [];
    const command = invocation + suffix;
    if (groups.some((group) => groupHooks(group).some((hook) =>
      hook?.type === 'command' && hook.command === command && hook.args === undefined))) {
      data.push({ target, path, status: 'unchanged' });
      continue;
    }
    const owned = groups.filter((group) => isInstallerHook(group, spec));
    if (owned.length !== 1 || (event === 'SessionStart' && inspectHooks(groups, spec, command).manual)) continue;
    owned[0].hooks[0].command = command;
    data.push({ target, path, status: 'repaired' });
  }
  const changed = data.some(({ status }) => status === 'repaired');
  const apply = () => {
    if (!changed) return;
    writeHookSettings({ home, env, path, before, text: `${JSON.stringify(settings, null, 2)}\n`, clock: io.clock });
  };
  return { data, apply };
}
