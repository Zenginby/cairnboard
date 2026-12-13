// CI only: point the browser tests at Playwright's full Chromium instead of its headless shell, the way a local run
// with an installed Chrome and CAIRN_BROWSER_PATH does. Writes the variable to GITHUB_ENV for the later steps.
import { appendFileSync, statSync } from 'node:fs';
import { chromium } from 'playwright-core';

const path = chromium.executablePath();
if (!statSync(path, { throwIfNoEntry: false })?.isFile()) {
  console.error(`Chromium is missing at ${path}. Run: npx playwright-core install --no-shell chromium`);
  process.exit(1);
}
if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, `CAIRN_BROWSER_PATH=${path}\n`);
console.log(`CAIRN_BROWSER_PATH=${path}`);
