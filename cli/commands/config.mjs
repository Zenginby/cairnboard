import { platform } from 'node:os';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { CairnError } from '../../core/errors.mjs';
import { features, lessonsMode, loadConfig, LESSON_MODES } from '../../core/config.mjs';
import { documentSources } from '../../core/documents.mjs';
import { normalizeId } from '../../core/ids.mjs';
import { readChecked, realRoot } from '../../core/paths.mjs';
import { findDataDir } from '../../core/roots.mjs';
import {
  ARCHIVE_DAYS_MAX, archiveDays, staleDays, clearShadow, CONFIG_LIMITS, LANGUAGES, previewConfig, readSettings,
  setConfig, setFeature, setLanguage, WIKI_STALE_DAYS_MAX, wikiRules, wikiStaleDays,
} from '../../core/settings.mjs';
import { shadowStats } from '../../core/shadow.mjs';
import { revision } from '../../core/store.mjs';
import { oneLine, stripHidden } from '../../core/text.mjs';
import { actorPattern } from '../output.mjs';

const FEATURES = [
  ['change-trail', 'changeTrail'],
  ['change-content', 'changeContent'],
  ['live-updates', 'liveUpdates'],
  ['mentions', 'mentions'],
  ['update-check', 'updateCheck'],
];
const cliToKey = new Map(FEATURES);
const keyToCli = new Map(FEATURES.map(([cli, key]) => [key, cli]));
const AGENT_MARKERS = [
  'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_SANDBOX', 'CODEX_THREAD_ID', 'GEMINI_CLI', 'CURSOR_AGENT',
];
const OWNER_ONLY = 'Change settings from your own terminal or the Settings page.';

function dataLocation(opts, io) {
  const env = io.env ?? {};
  const cwd = io.cwd ?? process.cwd();
  const resolved = { ...env, ...(env.CAIRN_DATA ? { CAIRN_DATA: resolve(cwd, env.CAIRN_DATA) } : {}) };
  return findDataDir({
    flag: opts.data && resolve(cwd, opts.data),
    env: resolved,
    home: env.HOME ?? env.USERPROFILE,
    platform: platform(),
  }).path;
}

export function readConfiguredFeatures(opts = {}, io = {}) {
  try {
    return features(loadConfig(realRoot(dataLocation(opts, io))));
  } catch {
    return features({});
  }
}

// `language` is the one setting that is not an on/off feature; it shares `config get` and `config set`.
const LANGUAGE = 'language';
// Board and project settings go through the guarded `setConfig` writer; `columns` is read-only.
const LEASE = 'lease-minutes';
const COLUMNS = 'columns';
const COLUMNS_ORDER = 'columns-order';
const AGENTS_PROJECT = 'agents-project';
const FEATURED_PROJECT = 'featured-project';
const AGENTS_ARCHIVE_DAYS = 'agents-archive-days';
const AGENTS_STALE_DAYS = 'agents-stale-days';
const LESSONS_MODE = 'lessons-mode';
const WIKI_STALE_DAYS = 'wiki-stale-days';
const WIKI_RULES = 'wiki-rules';
const WIKI_RULE = /^wiki-rule\.(required|sources|links|filename)$/u;
const RULE_VALUES = ['error', 'warn', 'off', 'default'];
const COLUMN_NAME = /^column\.([a-z][a-z0-9-]*)\.(label|hidden)$/u;
const DOCUMENTS = 'documents';
const DOCUMENT_NAME = /^documents\.(vault|repo)\.(.+)$/su;
const UNKNOWN_GET = 'Unknown setting. Use change-trail, change-content, live-updates, mentions, update-check, '
  + 'language, lease-minutes, columns, agents-project, featured-project, agents-archive-days, agents-stale-days, '
  + 'wiki-stale-days, wiki-rules, lessons-mode or documents.';
const UNKNOWN_SET = 'Unknown setting. Use change-trail, change-content, live-updates, mentions, update-check, '
  + 'language, lease-minutes, column.<key>.label, column.<key>.hidden, columns-order, agents-project, '
  + 'featured-project, agents-archive-days, agents-stale-days, wiki-stale-days, wiki-rule.<rule>, lessons-mode, '
  + 'documents.vault.<name> or documents.repo.<owner/repo>.';

