// The Settings page's data and its write routes (spec §6). The shared checks of every write (rate, content type,
// body size, CSRF token) live in writes.mjs; a route here checks only its own fields.
import { createHmac } from 'node:crypto';
import { CairnError } from '../core/errors.mjs';
import { commands } from '../cli/registry.mjs';
import { installedAgentSkills, packageVersion, refreshAgentSkill, refreshAgentSkills, skillsFingerprint,
  TARGETS } from '../core/agent.mjs';
import { extensionNames, extensions as readExtensions, features, HOME_PROJECTS_MAX } from '../core/config.mjs';
import { clearShadow, LANGUAGES, previewConfig, readSettings, setConfig, setFeature, setHomeProjects,
  setLanguage } from '../core/settings.mjs';
import { SEVERITIES } from '../core/rules.mjs';
import { normalizeId } from '../core/ids.mjs';
import * as entity from '../core/entity.mjs';
import { cookieName, csrfToken, readCookie } from './session.mjs';
import { BODY_LIMIT, createWrites } from './writes.mjs';
import { backupFailureReason } from './updates.mjs';
import { useLanguage } from '../src/i18n/index.mjs';

export { BODY_LIMIT };
export const FEATURES = Object.freeze(['changeTrail', 'changeContent', 'liveUpdates', 'mentions', 'updateCheck']);
const REVISION = /^[0-9a-f]{16}$/u;
const settingsBack = (section) => ({ href: `/settings#settings-${section}`, label: 'settings.back' });
const HOME = Object.freeze({ href: '/', label: 'error.home' });
// The Home project picker sends `listed:<id>=1` for every project it offers and `project:<id>=on` for each ticked one
// (the form layer refuses repeated names, so each project has its own field names).
const PROJECT_FIELD = /^(listed|project):(.+)$/u;
const BAD = Object.freeze({ status: 400, title: 'write.badRequestTitle', message: 'write.badRequest' });

const backupRefusal = (reason) => ({ status: 503, title: 'settings.updates',
  message: `settings.updates.backup.${reason}`, headers: { 'X-Cairn-Refused': `backup-${reason}` } });

const only = (values, names) => Object.keys(values).every((name) => names.includes(name));
/** Exactly these fields, no more and no fewer. */
const exactly = (values, names) => Object.keys(values).length === names.length && only(values, names);
// One pattern for every column action. A hand-written key longer than 64 characters cannot be edited from the web.
const COLUMN_PATH = /^\/settings\/board\/columns\/(?<key>[a-z][a-z0-9-]{0,63})\/(?<action>label|hidden|up|down)$/u;
const COLUMN_KEY = /^[a-z][a-z0-9-]{0,63}$/u;
const MINUTES = /^[1-9][0-9]{0,3}$/u;
const DAYS = /^[0-9]{1,3}$/u;
// A submitted label longer than this is refused as a malformed request; the core's own limit is far lower.
const LABEL_FIELD_MAX = 200;
const BOARD_SAVED = '/settings?saved=board#settings-board';
const AGENTS_SAVED = '/settings?saved=agents#settings-agents';
const HOME_SAVED = '/settings?saved=home#settings-home';
const WIKI_SAVED = '/settings?saved=wiki#settings-wiki';
const WIKI_DAYS = /^[0-9]{1,4}$/u;
// One form per write rule; `default` clears the stored severity so the rule's default applies again.
const RULE_PATH = /^\/settings\/wiki\/rules\/(?<name>required|sources|links|filename)$/u;
const RULE_CHOICES = Object.freeze(['default', 'error', 'warn', 'off']);
// A project id submitted by the web is at most this long; the core's own id pattern is stricter.
const PROJECT_FIELD_MAX = 64;
const refused = (message) => Object.freeze({ status: 400, title: 'write.badRequestTitle', message });
// The core's fixed reason codes for a refused board write. Only these keys ever reach the page; the core's message
// and the submitted value never do.
const BOARD_REASONS = Object.freeze({
  label_empty: refused('settings.board.labelEmpty'),
  label_long: refused('settings.board.labelLong'),
  label_chars: refused('settings.board.labelChars'),
  label_duplicate: refused('settings.board.labelDuplicate'),
  role_first_hidden: refused('settings.board.roleFirstHidden'),
  lease_range: refused('settings.board.leaseRange'),
  column_unknown: BAD,
  move_edge: BAD,
  order_mismatch: BAD,
});

