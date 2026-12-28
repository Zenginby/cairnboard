import { platform } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
import { CairnError, ERRORS } from '../core/errors.mjs';
import * as entity from '../core/entity.mjs';
import * as journal from '../core/journal.mjs';
import { exportJournal } from '../core/journal-export.mjs';
import * as index from '../core/index.mjs';
import * as trash from '../core/trash.mjs';
import { listCards, effectiveColumn, unknownColumn } from '../core/card.mjs';
import { oneLine } from '../core/text.mjs';
import { boardHuman, checkHuman, clean, homeHuman, linkHuman, lintHuman, openHuman, statusHuman, toJson }
  from './output.mjs';
import { outputOptions, result, showView, homeView, boardView } from './views.mjs';
import { writeCommands } from './commands/write.mjs';
import { agentCommands } from './commands/agent.mjs';
import { packageVersion, skillRefreshCommands } from '../core/agent.mjs';
import { checkBoard, checkData } from '../core/doctor.mjs';
import { boardHealthCounts } from '../core/board-health.mjs';
import { wikiIndex, formatCatalog } from '../core/wiki.mjs';
import { lint } from '../core/lint.mjs';
import { LINT_CODES } from '../core/rules.mjs';
import { checkPage } from '../core/check.mjs';
import { buildContext, formatContext, formatSessionContext } from '../core/context-pack.mjs';
import { readFile } from '../core/store.mjs';
import { safeRelative } from '../core/paths.mjs';
import { readStdin, readStdinBytes } from './body.mjs';
import { evaluateHook, hookOutput, sessionHookOutput } from '../core/hook.mjs';
import { mentions, linkMention } from '../core/mentions.mjs';
import { prepareChanges, runChanges } from './commands/changes.mjs';
import { runLessonMatch, runLessons } from './commands/lessons.mjs';
import { shadowContext } from '../core/lessons.mjs';
import { configCommands, readConfiguredFeatures } from './commands/config.mjs';
import { docsCommands, searchDocItems } from './commands/docs.mjs';
import { prepareSetup, runSetup } from './commands/setup.mjs';
import { runStart, serverHome } from './commands/start.mjs';
import { backupCommands } from './commands/backup.mjs';
import { boolean, commonOptions, contextOptions, isSessionHook, readOptions, string } from './options.mjs';

/** @typedef {{ data: unknown, warnings?: string[], exit?: number, stdout?: string }} Result */
/** @typedef {{ name: string, summary: string, args: string[], options: Record<string,
 * { type: 'string'|'boolean', multiple?: boolean, short?: string, optionalValue?: boolean, summary: string }>,
 * mode: 'read'|'write', actor?: boolean, agentVisible?: boolean, writeOption?: string,
 * prepare?: (args: string[], opts: object, io: object) => unknown, needsData: boolean,
 * dangerous: boolean|{ option: string },
 * run: (ctx: object|null, args: string[], opts: object, io: object, prepared?: unknown) => Result|Promise<Result>
 * }} Command */

const fields = {
  project: ['id', 'title', 'created', 'updated', 'status', 'tone', 'aliases', 'evidence'],
  card: ['id', 'title', 'created', 'updated', 'project', 'column', 'position', 'priority', 'tags', 'assignee',
    'claimed', 'lease', 'done', 'now', 'next', 'needs', 'choices', 'multiChoice'],
  note: ['id', 'title', 'created', 'updated', 'kind', 'project', 'tags', 'pinned', 'source', 'superseded_by', 'valid_from', 'valid_until', 'code'],
  research: ['id', 'title', 'created', 'updated', 'project', 'kind', 'date', 'tags', 'source', 'raw',
    'raw_sha256', 'input_sha256', 'sourceDate', 'processed', 'superseded_by', 'valid_from', 'valid_until', 'category'],
  journal: ['date', 'summary'],
};

// An explicit --project must resolve; a stale repository link only warns, so reads keep working.
function listProject(ctx, opts) {
  if (opts.project !== undefined || opts.linkedProject === undefined) return opts.project;
  try {
    return entity.resolve(ctx, 'project', opts.linkedProject).id ?? opts.linkedProject;
  } catch (error) {
    if (error.code !== 'not_found') throw error;
    ctx.warnings.push('invalid_project_link');
    return undefined;
  }
}

function projectFilter(ctx, items, project) {
  if (project === undefined) return items;
  const selected = entity.resolve(ctx, 'project', project);
  const refs = [selected.id, `@${selected.path.slice(0, -3)}`, `@${selected.path}`].filter((ref) => ref !== null);
  return items.filter((item) => refs.includes(item.data.project));
}