function parseFeature(name, { write = false } = {}) {
  if (name === LANGUAGE) return { cli: name, key: name, language: true };
  if (name === LEASE) return { cli: name, key: 'leaseMinutes', board: 'lease' };
  if (!write && name === COLUMNS) return { cli: name, key: name, board: 'columns' };
  if (write && name === COLUMNS_ORDER) return { cli: name, key: 'columns.order', board: 'order' };
  if (name === AGENTS_PROJECT) return { cli: name, key: 'agentsProject', field: 'agents.project', board: 'project' };
  if (name === FEATURED_PROJECT) {
    return { cli: name, key: 'featuredProject', field: 'home.featuredProject', board: 'project' };
  }
  if (name === AGENTS_ARCHIVE_DAYS) {
    return { cli: name, key: 'agentsArchiveDays', field: 'agents.archiveAfterDays', board: 'days',
      reason: 'archive_days_range', max: ARCHIVE_DAYS_MAX };
  }
  if (name === AGENTS_STALE_DAYS) {
    return { cli: name, key: 'agentsStaleDays', field: 'agents.staleAfterDays', board: 'days',
      reason: 'stale_days_range', max: ARCHIVE_DAYS_MAX };
  }
  if (name === LESSONS_MODE) return { cli: name, key: 'lessonsMode', field: 'lessons.mode', board: 'mode' };
  if (name === WIKI_STALE_DAYS) {
    return { cli: name, key: 'wikiStaleDays', field: 'lint.staleDays', board: 'days',
      reason: 'wiki_stale_days_range', max: WIKI_STALE_DAYS_MAX };
  }
  if (!write && name === WIKI_RULES) return { cli: name, key: 'wikiRules', board: 'rules' };
  const rule = write ? WIKI_RULE.exec(name) : null;
  if (rule) return { cli: name, key: 'wikiRules', board: 'rule', rule: rule[1] };
  if (!write && name === DOCUMENTS) return { cli: name, key: name, board: 'documents' };
  const source = write ? DOCUMENT_NAME.exec(name) : null;
  if (source) return { cli: name, key: 'documentSource', board: 'document', kind: source[1], name: source[2] };
  const column = write ? COLUMN_NAME.exec(name) : null;
  if (column) return { cli: name, key: `columns.${column[2]}`, board: column[2], column: column[1] };
  const key = cliToKey.get(name);
  if (!key) throw new CairnError('validation', write ? UNKNOWN_SET : UNKNOWN_GET);
  return { cli: name, key };
}

function parseLanguage(value) {
  if (LANGUAGES.includes(value)) return value;
  throw new CairnError('validation', 'Invalid language. Use tr or en.');
}

function parseToggle(value) {
  if (value === 'on') return true;
  if (value === 'off') return false;
  throw new CairnError('validation', 'Invalid feature value. Use on or off.');
}

/** The `setConfig` changes for a board setting, and the value reported back. Labels are checked by the writer. */
function boardChange(feature, input) {
  switch (feature.board) {
    case 'lease': {
      const minutes = /^[0-9]{1,5}$/u.test(input) ? Number(input) : NaN;
      if (!(minutes >= CONFIG_LIMITS.leaseMin && minutes <= CONFIG_LIMITS.leaseMax)) {
        throw new CairnError('validation', 'Invalid setting: leaseMinutes',
          { field: 'leaseMinutes', reason: 'lease_range' });
      }
      return { changes: { leaseMinutes: minutes }, value: minutes };
    }
    case 'label':
      return { changes: { columns: { labels: { [feature.column]: input } } }, value: input.normalize('NFC').trim() };
    case 'hidden': {
      if (input !== 'on' && input !== 'off') throw new CairnError('validation', 'Invalid column value. Use on or off.');
      return { changes: { columns: { hidden: { [feature.column]: input === 'on' } } }, value: input === 'on' };
    }
    case 'project': {
      if (input === 'none') return { changes: { [feature.key]: null }, value: null };
      const id = normalizeId(input);
      if (id === null) {
        throw new CairnError('validation', `Invalid setting: ${feature.field}`,
          { field: feature.field, reason: 'project_invalid' });
      }
      return { changes: { [feature.key]: id }, value: id };
    }
    case 'document': {
      const folder = input === 'none' ? null : input;
      return { changes: { documentSource: { kind: feature.kind, name: feature.name, folder } }, value: folder };
    }
    case 'mode': {
      if (!LESSON_MODES.includes(input)) {
        throw new CairnError('validation', 'Invalid setting: lessons.mode. Use off or shadow.',
          { field: 'lessons.mode', reason: 'lessons_mode' });
      }
      return { changes: { lessonsMode: input }, value: input };
    }
    case 'rule': {
      if (!RULE_VALUES.includes(input)) {
        throw new CairnError('validation', 'Invalid rule severity. Use error, warn, off or default.');
      }
      const severity = input === 'default' ? null : input;
      return { changes: { wikiRules: { [feature.rule]: severity } }, value: severity };
    }
    case 'days': {
      const days = /^[0-9]{1,4}$/u.test(input) ? Number(input) : NaN;
      if (!(days >= 0 && days <= feature.max)) {
        throw new CairnError('validation', `Invalid setting: ${feature.field}`,
          { field: feature.field, reason: feature.reason });
      }
      return { changes: { [feature.key]: days }, value: days };
    }
    default: {
      const order = input.split(',').map((key) => key.trim());
      return { changes: { columns: { order } }, value: order };
    }
  }
}