/** Settings wording for the core errors a settings write can meet; anything else falls to the shared pages. */
function failure(error) {
  if (error.code === 'conflict') return { status: 409, title: 'settings.conflictTitle', message: 'settings.conflict' };
  if (error.code === 'locked') {
    return { status: 503, title: 'settings.busyTitle', message: 'settings.busy', headers: { 'Retry-After': '1' } };
  }
  if (error.code === 'validation' || error.code === 'format_too_new' || error.code === 'not_found') {
    return { status: 409, title: 'settings.invalidTitle', message: 'settings.invalidWrite' };
  }
  return null;
}

function skillFailure(error) {
  if (error.code === 'conflict') {
    return { status: 409, title: 'settings.updates', message: 'settings.versions.changed' };
  }
  if (error.code === 'not_found') return refused('settings.versions.missing');
  if (error.code === 'unsafe_path') return refused('settings.versions.unsafe');
  if (error.code === 'usage') return refused('settings.versions.unstable');
  if (error.details?.reason === 'cli_missing') return refused('settings.versions.build');
  if (error.code === 'validation') return refused('settings.versions.failed');
  return failure(error);
}

/** A board write's refusal: a known reason code first, then the settings wording above. */
function boardFailure(error) {
  const reason = error.code === 'validation' ? error.details?.reason : undefined;
  if (typeof reason === 'string' && Object.hasOwn(BOARD_REASONS, reason)) return BOARD_REASONS[reason];
  return failure(error);
}

// The core's fixed reason codes for a refused project choice; the submitted id and the core's message never reach
// the page.
const PROJECT_REASONS = Object.freeze({
  project_invalid: refused('settings.projectInvalid'),
  project_unknown: refused('settings.projectUnknown'),
  featured_is_agents: refused('settings.featuredIsAgents'),
});

/** A project choice's refusal: a known reason code first, then the settings wording above. */
function projectFailure(error) {
  const reason = error.code === 'validation' ? error.details?.reason : undefined;
  if (typeof reason === 'string' && Object.hasOwn(PROJECT_REASONS, reason)) return PROJECT_REASONS[reason];
  return failure(error);
}

// The core's reason codes for a refused archive or stale day count; neither the submitted value nor the core's
// message reaches the page.
const ARCHIVE_REASONS = Object.freeze({ archive_days_range: refused('settings.agents.archiveDaysRange'),
  stale_days_range: refused('settings.agents.staleDaysRange') });

/** An archive or stale day count's refusal: the known reason code first, then the settings wording above. */
function archiveFailure(error) {
  const reason = error.code === 'validation' ? error.details?.reason : undefined;
  if (typeof reason === 'string' && Object.hasOwn(ARCHIVE_REASONS, reason)) return ARCHIVE_REASONS[reason];
  return failure(error);
}

// The core's reason code for a refused wiki stale day count; the submitted value never reaches the page.
const WIKI_REASONS = Object.freeze({ wiki_stale_days_range: refused('settings.wiki.staleDaysRange') });

/** A wiki check setting's refusal: the known reason code first, then the settings wording above. */
function wikiFailure(error) {
  const reason = error.code === 'validation' ? error.details?.reason : undefined;
  if (typeof reason === 'string' && Object.hasOwn(WIKI_REASONS, reason)) return WIKI_REASONS[reason];
  return failure(error);
}

/** The project a form names: `null` for an empty choice, its normalized id, or `undefined` when it is not an id. */
function projectChoice(project) {
  if (project === '') return null;
  if (typeof project !== 'string' || [...project].length > PROJECT_FIELD_MAX) return undefined;
  return normalizeId(project) ?? undefined;
}

/** What one column action asks of the core, or null when its fields are not exactly the expected ones. */
function columnChange(key, action, values) {
  if (action === 'label') {
    if (!exactly(values, ['label', 'revision']) || [...values.label].length > LABEL_FIELD_MAX) return null;
    return { labels: { [key]: values.label } };
  }
  if (action === 'hidden') {
    if (!exactly(values, ['value', 'revision']) || !['on', 'off'].includes(values.value)) return null;
    return { hidden: { [key]: values.value === 'on' } };
  }
  if (!exactly(values, ['revision'])) return null;
  return { move: { key, by: action === 'up' ? -1 : 1 } };
}