/** @type {Command[]} */
export const commands = [];

// Verbs people and agents try first, and the ones used here.
const VERBS = { create: 'add', new: 'add', delete: 'rm', del: 'rm', remove: 'rm', edit: 'update', set: 'update',
  get: 'show', view: 'show', read: 'show', ls: 'list', all: 'list', complete: 'done', finish: 'done', close: 'done',
  start: 'claim' };

/** The commands under one word, such as `card`; empty when the word is a command of its own or unknown. */
export function commandGroup(word) {
  return commands.filter((item) => !item.hidden && item.name.startsWith(`${word} `));
}

/** What to try instead of an unknown command: `{ suggestion }`, or a `{ hint }` naming the group's commands. */
export function commandHelp(words) {
  const suggestion = suggestCommand(words);
  if (suggestion) return { suggestion };
  const input = words.map((word) => String(word).toLowerCase());
  const known = (name) => commands.some((item) => !item.hidden && item.name === name);
  const single = (word = '') => (commandGroup(word).length ? word : word.replace(/s$/u, ''));
  const verb = (word) => (Object.hasOwn(VERBS, word) ? VERBS[word] : word);
  const [first, second] = input;
  const groupHint = (word) => {
    const names = commandGroup(word).map(({ name }) => name.split(' ').slice(1).join(' ')).join(', ');
    return names ? { hint: `\`${word}\` commands: ${names}.` } : {};
  };
  // A bare group word with options, such as `card --title x`: which command was meant is not known.
  if (second === undefined && commandGroup(first ?? '').length) return groupHint(first);
  const tries = second === undefined ? [`${single(first)} list`]
    : [`${single(first)} ${verb(second)}`, `${single(second)} ${verb(first)}`];
  const match = tries.find(known);
  if (match) return { suggestion: match };
  return groupHint(single(first));
}

/** The option closest to a mistyped one, or null. `--data` is never proposed: it would point at another data folder. */
export function suggestOption(name, names) {
  const input = name.toLowerCase();
  // Short names are close to many words (`text` and `next`), so they must also start with the same letter.
  const [best] = names.filter((item) => item !== 'data').map((item) => [editDistance(input, item), item])
    .filter(([distance, item]) => (item.length <= 5 ? distance <= 1 && input[0] === item[0] : distance <= 2))
    .sort(([a], [b]) => a - b);
  return best?.[1] ?? null;
}

export function suggestCommand(words, { under } = {}) {
  if (!Array.isArray(words) || !words.length) return null;
  const input = words.map((word) => String(word).toLowerCase());
  const prefix = typeof under === 'string' && under ? `${under.toLowerCase()} ` : '';
  let best = null;
  let bestDist = Infinity;
  let bestWords = 0;
  for (const command of commands) {
    if (command.hidden) continue;
    if (prefix && !command.name.startsWith(prefix)) continue;
    const parts = command.name.split(' ');
    if (input.length < parts.length) continue;
    let total = 0;
    let ok = true;
    for (let i = 0; i < parts.length; i++) {
      const dist = editDistance(input[i], parts[i]);
      if (dist > (parts[i].length <= 5 ? 1 : 2)) { ok = false; break; }
      total += dist;
    }
    if (ok && total <= 2 && (total < bestDist || (total === bestDist && parts.length > bestWords))) {
      bestDist = total;
      bestWords = parts.length;
      best = command.name;
    }
  }
  return best;
}

function editDistance(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + 1);
      }
    }
  }
  return dp[m][n];
}

// Human help lists commands in these groups, in this order; `--json` keeps the registry order.
// A visible command missing here lands under "Other" (the help test fails until it is placed).
export const HELP_GROUPS = [
  ['Getting started', ['start', 'setup', 'init', 'doctor', 'agent install', 'open', 'status', 'help']],
  ['Board', ['home', 'board', 'card list', 'card show', 'card add', 'card update', 'card move', 'card claim',
    'card release', 'card done', 'card comment', 'card check', 'card rm', 'project list', 'project show',
    'project add', 'project update', 'project rm', 'project docs', 'project doc', 'link', 'export board']],
  ['Wiki and research', ['wiki index', 'wiki lint', 'wiki check', 'note list', 'note show', 'note add',
    'note update', 'note rm', 'research list', 'research show', 'research add', 'research update', 'research rm',
    'ingest', 'search', 'mentions']],
  ['Journal', ['journal list', 'journal show', 'journal add', 'journal export', 'lesson match', 'lesson list']],
  ['Agents', ['context', 'agent check', 'agent print', 'agent archive', 'post-update']],
  ['Settings and data', ['config', 'config get', 'config set', 'config clear-shadow', 'changes', 'trash list',
    'trash restore', 'undo', 'backup', 'backup list', 'restore', 'schema']],
];