function boardText(feature, value) {
  if (feature.board === 'hidden') return value ? 'on' : 'off';
  if (feature.board === 'order') return value.join(',');
  if (feature.board === 'project') return value ?? 'none';
  if (feature.board === 'days' || feature.board === 'mode') return String(value);
  if (feature.board === 'rule') return value ?? 'default';
  if (feature.board === 'document') return value === null ? 'none' : oneLine(stripHidden(value).text);
  return oneLine(stripHidden(String(value)).text);
}

const ruleLine = ({ name, severity, stored }) => [name, severity, ...(stored === null ? ['default'] : [])].join('\t');

const columnLine = ({ key, label, role, hidden }) => [key, oneLine(stripHidden(label).text), role,
  ...(hidden ? ['hidden'] : [])].join('\t');

function writeActor(opts) {
  if (opts.actor === undefined) return 'cli:owner';
  if (!actorPattern.test(opts.actor)) throw new CairnError('usage', 'Invalid actor name.');
  return `cli:${opts.actor}`;
}

function requireOwnerTerminal(io) {
  const agent = AGENT_MARKERS.find((name) => io.env?.[name]);
  const tty = Boolean(io.isTTY) && io.stdin?.isTTY === true && io.stdout?.isTTY === true;
  if (agent || !tty) throw new CairnError('owner_only', OWNER_ONLY);
}

async function confirmWord(io, message, expected) {
  io.stderr.write(`${oneLine(stripHidden(message).text)} Type ${expected}: `);
  const lines = createInterface({ input: io.stdin, crlfDelay: Infinity, terminal: false });
  let answer = null;
  try {
    for await (const line of lines) {
      answer = line.trim();
      break;
    }
  } finally {
    lines.close();
  }
  if (answer !== expected) throw new CairnError('usage', `Confirmation did not match "${expected}".`);
}

function currentSettings(ctx) {
  if (ctx.ephemeral) {
    return { features: features(ctx.config), language: ctx.config.language,
      leaseMinutes: ctx.config.leaseMinutes,
      agentsProject: normalizeId(ctx.config.agents?.project),
      featuredProject: normalizeId(ctx.config.home?.featuredProject),
      agentsArchiveDays: archiveDays(ctx.config),
      agentsStaleDays: staleDays(ctx.config),
      lessonsMode: lessonsMode(ctx.config),
      wikiStaleDays: wikiStaleDays(ctx.config),
      wikiRules: wikiRules(ctx.config),
      documents: documentSources(ctx.config),
      columns: ctx.config.columns
        .map(({ key, label, role, hidden }) => ({ key, label, role, hidden: hidden === true })),
      revision: null, shadow: { blobs: 0, bytes: 0 }, lastChange: null };
  }
  return readSettings(ctx);
}

