import { platform } from 'node:os';
import { resolve } from 'node:path';
import { oneLine } from '../../core/text.mjs';
import {
  HOOKS, HOOK_FILES, codexReview,
  checkAgents, cliInvocation, hookStatus, prepareHook, prepareHookRepair, prepareInstall, prepareRefresh,
  packageVersion, renderAgentsMd, repoRoot, requireStableAgentRoot,
} from '../../core/agent.mjs';
import { archiveAgentCards } from '../../core/agent-archive.mjs';
import { CairnError } from '../../core/errors.mjs';
import { ARCHIVE_DAYS_MAX, archiveDays, readSettings } from '../../core/settings.mjs';
import { human } from '../output.mjs';
import { readConfiguredFeatures } from './config.mjs';

export function agentCommands(commands) {
  const home = (io) => io.env.HOME ?? io.env.USERPROFILE;
  // Each hook is optional: absent is fine, present but pointing elsewhere or unreadable is not.
  const hookEntry = (io, kind, skill = 'claude') => {
    const invocation = cliInvocation(resolve(repoRoot));
    const { target } = kind === 'session' ? HOOK_FILES[skill].session : HOOKS[kind];
    try {
      const status = hookStatus({ home: home(io), invocation, env: io.env, kind, target: skill });
      return { target, ...status, ok: !status.installed || status.current };
    } catch {
      return { target, installed: false, current: false, ok: false };
    }
  };
  return [
    { name: 'agent install', summary: 'Install agent skills with confirmation.', args: [],
      options: { target: { type: 'string', multiple: true, summary: 'Select claude, agents or antigravity-cli; repeat as needed.' },
        hooks: { type: 'string', optionalValue: true,
          summary: 'Add hooks. Use write for the Claude Code wiki check or session for the board context.' } },
      mode: 'write', actor: false, needsData: false, dangerous: true,
      prepare: (args, opts, io) => {
        // A bare --hooks reads as an empty value and selects every hook.
        const kinds = opts.hooks === undefined ? [] : opts.hooks === '' ? Object.keys(HOOKS) : [opts.hooks];
        if (kinds.some((kind) => !Object.hasOwn(HOOKS, kind))) {
          throw new CairnError('usage', 'Unknown hook. Use --hooks, --hooks write or --hooks session.');
        }
        const plan = prepareInstall({
          home: home(io), commands, targets: opts.target, stderr: io.stderr,
          features: readConfiguredFeatures(opts, io),
        });
        if (!kinds.length) return plan;
        const invocation = cliInvocation(resolve(repoRoot));
        const hooks = Object.keys(HOOK_FILES).flatMap((target) => {
          const selected = kinds.filter((kind) => kind === 'write' ? target === 'claude'
            : plan.data.some((skill) => skill.target === target));
          return selected.length ? [prepareHook({ home: home(io), invocation, io, target, kinds: selected })] : [];
        });
        return { data: [...plan.data, ...hooks.flatMap((hook) => hook.data)],
          apply: () => { plan.apply(); hooks.forEach((hook) => hook.apply()); } };
      },
      run: (ctx, args, opts, io, plan) => {
        if (!opts['dry-run']) {
          plan.apply();
          const codex = plan.data.find(({ target }) => target === 'codex-session-hook');
          if (codex && ['new', 'changed'].includes(codex.status)) {
            return { data: plan.data, human: (data) => human(data) + '\n' + codexReview };
          }
        }
        return { data: plan.data };
      } },
    { name: 'agent check', summary: 'Check installed agent skill versions and CLI paths.', args: [], options: {},
      mode: 'read', needsData: false, dangerous: false,
      run: (ctx, args, opts, io) => {
        requireStableAgentRoot();
        const sessions = Object.keys(HOOK_FILES).map((target) => hookEntry(io, 'session', target));
        return { data: [...checkAgents({ home: home(io) }), hookEntry(io, 'write'), ...sessions] };
      } },
    { name: 'agent print', summary: 'Print a short AGENTS.md fragment.', args: [], options: {},
      mode: 'read', needsData: false, dangerous: false,
      run: () => {
        requireStableAgentRoot();
        const invocation = cliInvocation(repoRoot, platform());
        return { data: renderAgentsMd({ version: packageVersion, invocation, commands }) };
      } },
    { name: 'agent archive',
      summary: 'Move finished agent cards older than N days to the archive column.', args: [],
      options: { days: { type: 'string',
        summary: 'Archive after this many days, 0 to 365 (default: the setting; 0 is off).' } },
      mode: 'write', needsData: true, dangerous: false,
      prepare: (args, opts) => {
        // A batch has no single revision to check; each card is written against the revision it was selected at.
        if (opts['if-revision'] !== undefined) {
          throw new CairnError('usage', '--if-revision does not apply to agent archive.');
        }
        if (opts.days === undefined) return { days: null };
        const days = /^[0-9]{1,3}$/u.test(opts.days) ? Number(opts.days) : NaN;
        if (!(days >= 0 && days <= ARCHIVE_DAYS_MAX)) {
          throw new CairnError('usage', 'Days must be an integer from 0 to 365.');
        }
        return { days };
      },
      run: (ctx, args, opts, io, prepared) => {
        // A preview must not audit the configuration file, so it reads the loaded configuration instead.
        const days = prepared.days ?? (opts['dry-run'] ? archiveDays(ctx.config)
          : readSettings(ctx, { stats: false }).agentsArchiveDays);
        const data = archiveAgentCards(ctx, { days, dryRun: opts['dry-run'] === true });
        if (opts.json) return { data };
        const lines = data.moved.map(({ id, title }) => `${id ?? '-'}  ${oneLine(title)}`);
        const count = data.moved.length;
        const verb = opts['dry-run'] ? 'would archive' : 'archived';
        lines.push(days === 0 ? 'nothing to archive (archive days is off)'
          : `${verb} ${count} ${count === 1 ? 'card' : 'cards'} older than ${days} days`);
        return { data: lines.join('\n') };
      } },
    { name: 'post-update',
      summary: 'After an update, refresh unedited agent skills and repoint installed hooks.', args: [],
      options: {}, mode: 'write', actor: false, agentVisible: false, needsData: false, dangerous: false,
      prepare: (args, opts, io) => {
        const skills = prepareRefresh({ home: home(io), commands, features: readConfiguredFeatures(opts, io) });
        const hooks = prepareHookRepair({ home: home(io), invocation: cliInvocation(resolve(repoRoot)), io });
        return { data: { version: packageVersion, skills: skills.data, hooks: hooks.data },
          apply: () => { skills.apply(); hooks.apply(); } };
      },
      run: (ctx, args, opts, io, plan) => {
        if (!opts['dry-run']) plan.apply();
        return { data: plan.data, human: postUpdateHuman };
      } },
  ];
}

const KEPT = { edited: 'edited by hand', unsealed: 'installed by an older version' };

/** @param {{ version: string, skills: Array<{ target: string, status: string, reason?: string }>,
 *   hooks: Array<{ target: string, status: string, reason?: string }> }} data */
function postUpdateHuman({ version, skills, hooks }) {
  const lines = [`Cairnboard ${version}`];
  for (const { target, status, reason } of skills) {
    if (status === 'kept') {
      lines.push(`${target}: kept, ${KEPT[reason] ?? reason}; review with cairn agent install --target ${target}`);
    } else lines.push(`${target}: ${status}${reason ? ` (${reason})` : ''}`);
  }
  for (const { target, status, reason } of hooks) lines.push(`${target}: ${status}${reason ? ` (${reason})` : ''}`);
  if (!skills.length && !hooks.length) lines.push('No agent skills or hooks to update.');
  return lines.join('\n');
}
