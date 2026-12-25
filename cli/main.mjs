import { platform } from 'node:os';
import { basename, resolve } from 'node:path';
import { checkRuntime } from '../core/runtime.mjs';
import { CairnError, ERRORS } from '../core/errors.mjs';
import { findDataDir, findProjectLink } from '../core/roots.mjs';
import { oneLine } from '../core/text.mjs';
import { confirm, defaultActor, shellWord } from './confirm.mjs';
import { isSessionHook, isSessionHookInvocation } from './options.mjs';
import { actorPattern, clean, human, okEnvelope, errorEnvelope } from './output.mjs';

export async function main(argv, io) {
  io = io?.isTTY === undefined ? { ...io, isTTY: Boolean(io?.stdin?.isTTY && io?.stdout?.isTTY) } : io;
  if (!argv.length) {
    const entrypoint = basename(io.entrypoint ?? '');
    argv = [/^cairnboard(?:\.cmd|\.mjs)?$/iu.test(entrypoint) ? 'start' : 'help'];
  }
  let json = argv.includes('--json'), ctx = null, opts = {}, failOpen = isSessionHookInvocation(argv);
  try {
    await checkRuntime();
    failOpen = false;
    if (argv.length === 1 && argv[0] === '--version') {
      const { packageVersion } = await import('../core/agent.mjs');
      io.stdout.write(`${packageVersion}\n`);
      return 0;
    }
    // Core readers load SQLite at import time, so the runtime check must precede their imports.
    const { parse } = await import('./args.mjs');
    const parsed = parse(argv);
    const { command, args } = parsed;
    opts = parsed.opts;
    json = opts.json === true;
    const sessionHook = command.name === 'context' && isSessionHook(opts.hook);
    failOpen = sessionHook && opts.hook;
    let actor = sessionHook ? null : opts.actor ?? io.env.CAIRN_ACTOR;
    const mode = command.writeOption && opts[command.writeOption] !== undefined ? 'write' : command.mode;
    if ((mode === 'write' && command.actor !== false) || opts.assignee === 'me') {
      // Commands that read opts.actor themselves must see the same name.
      if (!actor && defaultActor(io, opts)) actor = opts.actor = defaultActor(io, opts);
      if (!actor) throw new CairnError('actor_required', 'An actor is required.');
      if (!actorPattern.test(actor)) throw new CairnError('usage', 'Invalid actor name.');
    }
    if (opts.assignee === 'me') opts.assignee = actor;
    const prepared = await command.prepare?.(args, opts, io);
    const dangerous = command.dangerous === true || (command.dangerous
      && opts[command.dangerous.option] !== undefined && opts[command.dangerous.option] !== false);
    if (dangerous && !opts['dry-run'] && prepared?.prompt !== false
      && !await confirm(io, prepared?.prompt ?? `Confirm ${describe(command, args, opts, io, prepared)}?`)) {
      throw new CairnError('confirmation_required', 'Confirmation was declined.');
    }
    if (command.needsData) {
      const { openContext } = await import('../core/context.mjs');
      ctx = openContext({ mode: mode === 'write' && opts['dry-run'] ? 'dry-run' : mode,
        dataDir: opts.data, preset: opts.preset, env: io.env, home: io.env.HOME ?? io.env.USERPROFILE,
        platform: platform(), cwd: io.cwd, clock: io.clock,
        actor: actor && actorPattern.test(actor) ? `cli:${actor}` : null });
      // The repository link is only a default for new items and list filters; updates never inherit it.
      // A broken link fails only the commands that would use it, so `link` can still repair it.
      if (opts.project === undefined) {
        try {
          opts.linkedProject = findProjectLink(io.cwd) ?? undefined;
        } catch (error) {
          opts.linkedProjectError = error;
          if (mode !== 'write') ctx.warnings.push('invalid_project_link');
        }
      }
      if (!sessionHook && !opts['dry-run'] && !ctx.ephemeral
        && (mode === 'write' || ['changes', 'context'].includes(command.name))) {
        const { reconcileBeforeRun } = await import('../core/changes.mjs');
        ctx.warnings.push(...reconcileBeforeRun(ctx));
      }
    }
    const result = await command.run(ctx, args, opts, io, prepared);
    // The server and hooks own their stdout.
    if (typeof result.stdout === 'string') {
      if (result.stdout) io.stdout.write(result.stdout);
      return result.exit ?? 0;
    }
    const warnings = [...new Set([...(ctx?.warnings ?? []), ...(result.warnings ?? [])])];
    const envelope = okEnvelope(result.data, warnings, opts);
    // A command may give its own human view; --json always prints the full envelope.
    const output = json ? JSON.stringify(envelope) : (result.human ?? human)(envelope.data);
    if (!json && envelope.warnings.length) io.stderr.write(`warning: ${envelope.warnings.map((item) => oneLine(item)).join(', ')}\n`);
    io.stdout.write(output + (!json && typeof envelope.data === 'string' && output.endsWith('\n') ? '' : '\n'));
    return result.exit ?? 0;
  } catch (error) {
    if (failOpen) {
      if (failOpen === 'antigravity-session-start') io.stdout.write('{}\n');
      return 0;
    }
    const known = error instanceof CairnError;
    const hint = errorHint(error, opts);
    const envelope = errorEnvelope(error, ctx?.warnings ?? [], opts, hint);
    const { code, message } = envelope.error;
    if (json) io.stdout.write(`${JSON.stringify(envelope)}\n`);
    else {
      io.stderr.write(`${code}: ${message}\n`);
      const last = envelope.error.current?.last;
      const label = (value) => oneLine(clean(typeof value === 'string' ? value : 'unknown'));
      if (last) io.stderr.write(`Changed by ${label(last.actor)} at ${label(last.ts)} (${label(last.op)}).\n`);
      if (hint) io.stderr.write(`hint: ${hint}\n`);
    }
    if (!known && io.env.CAIRN_DEBUG === '1') io.stderr.write(`${error?.stack ?? error}\n`);
    return ERRORS[code];
  }
}