/** @param {Array<{ name: string }>} items @returns {Array<[string, Array<{ name: string }>]>} */
function groupForHelp(items) {
  const byName = new Map(items.map((item) => [item.name, item]));
  const placed = new Set();
  const groups = HELP_GROUPS.map(([title, names]) => [title, names.filter((name) => byName.has(name))
    .map((name) => { placed.add(name); return byName.get(name); })]);
  groups.push(['Other', items.filter((item) => !placed.has(item.name))]);
  return groups.filter(([, list]) => list.length);
}

function read(name, summary, args, options, run, needsData = true) {
  commands.push({ name, summary, args, options: { ...readOptions, ...options }, mode: 'read', needsData, dangerous: false, run });
}

read('help', 'List commands or show command options.', ['[command...]'], {}, (ctx, args, opts, io) => {
  // The longest command whose words start the arguments, so `cairn card update c-000001 --help` helps `card update`.
  const command = args.length ? [...commands].sort((a, b) => b.name.split(' ').length - a.name.split(' ').length)
    .find((item) => item.name.split(' ').every((word, index) => args[index] === word)) : null;
  const group = args.length === 1 ? commandGroup(args[0]) : [];
  if (args.length && !command && !group.length) {
    throw new CairnError('usage', 'Unknown or missing command. Run `cairn help`', commandHelp(args));
  }
  const enabled = readConfiguredFeatures(opts, io);
  const describe = ({ name, summary, args, options }) => ({
    name,
    summary: name === 'mentions' && enabled.mentions === false ? `${summary} (disabled)` : summary,
    args,
    options: { ...commonOptions, ...options },
  });
  const data = command ? describe(command)
    : { commands: (group.length ? group : commands.filter((item) => !item.hidden)).map(describe) };
  if (opts.json) return { data };
  const table = (rows) => {
    const width = Math.max(...rows.map(([left]) => left.length));
    return rows.map(([left, right]) => `  ${left.padEnd(width)}  ${right}`);
  };
  if (!command && group.length) return { data: [`Usage: cairn ${args[0]} <command> [options]`, '',
    ...table(group.map((item) => [[item.name, ...item.args].join(' '), item.summary])), '',
    `Run \`cairn help ${args[0]} <command>\` for command options.`].join('\n') };
  if (!command) return { data: helpList(data.commands, table) };
  const rows = (options) => table(Object.entries(options).map(([name, option]) => {
    const value = option.optionalValue ? ' [value]' : option.type === 'string' ? ' <value>' : '';
    return [`--${name}${option.short ? `, -${option.short}` : ''}${value}`,
      `${option.summary}${option.required ? ' Required.' : ''}`];
  }));
  const required = Object.entries(command.options).filter(([, option]) => option.required)
    .map(([name]) => `--${name} <value>`);
  const section = (title, options) => (Object.keys(options).length ? ['', `${title}:`, ...rows(options)] : []);
  return { data: [
    ['Usage: cairn', command.name, ...command.args, ...required, '[options]'].join(' '), data.summary,
    ...section('Options', command.options), ...section('General options', generalOptions(command)),
    ...(group.length ? ['', 'Related commands:', ...table(group.map((item) => [item.name, item.summary]))] : []),
  ].join('\n') };
}, false);

// The general options worth showing for a command. `--json` help and the parser keep them all, so nothing breaks for
// a script that passes one without effect.
function generalOptions({ name, mode, options, writeOption, needsData, ...command }) {
  const hidden = new Set();
  const hide = (...names) => names.forEach((option) => hidden.add(option));
  const writes = mode === 'write' || writeOption;
  const usesActor = writes ? command.actor !== false
    || ['export board', 'config set', 'config clear-shadow'].includes(name)
    : Object.hasOwn(options, 'assignee') || name === 'context';
  if (!usesActor) hide('actor');
  if ((!writes && !['context', 'changes', 'journal export'].includes(name)) || name === 'restore') hide('dry-run');
  // A new record has no revision yet; `journal add` appends to a day that may exist.
  if (!writes || (name.endsWith(' add') && name !== 'journal add')
    || ['ingest', 'undo', 'restore', 'setup', 'agent install', 'agent archive', 'post-update', 'export board',
      'config clear-shadow'].includes(name)) {
    hide('if-revision');
  }
  if (!/^(?:(?:card|note|research) (?:list|add|update)|journal add|ingest|context|lesson list)$/u.test(name)) {
    hide('project');
  }
  if (!needsData) hide('compact', 'max-bytes', ...(name === 'doctor' ? [] : ['raw']));
  if (name === 'start') hide('json');
  return Object.fromEntries(Object.entries(commonOptions)
    .filter(([option]) => !hidden.has(option) && !Object.hasOwn(options, option)));
}

