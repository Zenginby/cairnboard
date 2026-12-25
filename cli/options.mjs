import { parseArgs } from 'node:util';

export const string = (summary) => ({ type: 'string', summary });
export const boolean = (summary) => ({ type: 'boolean', summary });

export const commonOptions = {
  help: { ...boolean('Show command help.'), short: 'h' },
  json: boolean('Return a JSON envelope.'), compact: boolean('Return one line per item.'),
  data: string('Use this data directory.'),
  project: string('Select a project by id, path, title or alias (case-insensitive exact name).'),
  actor: string('Name the write actor.'), 'dry-run': boolean('Preview without writing.'),
  'if-revision': string('Require this revision for a write.'), raw: boolean('Keep hidden characters.'),
  'max-bytes': string('Limit body bytes (default: 65536).'),
};
export const readOptions = { preset: string('Read an uninitialized directory with default or tr-wiki schema.') };
export const contextOptions = {
  budget: string('Token budget, characters / 4 (default: 1200).'),
  hook: string('Use session-start for Claude Code and Codex or antigravity-session-start for Antigravity.'),
};

export function options(definitions) {
  return Object.fromEntries(Object.entries(definitions).map(([name, { type, multiple, short }]) =>
    [name, { type, ...(multiple ? { multiple } : {}), ...(short ? { short } : {}) }]));
}

export const isSessionHook = (value) => value === 'session-start' || value === 'antigravity-session-start';

// Recognize the hook before the runtime check can load SQLite or emit a diagnostic.
export function isSessionHookInvocation(args) {
  if (!args.includes('context')) return false;
  try {
    const { positionals, values } = parseArgs({ args, allowPositionals: true,
      options: options({ ...commonOptions, ...readOptions, ...contextOptions }) });
    return positionals.length === 1 && positionals[0] === 'context' && !values.help
      && isSessionHook(values.hook) && values.hook;
  } catch {
    return false;
  }
}
