// README screenshots: builds the app, starts it on a fictional English data folder in a temp dir and saves
// light and dark PNGs to docs/images/. Usage: npm run screenshots [-- --scale 1]
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import * as index from '../core/index.mjs';
import { setPomodoro } from './lib/demo-data.mjs';
import { root, withDemo } from './lib/demo-server.mjs';

const outDir = join(root, 'docs', 'images');
const scaleAt = process.argv.indexOf('--scale');
const scale = scaleAt > 0 ? Number(process.argv[scaleAt + 1]) : 1;
if (!(scale > 0)) throw new Error('Usage: npm run screenshots [-- --scale <number above 0>]');

async function main() {
  await withDemo(async ({ demo, dataDir, baseURL, openRead, newPage }) => {
    const ctx = openRead();
    const byTitle = (type, title) => index.rows(ctx, type).find((row) => row.title === title)?.id;
    const shots = [
      { name: 'board', path: '/board' },
      { name: 'card', path: '/board', click: 'Move secrets to the vault' },
      { name: 'agents', path: '/agents' },
      { name: 'home', path: '/' },
      { name: 'project', path: `/projects/${demo.atlas}`, open: 'Wiki' },
      { name: 'project-wiki', path: `/projects/${demo.atlas}/docs/vault-team-wiki/atlas/authentication.md` },
      { name: 'note', path: `/notes/${byTitle('note', 'Release checklist')}` },
      { name: 'journal', path: `/journal/${demo.today}` },
      { name: 'search', path: '/board', search: 'vault' },
      { name: 'pomodoro', path: '/pomodoro', plan: 3 },
    ];

    mkdirSync(outDir, { recursive: true });
    for (const mode of ['light', 'dark']) {
      const page = await newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: scale,
        colorScheme: mode });
      for (const shot of shots) {
        setPomodoro(dataDir, shot.name === 'pomodoro');
        const response = await page.goto(`${baseURL}${shot.path}`, { waitUntil: 'networkidle' });
        if (!response?.ok()) throw new Error(`${shot.name}: HTTP ${response?.status()}`);
        if (shot.open) await page.locator('summary', { hasText: shot.open }).first().click();
        if (shot.click) {
          await page.getByText(shot.click, { exact: true }).first().click();
          // The dialog opens first and loads the card after; wait for its title, not just the frame.
          await page.locator('dialog[open]').getByText(shot.click, { exact: true }).waitFor();
        }
        if (shot.search) {
          await page.locator('[data-search-open]').first().click();
          await page.locator('[data-search-input]').fill(shot.search);
          await page.locator('[data-search-results] [role="option"]').first().waitFor();
        }
        for (let at = 0; at < (shot.plan ?? 0); at++) {
          await page.locator('[data-focus-add-today][data-planned="false"]').first().click();
          await page.waitForFunction((count) => document.querySelectorAll('[data-plan-id]').length === count, at + 1);
        }
        await page.evaluate(() => document.fonts.ready);
        const file = join(outDir, `${shot.name}-${mode}.png`);
        await page.screenshot({ path: file });
        console.log(`docs/images/${shot.name}-${mode}.png`);
      }
      await page.context().close();
    }
  });
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
