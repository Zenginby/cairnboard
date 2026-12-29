// Card forms use the same write checks as Settings; only card fields are validated here.
import { extensions } from '../core/config.mjs';
import { answerOptions, mark } from './card-marks.mjs';
import { cardQuestion } from './away.mjs';
import { createHmac } from 'node:crypto';
import { addCard, listCards, moveCard, checkCard, commentCard, releaseCard, archiveColumn, evidenceRequired,
  hasEvidence, effectiveColumn } from '../core/card.mjs';
import { endedClaim } from '../core/claim.mjs';
import * as entity from '../core/entity.mjs';
import { acceptanceItems, appendToSection } from '../core/frontmatter.mjs';
import { cardTopic, readTopics, topicKey } from '../core/topic-names.mjs';
import * as project from '../core/project.mjs';
import { CairnError } from '../core/errors.mjs';
import { stripHidden } from '../core/text.mjs';
import { createWrites } from './writes.mjs';

export { mark };

const PRIORITIES = ['', 'urgent', 'important', 'low'];
const POSITIONS = ['end', 'top'];
const STATUS_LINES = ['now', 'next', 'needs'];
const statusLine = (value) => value.replace(/[\r\n\u0085]+/gu, ' ').trim();
/** A front matter value as a form field carries it; a missing one is the empty choice. */
const stored = (value) => (value === undefined || value === null ? '' : String(value));
const MAX_BODY = 5 * 1024 * 1024;
const MAX_ACCEPTANCE_ITEMS = 50;
// Browsers submit every line break as CRLF; the file keeps the line endings it already has.
const lines = (text) => text.replace(/\r\n/gu, '\n');
const bad = (message) => ({ status: 400, title: 'write.badRequestTitle', message });
const NOT_READY = Object.freeze({ status: 409, title: 'state.notReadyTitle', message: 'card.notReady' });
/** The data folder is missing, not initialised or newer than this version: nothing a form field can fix. */
const notReady = (error) => error instanceof CairnError
  && ['validation', 'not_found', 'format_too_new'].includes(error.code);

// The checks the new-card and edit forms share, so both refuse the same values.
// One visible line: no line breaks or tabs, and none of the invisible characters the core strips elsewhere.
const titleInvalid = (raw) => {
  const title = raw.trim();
  return !title || title.length > 200 || /[\t\r\n\u0085]/u.test(raw) || stripHidden(raw).removed > 0;
};
// The status lines are one line each, as the core requires: line breaks typed into the wrapping field are saved as
// spaces. An empty value removes the line.
const statusInvalid = (raw) => {
  const line = statusLine(raw);
  return line.length > 500 || stripHidden(line).removed > 0;
};
const bodyInvalid = (raw) => Buffer.byteLength(lines(raw)) > MAX_BODY;
// A URL-encoded form spends three bytes on most non-ASCII bytes and six on a line break.
// Both write routes: a line break typed in a browser is CRLF, six encoded bytes for the one byte that is saved.
const BODY_LIMIT = 6 * MAX_BODY + 64 * 1024;
const MAX_ITEM = 500;
// The raw acceptance field is bounded before it is scanned: 50 items of 500 four-byte characters plus a break.
const MAX_ACCEPTANCE_RAW = MAX_ACCEPTANCE_ITEMS * (MAX_ITEM * 4 + 2);
// The new-card request: the details field after CRLF is folded (a line break costs six encoded bytes), the acceptance
// field the same way, and room for the other short fields and the token.
const NEW_BODY_LIMIT = 6 * (MAX_BODY + MAX_ACCEPTANCE_RAW) + 64 * 1024;
/**
 * The new-card form's acceptance field: one item per line. Returns the items, or null when the field is invalid. One
 * pass; it stops at the first item over the limits and never keeps blank lines.
 */
