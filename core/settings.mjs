import { randomBytes } from 'node:crypto';
import * as fs from './fsx.mjs';
import {
  extensionNames, extensions, features, lessonsMode, validate, HOME_PROJECTS_MAX, LESSON_MODES,
} from './config.mjs';
import { normalizeId } from './ids.mjs';
import { resolve as resolveEntity } from './entity.mjs';
import { CairnError } from './errors.mjs';
import { checkedPath, readChecked } from './paths.mjs';
import { withLock } from './lock.mjs';
import { appendEvent, readEvents } from './events.mjs';
import { clearExternalHistory, revision } from './store.mjs';
import { clearShadowBlobs, shadowStats, withShadow } from './shadow.mjs';
import { foldTr, oneLine, stripHidden } from './text.mjs';
import { documentSources, validFolder, validName, DOCUMENT_LIMITS } from './documents.mjs';
import { filenameDefault, RULE_NAMES, RULE_SEVERITIES, SECRET_TEXT_DEFAULT, SEVERITIES,
  WIKI_STALE_DAYS_DEFAULT } from './rules.mjs';
import { resolveSchema } from './schema.mjs';

export const LANGUAGES = Object.freeze(['tr', 'en']);
/** Limits the guarded writer enforces; `validate` stays looser, so a hand-written file still loads. */
export const CONFIG_LIMITS = Object.freeze({ labelMax: 40, leaseMin: 5, leaseMax: 1440 });
/** The most days `agents.archiveAfterDays` and `agents.staleAfterDays` may hold. */
export const ARCHIVE_DAYS_MAX = 365;
/** `agents.staleAfterDays` when it is not stored: doing cards untouched this long are listed in the context pack. */
export const STALE_DAYS_DEFAULT = 7;
/** The most days `lint.staleDays` may hold when it is set from the web or the CLI (0 turns `stale` off). */
export const WIKI_STALE_DAYS_MAX = 3650;
const configPath = '.cairn/config.json';
const statePath = '.cairn/settings-state.json';
const configEvent = (event) => ['config.change', 'config.external'].includes(event.op);
const validTime = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value));
const validActor = (value) => value === null || typeof value === 'string';
const digestPattern = /^[0-9a-f]{16}$/u;
const plain = (value) => value !== null && typeof value === 'object'
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
// The audited field names, sorted: events, the pending record and the stored digests all use exactly these.
const FIELD_NAMES = Object.freeze(['agents.archiveAfterDays', 'agents.project', 'agents.staleAfterDays',
  'columns.hidden', 'columns.label', 'columns.order', 'documents', 'extensions', 'home.featuredProject',
  'home.hiddenProjects', 'language', 'leaseMinutes', 'lessons.mode', 'lint.secret_text', 'lint.staleDays', 'rules']);
const ROLES = ['todo', 'doing', 'done'];

// The raw stored value of a project setting (`agents.project`, `home.featuredProject`), null when absent or when the
// section is not a plain object.
const storedProject = (config, section, property) => plain(config[section]) ? config[section][property] ?? null : null;
// The digest view of a project setting: a present property keeps its raw value (even null or a malformed one), an
// absent one is null, so clearing any present value is a reported change.
const projectView = (config, section, property) => plain(config[section]) && Object.hasOwn(config[section], property)
  ? ['set', config[section][property]] : null;

const validArchiveDays = (value) => Number.isInteger(value) && value >= 0 && value <= ARCHIVE_DAYS_MAX;
/** The stored `agents.archiveAfterDays` when it is an integer from 0 to 365, else 0 (off). */
export const archiveDays = (config) => {
  const value = storedProject(config, 'agents', 'archiveAfterDays');
  return validArchiveDays(value) ? value : 0;
};

/** The stored `agents.staleAfterDays` when it is an integer from 0 to 365 (0 is off), else the default 7. */
export const staleDays = (config) => {
  const value = storedProject(config, 'agents', 'staleAfterDays');
  return validArchiveDays(value) ? value : STALE_DAYS_DEFAULT;
};

/** The stored `lint.staleDays` when it is a whole number of 0 or more (0 is off), else the default 180. */
export const wikiStaleDays = (config) => {
  const value = storedProject(config, 'lint', 'staleDays');
  return Number.isSafeInteger(value) && value >= 0 ? value : WIKI_STALE_DAYS_DEFAULT;
};

/** The severity a write rule has when `rules` does not set it: `filename` follows the schema, the rest warn. */
const ruleDefault = (config, name) => name === 'filename' ? filenameDefault(resolveSchema(config)) : 'warn';

/**
 * Each write rule (wiki spec §10) in a fixed order: its stored severity (null when `rules` does not set it), the
 * severity in effect and the default it falls back to.
 * @returns {{ name: string, stored: string | null, severity: string, default: string }[]}
 */
export const wikiRules = (config) => RULE_NAMES.map((name) => {
  const value = plain(config.rules) && Object.hasOwn(config.rules, name) ? config.rules[name] : null;
  const stored = RULE_SEVERITIES.includes(value) ? value : null;
  const fallback = ruleDefault(config, name);
  return { name, stored, severity: stored ?? fallback, default: fallback };
});

