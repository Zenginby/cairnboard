// A small, fictional English data folder for the README screenshots. Built through the real CLI, so it always
// matches the current format; sample-data/ stays the test fixture.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../../cli/cairn.mjs', import.meta.url));

export function buildDemoData(dataDir, home) {
  const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_STATE_HOME: join(home, 'state') };
  delete env.CAIRN_DATA;
  delete env.CAIRN_ACTOR;
  mkdirSync(home, { recursive: true });
  const run = (args, actor = 'owner', input) => {
    const result = spawnSync(process.execPath, [cli, ...args, '--actor', actor, '--data', dataDir, '--json'],
      { env, input, encoding: 'utf8' });
    if (result.status !== 0) {
      throw new Error(`cairn ${args.slice(0, 2).join(' ')} failed: ${result.stderr || result.stdout}`);
    }
    return JSON.parse(result.stdout).data;
  };
  const init = spawnSync(process.execPath, [cli, 'init', dataDir, '--language', 'en', '--actor', 'owner', '--json'],
    { env, encoding: 'utf8' });
  if (init.status !== 0) throw new Error(`cairn init failed: ${init.stderr || init.stdout}`);

  const project = (title, tone, body) => run(['project', 'add', '--title', title, '--tone', String(tone),
    '--body', '-'], 'owner', body).id;
  const atlas = project('Atlas API', 2, 'REST API for the Atlas mobile app. Node 24, Postgres.\n\n'
    + 'Docs: [Wiki](obsidian://open?vault=Team%20wiki&file=atlas) · '
    + '[README](https://github.com/example/atlas-api/blob/main/README.md)\n');
  const lumen = project('Lumen site', 5, 'Marketing site and docs, built with Astro.\n');
  const agents = project('Agent queue', 7, 'Work handed to coding agents. Review before merging.\n');

  const card = (title, projectId, column, extra = []) => run(['card', 'add', '--title', title, '--project', projectId,
    '--column', column, ...extra]).id;
  card('Rate limit the login endpoint', atlas, 'backlog', ['--priority', 'urgent',
    '--needs', 'Pick the limit: 5 or 10 tries per minute']);
  card('Paginate the orders list', atlas, 'backlog', ['--priority', 'important']);
  card('Log slow queries', atlas, 'backlog');
  const secrets = run(['card', 'add', '--title', 'Move secrets to the vault', '--project', atlas, '--column', 'doing',
    '--priority', 'important', '--now', 'Staging done; production keys next', '--next', 'Rotate the old tokens',
    '--body', '-'], 'owner', 'Keys leave the repository and are read from the vault at start-up.\n\n'
    + '## Acceptance\n- [ ] Staging reads its keys from the vault\n- [ ] Production reads its keys from the vault\n'
    + '- [ ] The old tokens are revoked\n').id;
  run(['card', 'check', secrets, '1']);
  card('Health check returns build hash', atlas, 'done');
  card('Pricing page copy', lumen, 'backlog', ['--priority', 'low']);
  card('Search box for the docs', lumen, 'backlog');
  card('Dark mode for the docs', lumen, 'doing', ['--now', 'Tokens defined; code blocks still light']);
  card('Fix broken links after the move', lumen, 'done');

  const accept = '## Acceptance\n- [ ] Tests cover the change\n- [ ] Changelog entry\n';
  const task = (title, extra = []) => run(['card', 'add', '--title', title, '--project', agents, '--column', 'backlog',
    '--body', '-', ...extra], 'owner', `${title}.\n\n${accept}`).id;
  const upgrade = task('Upgrade the test runner');
  const typo = task('Add types to the date helpers');
  const flaky = task('Find the flaky login test');
  task('Write a migration for order notes', ['--priority', 'important']);
  run(['card', 'claim', upgrade], 'agent');
  run(['card', 'check', upgrade, '1'], 'agent');
  run(['card', 'update', upgrade, '--now', 'Runner upgraded; 2 snapshot tests to update',
    '--next', 'Update snapshots, then changelog'], 'agent');
  run(['card', 'comment', upgrade, 'Both failures are formatting only.'], 'agent');
  run(['card', 'claim', flaky], 'agent');
  run(['card', 'check', flaky, '1'], 'agent');
  run(['card', 'comment', flaky, 'It depended on the clock. Fixed; please review.'], 'agent');
  run(['card', 'move', flaky, 'review'], 'agent');
  run(['card', 'claim', typo], 'agent');
  run(['card', 'check', typo, '1'], 'agent');
  run(['card', 'check', typo, '2'], 'agent');
  const done = run(['card', 'show', typo], 'agent');
  run(['card', 'done', typo, '--if-revision', String(done.revision)], 'agent');

  run(['note', 'add', '--title', 'Release checklist', '--project', lumen, '--pin', '--body', '-'], 'owner',
    'Steps before a release of [[Lumen site]].\n\n1. Run the link check.\n2. Build the docs.\n3. Tag and push.\n\n'
    + '> The link check takes a minute and catches most problems after a move.\n\n'
    + '| Step | Who | Time |\n| --- | --- | --- |\n| Link check | Agent | 1 min |\n| Docs build | Agent | 3 min |\n'
    + '| Tag and push | You | 1 min |\n\nErrors follow the [[API error format]].\n');
  run(['note', 'add', '--title', 'API error format', '--project', atlas, '--pin', '--body', '-'], 'owner',
    'Every error returns `{ "error": { "code", "message" } }`.'
    + ' See [[Release checklist]] for the release steps.\n');

  // One date source for entries and the caller's journal page, so a run near midnight cannot split them.
  const day = (back) => new Date(Date.now() - back * 86400000).toISOString().slice(0, 10);
  run(['journal', 'add', '--date', day(0), '--project', atlas, '--title', 'Secrets move',
    '--item', 'Staging keys moved to the vault',
    '--decision', 'Rotate tokens on every release']);
  run(['journal', 'add', '--date', day(0), '--project', agents, '--title', 'Date helpers typed',
    '--item', 'Added types to 14 helpers',
    '--discovery', 'Two helpers were unused; removed'], 'agent');
  run(['journal', 'add', '--date', day(1), '--project', lumen, '--title', 'Link check', '--item',
    'Fixed 9 links after the docs move', '--lesson', 'Run the link check before every release']);
  run(['journal', 'add', '--date', day(3), '--project', atlas, '--title', 'Orders API review', '--item',
    'Listed slow queries', '--pitfall', 'The orders list loads every row; paginate it']);
  run(['journal', 'add', '--date', day(6), '--project', agents, '--title', 'Agent setup',
    '--item', 'Installed the Cairnboard skill for the agents'], 'agent');

  // The project's wiki: a folder of an Obsidian vault and a file of a local clone, both next to the data folder.
  const wiki = join(dirname(dataDir), 'team-wiki', 'atlas');
  const clone = join(dirname(dataDir), 'atlas-api');
  mkdirSync(join(wiki, 'decisions'), { recursive: true });
  mkdirSync(clone, { recursive: true });
  const page = (name, text) => writeFileSync(join(wiki, name), text);
  page('architecture.md', '# Architecture\n\nOne API service and one Postgres database.\n');
  page('authentication.md', '# Authentication\n\nEvery request carries a bearer token. Tokens are signed with a key'
    + ' from the vault; see [[002-vault|the decision]].\n\n## Token lifetime\n\n| Token | Lifetime | Renewed by |\n'
    + '| --- | --- | --- |\n| Access | 15 minutes | Refresh token |\n| Refresh | 30 days | Sign-in |\n\n'
    + '> [!WARNING] Rotate on every release\n> Old signing keys stay valid for one hour after a rotation.\n\n'
    + '## Failed sign-ins\n\nThe API answers `401` with a code. The limit per minute is still open.\n\n'
    + '## Related pages\n\n- [[architecture|Architecture]]\n- [[errors|Errors]]\n');
  page('errors.md', '# Errors\n\nEvery error has a code and a message.\n');
  page('releases.md', '# Releases\n\nTag, build, deploy to staging, then production.\n');
  page('decisions/001-postgres.md', '# 1. Use Postgres\n\nOne database for orders and accounts.\n');
  page('decisions/002-vault.md', '# 2. Keep secrets in the vault\n\nNo keys in the repository.\n');
  writeFileSync(join(clone, 'README.md'), '# Atlas API\n\nREST API for the Atlas mobile app.\n');

  const configPath = join(dataDir, '.cairn', 'config.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  config.agents = { project: agents };
  config.documents = { vaults: { 'Team wiki': '../team-wiki' },
    repos: { 'example/atlas-api': '../atlas-api' } };
  config.home = { ...(config.home ?? {}), featuredProject: atlas };
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
  return { atlas, lumen, agents, today: day(0) };
}

// The Pomodoro workspace is off by default, so only its own screenshot turns it on.
export function setPomodoro(dataDir, on) {
  const path = join(dataDir, '.cairn', 'config.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  config.extensions = { ...(config.extensions ?? {}), focusWorkspace: on };
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`);
}