function acceptanceList(raw) {
  if (raw.length > MAX_ACCEPTANCE_RAW) return null;
  const items = [];
  for (let start = 0; start <= raw.length;) {
    let end = raw.indexOf('\n', start);
    if (end === -1) end = raw.length;
    const item = raw.slice(start, end).trim();
    start = end + 1;
    if (!item) continue;
    if (items.length === MAX_ACCEPTANCE_ITEMS || item.length > MAX_ITEM || stripHidden(item).removed > 0
      || /[\t\u0085]/u.test(item)) return null;
    items.push(item);
  }
  return items;
}
// Text before frontmatter-less Markdown is parsed as a file; this prefix keeps a body that opens with `---` a body.
const EMPTY_FILE = '---\n---\n';
/**
 * The card text the new-card form writes: the details, then the items appended to the `## Acceptance` section the card
 * reader counts (a new section when there is none). `null` when the reader would not count every item, as when the
 * details leave a code fence open and swallow the list.
 */
function newBody(details, items) {
  let from = 0;
  while (details[from] === '\n') from += 1;
  const text = details.slice(from).trimEnd();
  const body = text ? `${text}\n` : '';
  if (!items.length) return body;
  const added = items.map((item) => `- [ ] ${item}`);
  const out = appendToSection(EMPTY_FILE + body, 'Acceptance', added).slice(EMPTY_FILE.length);
  return acceptanceItems(out).length === acceptanceItems(body).length + items.length ? out : null;
}

function topicRefusal(values, id) {
  const url = id ? `/cards/${id}/edit` : '/cards/new';
  return { ...bad('card.invalidTopic'), view: { url, values, message: 'card.invalidTopic' } };
}

// A topic can disappear between checking the form and acquiring the write lock.
function topicFailure(error, { values, params }) {
  if (error.details?.reason === 'topic_unknown') return topicRefusal(values, params.id);
}

function resolveCardProject(ctx, ref) {
  const item = project.list(ctx).find((project) => entity.projectRefs(project).has(ref));
  return project.resolve(ctx, item ? `@${item.path}` : ref);
}

// An unchanged choice belongs to the old project. Leave it out so the core handles a move.
function applyTopic(ctx, values, patch, card) {
  const { topic } = values;
  if (topic === undefined || (card && topic === '?')) return;
  const original = cardTopic([], card?.data.topic);
  if (!topic) {
    if (original) patch.topic = undefined;
    return;
  }
  try {
    const slash = topic.indexOf('/');
    const key = topic.slice(0, slash);
    const ref = topic.slice(slash + 1);
    // The project's list may have changed since the form opened, without changing the card's revision.
    if (slash > 0 && original && ref === card.data.project) {
      if (key === original.key || key === topicKey(original.key)) return;
    }
    if (slash > 0 && values.project) {
      const chosen = resolveCardProject(ctx, values.project);
      if (entity.projectRefs(chosen).has(ref) && readTopics(chosen.data.topics).some((item) => item.key === key)) {
        patch.topic = key;
        return;
      }
    }
  } catch (error) {
    if (!(error instanceof CairnError) || !['not_found', 'validation', 'unsafe_path'].includes(error.code)) throw error;
  }
  return topicRefusal(values, card?.id);
}