/** A 16-digit digest per audited field name; values never leave this module, only the names of changed fields do. */
function digests(config) {
  const { columns, home } = config;
  // Keep the original one-key digest until an additional extension is enabled.
  const enabled = Object.entries(extensions(config)).filter(([name, value]) => name === 'pomodoro' || value);
  const views = {
    'agents.archiveAfterDays': projectView(config, 'agents', 'archiveAfterDays'),
    'agents.project': projectView(config, 'agents', 'project'),
    'agents.staleAfterDays': projectView(config, 'agents', 'staleAfterDays'),
    'columns.hidden': columns.filter((column) => column.hidden === true).map((column) => column.key).sort(),
    'columns.label': columns.map((column) => [column.key, column.label]).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0),
    'columns.order': columns.map((column) => column.key),
    documents: documentSources(config).map(({ kind, name, folder }) => [kind, name, folder]),
    extensions: Object.fromEntries(enabled),
    'home.featuredProject': projectView(config, 'home', 'featuredProject'),
    'home.hiddenProjects': home && typeof home === 'object' && !Array.isArray(home) ? home.hiddenProjects ?? [] : [],
    language: config.language,
    leaseMinutes: config.leaseMinutes,
    'lessons.mode': projectView(config, 'lessons', 'mode'),
    'lint.secret_text': projectView(config, 'lint', 'secret_text'),
    'lint.staleDays': projectView(config, 'lint', 'staleDays'),
    rules: plain(config.rules) ? Object.entries(config.rules).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      : config.rules ?? null,
  };
  return Object.fromEntries(FIELD_NAMES.map((name) => [name, revision(JSON.stringify(views[name]))]));
}

const validDigests = (value) => plain(value) && Object.values(value)
  .every((digest) => typeof digest === 'string' && digestPattern.test(digest));

const validPending = (item) => item === undefined || item === null || (plain(item)
  && typeof item.tx === 'string' && item.tx.length > 0 && validTime(item.ts) && validActor(item.actor)
  && Array.isArray(item.fields) && item.fields.length > 0
  && item.fields.every((name) => typeof name === 'string' && name.length > 0)
  && typeof item.rev === 'string' && digestPattern.test(item.rev) && validDigests(item.digests));

function lastChange(item) {
  return item ? { ts: item.ts, actor: item.actor,
    ...(item.feature === undefined ? { changed: item.changed } : { feature: item.feature }), after: item.after } : null;
}

function validChange(item) {
  if (item === null) return true;
  if (!item || !validTime(item.ts) || !validActor(item.actor)) return false;
  const known = (name) => typeof name === 'string' && Object.hasOwn(features({}), name);
  return item.feature !== undefined ? known(item.feature) && typeof item.after === 'boolean'
    : Array.isArray(item.changed) && item.changed.length > 0 && item.after
      && Object.keys(item.after).length === item.changed.length
      && item.changed.every((name) => known(name) && typeof item.after[name] === 'boolean');
}

const validGap = (gap) => gap === null || (gap && typeof gap.tx === 'string' && gap.tx.length > 0
  && validTime(gap.from) && validTime(gap.to) && validActor(gap.actor));

function writeState(ctx, state) {
  fs.writeFileAtomic(checkedPath(ctx.root, statePath), JSON.stringify(state) + '\n');
}

function readState(ctx, persist = true) {
  const text = readChecked(ctx.root, statePath, 'utf8');
  if (text !== null) {
    try {
      const state = JSON.parse(text);
      if (state?.v === 1 && (state.rev === null
        || (typeof state.rev === 'string' && /^[0-9a-f]{16}$/u.test(state.rev)))
        && plain(state.features)
        && Object.keys(features({})).every((name) => name === 'updateCheck' || Object.hasOwn(state.features, name))
        && typeof state.trailPending === 'boolean'
        && validChange(state.lastChange) && validGap(state.gapPending) && validGap(state.lastGap)
        && (state.trailOffSince === undefined || state.trailOffSince === null || validTime(state.trailOffSince))
        && (state.fields === undefined || validDigests(state.fields)) && validPending(state.pending)) {
        // Older snapshots and events predate updateCheck. Compare the effective defaults on both sides.
        state.features = features({ features: state.features });
        return state;
      }
    } catch { /* Rebuild a malformed state from the durable events once. */ }
    ctx.warnings ??= [];
    if (!ctx.warnings.includes('settings_state_rebuilt')) ctx.warnings.push('settings_state_rebuilt');
  }
  // `rev` and `features` come from the last configuration event of any shape; `lastChange` only from one that names
  // a feature. Field digests cannot be rebuilt from events (they carry no values): `drift` baselines them from disk.
  const events = readEvents(ctx), last = events.findLast(configEvent);
  // The revision also follows the retired `config.language` and `config.home` events, so a folder written by an
  // earlier version still proves which file content was last recorded.
  const lastRevision = events.findLast((item) => configEvent(item)
    || ['config.language', 'config.home'].includes(item.op));
  const lastFeature = events.findLast((item) => (item.op === 'config.change' && item.feature !== undefined)
    || (item.op === 'config.external' && Array.isArray(item.changed) && item.changed.length > 0));
  const disabled = events.findLast((item) => (item.op === 'config.change'
    && item.feature === 'changeTrail' && item.after === false)
    || (item.op === 'config.external' && item.after?.changeTrail === false));
  const gap = events.findLast((item) => item.op === 'external.gap' && item.seq > (disabled?.seq ?? 0));
  const state = { v: 1, rev: lastRevision?.rev ?? null, features: features({ features: last?.features }),
    lastChange: lastChange(lastFeature), trailPending: Boolean(disabled), gapPending: null,
    trailOffSince: last?.features?.changeTrail === false ? disabled?.ts ?? null : null,
    lastGap: gap ? { tx: gap.tx, from: gap.from, to: gap.to, actor: gap.actor } : null };
  if (persist) writeState(ctx, state);
  return state;
}