/** Grouped command list; one column width across groups keeps the summaries aligned. */
function helpList(list, table) {
  const rows = table(list.map((item) => [item.name, item.summary]));
  const line = new Map(list.map((item, index) => [item.name, rows[index]]));
  const groups = groupForHelp(list)
    .flatMap(([title, items]) => ['', `${title}:`, ...items.map((item) => line.get(item.name))]);
  return ['Usage: cairn <command> [options]', ...groups, '', 'Run `cairn help <command>` for command options.']
    .join('\n');
}

for (const type of ['project', 'card', 'note', 'research']) {
  const filters = type === 'card' ? {
    column: string('Filter by column key.'), 'column-role': string('Filter by column role.'),
    assignee: string('Filter by owner, or me.'), unassigned: boolean('Only unowned cards.'),
    priority: string('Filter by priority.'), tag: string('Filter by tag.'), all: boolean('Include done cards.'),
  } : type === 'note' ? { kind: string('Filter by note kind.'), all: boolean('Include wiki pages.') } : {};
  read(`${type} list`, `List ${type} items.`, [], filters, (ctx, args, opts) => {
    if (type === 'note' && opts.kind !== undefined && !['note', 'concept', 'tool', 'query', 'overview'].includes(opts.kind)) {
      throw new CairnError('validation', 'Invalid note kind.');
    }
    // A mistyped filter would otherwise look like an empty board.
    if (type === 'card' && [['key', opts.column], ['role', opts['column-role']]].some(([field, value]) =>
      value !== undefined && !(field === 'role' && ['todo', 'doing', 'done'].includes(value))
      && !ctx.config.columns.some((column) => column[field] === value))) {
      throw unknownColumn(ctx.config);
    }
    const items = type === 'card' ? listCards(ctx, { project: listProject(ctx, opts), column: opts.column,
      columnRole: opts['column-role'], assignee: opts.assignee, unassigned: opts.unassigned,
      priority: opts.priority, tag: opts.tag, includeDone: opts.all })
      : projectFilter(ctx, entity.list(ctx, type, { kind: opts.kind, all: opts.all }), type === 'project' ? undefined : listProject(ctx, opts));
    // Checked only without a match: a vault edited elsewhere may hold other priorities.
    if (type === 'card' && opts.priority !== undefined && !items.length) entity.validatePriority(opts.priority);
    return result(ctx, items, opts);
  });
  read(`${type} show`, `Show one ${type}.`, ['<ref>'], {}, (ctx, [ref], opts) => {
    return showView(ctx, type, ref, opts);
  });
}

commands.push(...docsCommands());

read('home', 'Show the home overview.', [], {}, (ctx, args, opts) => ({ ...homeView(ctx, opts), human: homeHuman }));
read('board', 'Show board columns and cards.', [], {}, (ctx, args, opts) => ({ ...boardView(ctx, opts),
  human: boardHuman }));

read('wiki index', 'List wiki pages with summaries and link counts.', [], {
  kind: string('Filter by wiki page kind.'), format: string('json (default) or markdown catalog.'),
}, (ctx, args, opts) => {
  if (opts.kind !== undefined && !['concept', 'tool', 'query', 'overview'].includes(opts.kind)) {
    throw new CairnError('validation', 'Invalid wiki page kind.');
  }
  if (opts.format !== undefined && !['json', 'markdown'].includes(opts.format)) throw new CairnError('validation', 'Invalid format.');
  const entries = wikiIndex(ctx, { kind: opts.kind });
  if (opts.format === 'markdown') {
    const markdown = clean(formatCatalog(entries, ctx), opts);
    return { data: opts.json ? { markdown } : markdown };
  }
  return { data: { items: entries.map((entry) => opts.compact ? oneLine(clean(`${entry.kind}\t${entry.title}\t${entry.path}`, opts))
    : clean({ path: entry.path, kind: entry.kind, out: entry.out, in: entry.in,
      content: { title: entry.title, summary: entry.summary } }, opts)) } };
});

