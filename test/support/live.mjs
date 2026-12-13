import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const liveBudgetMs = process.env.CAIRN_LIVE_STRICT === '1' ? 2000 : 15_000;

export function liveUnavailable(t, reason) {
  if (process.env.CAIRN_LIVE_STRICT === '1') throw new Error(reason);
  t.skip(reason);
}

// A missing browser or app build skips a local run. CI sets CAIRN_REQUIRE_INTEGRATION=1 so the same gap fails
// there instead of passing silently with the browser coverage gone.
export function requireIntegration(reason) {
  if (process.env.CAIRN_REQUIRE_INTEGRATION === '1') {
    throw new Error(`${reason} (CAIRN_REQUIRE_INTEGRATION=1: browser and app build are required here.)`);
  }
}

export function integrationUnavailable(t, reason) {
  requireIntegration(reason);
  liveUnavailable(t, reason);
}

export const missingAppBuild = 'Astro output missing; run npm run build:app to enable integration coverage.';

// The `skip` test option for tests that render the built app: the reason without the build, false with it.
export function appBuildSkip() {
  if (existsSync(fileURLToPath(new URL('../../dist/app/server/entry.mjs', import.meta.url)))) return false;
  requireIntegration(missingAppBuild);
  return missingAppBuild;
}

// Register before temporary directories: resources stop before their backing files are removed.
export function liveCleanup(t) {
  const callbacks = [];
  t.after(async () => {
    const errors = [];
    for (const close of callbacks.reverse()) {
      try { await close(); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, 'Live test cleanup failed.');
  });
  return (close) => callbacks.push(close);
}