function snapshot(ctx) {
  const bytes = readChecked(ctx.root, configPath);
  if (bytes === null) throw new CairnError('not_found', 'Configuration not found.');
  let config;
  try { config = JSON.parse(bytes.toString('utf8')); }
  catch { throw new CairnError('validation', 'Invalid configuration.'); }
  return { bytes, config: validate(config), rev: revision(bytes) };
}

function event(ctx, op, extra) {
  const item = { tx: `s-${ctx.clock.now().getTime().toString(36)}-${randomBytes(8).toString('hex')}`,
    ts: ctx.clock.now().toISOString(), actor: ctx.actor, op, target: configPath, rev: null, ...extra };
  appendEvent(ctx, item);
  return item;
}

function recordConfig(ctx, state, item) {
  if (state.features.changeTrail !== item.features.changeTrail) {
    state.trailPending = true;
    state.trailOffSince = item.features.changeTrail ? null : item.ts;
    if (!item.features.changeTrail) { state.lastGap = null; state.gapPending = null; }
  }
  Object.assign(state, { rev: item.rev, features: item.features, lastChange: lastChange(item) });
  writeState(ctx, state);
}

function locked(ctx, fn) {
  // Reads also audit manual edits; the caller's context mode still governs its other operations.
  const write = ctx.mode === 'write' ? ctx : { ...ctx, mode: 'write' };
  return withLock(write, '_config', () => {
    const disk = snapshot(write);
    write.config = disk.config;
    const result = fn(write, disk, readState(write));
    ctx.config = write.config;
    return result;
  });
}

function syncTrail(ctx, state) {
  if (!state.trailPending) return;
  return withShadow(ctx, (record, shadow) => {
    if (!state.features.changeTrail) {
      if (shadow.disabledSince === undefined) {
        shadow.disabledSince = state.trailOffSince ?? state.lastChange?.ts ?? ctx.clock.now().toISOString();
        record([]);
      }
    } else {
      const from = shadow.disabledSince ?? state.gapPending?.from;
      if (from !== undefined) {
        if (state.lastGap?.from !== from) {
          state.gapPending ??= { tx: `s-gap-${randomBytes(16).toString('hex')}`, from,
            to: ctx.clock.now().toISOString(), actor: ctx.actor };
          writeState(ctx, state);
          // Persist the transaction before appending so recovery uses appendEvent's bounded-tail deduplication.
          const gap = state.gapPending;
          event(ctx, 'external.gap', { ...gap, ts: gap.to });
          state.lastGap = gap;
          state.gapPending = null;
          writeState(ctx, state);
        }
        shadow.initialized = false;
        delete shadow.disabledSince;
        record([]);
      }
    }
    state.trailPending = false;
    writeState(ctx, state);
  }, { configLocked: true });
}

function syncPendingTrail(ctx, state, ignoreError) {
  if (!ignoreError) return syncTrail(ctx, state);
  try { syncTrail(ctx, state); } catch { /* Retry on subsequent read or checkConfigDrift. */ }
}

/** Finishes or drops the intent record of a `setConfig` write that did not reach its last step. */
function recoverPending(ctx, disk, state) {
  const { pending } = state;
  if (!pending) return;
  const now = digests(disk.config);
  // The write is on disk when the file is exactly the one it produced, or when each field it changed still holds the
  // value it wrote (a hand edit of other fields may have followed). A write that never landed holds the old values.
  const landed = disk.rev === pending.rev || pending.fields.every((name) => now[name] === pending.digests[name]);
  if (landed) {
    // `appendEvent` only deduplicates within the newest 64 KB, so this rare path looks through the whole log.
    if (!readEvents(ctx).some((item) => item.tx === pending.tx)) {
      event(ctx, 'config.change', { tx: pending.tx, ts: pending.ts, actor: pending.actor, rev: pending.rev,
        fields: pending.fields, features: state.features });
    }
    if (disk.rev === pending.rev) state.rev = pending.rev;
    // Only the written fields move on; anything else that differs is reported by the comparison in `drift`.
    state.fields = { ...state.fields,
      ...Object.fromEntries(pending.fields.map((name) => [name, pending.digests[name]])) };
  }
  delete state.pending;
  writeState(ctx, state);
}