read('wiki lint', 'Check wiki pages, links and sources.', [], {
  verify: boolean('Recompute every raw source digest.'), evidence: boolean('Also check quotes and numbers against raw sources.'),
  code: boolean('Also check referenced code files.'), only: string('Comma-separated lint codes to run.'),
  strict: boolean('Exit 5 when an error or warning is found.'),
}, (ctx, args, opts) => {
  const only = opts.only === undefined ? undefined : opts.only.split(',').map((code) => code.trim()).filter(Boolean);
  if (only && (!only.length || only.some((code) => !LINT_CODES.includes(code)))) throw new CairnError('validation', 'Invalid lint code.');
  const { findings } = lint(ctx, { only, verify: opts.verify, evidence: opts.evidence, code: opts.code });
  const counts = Object.fromEntries(['error', 'warn', 'info'].map((level) => [level, findings.filter((item) => item.severity === level).length]));
  return { data: { findings: clean(findings, opts), counts },
    exit: opts.strict && (counts.error || counts.warn) ? ERRORS.validation : 0, human: lintHuman };
});

read('wiki check', 'Check a page or stdin draft against the write rules.', ['<path|->'], {
  path: string('Target path of a draft read from stdin (decides classification and file name rule).'),
}, async (ctx, [target], opts, io) => {
  let path, text;
  if (target === '-') {
    if (opts.path === undefined) throw new CairnError('usage', 'A stdin draft needs --path.');
    path = safeRelative(opts.path).replace(/\\/gu, '/');
    text = await readStdin(io);
  } else {
    if (opts.path !== undefined) throw new CairnError('usage', '--path is only for a stdin draft.');
    path = safeRelative(target).replace(/\\/gu, '/');
    const file = readFile(ctx, path);
    if (!file) throw new CairnError('not_found', 'Page was not found.', { ref: path });
    text = file.text;
  }
  const { errors, warnings } = checkPage(ctx, { path, text });
  return { data: clean({ errors, warnings }, opts), exit: errors.length ? ERRORS.validation : 0, human: checkHuman };
});

// Internal: Claude Code calls this before Write and Edit. It answers in the hook format on stdout, not in the
// envelope, and always exits 0: whatever it cannot read or judge is allowed (fail open).
async function openHookContext(input, opts, io) {
  const { openContext } = await import('../core/context.mjs');
  const cwd = typeof input.cwd === 'string' && isAbsolute(input.cwd) ? input.cwd : io.cwd;
  try {
    return openContext({ mode: 'read', dataDir: opts.data, preset: opts.preset,
      env: io.env, home: io.env.HOME ?? io.env.USERPROFILE, platform: platform(), cwd, clock: io.clock });
  } catch (error) {
    // No data folder (yet): nothing to guard.
    if (error.code === 'validation' && /Initialization is required/u.test(error.message)) return null;
    throw error;
  }
}

read('wiki hook', 'Internal: Claude Code write hook; reads the hook input from stdin.', [], {}, async (ctx, args, opts, io) => {
  let verdict;
  try {
    const input = JSON.parse((await readStdinBytes(io, 2 * 1024 * 1024, 'Hook input')).toString('utf8'));
    const tool = input !== null && typeof input === 'object' && ['Write', 'Edit'].includes(input.tool_name);
    verdict = evaluateHook(tool ? await openHookContext(input, opts, io) : null, input);
  } catch {
    verdict = { decision: 'allow', warnings: ['hook_error'] };
  }
  return { data: null, stdout: hookOutput(verdict), exit: 0 };
}, false);
commands.at(-1).hidden = true;

