import { createHash } from 'node:crypto';
import { basename, dirname, isAbsolute, join, posix, resolve, sep, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as fs from './fsx.mjs';
import { CairnError } from './errors.mjs';
import { openForRead, samePath } from './paths.mjs';
import { oneLine, stripHidden } from './text.mjs';

export const repoRoot = fileURLToPath(new URL('../', import.meta.url));
export const packageVersion = typeof __CAIRN_VERSION__ === 'undefined'
  ? JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version : __CAIRN_VERSION__;
const skillTemplate = typeof __CAIRN_SKILL__ === 'undefined'
  ? fs.readFileSync(new URL('../agents/skill-template.md', import.meta.url), 'utf8') : __CAIRN_SKILL__;
const commandsTemplate = typeof __CAIRN_COMMANDS__ === 'undefined'
  ? fs.readFileSync(new URL('../agents/commands-template.md', import.meta.url), 'utf8') : __CAIRN_COMMANDS__;
const agentsTemplate = typeof __CAIRN_AGENTS__ === 'undefined'
  ? fs.readFileSync(new URL('../agents/agents-md-template.md', import.meta.url), 'utf8') : __CAIRN_AGENTS__;
// More than any rendered file, 0.11.0 and earlier included; a longer one was edited by hand.
const MAX_SKILL_BYTES = 24 * 1024;
// A skill is two files: SKILL.md, read whenever the skill is used, and the command list beside it, read on demand.
const SKILL_FILES = ['SKILL.md', 'commands.md'];
// The stamp, after SKILL.md's front matter or on the first line of commands.md. `post-update` may overwrite a file only
// while its seal (the first 16 hex digits of the SHA-256 of the file with the seal removed) still matches, so a
// hand-edited skill is never replaced silently.
const STAMP = new RegExp(String.raw`^(\uFEFF?(?:---\r?\n[\s\S]*?\r?\n---\r?\n)?<!-- cairnboard-skill [^\s<>]+)`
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

/** False when the package runs from npx's cache, whose path changes and can be cleaned at any time. */
export function stableAgentRoot(root = repoRoot) {
  const path = resolve(root);
  const parts = (process.platform === 'win32' ? path.toLowerCase() : path).split(sep);
  const [cache, hash, modules, name] = parts.slice(-4);
  return !(cache === '_npx' && /^[a-f0-9]{16}$/u.test(hash) && modules === 'node_modules' && name === 'cairnboard');
}

export function requireStableAgentRoot(root = repoRoot) {
  if (!stableAgentRoot(root)) {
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
    if (arg === '<topic>' || arg === '<label>') return `'${arg}'`;
    if (arg === '<text>' || arg === '[text]') return "'<text>'";
    if (arg === '[path]') return '"<path>"';
    if (arg === '[command...]') return 'card list';
    if (arg === '<path|->') return '- --path <target-path>';
    if (arg === '<path|link>') return "'<doc-path>'";
    return arg;
  });
  if (type === 'topic') args.push('--project', '<project-id>');
  else if (/ (?:add|update)$/u.test(command.name) && type !== 'journal') args.push('--title', "'<text>'");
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

const seal = (plain) => plain.replace(STAMP, (match, head, old, tail) => `${head} sha256:${digest(plain)}${tail}`);

export function renderSkill({ version, invocation, actor, features = undefined }) {
  const template = features?.mentions === false
    ? skillTemplate
      .replace(/\r?\n<!-- feature:mentions -->[\s\S]*?<!-- \/feature:mentions -->\r?\n/gu, '')
      .replace(/<!-- feature:mentions -->[\s\S]*?<!-- \/feature:mentions -->/gu, '')
    : skillTemplate.replace(/<!-- \/?feature:mentions -->\r?\n?/gu, '');
  return seal(fill(template, { version, invocation, actor: actor ?? '<actor>',
    actorGuide: actor ? `Use \`--actor ${actor}\` for every write.`
      : 'Replace `<actor>` with your own tool name: codex, gemini, cursor, antigravity. '
        + 'Pass it as `--actor` on every write.' }));
}

/** The command list beside SKILL.md, one line per command an agent may run. */
export function renderCommands({ version, actor, commands, features = undefined }) {
  const reference = commands.filter((command) => !command.hidden && command.agentVisible !== false
    && (features?.mentions !== false || command.name !== 'mentions')).map((command) => {
    const human = command.dangerous === true ? ' Human only.'
      : command.dangerous ? ` Only a human runs it with --${command.dangerous.option}; agents run it without.` : '';
    return `- ${command.summary}${human}\n  \`${commandLine(command, 'cairn', actor ?? '<actor>')}\``;
  }).join('\n');
  return seal(fill(commandsTemplate, { version, reference }));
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

function installed(home, target, requireFile = true) {
  try {
    const entry = fs.statSync(targetPath(home, target), { throwIfNoEntry: false });
    return requireFile ? entry?.isFile() === true : !!entry;
  } catch (error) { if (error?.code === 'unsafe_path') return false; throw error; }
}

// Resolve the trusted HOME once. The agent's own root (`~/.claude`) may be a symlink, as dotfile managers
// and relocated homes make it; it must resolve to a directory the user owns. Symlinks below it are rejected.
function targetPath(home, target, file = 'SKILL.md') {
  if (!home) throw new CairnError('usage', 'HOME or USERPROFILE is required.');
  if (fs.lstatSync(home).isSymbolicLink()) throw new CairnError('unsafe_path', 'Agent home is a symlink.');
  const [first, ...parts] = [...TARGETS[target].path.slice(2).split('/').slice(0, -1), file];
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
  catch (error) {
    if (error.code === 'ENOENT') return null;
    // A read that fails after opening the file (e.g. EISDIR) can lack a path.
    error.path ??= path;
    throw error;
  }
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

/** Both files of a target's skill as they should be, by file name. */
function skillTexts(root, target, commands, features) {
  const options = { version: packageVersion, invocation: cliInvocation(resolve(root)), actor: TARGETS[target].actor,
    commands, features };
  return { 'SKILL.md': renderSkill(options), 'commands.md': renderCommands(options) };
}

function skillPlan(home, root, target, commands, features) {
  const texts = skillTexts(root, target, commands, features);
  return SKILL_FILES.map((file) => {
    const path = targetPath(home, target, file);
    return { target, file, path, before: readSkill(path), text: texts[file] };
  });
}

const fileStatus = ({ before, text }) => (before === null ? 'new' : before === text ? 'unchanged' : 'changed');
const stale = (files) => files.filter(({ before, text }) => before !== text);

export function prepareInstall({ home, repoRoot: root = repoRoot, targets, commands, stderr, features = undefined }) {
  requireSkillCli(root);
  const plans = selected(targets, home).map((target) => {
    const files = skillPlan(home, root, target, commands, features);
    const [status, ...others] = new Set(files.map(fileStatus));
    return { target, path: files[0].path, files, status: others.length ? 'changed' : status };
  });
  // A tampered skill must not drive the terminal (escape sequences) while a human reads the diff.
  const safe = (line) => oneLine(stripHidden(line).text);
  for (const { target, path, status, files } of plans) {
    if (status === 'unchanged') stderr?.write(`${target}: ${safe(path)} (unchanged)\n`);
    for (const file of stale(files)) {
      stderr?.write(`${target}: ${safe(file.path)} (${fileStatus(file)})\n`);
      if (file.before !== null) writeDiff(stderr, file.before, file.text, safe);
    }
  }
  const apply = () => writeSkills(home, plans.flatMap(({ files }) => stale(files)));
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
  const checks = plans.map(({ target, file, path, before, identity }) => {
    // A re-pointed agent root symlink must not move the write away from the reviewed path.
    const recheck = () => {
      if (targetPath(home, target, file) !== path) {
        throw new CairnError('conflict', 'Agent target moved during installation.');
      }
    };
    const checkOriginal = () => {
      recheck();
      const changed = identity ? fileSnapshot(home, target, file).identity !== identity : readSkill(path) !== before;
      if (changed) throw new CairnError('conflict', 'Agent skill changed during installation.');
    };
    return { recheck, checkOriginal };
  });
  // Check every file first: a change in the second one must not leave the first already replaced.
  for (const { checkOriginal } of checks) checkOriginal();
  for (const [index, { path, text, identity, backup }] of plans.entries()) {
    const { recheck, checkOriginal } = checks[index];
    if (!identity) {
      recheck();
      fs.mkdirSync(dirname(path), { recursive: true });
    }
    recheck();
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

function keepReason(files) {
  return files.filter(({ before }) => before !== null).map(({ before }) => skillSeal(before))
    .find((state) => state !== 'intact');
}

export function prepareSetupSkills({ home, repoRoot: root = repoRoot, targets, commands, features }) {
  requireSkillCli(root);
  const steps = [];
  // Detected targets first: an installed copy that only mirrors one of them through a link is skipped below.
  const ordered = Object.keys(TARGETS).sort((a, b) => Number(targets.includes(b)) - Number(targets.includes(a)));
  for (const target of ordered) {
    let files;
    try {
      if (!targets.includes(target) && !installed(home, target, false)) continue;
      files = skillPlan(home, root, target, commands, features);
    } catch (error) {
      if (['ENOTDIR', 'unsafe_path'].includes(error.code) && !targets.includes(target)) continue;
      if (!fs.isFilesystemError(error)) throw error;
      throw new CairnError('validation', `Cannot read agent skill at ${error.path}.`);
    }
    const path = dirname(files[0].path);
    const other = steps.find((step) => samePath(step.path, path));
    if (other && !targets.includes(target)) continue;
    if (other) throw new CairnError('validation',
      `Skill targets ${other.target} and ${target} share the same folder: ${path}. Choose separate folders.`);
    const reason = keepReason(files);
    const changes = stale(files);
    const status = reason ? 'kept' : !changes.length ? 'unchanged' : files[0].before === null ? 'create' : 'update';
    steps.push({ target, path, status, reason,
      apply: reason || !changes.length ? undefined : () => writeSkills(home, changes) });
  }
  return steps;
}

// After an update: re-render every skill that is already installed. A skill whose seal still matches was not edited by
// hand and is overwritten; an edited or unsealed one (installed before seals existed) is kept and reported, so the user
// can review it with `agent install`. No skill is created for a target that has none.
export function prepareRefresh({ home, repoRoot: root = repoRoot, commands, features = undefined }) {
  requireSkillCli(root);
  const plans = [];
  for (const target of Object.keys(TARGETS)) {
    let path = null, files;
    try {
      path = targetPath(home, target);
      files = skillPlan(home, root, target, commands, features);
    } catch (error) {
      if (error?.code !== 'unsafe_path' && !fs.isFilesystemError(error)) throw error;
      plans.push({ target, path, status: 'skipped', reason: error.code });
      continue;
    }
    if (files[0].before === null) continue;
    const reason = keepReason(files);
    if (!stale(files).length) plans.push({ target, path, status: 'unchanged' });
    else if (!reason) plans.push({ target, path, files, status: 'refreshed' });
    else plans.push({ target, path, status: 'kept', reason });
  }
  const apply = () => writeSkills(home, plans.filter(({ status }) => status === 'refreshed')
    .flatMap(({ files }) => stale(files)));
  return { data: plans.map(({ files, ...plan }) => plan), apply };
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

// A missing commands.md is no edit: releases up to 0.11.0 wrote SKILL.md alone.
const skillRefresh = (texts) => (texts.every((text) => text === null || skillSeal(text) === 'intact')
  ? 'post-update' : 'agent-install');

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

/** A current SKILL.md without its current command list is not a whole install, so its version is unknown.
 * @param {(string|null)[]} texts */
function installedVersion(texts) {
  const [skill, commands] = texts;
  const version = skillVersion(skill);
  return version === packageVersion && skillVersion(commands) !== packageVersion ? null : version;
}

// Keep the Settings read bounded. Include file identity and change time so edits beyond the prefix of an
// oversized skill also invalidate the form. Such a file always requires confirmation and a full byte copy.
function fileSnapshot(home, target, file) {
  const path = targetPath(home, target, file);
  let fd;
  try { fd = openForRead(dirname(path), basename(path)); }
  catch (error) {
    if (error.code !== 'ENOENT' || file === 'SKILL.md') throw error;
    return { target, file, path, text: null, identity: 'absent', edited: false };
  }
  try {
    const stat = fs.fstatSync(fd, { bigint: true });
    const buffer = Buffer.alloc(MAX_SKILL_BYTES);
    const bytes = fs.readSync(fd, buffer, 0, buffer.length, 0);
    const text = buffer.toString('utf8', 0, bytes);
    const parts = [target, path, stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String);
    const identity = createHash('sha256').update(JSON.stringify(parts)).update(buffer.subarray(0, bytes)).digest('hex');
    return { target, file, path, text, identity, edited: stat.size > bytes || skillSeal(text) !== 'intact' };
  } finally {
    fs.closeSync(fd);
  }
}

function skillSnapshot(home, target) {
  const files = SKILL_FILES.map((file) => fileSnapshot(home, target, file));
  const installed = installedVersion(files.map(({ text }) => text));
  if (installed === packageVersion) return { installed, files };
  const fingerprint = createHash('sha256').update(files.map(({ identity }) => identity).join(' ')).digest('hex');
  return { installed, files, fingerprint,
    refresh: files.some(({ edited }) => edited) ? 'agent-install' : 'post-update' };
}

export function refreshAgentSkill({ home, repoRoot: root = repoRoot, target, fingerprint, confirmed,
  commands, features }) {
  if (!Object.hasOwn(TARGETS, target)) throw new CairnError('usage', 'Unknown agent target.');
  try {
    requireSkillCli(root);
    const skill = skillSnapshot(home, target);
    if (!skill.fingerprint || skill.fingerprint !== fingerprint) {
      throw new CairnError('conflict', 'Agent skill changed since it was displayed.');
    }
    if (skill.refresh === 'agent-install' && !confirmed) return 'confirm';
    const texts = skillTexts(root, target, commands, features);
    writeSkills(home, skill.files.map((item) => ({ ...item, text: texts[item.file], backup: item.edited })));
    return 'refreshed';
  } catch (error) {
    if (error.code === 'ENOENT') throw new CairnError('not_found', 'Agent skill is not installed.');
    if (fs.isFilesystemError(error)) throw new CairnError('validation', 'Could not refresh the agent skill.');
    throw error;
  }
}

/** One fingerprint for the whole list of outdated skills, so a form covers exactly the skills it was drawn for. */
export function skillsFingerprint(skills) {
  const parts = skills.filter(({ fingerprint }) => fingerprint).map(({ target, fingerprint }) => [target, fingerprint]);
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

/**
 * Refresh every outdated skill. Intact ones are written at once; edited or unsealed ones only when `confirmed`.
 * One failure does not stop the others or the question about edited skills; an error is thrown only when every
 * outdated skill failed.
 * @returns {{ failed: string[], remaining: ReturnType<typeof installedAgentSkills> }} `remaining`: still outdated.
 */
export function refreshAgentSkills({ home, fingerprint, confirmed, commands, features }) {
  const outdated = () => installedAgentSkills(home, { fingerprint: true }).filter((skill) => skill.fingerprint);
  const skills = outdated();
  if (!skills.length || skillsFingerprint(skills) !== fingerprint) {
    throw new CairnError('conflict', 'Agent skills changed since they were displayed.');
  }
  const ready = skills.filter(({ refresh }) => confirmed || refresh === 'post-update');
  const errors = new Map();
  for (const skill of ready) {
    try {
      refreshAgentSkill({ home, target: skill.target, fingerprint: skill.fingerprint, confirmed, commands, features });
    } catch (error) {
      if (!(error instanceof CairnError)) throw error;
      errors.set(skill.target, error);
    }
  }
  if (errors.size === skills.length) throw errors.values().next().value;
  const remaining = outdated();
  // Two targets can share one folder: the second one conflicts, but the first already refreshed it.
  return { failed: remaining.map(({ target }) => target).filter((target) => errors.has(target)), remaining };
}

// `fingerprint` is for the Settings refresh form only; CLI output keeps its documented shape without it.
export function installedAgentSkills(home, { fingerprint: withFingerprint = false } = {}) {
  const skills = [];
  if (!home) return skills;
  for (const target of Object.keys(TARGETS)) {
    try {
      const { fingerprint, files, ...skill } = skillSnapshot(home, target);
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
    let path, texts;
    try {
      path = targetPath(home, target);
      texts = SKILL_FILES.map((file) => readSkill(targetPath(home, target, file)));
    }
    catch (error) {
      // One unsafe destination (such as a symlinked ~/.gemini/config) must not hide the other targets' results.
      if (error?.code !== 'unsafe_path') throw error;
      return { target, installed: null, current: packageVersion, invocationOk: false, ok: false, error: error.message };
    }
    const [text] = texts;
    const installed = installedVersion(texts);
    const match = text?.match(/^node "((?:\\.|[^"\r\n])*)" /mu);
    const invocationPath = match && (process.platform === 'win32' ? match[1] : match[1].replace(/\\(["$`\\])/gu, '$1'));
    const invocationOk = !!invocationPath && fs.statSync(invocationPath, { throwIfNoEntry: false })?.isFile() === true;
    const ok = installed === packageVersion && invocationOk;
    return { target, path, installed, current: packageVersion, invocationOk, ok,
      ...(includeRefresh && text !== null && !ok ? { refresh: skillRefresh(texts) } : {}) };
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
export const HOOK_FILES = {
  claude: { name: 'Claude Code', root: '.claude', override: 'CLAUDE_CONFIG_DIR', file: 'settings.json',
    label: 'Claude settings.json', session: HOOKS.session },
  agents: { name: 'Codex', root: '.codex', override: 'CODEX_HOME', file: 'hooks.json',
    label: 'Codex hooks.json', session: { ...HOOKS.session, target: 'codex-session-hook' } },
  'antigravity-cli': { name: 'Antigravity CLI', root: '.gemini', file: 'hooks.json', direct: true,
    label: 'Antigravity hooks.json', session: { ...HOOKS.session, target: 'antigravity-session-hook',
      matcher: undefined, suffix: ' context --hook antigravity-session-start' } },
};
export const codexReview = 'Codex runs a new hook only after you review it with `/hooks`.';

const plain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const safeLine = (line) => oneLine(stripHidden(line).text);
// The command `cliInvocation` writes for the session hook, from any clone path (quotes and backslashes escaped on
// POSIX; Windows paths with backslashes, or forward slashes for a UNC path).
const INSTALLED_SESSION_HOOK = /^node "(?:[^"\\]|\\.)*[\\/]dist[\\/]cairn\.mjs"$/u;
function manualSessionHint(agent) {
  const where = agent === HOOK_FILES.claude ? 'Claude settings' : agent.label;
  return `A manual or customized ${agent.name} session hook was found. Review it in ${where}.`;
}

function settingsPath(home, env, agent) {
  let dir;
  const override = agent.override && env[agent.override];
  if (override) {
    if (!isAbsolute(override)) throw new CairnError('validation', `${agent.override} must be an absolute path.`);
    dir = resolve(override);
  } else {
    if (!home) throw new CairnError('usage', 'HOME or USERPROFILE is required.');
    if (fs.lstatSync(home).isSymbolicLink()) throw new CairnError('unsafe_path', 'Agent home is a symlink.');
    dir = join(fs.realpathSync(home), agent.root);
  }
  if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) {
    const real = fs.statSync(dir, { throwIfNoEntry: false });
    const owned = process.platform === 'win32' || real?.uid === process.getuid();
    if (!real?.isDirectory() || !owned) throw new CairnError('unsafe_path', 'Agent root symlink does not lead to your own directory.');
    dir = fs.realpathSync(dir);
  }
  if (agent.direct) {
    dir = join(dir, 'config');
    if (fs.lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new CairnError('unsafe_path', 'Agent config is a symlink.');
    }
  }
  const path = join(dir, agent.file);
  if (fs.lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new CairnError('unsafe_path', `${agent.label} is a symlink.`);
  }
  return path;
}

// Only the events of the requested hooks are validated, so an odd entry elsewhere does not block the other hook.
function readSettings(path, kinds, agent) {
  const text = readSkill(path);
  if (text === null) return { text: null, settings: {} };
  let settings;
  try { settings = JSON.parse(text.replace(/^﻿/u, '')); } catch { settings = undefined; }
  if (!plain(settings)) {
    throw new CairnError('validation', `${agent.label} is not a valid JSON object; fix it first.`);
  }
  const hooks = agent.direct ? settings.cairnboard : settings.hooks;
  const events = kinds.map((kind) => HOOKS[kind].event);
  const invalid = (groups) => groups !== undefined && (!Array.isArray(groups) || (!agent.direct
    && groups.some((group) => !plain(group) || (group.hooks !== undefined && !Array.isArray(group.hooks)))));
  const range = agent.direct ? cairnboardRange(text) : undefined;
  if (range === null || (hooks !== undefined && (!plain(hooks) || events.some((event) => invalid(hooks[event]))))) {
    throw new CairnError('validation', `${agent.label} has an unexpected hooks section; fix it first.`);
  }
  return { text, settings, range };
}

// Wrap direct handlers for inspection only. Repair edits the original command by reference.
function hookGroups(settings, spec, agent) {
  if (agent.direct) return (settings.cairnboard?.[spec.event] ?? []).map((hook) => ({ hooks: [hook] }));
  return settings.hooks?.[spec.event] ?? [];
}

const groupHooks = (group) => group.hooks ?? [];

function sessionCommand(hook, direct = false) {
  if (hook?.type !== 'command' || typeof hook.command !== 'string') return false;
  const args = Array.isArray(hook.args) ? hook.args.filter((arg) => typeof arg === 'string') : [];
  const line = [hook.command, ...args].join(' ');
  const match = /(?:^|[\s"'])--hook(?:=|["']?\s+)["']?((?:antigravity-)?session-start)(?:[\s"']|$)/u.exec(line);
  return match && (!direct || match[1] === 'antigravity-session-start')
    && /(?:^|[\s"'])context(?:[\s"']|$)/u.test(line);
}

function inspectHooks(groups, spec, command, settings) {
  const session = spec.event === 'SessionStart';
  let manual = spec === HOOK_FILES['antigravity-cli'].session && Object.entries(settings).some(([name, entry]) =>
    name !== 'cairnboard' && Array.isArray(entry?.SessionStart)
      && entry.SessionStart.some((hook) => sessionCommand(hook, true)));
  const found = [];
  for (const group of groups) {
    for (const hook of groupHooks(group)) {
      if (!plain(hook) || typeof hook.command !== 'string') continue;
      if (!session) {
        if (hook.command.startsWith('node "') && hook.command.endsWith(spec.suffix)) found.push({ group, hook });
      } else if (hook.type === 'command' && hook.args === undefined
        && (hook.command === command || (hook.command.endsWith(spec.suffix)
          && INSTALLED_SESSION_HOOK.test(hook.command.slice(0, -spec.suffix.length))))) {
        // Only the installer's own form proves ownership: `node "<clone>/dist/cairn.mjs" context --hook
        // session-start`, from this clone or an earlier path. Other invocations may be user wrappers.
        found.push({ group, hook });
      } else if (sessionCommand(hook)) manual = true;
    }
  }
  const matches = ({ group, hook }) => hook.type === 'command' && hook.command === command
    && group.matcher === spec.matcher;
  const primary = found.find(matches) ?? found[0];
  const current = !manual && found.length === 1 && matches(primary);
  return { found, primary, current, manual };
}

export function hookStatus({ home = process.env.HOME ?? process.env.USERPROFILE, invocation = cliInvocation(repoRoot),
  env = process.env, kind = 'write', target = 'claude' } = {}) {
  const agent = HOOK_FILES[target];
  const spec = kind === 'session' ? agent.session : HOOKS[kind];
  const { settings } = readSettings(settingsPath(home, env, agent), [kind], agent);
  const groups = hookGroups(settings, spec, agent);
  const { found, current, manual } = inspectHooks(groups, spec, invocation + spec.suffix, settings);
  return { installed: found.length > 0 || manual, current, ...(manual ? { hint: manualSessionHint(agent) } : {}) };
}

function withHook(settings, invocation, spec, preserveCustom, agent) {
  const { event, matcher, suffix } = spec;
  const groups = hookGroups(settings, spec, agent);
  const command = invocation + suffix;
  const { found, primary, current, manual } = inspectHooks(groups, spec, command, settings);
  if (current) return { settings, status: 'unchanged' };
  if (manual || (preserveCustom && (found.length > 1 || found.some(({ group }) => !isInstallerHook(group, spec))))) {
    return { settings, status: 'manual', hint: manualSessionHint(agent) };
  }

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
  const updated = agent.direct
    ? { ...settings, cairnboard: { ...settings.cairnboard, [event]: next.flatMap(groupHooks) } }
    : { ...settings, hooks: { ...settings.hooks, [event]: next } };
  return { settings: updated, status: primary ? 'changed' : 'new' };
}

// Locate the validated top-level value. A duplicate name (even escaped) makes the splice ambiguous.
function cairnboardRange(text) {
  let depth = 0, start = -1, end = -1;
  for (const token of text.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\]]/gu)) {
    const [part] = token;
    if (part === '{' || part === '[') depth++;
    else if (part === '}' || part === ']') {
      if (--depth === 1 && start !== -1 && end === -1) end = token.index + 1;
    } else if (depth === 1 && JSON.parse(part) === 'cairnboard') {
      const key = /^\s*:\s*/u.exec(text.slice(token.index + part.length));
      if (!key) continue;
      if (start !== -1) return null;
      start = token.index + part.length + key[0].length;
    }
  }
  return start === -1 ? undefined : { start, end };
}

// Splice only our named object so other tools retain whitespace, escapes and number precision.
function hookText(agent, before, settings, range) {
  if (!agent.direct || before === null) return `${JSON.stringify(settings, null, 2)}\n`;
  const value = JSON.stringify(settings.cairnboard, null, 2).replaceAll('\n', '\n  ');
  if (range) return before.slice(0, range.start) + value + before.slice(range.end);
  const prefix = before.slice(0, before.lastIndexOf('}')).trimEnd();
  return `${prefix}${prefix.endsWith('{') ? '' : ','}\n  "cairnboard": ${value}\n}\n`;
}

// Reserve each backup exclusively: even two installs with the same clock must preserve the original bytes.
function backupSettings(path, stamp, text) {
  for (let n = 0; ; n++) {
    const backup = join(dirname(path), `${basename(path)}.cairnboard-${stamp}${n ? `-${n}` : ''}.bak`);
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

function writeHookSettings({ home, env, agent, path, before, text, clock = { now: () => new Date() } }) {
  const label = agent === HOOK_FILES.claude ? 'Claude settings' : agent.label;
  const recheck = () => {
    if (settingsPath(home, env, agent) !== path) {
      throw new CairnError('conflict', `${label} moved during installation.`);
    }
    if (readSkill(path) !== before) throw new CairnError('conflict', `${label} changed during installation.`);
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
 * @param {{ home: string, invocation: string, dryRun?: boolean, kinds?: string[], preserveCustom?: boolean,
 *   target?: string, detected?: boolean,
 *   io?: { env?: NodeJS.ProcessEnv, stderr?: { write: (text: string) => unknown },
 *     clock?: { now: () => Date } } }} options
 */
export function prepareHook({ home, invocation, io = {}, dryRun = false, kinds = ['write'],
  preserveCustom = false, target = 'claude', detected = false }) {
  const agent = HOOK_FILES[target];
  const env = io.env ?? {};
  const path = settingsPath(home, env, agent);
  // The shared agents skill alone does not imply Codex. Setup can also detect its executable on PATH.
  if (!detected && agent === HOOK_FILES.agents && !fs.statSync(dirname(path), { throwIfNoEntry: false })) {
    const data = [{ target: agent.session.target, path, status: 'skipped', reason: 'not_found' }];
    io.stderr?.write(`${agent.session.target}: ${safeLine(path)} (skipped: not_found)\n`);
    return { path, data, status: 'skipped', diff: '', apply: () => {} };
  }
  const { text: before, settings, range } = readSettings(path, kinds, agent);
  // Each hook reports its own status, but the file is written once.
  let next = settings;
  const data = kinds.map((kind) => {
    const spec = kind === 'session' ? agent.session : HOOKS[kind];
    const { settings: updated, ...result } = withHook(next, invocation, spec, preserveCustom, agent);
    next = updated;
    return { target: spec.target, path, ...result };
  });
  const status = next === settings ? 'unchanged' : before === null ? 'new' : 'changed';
  const text = status === 'unchanged' ? before : hookText(agent, before, next, range);
  const diff = status === 'unchanged' ? '' : diffLines(before ?? '', text, safeLine);
  const preview = data.map(({ target, status, hint }) =>
    `${target}: ${safeLine(path)} (${status})\n${hint ? `${hint}\n` : ''}`).join('');
  io.stderr?.write(preview + diff);
  const apply = () => {
    if (status === 'unchanged' || dryRun) return;
    writeHookSettings({ home, env, agent, path, before, text, clock: io.clock });
  };
  return { path, diff, status, data, apply };
}

export function installHook(options) {
  const plan = prepareHook(options);
  plan.apply();
  return { path: plan.path, diff: plan.diff, status: plan.status };
}

function isInstallerHook(group, { event, matcher, suffix }) {
  const [hook] = groupHooks(group);
  const keys = event === 'SessionStart' && typeof hook?.timeout === 'number' ? 3 : 2;
  if (group.matcher !== matcher || Object.keys(group).length !== (matcher ? 2 : 1)
    || groupHooks(group).length !== 1
    || !plain(hook) || hook.type !== 'command' || Object.keys(hook).length !== keys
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
  const plans = Object.values(HOOK_FILES).map((agent) => repairFile(home, env, invocation, io.clock, agent));
  const apply = () => {
    let first;
    for (const plan of plans) {
      try { plan.apply(); } catch (error) { first ??= error; }
    }
    if (first) throw first;
  };
  return { data: plans.flatMap((plan) => plan.data), apply };
}

function repairFile(home, env, invocation, clock, agent) {
  const claude = agent === HOOK_FILES.claude;
  let path, snapshot;
  try {
    path = settingsPath(home, env, agent);
    snapshot = readSettings(path, claude ? Object.keys(HOOKS) : ['session'], agent);
  } catch (error) {
    const target = claude ? 'claude-hooks' : agent.session.target;
    return { data: [{ target, path: claude ? null : path ?? null, status: 'skipped', reason: error?.code ?? 'error' }],
      apply: () => {} };
  }
  const { text: before, settings } = snapshot;
  const data = [];
  for (const spec of claude ? Object.values(HOOKS) : [agent.session]) {
    const { target, event, suffix } = spec;
    const groups = hookGroups(settings, spec, agent);
    const command = invocation + suffix;
    if (groups.some((group) => groupHooks(group).some((hook) =>
      hook?.type === 'command' && hook.command === command && hook.args === undefined))) {
      data.push({ target, path, status: 'unchanged' });
      continue;
    }
    const owned = groups.filter((group) => isInstallerHook(group, spec));
    if (owned.length !== 1) continue;
    if (event === 'SessionStart' && inspectHooks(groups, spec, command, settings).manual) continue;
    owned[0].hooks[0].command = command;
    data.push({ target, path, status: 'repaired' });
  }
  const changed = data.some(({ status }) => status === 'repaired');
  const apply = () => {
    if (!changed) return;
    writeHookSettings({ home, env, agent, path, before, text: hookText(agent, before, settings, snapshot.range),
      clock });
  };
  return { data, apply };
}