function drift(ctx, disk, state, { ignoreTrailError = false, skipSync = false } = {}) {
  recoverPending(ctx, disk, state);
  const now = digests(disk.config);
  // A field name with no stored digest (a state written before this field was audited) is baselined silently.
  // That is only safe while the file is provably the one last recorded (`state.rev` is the revision of the last
  // configuration event, or the stored one) or no configuration event exists yet. Otherwise a hand edit or an
  // interrupted write may hide in the gap, and the event below names every field as possibly changed.
  const missing = FIELD_NAMES.filter((name) => state.fields?.[name] === undefined);
  const unknown = missing.length > 0 && state.rev !== null && state.rev !== disk.rev;
  if (missing.length) {
    state.fields = { ...state.fields, ...Object.fromEntries(missing.map((name) => [name, now[name]])) };
    if (!unknown) writeState(ctx, state);
  }
  if (!skipSync) syncPendingTrail(ctx, state, ignoreTrailError);
  if (state.rev === disk.rev) return false;
  const current = features(disk.config);
  const changed = Object.keys(current).filter((name) => state.features[name] !== current[name]);
  const fields = unknown ? [...FIELD_NAMES] : FIELD_NAMES.filter((name) => state.fields[name] !== now[name]);
  if (!changed.length && !fields.length) {
    state.rev = disk.rev;
    writeState(ctx, state);
    return false;
  }
  // One event for the whole hand edit: feature values as before, other fields by name only.
  const item = event(ctx, 'config.external', { actor: 'owner:external', rev: disk.rev,
    ...(changed.length ? { changed, after: Object.fromEntries(changed.map((name) => [name, current[name]])) } : {}),
    ...(fields.length ? { fields } : {}), ...(unknown ? { unknown: true } : {}), features: current });
  state.fields = { ...state.fields, ...now };
  if (changed.length) {
    recordConfig(ctx, state, item);
    if (!skipSync) syncPendingTrail(ctx, state, ignoreTrailError);
  } else {
    // `lastChange` keeps describing the last feature change.
    state.rev = disk.rev;
    writeState(ctx, state);
  }
  return true;
}

export function checkConfigDrift(ctx) {
  return locked(ctx, (write, disk, state) => drift(write, disk, state));
}

function featureHistory(state) {
  const last = state.lastChange;
  return { trailOffSince: state.features.changeTrail ? null : state.trailOffSince ?? null,
    lastChange: last ? { ts: last.ts, actor: last.actor,
      feature: last.feature ?? last.changed, after: last.after } : null };
}

/** Uses the loaded config and recorded history without auditing or persisting changes. */
export function readFeatureSettings(ctx) {
  return { features: features(ctx.config), ...featureHistory(readState(ctx, false)) };
}

/** @param {*} ctx @param {{ stats?: boolean }} [options] `stats: false` skips the shadow lock and manifest read. */
export function readSettings(ctx, { stats = true } = {}) {
  return locked(ctx, (write, disk, state) => {
    drift(write, disk, state, { ignoreTrailError: true, skipSync: !stats });
    return { features: features(disk.config), extensions: extensions(disk.config), language: disk.config.language,
      leaseMinutes: disk.config.leaseMinutes,
      agentsProject: normalizeId(storedProject(disk.config, 'agents', 'project')),
      featuredProject: normalizeId(storedProject(disk.config, 'home', 'featuredProject')),
      agentsArchiveDays: archiveDays(disk.config),
      agentsStaleDays: staleDays(disk.config),
      lessonsMode: lessonsMode(disk.config),
      wikiStaleDays: wikiStaleDays(disk.config),
      wikiRules: wikiRules(disk.config),
      wikiSecretText: { name: 'secret_text', stored: storedProject(disk.config, 'lint', 'secret_text'),
        default: SECRET_TEXT_DEFAULT },
      documents: documentSources(disk.config),
      columns: disk.config.columns
        .map(({ key, label, role, hidden }) => ({ key, label, role, hidden: hidden === true })),
      revision: disk.rev,
      shadow: stats ? withLock(write, '_shadow', () => shadowStats(write)) : null,
      ...featureHistory(state) };
  });
}

/** @param {*} ctx
 * @param {{ name: string, value: boolean, expectedRevision: string, actor?: string }} options */
export function setFeature(ctx, { name, value, expectedRevision, actor = ctx.actor }) {
  if (!Object.hasOwn(features({}), name) || typeof value !== 'boolean') {
    throw new CairnError('validation', 'Invalid feature name or value.');
  }
  return withLock(ctx, '_config', () => {
    const disk = snapshot(ctx);
    if (disk.rev !== expectedRevision) throw new CairnError('conflict', 'Configuration changed since it was read.');
    ctx.config = disk.config;
    const state = readState(ctx);
    drift(ctx, disk, state, { ignoreTrailError: true });
    const before = features(disk.config)[name];
    if (before === value) {
      if (state.trailPending && ctx.warnings && !ctx.warnings.includes('trail_sync_pending')) {
        ctx.warnings.push('trail_sync_pending');
      }
      return { changed: false, revision: disk.rev,
        ...(state.trailPending ? { warnings: ['trail_sync_pending'] } : {}) };
    }
    const config = validate({ ...disk.config, features: { ...disk.config.features, [name]: value } });
    const bytes = JSON.stringify(config, null, 2) + '\n';
    fs.writeFileAtomic(checkedPath(ctx.root, configPath), bytes, () => {
      if (!readChecked(ctx.root, configPath)?.equals(disk.bytes)) {
        throw new CairnError('conflict', 'Configuration changed during the write.');
      }
    });
    ctx.config = config;
    const rev = revision(bytes);
    recordConfig(ctx, state, event(ctx, 'config.change',
      { actor, feature: name, before, after: value, rev, features: features(config) }));
    try {
      syncTrail(ctx, state);
    } catch {
      if (ctx.warnings && !ctx.warnings.includes('trail_sync_pending')) ctx.warnings.push('trail_sync_pending');
      return { changed: true, revision: rev, warnings: ['trail_sync_pending'] };
    }
    return { changed: true, revision: rev };
  });
}