function formatChange(change) {
  if (!change) return 'none';
  const when = oneLine(String(change.ts ?? ''));
  const who = oneLine(String(change.actor ?? 'unknown'));
  if (Array.isArray(change.feature)) {
    const items = change.feature.map((key) => `${keyToCli.get(key) ?? key}=${change.after?.[key] ? 'on' : 'off'}`);
    return `${when} ${who} (${items.join(', ')})`;
  }
  const name = keyToCli.get(change.feature) ?? change.feature;
  return `${when} ${who} (${name}=${change.after ? 'on' : 'off'})`;
}

function formatSettings(settings) {
  const { blobs, bytes } = settings.shadow;
  return [
    ...FEATURES.map(([cli, key]) => `${cli}: ${settings.features[key] ? 'on' : 'off'}`),
    `${LANGUAGE}: ${settings.language}`,
    `shadow: ${blobs} ${blobs === 1 ? 'blob' : 'blobs'}, ${bytes} ${bytes === 1 ? 'byte' : 'bytes'}`,
    `last-change: ${formatChange(settings.lastChange)}`,
  ].join('\n');
}

function diskRevision(ctx) {
  const bytes = readChecked(ctx.root, '.cairn/config.json');
  return bytes === null ? null : revision(bytes);
}

export function configCommands() {
  return [
    {
      name: 'config',
      summary: 'Show feature settings, shadow size and last change.',
      args: [],
      options: {},
      mode: 'read',
      needsData: true,
      dangerous: false,
      run: (ctx, args, opts) => {
        const data = currentSettings(ctx);
        return { data: opts.json ? data : formatSettings(data) };
      },
    },
    {
      name: 'config get',
      summary: 'Get one setting: a feature, the language, the claim lease, the board columns, a project, '
        + 'archive days, wiki checks or document sources.',
      args: ['<feature>'],
      options: {},
      mode: 'read',
      needsData: true,
      dangerous: false,
      prepare: ([name]) => parseFeature(name),
      run: (ctx, args, opts, io, feature) => {
        const settings = currentSettings(ctx);
        if (feature.language) {
          const data = { name: LANGUAGE, value: settings.language, revision: settings.revision };
          return { data: opts.json ? data : settings.language };
        }
        if (feature.board === 'lease') {
          const data = { name: LEASE, value: settings.leaseMinutes, revision: settings.revision };
          return { data: opts.json ? data : String(settings.leaseMinutes) };
        }
        if (feature.board === 'columns') {
          const data = { name: COLUMNS, value: settings.columns, revision: settings.revision };
          return { data: opts.json ? data : settings.columns.map(columnLine).join('\n') };
        }
        if (feature.board === 'rules') {
          const data = { name: WIKI_RULES, value: settings.wikiRules, revision: settings.revision };
          return { data: opts.json ? data : settings.wikiRules.map(ruleLine).join('\n') };
        }
        if (feature.board === 'documents') {
          const data = { name: DOCUMENTS, value: settings.documents, revision: settings.revision };
          const line = ({ kind, name, folder }) => [kind, name, folder].map((part) => oneLine(stripHidden(part).text))
            .join('\t');
          return { data: opts.json ? data : settings.documents.map(line).join('\n') || 'none' };
        }
        if (feature.board === 'project' || feature.board === 'days' || feature.board === 'mode') {
          const value = settings[feature.key];
          const data = { name: feature.cli, value, revision: settings.revision };
          return { data: opts.json ? data : String(value ?? 'none') };
        }
        const value = settings.features[feature.key];
        const data = { name: feature.cli, feature: feature.key, value, revision: settings.revision };
        return { data: opts.json ? data : (value ? 'on' : 'off') };
      },
    },
    {
      name: 'config set',
      summary: 'Enable or disable a feature, or set the language, the claim lease, a board column, '
        + 'a project setting or a wiki check setting.',
      args: ['<feature>', '<value>'],
      options: {},
      mode: 'write',
      actor: false,
      agentVisible: false,
      needsData: true,
      dangerous: false,
      prepare: async ([name, value], opts, io) => {
        const feature = parseFeature(name, { write: true });
        const board = feature.board ? boardChange(feature, value) : null;
        const enabled = board ? board.value : feature.language ? parseLanguage(value) : parseToggle(value);
        const actor = writeActor(opts);
        if (!opts['dry-run']) {
          requireOwnerTerminal(io);
          let where = null;
          try { where = dataLocation(opts, io); } catch {}
          const target = where ? ` (data: ${where})` : '';
          await confirmWord(io, `Set ${feature.cli} to ${value}${target}?`, feature.cli);
        }
        return { feature, enabled, value, actor, changes: board?.changes };
      },
      run: (ctx, args, opts, io, prepared) => {
        const { feature, enabled, value, actor, changes } = prepared;
        if (opts['dry-run']) {
          const rev = diskRevision(ctx);
          if (opts['if-revision'] !== undefined && opts['if-revision'] !== rev) {
            throw new CairnError('conflict', 'Configuration changed since it was read.');
          }
          if (changes) {
            const { fields } = previewConfig(ctx.config, changes);
            const data = { name: feature.cli, value: enabled, changed: fields.length > 0, revision: rev, fields };
            return { data: opts.json ? data : `${feature.cli}: ${boardText(feature, enabled)} (dry-run)` };
          }
          const current = feature.language ? ctx.config.language : features(ctx.config)[feature.key];
          const data = { name: feature.cli, ...(feature.language ? {} : { feature: feature.key }), value: enabled,
            changed: current !== enabled, revision: rev };
          return { data: opts.json ? data : `${feature.cli}: ${value} (dry-run)` };
        }
        const expectedRevision = opts['if-revision'] ?? readSettings(ctx).revision;
        if (changes) {
          const saved = setConfig({ ...ctx, actor }, { changes, expectedRevision, actor });
          const data = { name: feature.cli, value: enabled, changed: saved.changed, revision: saved.revision,
            fields: saved.fields };
          const text = `${feature.cli}: ${boardText(feature, enabled)}${saved.changed ? '' : ' (unchanged)'}`;
          return { data: opts.json ? data : text };
        }
        if (feature.language) {
          const saved = setLanguage({ ...ctx, actor }, { language: enabled, expectedRevision, actor });
          const data = { name: LANGUAGE, value: enabled, changed: saved.changed, revision: saved.revision };
          // A running web server keeps its interface language until it restarts or the Settings page saves it.
          const text = saved.changed ? `${LANGUAGE}: ${value}` : `${LANGUAGE}: ${value} (unchanged)`;
          return { data: opts.json ? data : text };
        }
        const result = setFeature({ ...ctx, actor }, { name: feature.key, value: enabled, expectedRevision, actor });
        if (feature.key === 'changeTrail' && enabled) {
          ctx.warnings = ctx.warnings.filter((warning) => warning !== 'trail_disabled');
        }
        const data = {
          name: feature.cli, feature: feature.key, value: enabled, changed: result.changed, revision: result.revision,
        };
        const text = result.changed ? `${feature.cli}: ${value}` : `${feature.cli}: ${value} (unchanged)`;
        return { data: opts.json ? data : text, ...(result.warnings?.length ? { warnings: result.warnings } : {}) };
      },
    },
    {
      name: 'config clear-shadow',
      summary: 'Delete stored shadow content blobs while keeping change-trail revisions.',
      args: [],
      options: {},
      mode: 'write',
      actor: false,
      agentVisible: false,
      needsData: true,
      dangerous: false,
      prepare: async (args, opts, io) => {
        const actor = writeActor(opts);
        if (!opts['dry-run']) {
          requireOwnerTerminal(io);
          let where = null;
          try { where = dataLocation(opts, io); } catch {}
          const target = where ? ` (data: ${where})` : '';
          await confirmWord(io, `Clear shadow content blobs${target}?`, 'clear');
        }
        return { actor };
      },
      run: (ctx, args, opts, io, prepared) => {
        const cleared = opts['dry-run'] ? shadowStats(ctx) : clearShadow({ ...ctx, actor: prepared.actor }, prepared);
        const { blobs, bytes } = cleared;
        const unit = `${blobs} ${blobs === 1 ? 'blob' : 'blobs'} (${bytes} ${bytes === 1 ? 'byte' : 'bytes'})`;
        const text = opts['dry-run'] ? `${unit} to clear (dry-run).` : `Cleared ${unit}.`;
        return { data: opts.json ? cleared : text };
      },
    },
  ];
}
