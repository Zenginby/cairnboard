import { createInterface } from 'node:readline';
import { CairnError } from '../core/errors.mjs';
import { oneLine, stripHidden } from '../core/text.mjs';

// Variables set by coding agents' shells, for each skill target in core/agent.mjs. A terminal alone is no proof of a
// human: agents can drive a pseudo-terminal, so dangerous commands refuse outright inside a known agent. This is a
// speed bump, not a boundary (see "Who may do what" in docs/settings.md).
export const AGENT_SHELLS = {
  claude: ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT'],
  // Codex, Gemini CLI and Cursor share this skill folder.
  agents: ['CODEX_SANDBOX', 'CODEX_THREAD_ID', 'GEMINI_CLI', 'CURSOR_AGENT'],
  // Seen in the shell of Antigravity CLI 1.6.4.
  'antigravity-cli': ['ANTIGRAVITY_AGENT'],
};
const AGENT_MARKERS = Object.values(AGENT_SHELLS).flat();
export const inAgentShell = (io) => AGENT_MARKERS.some((name) => io.env?.[name]);

/**
 * 'owner' when no actor was named and a person most likely typed this command: a terminal on every stream, no known
 * coding agent, no machine-readable output. An empty --actor is a mistake, not a missing one.
 */
export function defaultActor(io, opts) {
  if (opts.actor !== undefined || io.env.CAIRN_ACTOR || opts.json === true) return null;
  if (io.isTTY !== true || io.stdout?.isTTY !== true) return null;
  return inAgentShell(io) ? null : 'owner';
}

export function shellWord(value, platform = 'posix') {
  // cmd and PowerShell expand some characters even inside double quotes, and PowerShell also ends a string at a
  // typographic quote. A hint meant to be copied carries only characters known to be plain.
  if (platform === 'win32' && !/^[\p{L}\p{M}\p{N} \w@+=:,.()~/\\-]+$/u.test(value)) return '<value>';
  if (/^[\w@%+=:,./-]+$/u.test(value)) return value;
  // A trailing backslash would escape the closing quote.
  if (platform === 'win32') return `"${value.replace(/\\+$/u, '$&$&')}"`;
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function requireTerminal(io, command = '') {
  if (inAgentShell(io)) {
    if (command) throw new CairnError('confirmation_required', 'A coding agent cannot run setup.',
      { hint: `Run \`${command}\` yourself in a terminal.` });
    throw new CairnError('confirmation_required', 'A coding agent cannot confirm this; run it yourself in a terminal.');
  }
  if (!io.isTTY) throw new CairnError('confirmation_required', 'Confirmation requires a terminal.');
}

export async function confirm(io, message) {
  requireTerminal(io);
  io.stderr.write(`${oneLine(stripHidden(message).text)} Type yes: `);
  const lines = createInterface({ input: io.stdin, crlfDelay: Infinity, terminal: false });
  try {
    for await (const line of lines) return line.trim() === 'yes';
    return false;
  } finally {
    lines.close();
  }
}