read('context', 'Print the session-start context pack.', [], contextOptions, (ctx, args, opts, io) => {
  if (opts.budget !== undefined && !/^\d+$/u.test(opts.budget)) throw new CairnError('validation', 'Invalid budget.');
  const session = isSessionHook(opts.hook);
  const assemble = () => {
    const built = buildContext(ctx, { budget: opts.budget === undefined ? undefined : Number(opts.budget),
      project: opts.project, advanceCursor: !session && !opts['dry-run'], home: io.env.HOME ?? io.env.USERPROFILE,
      session });
    // Shadow mode logs the lessons this context would show and adds none of them (#145); a failed log only warns.
    if (!session && !opts['dry-run']) {
      try {
        shadowContext(ctx, opts.project);
      } catch {
        built.warnings.push('lesson_log_failed');
      }
    }
    return built;
  };
  const { warnings, ...pack } = session ? index.withReadOnlySnapshot(ctx, assemble) : assemble();
  const data = clean(pack, session ? {} : opts);
  if (opts.json && !session) return { data, warnings };
  const outdated = pack.outdatedSkills ?? [];
  let notice = '';
  if (outdated.length) {
    const version = (installed) => installed ?? 'unknown version';
    const command = skillRefreshCommands(outdated).join(' and ');
    const list = outdated.map(({ target, installed }) => `${target} ${version(installed)}`).join(', ');
    const summary = outdated.length === 1
      ? `Agent skill for ${outdated[0].target} is ${version(outdated[0].installed)}`
      : `${outdated.length} agent skills are out of date (${list})`;
    notice = `warning: ${summary}, Cairnboard is ${outdated[0].current}; run ${command}.\n`;
  }
  const rest = warnings.filter((warning) => warning !== 'agent_skill_outdated');
  if (session) {
    // The hook owns stdout and must not write to stderr: warnings travel inside the context text.
    const all = [...new Set([...ctx.warnings, ...rest])];
    const warning = all.length ? `warning: ${all.map((item) => oneLine(item)).join(', ')}\n` : '';
    const text = formatSessionContext(data, `${warning}${notice}`, opts.hook);
    return { data: null, stdout: sessionHookOutput(text, opts.hook), exit: 0 };
  }
  if (notice) io.stderr.write(notice);
  return { data: formatContext(data), warnings: rest };
});
commands.at(-1).prepare = (args, opts) => {
  if (opts.hook !== undefined && !isSessionHook(opts.hook)) {
    throw new CairnError('usage', 'Unknown hook. Use --hook session-start or --hook antigravity-session-start.');
  }
};

read('changes', 'List recorded changes and optional line diffs.', [], {
  since: string('Include changes after a sequence or at an ISO timestamp.'),
  target: string('Filter by entity id or path.'), diff: boolean('Show bounded line diffs.'),
  actor: string('Filter by event actor.'),
  limit: string('Maximum changes, from 1 to 200 (default: 20).'),
}, runChanges);
commands.at(-1).prepare = prepareChanges;

read('journal list', 'List journal days or filtered entries.', [], {
  month: string('Filter days by YYYY-MM.'), type: string('Filter decision, discovery, pitfall or lesson entries.'),
  unprocessed: boolean('Only unprocessed discoveries, pitfalls and lessons.'), since: string('Include entries since YYYY-MM-DD.'),
}, (ctx, args, opts) => {
  if (opts.type !== undefined || opts.unprocessed || opts.since !== undefined) {
    const items = journal.entries(ctx, { type: opts.type, unprocessed: opts.unprocessed, since: opts.since });
    const warnings = [];
    return { data: { items: items.map(({ heading, text, ...item }) => {
      const entry = toJson({ type: 'journal', path: item.path, ref: `@${item.path.slice(0, -3)}`,
        title: heading, data: item, body: text }, outputOptions(ctx, opts, warnings));
      entry.content.text = entry.content.body;
      delete entry.content.body;
      return opts.compact ? oneLine(entry.content.text) : entry;
    }) }, warnings };
  }
  return result(ctx, journal.list(ctx, { month: opts.month }), opts);
});
// A day's jobs with their project links (content.sections); the day summary is its `summary` field.
const withSections = (item) => (typeof item.body === 'string'
  ? { ...item, data: { ...item.data, sections: journal.sections(item.body) } } : item);
read('journal show', 'Show a journal day or reference.', ['<date|ref>'], {}, (ctx, [ref], opts) => result(ctx,
  [withSections(ref.startsWith('@') ? entity.resolve(ctx, 'journal', ref) : journal.show(ctx, ref))], opts, false));

// One-way Markdown copy of the journal for another notes app (#78); an owner task, left out of the agent skill.
read('journal export', 'Write one Markdown file per journal day into a folder outside the data folder.', [], {
  to: { ...string('Write the files into this folder; created when missing, relative to the current folder.'),
    required: true },
  since: string('Export days since YYYY-MM-DD.'),
}, (ctx, args, opts, io) => {
  if (opts.to === undefined || opts.to === '') throw new CairnError('usage', 'journal export needs --to <folder>.');
  const done = exportJournal(ctx, { to: resolve(io.cwd, opts.to), since: opts.since,
    dryRun: opts['dry-run'] === true });
  if (opts.json) return { data: { to: done.to, dryRun: done.dryRun, files: done.files }, warnings: done.warnings };
  const count = (status) => done.files.filter((file) => file.status === status).length;
  const lines = [`${done.dryRun ? 'Would export' : 'Exported'} ${done.files.length} journal days to ${done.to}: `
    + `${count('created')} created, ${count('updated')} updated, ${count('unchanged')} unchanged, `
    + `${count('skipped')} skipped.`,
  ...done.files.filter((file) => file.status === 'skipped').map((file) => `  skipped ${file.file}: ${file.reason}`)];
  return { data: `${lines.join('\n')}\n`, warnings: done.warnings };
});
commands.at(-1).agentVisible = false;