/** Whether the writer would accept these column changes on `config`; only its own refusals count as no. */
function allowed(config, columns) {
  try {
    previewConfig(config, { columns });
    return true;
  } catch (error) {
    if (error instanceof CairnError && error.code === 'validation') return false;
    throw error;
  }
}

/** The Board card's rows: each column with the actions the writer would accept right now. */
function boardColumns(config, columns) {
  return columns.map((column) => {
    const editable = COLUMN_KEY.test(column.key);
    const can = (change) => editable && allowed(config, change);
    return { ...column, editable,
      canToggle: can({ hidden: { [column.key]: !column.hidden } }),
      canUp: can({ move: { key: column.key, by: -1 } }),
      canDown: can({ move: { key: column.key, by: 1 } }) };
  });
}

// The Home picker's title order: numeric and case-insensitive, ties by path.
const titles = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
const titleOrder = (a, b) => titles.compare(a.title, b.title) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/**
 * Whether a project with exactly this id exists, of any status, the rule the core writer uses: a title or alias match
 * does not count. Only a missing or ambiguous project counts as no.
 */
function exists(ctx, id) {
  try {
    return normalizeId(entity.resolve(ctx, 'project', id).id) === id;
  } catch (error) {
    if (error instanceof CairnError && (error.code === 'not_found' || error.code === 'validation')) return false;
    throw error;
  }
}

/**
 * @param {{ key: Buffer, port: number, open: () => any, openWrite: () => any,
 *   updates?: ReturnType<typeof import('./updates.mjs').createUpdates>,
 *   home?: string, now?: () => number, limit?: number, switchLanguage?: (language: string) => void }} options
 * `switchLanguage` moves the running interface to a saved language; the default sets it for the whole process.
 * `open` returns a read context, `openWrite` a write context acting as the web owner; both may throw.
 * `routes` goes into the server's write table; `handle` serves them alone (tests, or a server with no other writes).
 */
