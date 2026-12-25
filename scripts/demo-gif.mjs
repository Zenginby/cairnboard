// The README demo: in an agent's panel you ask for a project, then for a feature. The agent opens the project and a
// card and works through it while the pages below update live. The conversation and the work on the code are
// scripted, no agent runs; the cairn commands are real, and so is what the pages show. Writes docs/images/demo.gif.
// Needs ffmpeg. Usage: npm run demo:gif
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { root, withDemo } from './lib/demo-server.mjs';

const WIDTH = 1200, PANEL = 330, BOARD = 780, ROWS = 9;
const out = join(root, 'docs', 'images', 'demo.gif');
const cli = join(root, 'cli', 'cairn.mjs');

const PROJECT = 'Online shop', TITLE = 'Export orders as CSV';
const CRITERIA = ['## Acceptance', '- [ ] Orders download as a CSV file', '- [ ] Tests cover the export'];

const panelHtml = `<!doctype html><meta charset="utf-8"><style>
  body { margin: 0; height: ${PANEL}px; box-sizing: border-box; padding: 14px 24px 16px; overflow: hidden;
    display: flex; flex-direction: column; justify-content: space-between; background: #16181d; color: #d7dae0;
    font: 18px/27px ui-monospace, Menlo, Consolas, "DejaVu Sans Mono", monospace; }
  #log { height: ${ROWS * 27}px; display: flex; flex-direction: column; justify-content: flex-end; overflow: hidden; }
  #log div { white-space: pre; overflow: hidden; text-overflow: ellipsis; flex: none; height: 27px; }
  .you { color: #fff; } .you::before { content: "You    "; color: #8ab4f8; }
  .agent { color: #fff; } .agent::before { content: "Agent  "; color: #7fd6a4; }
  .thought { color: #9aa1ad; font-style: italic; padding-left: 7ch; }
  .command { color: #d7dae0; padding-left: 7ch; } .command::before { content: "$ "; color: #7fd6a4; }
  .more { color: #d7dae0; padding-left: 9ch; }
  .output, .work { color: #9aa1ad; padding-left: 9ch; }
  #input { height: 42px; line-height: 42px; box-sizing: border-box; padding: 0 14px; border-radius: 10px;
    background: #23262d; color: #fff; white-space: pre; overflow: hidden; }
  #input.empty { color: #7d8490; } #input.live::after { content: "\\2588"; color: #8ab4f8; }
</style><body><div id="log"></div><div id="input"></div></body>`;

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.error?.code === 'ENOENT') throw new Error(`${command} is not installed.`);
  if (result.status !== 0) throw new Error(`${command} failed: ${result.stderr}`);
}