read('lesson match', 'Find lessons in notes that already say what a new discovery or pitfall says.', ['<text>'], {
  limit: string('Most lessons to return (1 to 50, default 5).'),
}, runLessonMatch);

read('lesson list', 'List discoveries, pitfalls and lessons with their evidence and possible repeats.', [], {
  note: string('Only entries that link to this note (id or @path).'),
  unprocessed: boolean('Only entries not yet linked to a note with a closing arrow.'),
  since: string('Include entries since YYYY-MM-DD.'),
}, runLessons);

read('search', 'Search titles and bodies.', ['<q>'], {
  type: string('Filter by type; raw searches raw sources instead of pages, doc only project documents.'),
}, (ctx, [query], opts) => {
  if (opts.type !== undefined && opts.type !== 'doc' && !index.SEARCH_TYPES.includes(opts.type)) {
    throw new CairnError('validation', 'Invalid search type.');
  }
  // Pages from the index first, then project documents from configured vaults and clones (no type, or `doc`).
  const pages = opts.type === 'doc' ? { data: { items: [] }, warnings: [] } : (() => {
    const matches = index.search(ctx, query, { type: opts.type });
    const summaries = new Map(index.rows(ctx).map((item) => [item.path, item]));
    return result(ctx, matches.map((item) => ({ ...summaries.get(item.path), ...item })), opts);
  })();
  if (opts.type === undefined || opts.type === 'doc') {
    pages.data.items.push(...searchDocItems(ctx, query, opts, pages.warnings));
  }
  return pages;
});

read('mentions', 'Find unlinked mentions of a note.', ['<note>'], {
  limit: string('Maximum results, 0 to 500 (default: 50).'),
  link: string('Link the single mention at path:line; requires confirmation.'),
}, (ctx, [ref], opts) => {
  if (opts.limit !== undefined && !/^\d+$/u.test(opts.limit)) throw new CairnError('validation', 'Invalid limit.');
  const limit = opts.limit === undefined ? 50 : Number(opts.limit);
  if (!Number.isSafeInteger(limit) || limit > 500) throw new CairnError('validation', 'Invalid limit.');
  if (opts.link !== undefined) return { data: linkMention(ctx, ref, opts.link,
    { ifRevision: opts['if-revision'], dryRun: opts['dry-run'] }),
  human: (data) => linkHuman(data, clean(opts.link, opts)) };
  const warnings = [];
  const options = outputOptions(ctx, opts, warnings);
  const items = clean(mentions(ctx, ref, { limit }), opts).map((item) => {
    if (item.type !== 'research') return item;
    const { title, snippet } = toJson(item, options).content;
    return { ...item, title, snippet };
  });
  return { data: { items }, warnings };
});
commands.at(-1).writeOption = 'link';
commands.at(-1).dangerous = { option: 'link' };

read('status', 'Show data directory and entity counts.', [], {}, (ctx) => {
  const items = index.rows(ctx);
  const cards = Object.fromEntries(ctx.config.columns.map(({ key }) => [key, 0]));
  const warnings = [];
  for (const card of items.filter((item) => item.type === 'card')) {
    const column = effectiveColumn(ctx.config, card);
    cards[column.key]++;
    warnings.push(...column.warnings);
  }
  return { data: { dataDir: ctx.root, ephemeral: ctx.ephemeral, counts: {
    projects: items.filter((item) => item.type === 'project').length,
    notes: items.filter((item) => item.type === 'note').length,
    research: items.filter((item) => item.type === 'research').length, cards,
  }, warnings: [...new Set([...ctx.warnings, ...warnings])] }, warnings, human: statusHuman };
});

read('trash list', 'List recoverable trash items.', [], {}, (ctx, args, opts) => ({ data: { items: trash.list(ctx)
  .map((item) => opts.compact ? oneLine(clean(item.path, opts)) : clean(item, opts)) } }));

commands.push(...writeCommands({ string, boolean }));
commands.push(...agentCommands(commands));
commands.push(...configCommands());
commands.push(...backupCommands({ string, boolean }));