export function clearShadow(ctx, { actor = ctx.actor } = {}) {
  return withLock(ctx, '_config', () => {
    const disk = snapshot(ctx);
    ctx.config = disk.config;
    drift(ctx, disk, readState(ctx), { ignoreTrailError: true });
    return withLock(ctx, '_shadow', () => {
      const { blobs, bytes, manifestReset } = clearShadowBlobs(ctx);
      const historyCleared = clearExternalHistory(ctx);
      event(ctx, 'shadow.clear', { actor, blobs, bytes, historyCleared,
        ...(manifestReset ? { manifestReset: true } : {}) });
      return { blobs, bytes };
    });
  });
}

const refuse = (field, reason) => new CairnError('validation', `Invalid setting: ${field}`,
  reason ? { field, reason } : { field });

function parseColumns(input) {
  const bad = () => refuse('columns');
  // Every value is read once into a snapshot, which is then validated and used; getters cannot change it afterwards.
  const own = (value) => {
    if (!plain(value) || Reflect.ownKeys(value).some((name) => typeof name !== 'string')) throw bad();
    return Object.entries(value);
  };
  const top = new Map(own(input));
  if (!top.size || [...top.keys()].some((name) => !['labels', 'hidden', 'order', 'move'].includes(name))
    || (top.has('order') && top.has('move'))) throw bad();
  const pairs = (map, type) => {
    const entries = own(map);
    if (entries.some(([, value]) => typeof value !== type)) throw bad();
    return entries;
  };
  const value = {};
  if (top.has('labels')) value.labels = pairs(top.get('labels'), 'string');
  if (top.has('hidden')) value.hidden = pairs(top.get('hidden'), 'boolean');
  if (top.has('order')) {
    const order = top.get('order');
    if (!Array.isArray(order)) throw bad();
    value.order = [...order];
    if (value.order.some((key) => typeof key !== 'string')) throw bad();
  }
  if (top.has('move')) {
    const move = new Map(own(top.get('move')));
    const key = move.get('key'), by = move.get('by');
    if (move.size !== 2 || typeof key !== 'string' || ![-1, 1].includes(by)) throw bad();
    value.move = { key, by };
  }
  return value;
}

// Keys and roles never change here; each column object is copied by spread, so unknown properties and their order stay.
function applyColumns(config, { labels = [], hidden = [], order, move }) {
  let columns = config.columns.map((column) => ({ ...column }));
  const at = (key, field) => {
    const index = columns.findIndex((column) => column.key === key);
    if (index < 0) throw refuse(field, 'column_unknown');
    return index;
  };
  const renamed = [];
  for (const [key, input] of labels) {
    const index = at(key, 'columns.label');
    const raw = input.normalize('NFC'), label = raw.trim();
    // Rules bind only a label that really changes: an older label that breaks them does not block other writes.
    if (label === columns[index].label) continue;
    if (!label) throw refuse('columns.label', 'label_empty');
    // Checked before trimming, so a hidden or line-breaking character is refused rather than silently dropped.
    if (stripHidden(raw).removed > 0 || oneLine(raw) !== raw) throw refuse('columns.label', 'label_chars');
    if ([...label].length > CONFIG_LIMITS.labelMax) throw refuse('columns.label', 'label_long');
    columns[index].label = label;
    renamed.push(index);
  }
  for (const index of renamed) {
    const folded = foldTr(columns[index].label);
    if (columns.some((column, other) => other !== index && foldTr(column.label) === folded)) {
      throw refuse('columns.label', 'label_duplicate');
    }
  }
  for (const [key, value] of hidden) {
    const index = at(key, 'columns.hidden');
    if (value) columns[index].hidden = true;
    else delete columns[index].hidden;
  }
  if (order) {
    if (order.length !== columns.length || new Set(order).size !== order.length
      || order.some((key) => !columns.some((column) => column.key === key))) {
      throw refuse('columns.order', 'order_mismatch');
    }
    columns = order.map((key) => columns.find((column) => column.key === key));
  }
  if (move) {
    const index = at(move.key, 'columns.order'), target = index + move.by;
    if (target < 0 || target >= columns.length) throw refuse('columns.order', 'move_edge');
    [columns[index], columns[target]] = [columns[target], columns[index]];
  }
  return { ...config, columns };
}

function parseHomeProjects(input) {
  const invalid = () => new CairnError('validation', 'Invalid project list.', { field: 'home.hiddenProjects' });
  if (!plain(input) || Reflect.ownKeys(input).some((name) => !['listed', 'shown'].includes(/** @type {*} */ (name)))) {
    throw invalid();
  }
  const ids = (list) => Array.isArray(list) && list.length <= HOME_PROJECTS_MAX
    && list.every((id) => normalizeId(id) !== null) ? [...new Set(list.map(normalizeId))] : null;
  const offered = ids(input.listed), ticked = ids(input.shown);
  if (!offered || !ticked || ticked.some((id) => !offered.includes(id))) throw invalid();
  return { offered, ticked };
}