function errorHint(error, opts) {
  if (!(error instanceof CairnError)) return null;
  const text = (value) => oneLine(clean(value));
  if (typeof error.details?.hint === 'string' && error.details.hint) {
    const hint = text(error.details.hint);
    if (hint) return hint;
  }
  if (error.code === 'actor_required') {
    return 'Pass `--actor <name>` or set `CAIRN_ACTOR` (for example: `CAIRN_ACTOR=owner`).';
  }
  if (error.code === 'validation' && error.message === 'Initialization is required.') {
    const data = typeof opts?.data === 'string' ? text(opts.data) : '';
    // The hint is meant to be copied, so the path is one shell word and the write names an actor.
    const word = shellWord(data);
    const cmd = `cairn init${data ? ` --data ${word}` : ''} --actor owner`;
    return `Run \`${cmd}\` to initialize a data folder, or \`cairnboard\` to start with ~/Cairn.`;
  }
  if (error.code === 'validation' && error.message === 'Title is required.') {
    return 'Pass `--title <value>`.';
  }
  if (error.code === 'usage' && typeof error.details?.suggestion === 'string' && error.details.suggestion) {
    const suggestion = text(error.details.suggestion);
    if (suggestion) return `did you mean \`${suggestion}\`?`;
  }
  if (error.code === 'not_found' && typeof error.details?.ref === 'string' && error.details.ref) {
    const ref = text(error.details.ref);
    if (ref) return `Could not find "${ref}".`;
  }
  return null;
}

// The prompt names what will change and where, so a human can tell what an agent asked for.
function describe(command, args, opts, io, prepared) {
  if (command.name === 'restore') args = [prepared.path];
  const value = command.writeOption && opts[command.writeOption];
  const flag = value === true ? [`--${command.writeOption}`] : value ? [`--${command.writeOption}`, value] : [];
  const words = [command.name, ...args, ...flag]
    .map((part) => oneLine(clean(part))).join(' ');
  const env = { ...io.env, ...(io.env.CAIRN_DATA ? { CAIRN_DATA: resolve(io.cwd, io.env.CAIRN_DATA) } : {}) };
  const where = command.name === 'init' && args[0] ? resolve(io.cwd, args[0])
    : command.needsData || ['init', 'restore'].includes(command.name)
      ? findDataDir({ flag: opts.data && resolve(io.cwd, opts.data), env, home: io.env.HOME ?? io.env.USERPROFILE, platform: platform() }).path
      : null;
  return where ? `${words} (data: ${oneLine(clean(where))})` : words;
}