read('doctor', 'Inspect data without migration or recovery.', [], {
  board: boolean('Report board health and suggest fixes without applying them.'),
}, (ctx, args, opts, io) => {
  const options = { dataDir: opts.data, env: io.env, home: io.env.HOME ?? io.env.USERPROFILE,
    cwd: io.cwd, clock: io.clock };
  if (!opts.board) {
    const checks = checkData(options);
    const exit = checks.every((check) => check.ok) ? 0 : 5;
    if (opts.json) return { data: { checks }, exit };
    const lines = checks.map(({ name, ok, hint }) =>
      `${ok ? 'ok    ' : 'fail  '}${name}${hint ? `: ${oneLine(hint)}` : ''}`);
    return { data: lines.join('\n'), exit };
  }
  const { checks, findings } = checkBoard(options);
  const failed = checks.filter((check) => !check.ok);
  const counts = boardHealthCounts(findings), total = findings.length, exit = failed.length ? 5 : 0;
  if (opts.json) return { data: { checks, findings, counts, total }, exit };
  const lines = failed.map(({ name, hint }) => `${name}: ${oneLine(hint)}`);
  // Keep position suggestions in execution order even when their kinds alternate.
  for (let start = 0; start < findings.length;) {
    const { kind, severity } = findings[start];
    let end = start + 1;
    while (findings[end]?.kind === kind) end++;
    if (severity === 'info') lines.push('Info:');
    lines.push(`${kind} (${end - start}):`);
    for (const { card, detail, fix } of findings.slice(start, end)) {
      lines.push(`  ${oneLine(card.id ?? '-')}  ${oneLine(card.title)} (${card.column}): ${oneLine(detail)}`,
        ...(fix ? [`    ${fix}`] : []));
    }
    start = end;
  }
  lines.push(`Board health: ${total} ${total === 1 ? 'finding' : 'findings'}.`);
  if (findings.some(({ fix }) => fix)) lines.push('Suggested writes require --actor with your actor name.');
  return { data: lines.join('\n'), exit };
}, false);

commands.push({
  name: 'start', summary: 'Start the local web interface.', args: [],
  options: { 'no-open': boolean('Do not open the browser.'), language: string('First-run language: en or tr.') },
  mode: 'read', actor: false, agentVisible: false, needsData: false, dangerous: false, run: runStart,
});

commands.push({
  name: 'setup', summary: 'Set up a data folder, agent skills and session summary.', args: [],
  options: { 'no-hooks': boolean('Skip all session hooks.'),
    language: string('First-run language: en or tr.') },
  mode: 'write', actor: false, agentVisible: false, needsData: false, dangerous: true,
  prepare: (args, opts, io) => prepareSetup(commands, opts, io), run: runSetup,
});

read('open', 'Open the running web interface.', [], {}, async (ctx, args, opts, io) => {
  // Loaded on demand so other commands never load the browser launcher.
  const { isAlive, readServerState } = await import('../server/state.mjs');
  const { stateDir } = await import('../core/roots.mjs');
  const { loginUrl, sessionKey } = await import('../server/session.mjs');
  const where = { env: io.env, home: serverHome(io.env) };
  const state = readServerState(where);
  // A record left by a crashed server must not send a login token to whatever took its port.
  if (!state || !Number.isSafeInteger(state.port) || typeof state.instance !== 'string' || !(io.isAlive ?? isAlive)(state.pid)) {
    throw new CairnError('not_found', 'Cairnboard is not running; start it with cairn start.');
  }
  const opener = io.openBrowser ?? (await import('../server/open-browser.mjs')).openLogin;
  // The token is a secret for 60 s: it goes to the browser through a private file, never to stdout, stderr,
  // the JSON envelope or a command line. A stale record from an older server has no matching instance id.
  opener(loginUrl(state.port, sessionKey(where), state.instance), { dir: stateDir(where), stderr: io.stderr });
  return { data: { url: state.url }, human: openHuman };
}, false);

read('schema', 'Describe commands, fields and error codes.', [], {}, () => ({ data: {
  cli: packageVersion,
  commands: commands.map(({
    name, summary, args, options, mode, actor, agentVisible, writeOption, needsData, dangerous,
  }) => ({
    name, summary, args, options: { ...commonOptions, ...options }, mode, needsData, dangerous,
    ...(actor === false ? { actor } : {}),
    ...(agentVisible === false ? { agentVisible } : {}),
    ...(writeOption ? { writeOption } : {}),
  })),
  errors: Object.entries(ERRORS).map(([code, exit]) => ({ code, exit })), fields,
  result: { exit: 'Optional process exit code; doctor returns 5 with ok: true when a check fails.' },
} }), false);