// `offered` are the projects the picker listed, `ticked` the shown ones; the rest of `offered` is hidden. Hidden ids
// the picker did not list stay hidden and projects never listed show, so `home.hiddenProjects` is all that is stored.
function applyHomeProjects(ctx, config, { offered, ticked }) {
  const home = config.home && typeof config.home === 'object' && !Array.isArray(config.home) ? config.home : {};
  const before = home.hiddenProjects ?? [];
  // Earlier hidden ids keep their order unless now ticked; newly hidden ones go last, so a resend is no change.
  // Ids that are not valid ids or name no project any more (a deleted one) are dropped, so the list cannot fill up.
  // A preview has no context to look projects up with and keeps every valid id.
  const exists = (id) => {
    if (!ctx) return true;
    try { resolveEntity(ctx, 'project', id); return true; } catch { return false; }
  };
  const kept = before.map(normalizeId)
    .filter((id) => id !== null && !ticked.includes(id) && (offered.includes(id) || exists(id)));
  const keptIds = new Set(kept);
  const hidden = [...new Set([...kept, ...offered.filter((id) => !ticked.includes(id) && !keptIds.has(id))])];
  if (JSON.stringify(before) === JSON.stringify(hidden)) return config;
  if (hidden.length > HOME_PROJECTS_MAX) {
    throw new CairnError('validation', 'Too many hidden projects.', { field: 'home.hiddenProjects' });
  }
  return { ...config, home: { ...home, hiddenProjects: hidden } };
}

// A project setting stored under `section.property`: `null` removes it, an id is checked against the project list
// (when there is a context) and stored in its normalized form. Everything else in the section stays as it is.
function projectField(field, section, property) {
  return Object.freeze({
    parse(input) {
      if (input === null) return null;
      const id = normalizeId(input);
      if (id === null) throw refuse(field, 'project_invalid');
      return id;
    },
    apply(ctx, config, id) {
      const current = plain(config[section]) ? config[section] : {};
      if (id === null) {
        if (!Object.hasOwn(current, property)) return config;
        const { [property]: removed, ...rest } = current;
        return { ...config, [section]: rest };
      }
      let stored = id;
      if (ctx) {
        // Only an exact id match counts: resolveEntity also matches titles and aliases, and a raw id that does not
        // normalize back to itself would later read as null.
        try { stored = normalizeId(resolveEntity(ctx, 'project', id).id); } catch (error) {
          if (error?.code !== 'not_found') throw error;
          stored = null;
        }
        if (stored !== id) throw refuse(field, 'project_unknown');
      }
      if (current[property] === stored) return config;
      return { ...config, [section]: { ...current, [property]: stored } };
    },
  });
}

// One document source (`documents.vaults.<name>` or `documents.repos.<owner/repo>`): a folder sets it, null removes it.
function parseDocumentSource(input) {
  if (!plain(input) || !['vault', 'repo'].includes(input.kind)) throw refuse('documents', 'document_kind');
  const field = input.kind === 'vault' ? 'vaults' : 'repos';
  const exactRemoval = field === 'vaults' && input.folder === null;
  const name = typeof input.name === 'string' && !exactRemoval ? input.name.normalize('NFC').trim() : input.name;
  if (!validName(field, name)) throw refuse('documents', 'document_name');
  const folder = input.folder === null ? null : typeof input.folder === 'string' ? input.folder.trim() : input.folder;
  if (folder !== null && !validFolder(folder)) throw refuse('documents', 'document_folder');
  return { field, name, folder };
}

function applyDocumentSource(ctx, config, { field, name, folder }) {
  const documents = plain(config.documents) ? config.documents : {};
  const current = plain(documents[field]) ? documents[field] : {};
  if (folder === null) {
    let key = name;
    if (!Object.hasOwn(current, key)) {
      const matches = Object.keys(current).filter((stored) => stored.normalize('NFC') === name.normalize('NFC'));
      if (matches.length !== 1) return config;
      [key] = matches;
    }
    const { [key]: removed, ...rest } = current;
    const next = { ...documents, [field]: rest };
    if (!Object.keys(rest).length) delete next[field];
    if (!Object.keys(next).length) {
      const { documents: gone, ...without } = config;
      return without;
    }
    return { ...config, documents: next };
  }
  if (current[name] === folder) return config;
  if (!Object.hasOwn(current, name) && documentSources(config).length >= DOCUMENT_LIMITS.sources) {
    throw refuse('documents', 'document_limit');
  }
  return { ...config, documents: { ...documents, [field]: { ...current, [name]: folder } } };
}

