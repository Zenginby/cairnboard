// Card forms use the same write checks as Settings; only card fields are validated here.
import { createHash } from 'node:crypto';
import { addCard, listCards, moveCard, checkCard, commentCard, releaseCard, archiveColumn } from '../core/card.mjs';
import { endedClaim } from '../core/claim.mjs';
import * as entity from '../core/entity.mjs';
import { acceptanceItems } from '../core/frontmatter.mjs';
import * as project from '../core/project.mjs';
import { CairnError } from '../core/errors.mjs';
import { stripHidden } from '../core/text.mjs';
import { createWrites } from './writes.mjs';

const PRIORITIES = ['', 'urgent', 'important', 'low'];
const POSITIONS = ['end', 'top'];
const STATUS_LINES = ['now', 'next', 'needs'];
const statusLine = (value) => value.replace(/[\r\n\u0085]+/gu, ' ').trim();
/** A front matter value as a form field carries it; a missing one is the empty choice. */
const stored = (value) => (value === undefined || value === null ? '' : String(value));
/** Names an Acceptance item by its text, so a check request can say which item the owner clicked. */
const mark = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);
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
const BODY_LIMIT = 4 * MAX_BODY + 4096;
/** The new-card form's acceptance field: one item per line, saved as an unchecked `## Acceptance` list. */
const acceptanceList = (raw) => lines(raw).split('\n').map((line) => line.trim()).filter(Boolean);
const acceptanceInvalid = (raw) => {
  const items = acceptanceList(raw);
  return items.length > MAX_ACCEPTANCE_ITEMS || items.some((item) => item.length > 500
    || stripHidden(item).removed > 0 || /[\t\u0085]/u.test(item));
};

/** `openWrite` supplies the web:owner actor, just as the CLI supplies its write context. */
export function createCards({ key, port, open, openWrite }) {
  const NEW_FIELDS = ['title', 'column', 'position', 'project', 'priority', 'now', 'body', 'acceptance'];
  const routes = [{ path: '/cards', form: 'card', back: { href: '/board', label: 'card.back' }, bodyLimit: BODY_LIMIT,
    run({ values }) {
      if (Object.keys(values).some((name) => !NEW_FIELDS.includes(name))) return bad('card.invalidFields');
      const title = values.title?.trim();
      if (values.title === undefined || titleInvalid(values.title)) return bad('card.invalidTitle');
      if (values.now !== undefined && statusInvalid(values.now)) return bad('card.invalidStatusLine');
      if (values.body !== undefined && bodyInvalid(values.body)) return bad('card.invalidBody');
      if (values.acceptance !== undefined && acceptanceInvalid(values.acceptance)) return bad('card.invalidAcceptance');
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
          const resolved = project.resolve(ctx, values.project);
          fields.project = resolved.id ?? resolved.ref;
        } catch (error) {
          if (error instanceof CairnError && ['not_found', 'validation'].includes(error.code)) {
            return bad('card.invalidProject');
          }
          throw error;
        }
      }
      if (values.priority) fields.priority = values.priority;
      const now = statusLine(values.now ?? '');
      if (now) fields.now = now;
      // The details field and the acceptance list make the card's text; an empty form leaves it empty as before.
      const items = acceptanceList(values.acceptance ?? '');
      const text = lines(values.body ?? '').replace(/^\n+|\s+$/gu, '');
      const list = items.length ? `## Acceptance\n\n${items.map((item) => `- [ ] ${item}`).join('\n')}` : '';
      const content = [text, list].filter(Boolean).join('\n\n');
      const first = position === 'top' ? listCards(ctx, { column: values.column, includeDone: true })[0] : undefined;
      const place = first ? { before: first.ref } : {};
      const changed = addCard(openWrite(), fields, content ? `${content}\n` : '', {}, place);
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

  // Each action checks its fields, then plans against the card as it is now: `plan` returns a refusal page,
  // nothing when the card is already as asked, or the write to run with a write context.
  const actions = [
    { suffix: '', fields: ['title', 'priority', 'project', 'now', 'next', 'needs', 'body', 'revision'],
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
              const resolved = project.resolve(ctx, values.project);
              patch.project = resolved.id ?? resolved.ref;
            } catch (error) {
              if (error instanceof CairnError && ['not_found', 'validation'].includes(error.code)) {
                return bad('card.invalidProject');
              }
              throw error;
            }
          }
        }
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
    { suffix: '/comment', fields: ['text'], bodyLimit: 4 * 4 * 2000 + 4096, validate(values) {
      const text = lines(values.text).trim();
      if (!text || text.length > 2000) return bad('card.invalidComment');
    }, plan(ctx, current, values) {
      return (write) => commentCard(write, current.id, lines(values.text).trim());
    } },
  ];
  for (const action of actions) routes.push({
    path: new RegExp(`^/cards/(?<id>${ID})${action.suffix}$`, 'u'), form: 'card', back, failure,
    ...(action.bodyLimit ? { bodyLimit: action.bodyLimit } : {}),
    run({ values, params: { id } }) {
      const fields = typeof action.fields === 'function' ? action.fields(values) : action.fields;
      if (Object.keys(values).length !== fields.length
        || fields.some((name) => !Object.hasOwn(values, name))) return bad('card.invalidFields');
      const invalid = action.validate?.(values);
      if (invalid) return invalid;
      let ctx;
      try { ctx = open(); } catch (error) {
        if (notReady(error)) return NOT_READY;
        throw error;
      }
      // Existence and every read-only check come before a write context is opened.
      const plan = action.plan(ctx, entity.resolve(ctx, 'card', id), values);
      if (plan && typeof plan !== 'function') return plan;
      if (plan) plan(openWrite());
      if (action.next) return action.next(id);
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
    const projects = project.list(ctx).filter((item) => active(item) || item.id === chosen || item.ref === chosen);
    const items = card ? acceptanceItems(card.body).map((item, index) => ({ n: index + 1, text: item.text,
      checked: item.checked, mark: mark(item.text) })) : [];
    // `claimEnded`: the agent and lease time of a claim that ran out, which the card page offers to release (not on a
    // done card); `now` is the time it was judged at, for the page's "ago" text.
    const now = ctx.clock.now().getTime();
    const done = ctx.config.columns.find(({ key }) => key === card?.data.column)?.role === 'done';
    const claimEnded = card && !done ? endedClaim(card.data, now) : null;
    return { state: 'ready', csrf, columns: ctx.config.columns, projects, card, items, claimEnded, now,
      project: chosen, priority: stored(card?.data.priority),
      status: Object.fromEntries(STATUS_LINES.map((name) => [name, stored(card?.data[name])])) };
  }

  return { routes, view };
}