export function createSettings({ key, port, open, openWrite, home, updates, now = Date.now, limit = 5,
  switchLanguage = useLanguage }) {
  const name = cookieName(port);
  const routes = [
    { path: '/settings/updates/check', form: 'settings', back: settingsBack('updates'), failure,
      async run({ values }) {
        if (!exactly(values, []) || !updates || !features(open().config).updateCheck) return BAD;
        await updates.check();
        return '/settings#settings-updates';
      } },
    { path: '/settings/updates/skill', form: 'settings', back: settingsBack('updates'), failure: skillFailure,
      run({ values }) {
        const { target, fingerprint, confirm } = values;
        const confirmed = confirm === 'yes';
        if (!exactly(values, confirmed ? ['target', 'fingerprint', 'confirm'] : ['target', 'fingerprint'])
          || !/^[0-9a-f]{64}$/u.test(fingerprint)) return BAD;
        if (!Object.hasOwn(TARGETS, target)) return refused('settings.versions.target');
        const result = refreshAgentSkill({ home, target, fingerprint, confirmed, commands,
          features: features(open().config) });
        if (result === 'confirm') return `/settings?confirmSkill=${fingerprint}#settings-updates`;
        return '/settings?saved=updates#settings-updates';
      } },
    // Refresh all: edited or unsealed skills are left for a second, confirmed form that names them.
    { path: '/settings/updates/skills', form: 'settings', back: settingsBack('updates'), failure: skillFailure,
      run({ values }) {
        const confirmed = values.confirm === 'yes';
        if (!exactly(values, confirmed ? ['fingerprint', 'confirm'] : ['fingerprint'])
          || !/^[0-9a-f]{64}$/u.test(values.fingerprint)) return BAD;
        const { failed, remaining } = refreshAgentSkills({ home, fingerprint: values.fingerprint, confirmed, commands,
          features: features(open().config) });
        const query = new URLSearchParams();
        if (failed.length) query.set('failedSkills', failed.join(','));
        const edited = remaining.filter(({ refresh }) => refresh === 'agent-install');
        if (!confirmed && edited.length) {
          if (remaining.length > 1) query.set('confirmSkills', skillsFingerprint(remaining));
          else query.set('confirmSkill', edited[0].fingerprint);
        } else if (!failed.length) query.set('saved', 'updates');
        return `/settings?${query}#settings-updates`;
      } },
    { path: '/settings/updates/install', form: 'settings', back: settingsBack('updates'), failure,
      run({ values }) {
        if (!exactly(values, [])) return BAD;
        const refused = { status: 409, title: 'settings.updates', message: 'settings.updates.refused' };
        if (!updates?.pending(open().config)) return refused;
        let ctx;
        try { ctx = openWrite(); } catch (error) { return backupRefusal(backupFailureReason(error)); }
        const { backup, afterFinish } = updates.request(ctx);
        if (backup) return backupRefusal(backup);
        if (!afterFinish) return refused;
        return { status: 202, title: 'settings.updates', message: 'settings.updates.updating', afterFinish };
      } },
    { path: '/settings/feature', form: 'settings', back: settingsBack('features'), failure,
      run({ values }) {
        if (!only(values, ['name', 'value', 'revision']) || Object.keys(values).length !== 3
          || !FEATURES.includes(values.name) || !['on', 'off'].includes(values.value)
          || !REVISION.test(values.revision)) return BAD;
        setFeature(openWrite(), { name: values.name, value: values.value === 'on',
          expectedRevision: values.revision, actor: 'web:owner' });
        return `/settings?saved=${values.name}`;
      } },
    { path: '/settings/extension', form: 'settings', back: settingsBack('extensions'), failure,
      run({ values }) {
        if (!exactly(values, ['name', 'value', 'revision']) || !extensionNames.includes(values.name)
          || !['on', 'off'].includes(values.value) || !REVISION.test(values.revision)) return BAD;
        setConfig(openWrite(), { changes: { extensions: { [values.name]: values.value === 'on' } },
          expectedRevision: values.revision, actor: 'web:owner' });
        return `/settings?saved=extension-${values.name}`;
      } },
    { path: '/settings/language', form: 'settings', back: settingsBack('language'), failure,
      run({ values }) {
        if (!only(values, ['language', 'revision']) || Object.keys(values).length !== 2
          || !LANGUAGES.includes(values.language) || !REVISION.test(values.revision)) return BAD;
        setLanguage(openWrite(), { language: values.language, expectedRevision: values.revision,
          actor: 'web:owner' });
        // Pages, write messages and the built app read the language from the process on every request, so the
        // next page is already in it. Also after an unchanged save: a CLI or hand edit may have left the running
        // interface behind the file.
        switchLanguage(values.language);
        return '/settings?saved=language';
      } },
    { path: '/settings/home-projects', form: 'home-projects', back: HOME, failure, bodyLimit: 16384,
      run({ values }) {
        const { revision, ...fields } = values;
        const listed = [], shown = [];
        for (const [field, value] of Object.entries(fields)) {
          const match = PROJECT_FIELD.exec(field);
          if (!match || normalizeId(match[2]) === null) return BAD;
          if (match[1] === 'listed' && value === '1') listed.push(match[2]);
          else if (match[1] === 'project' && value === 'on') shown.push(match[2]);
          else return BAD;
        }
        if (typeof revision !== 'string' || !REVISION.test(revision) || listed.length > HOME_PROJECTS_MAX
          || shown.some((id) => !listed.includes(id))) return BAD;
        setHomeProjects(openWrite(), { listed, shown, expectedRevision: revision, actor: 'web:owner' });
        return '/?saved=projects';
      } },
    { path: '/settings/clear-shadow', form: 'settings', back: settingsBack('danger'), failure,
      run({ values }) {
        if (!only(values, ['confirm']) || values.confirm !== 'yes') {
          return { ...BAD, message: 'settings.confirmMissing' };
        }
        clearShadow(openWrite(), { actor: 'web:owner' });
        return '/settings?saved=shadow';
      } },
    // The Board card: one small form per value, so a refused or conflicting save loses at most that one value.
    { path: COLUMN_PATH, form: 'settings', back: settingsBack('board'), failure: boardFailure,
      run({ values, params }) {
        const columns = columnChange(params.key, params.action, values);
        if (!columns || !REVISION.test(values.revision)) return BAD;
        setConfig(openWrite(), { changes: { columns }, expectedRevision: values.revision, actor: 'web:owner' });
        return BOARD_SAVED;
      } },
    { path: '/settings/board/lease', form: 'settings', back: settingsBack('agents'), failure: boardFailure,
      run({ values }) {
        if (!exactly(values, ['minutes', 'revision']) || !REVISION.test(values.revision)) return BAD;
        if (!MINUTES.test(values.minutes)) return BOARD_REASONS.lease_range;
        setConfig(openWrite(), { changes: { leaseMinutes: Number(values.minutes) }, expectedRevision: values.revision,
          actor: 'web:owner' });
        return AGENTS_SAVED;
      } },
    { path: '/settings/agents/archive-days', form: 'settings', back: settingsBack('agents'), failure: archiveFailure,
      run({ values }) {
        if (!exactly(values, ['days', 'revision']) || !REVISION.test(values.revision)) return BAD;
        if (!DAYS.test(values.days)) return ARCHIVE_REASONS.archive_days_range;
        setConfig(openWrite(), { changes: { agentsArchiveDays: Number(values.days) },
          expectedRevision: values.revision, actor: 'web:owner' });
        return AGENTS_SAVED;
      } },
    { path: '/settings/agents/stale-days', form: 'settings', back: settingsBack('agents'), failure: archiveFailure,
      run({ values }) {
        if (!exactly(values, ['days', 'revision']) || !REVISION.test(values.revision)) return BAD;
        if (!DAYS.test(values.days)) return ARCHIVE_REASONS.stale_days_range;
        setConfig(openWrite(), { changes: { agentsStaleDays: Number(values.days) },
          expectedRevision: values.revision, actor: 'web:owner' });
        return AGENTS_SAVED;
      } },
    // The Wiki checks card: the stale page days and one form per write rule.
    { path: '/settings/wiki/stale-days', form: 'settings', back: settingsBack('wiki'), failure: wikiFailure,
      run({ values }) {
        if (!exactly(values, ['days', 'revision']) || !REVISION.test(values.revision)) return BAD;
        if (!WIKI_DAYS.test(values.days)) return WIKI_REASONS.wiki_stale_days_range;
        setConfig(openWrite(), { changes: { wikiStaleDays: Number(values.days) },
          expectedRevision: values.revision, actor: 'web:owner' });
        return WIKI_SAVED;
      } },
    { path: '/settings/wiki/lint/secret_text', form: 'settings', back: settingsBack('wiki'), failure: wikiFailure,
      run({ values }) {
        if (!exactly(values, ['severity', 'revision']) || !REVISION.test(values.revision)
          || (values.severity !== 'default' && !SEVERITIES.includes(values.severity))) return BAD;
        setConfig(openWrite(), { changes: { wikiSecretText: values.severity === 'default' ? null : values.severity },
          expectedRevision: values.revision, actor: 'web:owner' });
        return WIKI_SAVED;
      } },
    { path: RULE_PATH, form: 'settings', back: settingsBack('wiki'), failure: wikiFailure,
      run({ values, params }) {
        if (!exactly(values, ['severity', 'revision']) || !REVISION.test(values.revision)
          || !RULE_CHOICES.includes(values.severity)) return BAD;
        const severity = values.severity === 'default' ? null : values.severity;
        setConfig(openWrite(), { changes: { wikiRules: { [params.name]: severity } },
          expectedRevision: values.revision, actor: 'web:owner' });
        return WIKI_SAVED;
      } },
    // The Agents and Home project cards: one value each, an empty `project` clears it.
    ...[['/settings/agents/project', 'agentsProject', 'agents', AGENTS_SAVED],
      ['/settings/home/featured', 'featuredProject', 'home', HOME_SAVED]].map(([path, field, section, saved]) => ({
      path, form: 'settings', back: settingsBack(section), failure: projectFailure,
      run({ values }) {
        if (!exactly(values, ['project', 'revision']) || !REVISION.test(values.revision)) return BAD;
        const project = projectChoice(values.project);
        if (project === undefined) return PROJECT_REASONS.project_invalid;
        setConfig(openWrite(), { changes: { [field]: project }, expectedRevision: values.revision,
          actor: 'web:owner' });
        return saved;
      } })),
  ];
  const { handle } = createWrites({ key, port, routes, now, limit });

  /** What the Settings page shows. `cookie` is the request's Cookie header; the token only ever goes to its owner. */
  function view(cookieHeader, { showResult = true } = {}) {
    const session = readCookie(cookieHeader ?? undefined, name);
    const csrf = session ? csrfToken(key, port, session) : '';
    const invalid = (error) => ({ state: 'invalid', detail: error.message, csrf });
    let settings, columns, projects, agentsProject, featuredProject;
    try {
      const ctx = open();
      settings = readSettings(ctx);
      // `readSettings` leaves the configuration it read in `ctx.config`, the one `settings.revision` names.
      columns = boardColumns(ctx.config, settings.columns);
      // Active projects one can choose, in the Home picker's title order (the agents project included). Only a
      // canonical id can be stored, so a project with another id or none is left out; a stored project that is not
      // active stays in the list so the page can show it selected.
      const kept = new Set([settings.agentsProject, settings.featuredProject]);
      projects = entity.list(ctx, 'project')
        .filter((item) => item.id !== null && normalizeId(item.id) === item.id
          && (item.data.status === undefined || item.data.status === 'active' || kept.has(item.id)))
        .sort(titleOrder).map((item) => ({ id: item.id, title: item.title }));
      const stored = (id) => ({ id, missing: id !== null && !exists(ctx, id) });
      agentsProject = stored(settings.agentsProject);
      featuredProject = stored(settings.featuredProject);
    } catch (error) {
      if (error instanceof CairnError) {
        if (error.code === 'locked') return { state: 'busy', csrf };
        const badConfig = error.code === 'validation' && /^Invalid configuration/u.test(error.message);
        if (error.code === 'format_too_new' || badConfig) return invalid(error);
        if (error.code === 'validation' || error.code === 'not_found') return { state: 'notReady', csrf };
      }
      console.error(error);
      return { state: 'error', csrf };
    }
    // `columns`: `{ key, label, role, hidden, editable, canToggle, canUp, canDown }` per column, in board order; a
    // form is drawn only for an action whose flag is true. `leaseMinutes`, `agentsArchiveDays`, `agentsStaleDays`,
    // `wikiStaleDays` and `wikiRules` come with the rest of `settings`.
    // `projects`: `{ id, title }` of the active projects one can choose, plus a stored one that
    // is not active. `agentsProject` and `featuredProject`:
    // `{ id, missing }`, the stored id (or null) and whether no such project exists. `featuredOptions`: `projects`
    // without the agents project, which Home never features.
    const skills = installedAgentSkills(home, { fingerprint: true });
    return { state: 'ready', csrf, ...settings, columns, projects, agentsProject, featuredProject,
      updates: updates?.view(settings, showResult) ?? { running: packageVersion },
      agentSkills: skills.map(({ target, installed, current, refresh, fingerprint }) => ({
        target, version: installed, outdated: installed !== current, ...(refresh ? { refresh, fingerprint } : {}),
      })),
      skillsFingerprint: skillsFingerprint(skills),
      featuredOptions: projects.filter((item) => normalizeId(item.id) !== agentsProject.id) };
  }

  /** What the Home project picker needs to post: the CSRF token for this cookie and the config revision, or null. */
  function homeForm(cookieHeader) {
    const session = readCookie(cookieHeader ?? undefined, name);
    if (!session) return null;
    try {
      return { csrf: csrfToken(key, port, session, 'home-projects'),
        revision: readSettings(open(), { stats: false }).revision };
    } catch { return null; }
  }

  /** Whether pages load the live-update script; unreadable settings keep the default (on). */
  function liveUpdates() {
    try { return features(open().config).liveUpdates; } catch { return true; }
  }

  function extensions() {
    try { return readExtensions(open().config); } catch { return readExtensions({}); }
  }

  function focusWorkspace() {
    try {
      const ctx = open();
      const scope = createHmac('sha256', key).update('pomodoro:v1|' + ctx.root).digest('hex');
      return { enabled: readExtensions(ctx.config).focusWorkspace, scope };
    } catch { return { enabled: false, scope: '' }; }
  }

  return { handle, routes, view, homeForm, liveUpdates, extensions, focusWorkspace };
}