// The only fields `setConfig` writes. `parse` is pure and runs outside the lock; `apply` runs under it and returns a
// new configuration without touching its input.
const FIELDS = Object.freeze({
  extensions: Object.freeze({
    parse(input) {
      if (!plain(input)) throw refuse('extensions');
      const entries = Reflect.ownKeys(input).map((name) => [name, input[name]]);
      if (entries.some(([name, value]) => !extensionNames.includes(name) || typeof value !== 'boolean')) {
        throw refuse('extensions');
      }
      return Object.fromEntries(entries);
    },
    apply: (ctx, config, values) => ({ ...config, extensions: { ...config.extensions, ...values } }),
  }),
  language: Object.freeze({
    parse(input) {
      if (!LANGUAGES.includes(input)) {
        throw new CairnError('validation', 'Invalid language. Use tr or en.', { field: 'language' });
      }
      return input;
    },
    apply: (ctx, config, language) => ({ ...config, language }),
  }),
  leaseMinutes: Object.freeze({
    parse(input) {
      if (!Number.isInteger(input) || input < CONFIG_LIMITS.leaseMin || input > CONFIG_LIMITS.leaseMax) {
        throw refuse('leaseMinutes', 'lease_range');
      }
      return input;
    },
    apply: (ctx, config, leaseMinutes) => ({ ...config, leaseMinutes }),
  }),
  columns: Object.freeze({ parse: parseColumns, apply: (ctx, config, value) => applyColumns(config, value) }),
  homeProjects: Object.freeze({ parse: parseHomeProjects, apply: applyHomeProjects }),
  agentsArchiveDays: Object.freeze({
    parse(input) {
      if (!validArchiveDays(input)) throw refuse('agents.archiveAfterDays', 'archive_days_range');
      return input;
    },
    apply(ctx, config, days) {
      const current = plain(config.agents) ? config.agents : {};
      if (days === 0) {
        if (!Object.hasOwn(current, 'archiveAfterDays')) return config;
        const { archiveAfterDays, ...rest } = current;
        return { ...config, agents: rest };
      }
      if (current.archiveAfterDays === days) return config;
      return { ...config, agents: { ...current, archiveAfterDays: days } };
    },
  }),
  agentsStaleDays: Object.freeze({
    parse(input) {
      if (!validArchiveDays(input)) throw refuse('agents.staleAfterDays', 'stale_days_range');
      return input;
    },
    // The default is not stored: setting 7 removes the property, so a later default change reaches this data folder.
    apply(ctx, config, days) {
      const current = plain(config.agents) ? config.agents : {};
      if (days === STALE_DAYS_DEFAULT) {
        if (!Object.hasOwn(current, 'staleAfterDays')) return config;
        const { staleAfterDays, ...rest } = current;
        return { ...config, agents: rest };
      }
      if (current.staleAfterDays === days) return config;
      return { ...config, agents: { ...current, staleAfterDays: days } };
    },
  }),
  lessonsMode: Object.freeze({
    parse(input) {
      if (!LESSON_MODES.includes(input)) throw refuse('lessons.mode', 'lessons_mode');
      return input;
    },
    // The default is not stored: `off` removes the property.
    apply(ctx, config, mode) {
      const current = plain(config.lessons) ? config.lessons : {};
      if (mode === 'off') {
        if (!Object.hasOwn(current, 'mode')) return config;
        const { mode: removed, ...rest } = current;
        return { ...config, lessons: rest };
      }
      if (current.mode === mode) return config;
      return { ...config, lessons: { ...current, mode } };
    },
  }),
  wikiStaleDays: Object.freeze({
    parse(input) {
      if (!Number.isInteger(input) || input < 0 || input > WIKI_STALE_DAYS_MAX) {
        throw refuse('lint.staleDays', 'wiki_stale_days_range');
      }
      return input;
    },
    // The default is not stored: setting 180 removes the property. The lint severities beside it stay as they are.
    apply(ctx, config, days) {
      const current = plain(config.lint) ? config.lint : {};
      if (days === WIKI_STALE_DAYS_DEFAULT) {
        if (!Object.hasOwn(current, 'staleDays')) return config;
        const { staleDays: removed, ...rest } = current;
        return { ...config, lint: rest };
      }
      if (current.staleDays === days) return config;
      return { ...config, lint: { ...current, staleDays: days } };
    },
  }),
  wikiSecretText: Object.freeze({
    parse(input) {
      if (input !== null && !SEVERITIES.includes(input)) throw refuse('lint.secret_text');
      return input;
    },
    apply(ctx, config, severity) {
      const { secret_text: previous, ...rest } = config.lint ?? {};
      if (previous === (severity ?? undefined)) return config;
      return { ...config, lint: severity === null ? rest : { ...config.lint, secret_text: severity } };
    },
  }),
  // `{ <rule>: severity | null }`: a severity is stored, null removes it so the rule's default applies again.
  wikiRules: Object.freeze({
    parse(input) {
      if (!plain(input) || Reflect.ownKeys(input).some((name) => typeof name !== 'string')) throw refuse('rules');
      const entries = Object.entries(input);
      if (!entries.length) throw refuse('rules');
      for (const [name, value] of entries) {
        if (!RULE_NAMES.includes(name)) throw refuse('rules', 'rule_unknown');
        if (value !== null && !RULE_SEVERITIES.includes(value)) throw refuse('rules', 'rule_severity');
      }
      return entries;
    },
    apply(ctx, config, entries) {
      const current = plain(config.rules) ? config.rules : {};
      const next = { ...current };
      for (const [name, value] of entries) {
        if (value === null) delete next[name];
        else next[name] = value;
      }
      if (JSON.stringify(next) === JSON.stringify(current)) return config;
      if (!Object.keys(next).length) {
        const { rules: removed, ...without } = config;
        return without;
      }
      return { ...config, rules: next };
    },
  }),
  agentsProject: projectField('agents.project', 'agents', 'project'),
  featuredProject: projectField('home.featuredProject', 'home', 'featuredProject'),
  documentSource: Object.freeze({ parse: parseDocumentSource, apply: applyDocumentSource }),
});

function parseChanges(changes) {
  if (!plain(changes)) throw refuse('changes');
  const names = Reflect.ownKeys(changes);
  if (!names.length || names.some((name) => !Object.hasOwn(FIELDS, name))) throw refuse('changes');
  return Object.keys(FIELDS).filter((name) => Object.hasOwn(changes, name))
    .map((name) => [name, FIELDS[name].parse(changes[name])]);
}

