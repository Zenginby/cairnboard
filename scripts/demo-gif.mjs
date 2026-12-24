// The README demo: an agent's terminal above the agent board, which updates live as the commands run. The commands
// and their output are real; only the typing is staged. Writes docs/images/demo.gif. Needs ffmpeg.
// Usage: npm run demo:gif
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as index from '../core/index.mjs';
import { root, withDemo } from './lib/demo-server.mjs';

const WIDTH = 1200, TERMINAL = 250, BOARD = 700, ROWS = 7;
const TITLE = 'Write a migration for order notes';
const out = join(root, 'docs', 'images', 'demo.gif');
const cli = join(root, 'cli', 'cairn.mjs');

const terminalHtml = `<!doctype html><meta charset="utf-8"><style>
  body { margin: 0; height: ${TERMINAL}px; box-sizing: border-box; padding: 18px 28px; overflow: hidden;
    display: flex; flex-direction: column; justify-content: flex-end; background: #16181d; color: #d7dae0;
    font: 18px/1.55 ui-monospace, Menlo, Consolas, "DejaVu Sans Mono", monospace; }
  div { white-space: pre; overflow: hidden; text-overflow: ellipsis; flex: none; }
  .command { color: #fff; } .command::before { content: "agent $ "; color: #7fd6a4; }
  .output { color: #9aa1ad; } .typing::after { content: "\\2588"; color: #7fd6a4; }
</style><body></body>`;

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.error?.code === 'ENOENT') throw new Error(`${command} is not installed.`);
  if (result.status !== 0) throw new Error(`${command} failed: ${result.stderr}`);
}

async function main() {
  const temp = mkdtempSync(join(tmpdir(), 'cairn-demo-'));
  try {
    await withDemo(async ({ demo, dataDir, home, baseURL, openRead, newPage, browser }) => {
      const board = await newPage({ viewport: { width: WIDTH, height: BOARD }, colorScheme: 'light' });
      const terminal = await browser.newPage({ viewport: { width: WIDTH, height: TERMINAL } });
      await terminal.setContent(terminalHtml);
      const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_STATE_HOME: join(home, 'state'),
        CAIRN_DATA: dataDir, CAIRN_ACTOR: 'agent' };
      const cairn = (args) => {
        const result = spawnSync(process.execPath, [cli, ...args], { env, encoding: 'utf8' });
        if (result.status !== 0) throw new Error(`cairn ${args.join(' ')} failed: ${result.stderr}`);
        return result.stdout.trim().split('\n').filter(Boolean);
      };

      // A second waiting card, so the Backlog column stays on the board after the claim.
      cairn(['card', 'add', '--title', 'Document the retry policy', '--project', demo.agents, '--column', 'backlog',
        '--priority', 'low', '--actor', 'owner']);
      await board.goto(`${baseURL}/agents`, { waitUntil: 'networkidle' });
      await board.evaluate(() => document.fonts.ready.then(() => undefined));

      // Each frame is a pair of pictures and how long it stays on screen.
      const frames = [], pictures = { terminal: 0, board: 0 };
      const shoot = async (page, name) => {
        pictures[name] += 1;
        await page.screenshot({ path: join(temp, `${name}-${pictures[name]}.png`) });
      };
      const hold = (seconds) => frames.push({ ...pictures, seconds });
      const lines = [];
      const draw = async (typing) => {
        await terminal.evaluate(([rows, live]) => {
          document.body.replaceChildren(...rows.map(([kind, text], at) => {
            const row = document.createElement('div');
            row.className = kind + (live && at === rows.length - 1 ? ' typing' : '');
            row.textContent = text;
            return row;
          }));
        }, [lines.slice(-ROWS), typing]);
        await shoot(terminal, 'terminal');
      };
      const type = async (text) => {
        lines.push(['command', '']);
        for (let at = 0; at < text.length; at += 3) {
          lines.at(-1)[1] = text.slice(0, at + 3);
          await draw(true);
          hold(0.08);
        }
        hold(0.4);
      };

      const id = index.rows(openRead(), 'card').find((row) => row.title === TITLE).id;
      const step = async ({ text, args, output = () => [], shown, seconds }) => {
        await type(text);
        lines.push(...output(cairn(args)).map((line) => ['output', line]), ['command', '']);
        await draw(true);
        hold(0.5);
        if (shown) {
          await shown();
          await board.mouse.move(0, 0);
          await board.waitForTimeout(400);
          await shoot(board, 'board');
        }
        hold(seconds);
        lines.pop();
      };
      const card = board.locator(`#card-${id}`);
      const inColumn = (label) => board.waitForFunction(([cardId, name]) => document.getElementById(cardId)
        ?.closest('section, [data-column]')?.textContent.trimStart().startsWith(name), [`card-${id}`, label]);

      lines.push(['command', '']);
      await draw(true);
      lines.pop();
      await shoot(board, 'board');
      hold(1.5);
      await step({ text: 'cairn card list --unassigned --column-role todo --project "Agent queue" --compact',
        args: ['card', 'list', '--unassigned', '--column-role', 'todo', '--project', 'Agent queue', '--compact'],
        output: (rows) => rows, seconds: 2 });
      await step({ text: `cairn card claim ${id}`, args: ['card', 'claim', id], output: (rows) => rows.slice(0, 2),
        shown: () => inColumn('Doing'), seconds: 3 });
      for (const item of ['1', '2']) {
        await step({ text: `cairn card check ${id} ${item}`, args: ['card', 'check', id, item],
          shown: () => card.getByText(`${item}/2`).waitFor(), seconds: 2.5 });
      }
      await step({ text: `cairn card comment ${id} "Migration and rollback both tested."`,
        args: ['card', 'comment', id, 'Migration and rollback both tested.'],
        shown: () => card.getByText('rollback both tested').waitFor(), seconds: 3 });
      await step({ text: `cairn card done ${id}`, args: ['card', 'done', id], output: (rows) => rows.slice(0, 2),
        shown: () => inColumn('Done'), seconds: 4 });

      const list = (name) => {
        const path = join(temp, `${name}.txt`);
        const entry = (frame) => `file '${name}-${frame[name]}.png'\nduration ${frame.seconds}\n`;
        // The concat demuxer ignores the last duration, so the last picture is listed once more.
        writeFileSync(path, `${frames.map(entry).join('')}file '${name}-${frames.at(-1)[name]}.png'\n`);
        return ['-f', 'concat', '-safe', '0', '-i', path];
      };
      mkdirSync(join(root, 'docs', 'images'), { recursive: true });
      run('ffmpeg', ['-y', '-loglevel', 'error', ...list('terminal'), ...list('board'), '-filter_complex',
        '[0][1]vstack,fps=12.5,split[a][b];[a]palettegen=stats_mode=full[p];'
        + '[b][p]paletteuse=dither=none:diff_mode=rectangle', out]);
      const total = frames.reduce((sum, frame) => sum + frame.seconds, 0);
      console.log(`docs/images/demo.gif: ${total.toFixed(1)} s, ${(statSync(out).size / 1024 / 1024).toFixed(2)} MB`);
    });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