async function main() {
  const temp = mkdtempSync(join(tmpdir(), 'cairn-demo-'));
  try {
    await withDemo(async ({ dataDir, home, baseURL, newPage, browser }) => {
      const board = await newPage({ viewport: { width: WIDTH, height: BOARD }, colorScheme: 'light' });
      const panel = await browser.newPage({ viewport: { width: WIDTH, height: PANEL } });
      await panel.setContent(panelHtml);
      board.setDefaultTimeout(10000);
      const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_STATE_HOME: join(home, 'state'),
        CAIRN_DATA: dataDir, CAIRN_ACTOR: 'agent' };
      const cairn = (args, input) => {
        const result = spawnSync(process.execPath, [cli, ...args], { env, input, encoding: 'utf8' });
        if (result.status !== 0) throw new Error(`cairn ${args.join(' ')} failed: ${result.stderr}`);
        return result.stdout.trim();
      };
      const open = (path) => board.goto(`${baseURL}${path}`, { waitUntil: 'networkidle' });
      await open('/projects');
      await board.evaluate(() => document.fonts.ready.then(() => undefined));

      // Each frame is a pair of pictures and how long it stays on screen.
      const frames = [], pictures = { panel: 0, board: 0 };
      const shoot = async (page, name) => {
        pictures[name] += 1;
        await page.screenshot({ path: join(temp, `${name}-${pictures[name]}.png`) });
      };
      const log = [];
      let input = '';
      const show = async (seconds) => {
        await panel.evaluate(([rows, text]) => {
          document.getElementById('log').replaceChildren(...rows.map(([kind, line]) => {
            const row = document.createElement('div');
            row.className = kind;
            row.textContent = line;
            return row;
          }));
          const box = document.getElementById('input');
          box.className = text ? 'live' : 'empty';
          box.textContent = text || 'Ask your agent';
        }, [log.slice(-ROWS), input]);
        await shoot(panel, 'panel');
        frames.push({ ...pictures, seconds });
      };
      const say = async (kind, text, seconds) => {
        log.push([kind, '']);
        const words = text.split(' ');
        for (let count = 2; count < words.length; count += 2) {
          log.at(-1)[1] = words.slice(0, count).join(' ');
          await show(0.08);
        }
        log.at(-1)[1] = text;
        await show(seconds);
      };
      const think = async (...thoughts) => {
        log.push(['', ''], ['thought', '']);
        for (const dots of ['.', '..', '...', '.', '..']) {
          log.at(-1)[1] = `Thinking${dots}`;
          await show(0.24);
        }
        log.pop();
        for (const [at, text] of thoughts.entries()) await say('thought', text, at === thoughts.length - 1 ? 1.6 : 0.3);
      };
      const work = async (text, seconds) => { log.push(['work', text]); await show(seconds); };
      // Runs one cairn command and waits until the board shows its result.
      const step = async ({ rows, args, stdin, output = false, shown, seconds }) => {
        rows.forEach((row, at) => log.push([at ? 'more' : 'command', row]));
        await show(0.7);
        const result = cairn(args, stdin);
        // The second line of the result starts with the new card's id, which the next commands use.
        if (output) log.push(['output', result.split('\n')[1]]);
        await shown(result);
        await board.mouse.move(0, 0);
        await board.waitForTimeout(400);
        await shoot(board, 'board');
        await show(seconds);
        return result;
      };
      const card = board.locator('[id^="card-"]').filter({ hasText: TITLE });
      const inColumn = (label) => board.waitForFunction(([title, name]) =>
        [...document.querySelectorAll('[id^="card-"]')].find((item) => item.textContent.includes(title))
        ?.closest('section, [data-column]')?.textContent.trimStart().startsWith(name), [TITLE, label]);

      const command = (text, args, shown, seconds, output) => step({ rows: [text], args, shown, seconds, output });
      const ask = async (text) => {
        for (let at = 4; at < text.length + 4; at += 4) {
          input = text.slice(0, at);
          await show(0.08);
        }
        await show(0.5);
        input = '';
        if (log.length) log.push(['', '']);
        log.push(['you', text]);
      };
      const idIn = (result) => result.match(/\b[cp]-[a-z0-9]+\b/)[0];

      await shoot(board, 'board');
      await show(1);
      await ask('Start a project for our online shop.');
      await think('A project keeps its cards, notes and journal together.');
      const project = idIn(await command(`cairn project add --title "${PROJECT}"`,
        ['project', 'add', '--title', PROJECT],
        () => board.getByText(PROJECT).first().waitFor(), 2.4, true));
      log.push(['', '']);
      await say('agent', 'The project is open. What comes first?', 1);

      await ask('Customers want to download their orders as CSV. Put it on the board and build it.');
      await open(`/board?project=${project}`);
      await shoot(board, 'board');
      await show(0.8);
      await think('This needs a card with two criteria: the export and its tests.');
      const id = idIn(await step({
        rows: [`cairn card add --title "${TITLE}" --project "${PROJECT}" --body - <<EOF`, ...CRITERIA, 'EOF'],
        args: ['card', 'add', '--title', TITLE, '--project', PROJECT, '--body', '-'],
        stdin: `${CRITERIA.join('\n')}\n`, output: true, shown: () => inColumn('Backlog'), seconds: 2.4 }));
      await command(`cairn card claim ${id}`, ['card', 'claim', id], () => inColumn('Doing'), 2);

      await think('The orders list already loads what I need. Export first, then the tests.');
      await work('Edited src/orders/export.mjs', 0.9);
      await command(`cairn card check ${id} 1`, ['card', 'check', id, '1'], () => card.getByText('1/2').waitFor(), 1.5);
      const now = 'CSV download works on the orders page';
      await command(`cairn card update ${id} --now "${now}"`, ['card', 'update', id, '--now', now],
        () => card.getByText(now).waitFor(), 1.8);
      await work('Edited test/orders-export.test.mjs', 0.7);
      await work('Ran npm test: all passed', 0.9);
      await command(`cairn card check ${id} 2`, ['card', 'check', id, '2'], () => card.getByText('2/2').waitFor(), 1.5);
      await command(`cairn card done ${id}`, ['card', 'done', id], () => inColumn('Done'), 2);
      const entry = 'Orders download as a CSV file; tests cover it';
      await step({
        rows: [`cairn journal add --title "Orders export" --project "${PROJECT}" \\`, `--item "${entry}"`],
        args: ['journal', 'add', '--title', 'Orders export', '--project', PROJECT, '--item', entry], seconds: 2.4,
        shown: async (result) => {
          await open(`/journal/${result.match(/\d{4}-\d{2}-\d{2}/)[0]}`);
          await board.getByText(entry).first().evaluate((item) => item.scrollIntoView({ block: 'center' }));
        } });
      log.push(['', '']);
      await say('agent', 'Done. Orders now download as CSV. The card is closed and the work is in the journal.', 4);

      const total = frames.reduce((sum, frame) => sum + frame.seconds, 0);
      const list = (name) => {
        const path = join(temp, `${name}.txt`);
        const entry = (frame) => `file '${name}-${frame[name]}.png'\nduration ${frame.seconds}\n`;
        // Some ffmpeg versions ignore the last duration, so the last picture is listed once more and -t cuts the rest.
        writeFileSync(path, `${frames.map(entry).join('')}file '${name}-${frames.at(-1)[name]}.png'\n`);
        return ['-f', 'concat', '-safe', '0', '-i', path];
      };
      mkdirSync(join(root, 'docs', 'images'), { recursive: true });
      run('ffmpeg', ['-y', '-loglevel', 'error', ...list('panel'), ...list('board'), '-filter_complex',
        '[0][1]vstack,fps=12.5,split[a][b];[a]palettegen=stats_mode=full[p];'
        + '[b][p]paletteuse=dither=none:diff_mode=rectangle', '-t', String(total), out]);
      console.log(`docs/images/demo.gif: ${total.toFixed(1)} s, ${(statSync(out).size / 1024 / 1024).toFixed(2)} MB`);
    });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