/** `openWrite` supplies the web:owner actor, just as the CLI supplies its write context. */
export function createCards({ key, port, open, openWrite }) {
  const NEW_FIELDS = ['title', 'column', 'position', 'project', 'topic', 'priority', 'now', 'body',
    'acceptance', 'again'];
  const routes = [{ path: '/cards', form: 'card', back: { href: '/board', label: 'card.back' },
    bodyLimit: NEW_BODY_LIMIT, failure: topicFailure,
    run({ values }) {
      if (Object.keys(values).some((name) => !NEW_FIELDS.includes(name))) return bad('card.invalidFields');
      const title = values.title?.trim();
      if (values.title === undefined || titleInvalid(values.title)) return bad('card.invalidTitle');
      if (values.now !== undefined && statusInvalid(values.now)) return bad('card.invalidStatusLine');
      if (values.body !== undefined && bodyInvalid(values.body)) return bad('card.invalidBody');
      const items = acceptanceList(lines(values.acceptance ?? ''));
      if (!items) return bad('card.invalidAcceptance');
      // The saved text must stay within what the edit form accepts, so it is checked before anything is opened.
      const content = newBody(lines(values.body ?? ''), items);
      if (content === null) return bad('card.invalidAcceptanceBody');
      // The index skips a file over MAX_BODY, front matter included, so its progress would vanish from the board. The
      // front matter is bounded by its fixed keys plus the escaped text fields.
      const front = 1024 + 6 * [values.title, values.now ?? '', values.project ?? '', values.priority ?? '']
        .reduce((sum, text) => sum + text.length, 0);
      if (Buffer.byteLength(content) + front > MAX_BODY) return bad('card.invalidBody');
      if (values.again !== undefined && values.again !== '1') return bad('card.invalidFields');
      if (!PRIORITIES.includes(values.priority ?? '')) return bad('card.invalidPriority');
      const position = values.position ?? 'end';
      if (!POSITIONS.includes(position)) return bad('card.invalidPosition');
      let ctx;
      try { ctx = open(); } catch (error) {
        if (notReady(error)) return NOT_READY;
        throw error;
      }
      if (!ctx.config.columns.some(({ key }) => key === values.column)) return bad('card.invalidColumn');
      const fields = { title, column: values.column };
      if (values.project) {
        try {
          const resolved = resolveCardProject(ctx, values.project);
          fields.project = resolved.id ?? resolved.ref;
        } catch (error) {
          if (error instanceof CairnError && ['not_found', 'validation'].includes(error.code)) {
            return bad('card.invalidProject');
          }
          throw error;
        }
      }
      const invalid = applyTopic(ctx, values, fields);
      if (invalid) return invalid;
      if (values.priority) fields.priority = values.priority;
      const now = statusLine(values.now ?? '');
      if (now) fields.now = now;
      const first = position === 'top' ? listCards(ctx, { column: values.column, includeDone: true })[0] : undefined;
      const place = first ? { before: first.ref } : {};
      const changed = addCard(openWrite(), fields, content, {}, place);
      // "Add another" (Shift+Enter in the dialog) comes back to the new-card form in the same column and project.
      if (values.again === '1') {
        const next = new URLSearchParams({ column: values.column });
        if (fields.project) next.set('project', fields.project);
        if (fields.topic) next.set('topic', fields.topic);
        next.set('added', changed.entity.id);
        return `/cards/new?${next}`;
      }
      return `/board?added=${changed.entity.id}#card-${changed.entity.id}`;
    } }];
  const ID = 'c-[0-9a-hjkmnp-tv-z]{6}';
  const back = ({ id }) => ({ href: `/cards/${id}`, label: 'card.backToCard' });
  const CONFLICT = Object.freeze({ status: 409, title: 'card.conflictTitle', message: 'card.conflict' });
  const failure = (error) => error.code === 'conflict' ? CONFLICT
    // An agent holds the card: the core refuses edits, moves and checks until it releases or its lease ends.
    : error.code === 'claimed' ? { status: 409, title: 'card.claimedTitle', message: 'card.claimed' }
      // The file itself needs repair (a copied card, front matter the core will not rewrite).
      : ['duplicate_id', 'unsupported_frontmatter'].includes(error.code)
        ? { status: 409, title: 'card.blockedTitle', message: 'card.blocked' }
        : error.code === 'validation' ? bad('card.invalidWrite') : undefined;

  const answerRefusal = (result, { values, params: { id } }) => {
    const message = result === NOT_READY || result.message === 'card.blocked' ? result.message
      : result.status === 409 ? 'waiting.conflict'
      : result.status === 503 ? 'waiting.busy' : result.status === 404 ? 'waiting.missing' : 'waiting.invalidAnswer';
    return { ...result, message,
      view: { url: '/waiting', id, text: values.text ?? '', mark: values.mark ?? '', message } };
  };

  // Each action checks its fields, then plans against the card as it is now: `plan` returns a refusal page,
  // nothing when the card is already as asked, or the write to run with a write context.
  const actions = [
    { suffix: '', fields: (values) => ['title', 'priority', 'project', 'now', 'next', 'needs', 'body', 'revision',
      ...(Object.hasOwn(values, 'topic') ? ['topic'] : [])],
      bodyLimit: BODY_LIMIT,
      validate(values) {
        if (titleInvalid(values.title)) return bad('card.invalidTitle');
        if (!/^[0-9a-f]{16}$/iu.test(values.revision)) return bad('card.invalidRevision');
        if (STATUS_LINES.some((name) => statusInvalid(values[name]))) return bad('card.invalidStatusLine');
        if (bodyInvalid(values.body)) return bad('card.invalidBody');
      },
      // Only what the owner changed is written: an untouched title stays in the heading or file name it came
      // from, and an untouched project or priority keeps the value the file has, valid or not.
      plan(ctx, current, values) {
        const patch = {};
        const title = values.title.trim();
        if (title !== current.title) patch.title = title;
        if (values.priority !== stored(current.data.priority)) {
          if (!PRIORITIES.includes(values.priority)) return bad('card.invalidPriority');
          patch.priority = values.priority || undefined;
        }
        if (values.project !== stored(current.data.project)) {
          patch.project = undefined;
          if (values.project) {
            try {
              const resolved = resolveCardProject(ctx, values.project);
              patch.project = resolved.id ?? resolved.ref;
            } catch (error) {
              if (error instanceof CairnError && ['not_found', 'validation'].includes(error.code)) {
                return bad('card.invalidProject');
              }
              throw error;
            }
          }
        }
        const invalid = applyTopic(ctx, values, patch, current);
        if (invalid) return invalid;
        for (const name of STATUS_LINES) {
          const value = statusLine(values[name]);
          if (value !== stored(current.data[name]).trim()) patch[name] = value || undefined;
        }
        const text = lines(values.body);
        const same = text === lines(current.body);
        if (same && !Object.keys(patch).length) return null;
        const body = same ? {} : { body: current.body.includes('\r\n') ? text.replace(/\n/gu, '\r\n') : text };
        return (write) => entity.update(write, 'card', current.id, patch, { ...body, ifRevision: values.revision });
      } },
    { suffix: '/move', fields(values) {
      return ['column', ...(Object.hasOwn(values, 'before') ? ['before']
        : Object.hasOwn(values, 'after') ? ['after'] : [])];
    }, plan(ctx, current, values) {
      if (!ctx.config.columns.some(({ key }) => key === values.column)) return bad('card.invalidColumn');
      const position = Object.hasOwn(values, 'before') ? 'before' : Object.hasOwn(values, 'after') ? 'after' : null;
      if (position) {
        if (!new RegExp(`^${ID}$`, 'u').test(values[position])) return bad('card.invalidColumn');
        try {
          const anchor = entity.resolve(ctx, 'card', values[position]);
          if (anchor.id === current.id || anchor.data.column !== values.column) return bad('card.invalidColumn');
        } catch (error) {
          if (error instanceof CairnError && error.code === 'not_found') return bad('card.invalidColumn');
          throw error;
        }
      }
      return (write) => moveCard(write, current.id, { column: values.column,
        ...(position ? { [position]: values[position] } : {}) });
    } },
    // Pomodoro completion is bound to the folder the owner confirmed, and uses the board's configured done role.
    { suffix: '/complete', fields: ['scope'], plan(ctx, current) {
      const target = ctx.config.columns.find((column) => column.role === 'done' && column.hidden !== true);
      if (!target) return bad('card.invalidColumn');
      if (ctx.config.columns.find((column) => column.key === current.data.column)?.role === 'done') return null;
      return (write) => moveCard(write, current.id, { column: target.key });
    } },
    // Board buttons: a done card goes to the archive column, an archived one back to the first visible done column.
    // Both return to the board they were pressed on.
    { suffix: '/archive', fields: [], next: () => '/board', plan(ctx, current) {
      const target = archiveColumn(ctx.config);
      const column = ctx.config.columns.find(({ key }) => key === current.data.column);
      if (!target || column?.role !== 'done') return bad('card.invalidColumn');
      if (column.key === target.key) return null;
      return (write) => moveCard(write, current.id, { column: target.key });
    } },
    { suffix: '/restore', fields: [], next: () => '/board?archive', plan(ctx, current) {
      const column = ctx.config.columns.find(({ key }) => key === current.data.column);
      const target = ctx.config.columns.find((item) => item.role === 'done' && item.hidden !== true);
      if (!target || column?.hidden !== true) return bad('card.invalidColumn');
      return (write) => moveCard(write, current.id, { column: target.key });
    } },
    // A claim whose lease ran out still names its agent; Release clears it so the card reads as free. The form names
    // the revision the owner saw, and only an ended claim is released: a live claim answers 409 even when the agent's
    // name equals the owner's, and a hand-typed name (no lease) was never offered.
    { suffix: '/release', fields: ['revision'], validate(values) {
      if (!/^[0-9a-f]{16}$/iu.test(values.revision)) return bad('card.invalidRevision');
    }, plan(ctx, current, values) {
      if (!current.data.assignee) return null;
      if (current.revision !== values.revision) return CONFLICT;
      if (entity.liveClaim(ctx, current.data)) {
        throw new CairnError('claimed', 'Card is claimed by another actor.');
      }
      if (!endedClaim(current.data, ctx.clock.now().getTime())) return CONFLICT;
      return (write) => releaseCard(write, current.id, { ifRevision: current.revision });
    } },
    { suffix: '/check', fields: ['n', 'checked', 'mark'], validate(values) {
      if (!/^[1-9][0-9]{0,5}$/u.test(values.n)) return bad('card.invalidItem');
      if (!['on', 'off'].includes(values.checked)) return bad('card.invalidChecked');
      if (!/^[0-9a-f]{16}$/u.test(values.mark)) return bad('card.invalidItem');
    }, plan(ctx, current, values) {
      const item = acceptanceItems(current.body)[Number(values.n) - 1];
      // The number only means something for the list the owner saw; `mark` names the item that was clicked.
      if (!item || mark(item.text) !== values.mark) return CONFLICT;
      if (item.checked === (values.checked === 'on')) return null;
      // The revision ties the write to the file just read, so the number cannot shift in between.
      return (write) => checkCard(write, current.id, Number(values.n), { uncheck: values.checked === 'off' },
        { ifRevision: current.revision });
    } },
    { suffix: '/comment', fields: (values) => Object.hasOwn(values, 'scope') ? ['text', 'scope'] : ['text'],
      bodyLimit: 4 * 4 * 2000 + 4096, validate(values) {
      const text = lines(values.text).trim();
      if (!text || text.length > 2000) return bad('card.invalidComment');
    }, plan(ctx, current, values) {
      return (write) => commentCard(write, current.id, lines(values.text).trim());
    } },
    { suffix: '/answer', bodyLimit: 4 * 4 * 2000 + 4096,
      fields: (values) => values.returnTo === 'card' ? ['text', 'mark', 'returnTo'] : ['text', 'mark'],
      next: (id, values) => values.returnTo === 'card' ? `/cards/${id}#comments` : `/waiting?answered=${id}`,
      back: { href: '/waiting', label: 'waiting.back' }, refuse: answerRefusal,
      validate(values) {
        const text = lines(values.text).trim();
        if (!text || text.length > 2000) return bad('waiting.invalidAnswer');
      }, plan(ctx, current, values) {
        const column = effectiveColumn(ctx.config, current);
        if (column.role === 'done' || column.hidden === true || answerOptions(current.data).mark !== values.mark) {
          return CONFLICT;
        }
        return (write) => commentCard(write, current.id, lines(values.text).trim(),
          { ifRevision: current.revision, answer: true });
      } },
  ];
  for (const action of actions) routes.push({
    path: new RegExp(`^/cards/(?<id>${ID})${action.suffix}$`, 'u'), form: 'card', back: action.back ?? back,
    failure: action.refuse ? (error, input) => {
      const result = error.code === 'locked'
        ? { status: 503, title: 'write.busyTitle', message: 'waiting.busy', headers: { 'Retry-After': '1' } }
        : error.code === 'not_found' ? { status: 404, title: 'write.notFoundTitle', message: 'waiting.missing' }
          : failure(error);
      return result ? action.refuse(result, input) : undefined;
    } : (error, input) => topicFailure(error, input) ?? failure(error),
    ...(action.bodyLimit ? { bodyLimit: action.bodyLimit } : {}),
    run(input) {
      const { values, params: { id } } = input;
      const refuse = (result) => action.refuse ? action.refuse(result, input) : result;
      const fields = typeof action.fields === 'function' ? action.fields(values) : action.fields;
      if (Object.keys(values).length !== fields.length
        || fields.some((name) => !Object.hasOwn(values, name))) return refuse(bad('card.invalidFields'));
      const invalid = action.validate?.(values);
      if (invalid) return refuse(invalid);
      let ctx;
      try { ctx = open(); } catch (error) {
        if (notReady(error)) return refuse(NOT_READY);
        throw error;
      }
      // Existence and every read-only check come before a write context is opened.
      const scoped = Object.hasOwn(values, 'scope');
      if (scoped) {
        const scope = createHmac('sha256', key).update('pomodoro:v1|' + ctx.root).digest('hex');
        if (!extensions(ctx.config).focusWorkspace || values.scope !== scope) return CONFLICT;
      }
      const plan = action.plan(ctx, entity.resolve(ctx, 'card', id), values);
      if (plan && typeof plan !== 'function') return refuse(plan);
      if (plan) {
        let write;
        try { write = openWrite(); } catch (error) {
          if (action.refuse && notReady(error)) return refuse(NOT_READY);
          throw error;
        }
        if (scoped && (write.root !== ctx.root || !extensions(write.config).focusWorkspace)) return CONFLICT;
        plan(write);
      }
      if (action.next) return action.next(id, values);
      return `/cards/${id}${action.suffix === '/comment' ? '#comments' : ''}`;
    },
  });
  const writes = createWrites({ key, port, routes });

  /** What the form page shows; `state` is 'notReady' when the data folder cannot be opened yet. */
  function view(cookieHeader, id) {
    const csrf = writes.token(cookieHeader, 'card');
    let ctx;
    try { ctx = open(); } catch (error) {
      if (notReady(error)) return { state: 'notReady', csrf };
      throw error;
    }
    let card;
    if (id !== undefined) {
      // Only a card id opens the forms: the write routes accept nothing else.
      if (typeof id !== 'string' || !new RegExp(`^${ID}$`, 'u').test(id)) return { state: 'notFound', csrf };
      try { card = entity.resolve(ctx, 'card', id); } catch (error) {
        if (error instanceof CairnError && error.code === 'not_found') return { state: 'notFound', csrf };
        throw error;
      }
      if (!card.id) return { state: 'notFound', csrf };
    }
    // A project file without a status counts as active, as everywhere else.
    const active = ({ data }) => data.status === undefined || data.status === 'active';
    const chosen = stored(card?.data.project);
    const projects = project.list(ctx).filter((item) => active(item) || entity.projectRefs(item).has(chosen))
      .map((item) => ({ ...item, value: entity.projectRefs(item).has(chosen) ? chosen : item.id ?? item.ref }));
    const topicGroups = projects.map(({ value, title, data }) =>
      ({ project: value, title, topics: readTopics(data.topics) })).filter((group) => group.topics.length);
    const names = topicGroups.find((group) => group.project === chosen)?.topics ?? [];
    const current = cardTopic(names, card?.data.topic);
    const topic = current?.known ? `${current.key}/${chosen}` : current ? '?' : '';
    const accepted = card ? acceptanceItems(card.body) : [];
    // Evidence (#142): a checked item without it is marked when the project requires it or another item has some.
    const marking = accepted.some((item) => hasEvidence(item.evidence)) || (card ? evidenceRequired(ctx, card) : false);
    const items = accepted.map((item, index) => ({ n: index + 1, text: item.text, checked: item.checked,
      mark: mark(item.text), missing: marking && item.checked && !hasEvidence(item.evidence) }));
    // `claimEnded`: the agent and lease time of a claim that ran out, which the card page offers to release (not on a
    // done card); `now` is the time it was judged at, for the page's "ago" text.
    const now = ctx.clock.now().getTime();
    const done = ctx.config.columns.find(({ key }) => key === card?.data.column)?.role === 'done';
    const claimEnded = card && !done ? endedClaim(card.data, now) : null;
    return { state: 'ready', csrf, columns: ctx.config.columns, projects, card, items, claimEnded, now,
      question: card ? cardQuestion(ctx, card) : null,
      topicGroups, topic, topicLabel: current?.label, project: chosen, priority: stored(card?.data.priority),
      status: Object.fromEntries(STATUS_LINES.map((name) => [name, stored(card?.data[name])])) };
  }

  return { routes, view, token: (cookieHeader) => writes.token(cookieHeader, 'card') };
}