function applyChanges(ctx, config, parsed) {
  let next = config;
  for (const [name, value] of parsed) next = FIELDS[name].apply(ctx, next, value);
  const before = digests(config), after = digests(next);
  const fields = FIELD_NAMES.filter((name) => before[name] !== after[name]);
  const visibility = ['columns.hidden', 'columns.order'].find((name) => fields.includes(name));
  // A write that changes visibility or order must leave the first column of every role visible: new, claimed and
  // finished cards then never land in the archive. Other writes pass, so a hand-written breach blocks nothing else.
  if (visibility && ROLES.some((role) => next.columns.find((column) => column.role === role)?.hidden === true)) {
    throw refuse(visibility, 'role_first_hidden');
  }
  // The agents project and the featured project must differ. Only a write that changes one of them is judged, so a
  // hand-written file that has them equal blocks nothing else.
  if (fields.includes('agents.project') || fields.includes('home.featuredProject')) {
    const agents = normalizeId(storedProject(next, 'agents', 'project'));
    if (agents !== null && agents === normalizeId(storedProject(next, 'home', 'featuredProject'))) {
      throw refuse('home.featuredProject', 'featured_is_agents');
    }
  }
  return { config: next, fields };
}

/**
 * What a `setConfig` call with these changes would store, without a lock or a file read: the next configuration and
 * the sorted names of the fields that differ. Throws the same `validation` errors as the writer. With no context it
 * cannot look projects up, so a `homeProjects` preview keeps hidden ids the writer would drop as deleted.
 * @param {*} config @param {*} changes @returns {{ config: *, fields: string[] }}
 */
export function previewConfig(config, changes) {
  return applyChanges(null, config, parseChanges(changes));
}

/**
 * The one guarded writer for `extensions`, `language`, `leaseMinutes`, `columns` (labels, hidden flags, order),
 * `homeProjects`, `agentsProject`, `featuredProject` (a project id or null), `agentsArchiveDays` (0 to 365;
 * 0 removes it), `agentsStaleDays`, `wikiStaleDays` (0 to 3650; 180 removes it), `wikiRules` and `lessonsMode`
 * (`off` or `shadow`).
 * The event names the changed fields and never carries a value. An intent record is stored before the file is
 * replaced, so a write whose event could not be appended is completed by the next locked read or write.
 * @param {*} ctx @param {{ changes: *, expectedRevision: string, actor?: string }} options
 * @returns {{ changed: boolean, revision: string, fields: string[] }}
 */
export function setConfig(ctx, { changes, expectedRevision, actor = ctx.actor }) {
  const parsed = parseChanges(changes);
  return withLock(ctx, '_config', () => {
    const disk = snapshot(ctx);
    if (disk.rev !== expectedRevision) throw new CairnError('conflict', 'Configuration changed since it was read.');
    ctx.config = disk.config;
    const state = readState(ctx);
    drift(ctx, disk, state, { ignoreTrailError: true });
    const planned = applyChanges(ctx, disk.config, parsed);
    if (!planned.fields.length) return { changed: false, revision: disk.rev, fields: [] };
    const config = validate(planned.config);
    const bytes = JSON.stringify(config, null, 2) + '\n';
    const rev = revision(bytes), next = digests(config);
    const pending = { tx: `s-${ctx.clock.now().getTime().toString(36)}-${randomBytes(8).toString('hex')}`,
      ts: ctx.clock.now().toISOString(), actor, fields: planned.fields, rev, digests: next };
    state.pending = pending;
    writeState(ctx, state);
    try {
      fs.writeFileAtomic(checkedPath(ctx.root, configPath), bytes, () => {
        if (!readChecked(ctx.root, configPath)?.equals(disk.bytes)) {
          throw new CairnError('conflict', 'Configuration changed during the write.');
        }
      });
    } catch (error) {
      if (error.code === 'conflict') {
        delete state.pending;
        writeState(ctx, state);
      }
      throw error;
    }
    ctx.config = config;
    event(ctx, 'config.change', { tx: pending.tx, ts: pending.ts, actor, rev, fields: planned.fields,
      features: features(config) });
    // Not a feature change: `lastChange` keeps describing the last feature change.
    state.rev = rev;
    state.fields = { ...state.fields, ...next };
    delete state.pending;
    writeState(ctx, state);
    return { changed: true, revision: rev, fields: planned.fields };
  });
}

/**
 * Records which listed projects the owner's web Home shows. `listed` are the projects the picker offered, `shown` the
 * ticked ones (a subset); the rest of `listed` is hidden. A thin wrapper over `setConfig`.
 * @param {*} ctx @param {{ listed: string[], shown: string[], expectedRevision: string, actor?: string }} options
 */
export function setHomeProjects(ctx, { listed, shown, expectedRevision, actor = ctx.actor }) {
  const { changed, revision: rev } = setConfig(ctx, { changes: { homeProjects: { listed, shown } },
    expectedRevision, actor });
  return { changed, revision: rev };
}

/**
 * Sets the data folder's `language`. It is not interface-only: journal labels, the Turkish write rules and the wiki
 * sort order read it too. A thin wrapper over `setConfig`.
 * @param {*} ctx @param {{ language: string, expectedRevision: string, actor?: string }} options
 */
export function setLanguage(ctx, { language, expectedRevision, actor = ctx.actor }) {
  const { changed, revision: rev } = setConfig(ctx, { changes: { language }, expectedRevision, actor });
  return { changed, revision: rev };
}
