import { checkRuntime } from './runtime.mjs';

await checkRuntime();
// Keep SQLite out of the bundle's static imports so the CLI can handle a missing built-in at startup.
export const { DatabaseSync } = await import('node:sqlite');
