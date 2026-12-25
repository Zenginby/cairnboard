# Contributing

## Development setup

Requires Node.js ≥ 22.23.4. Use the latest release of its line: the tests need newer test runner features than the first
Node 24 releases have.

```sh
git clone https://github.com/Zenginby/cairnboard.git
cd cairnboard
npm run hooks:install
npm ci
npm run build:cli
node dist/cairn.mjs init ~/Cairn --language en --actor owner
npm start
```

`npm start` builds and starts the web interface. Run `node dist/cairn.mjs` for CLI help or `npm link` to add
`cairn` and `cairnboard` to your PATH.

Run `npm run test:pack` to build, pack and install the npm package in temporary directories and check that it starts.
To pack and verify existing build output, use `npm run test:pack -- --pack cairnboard.tgz`.
To check an existing tarball, use `npm run test:pack -- --tarball cairnboard.tgz`.

## Checks and conventions

- Code, file, data-key and command names are English; user-facing text lives in `src/i18n/`.
- Run `npm run check:types` to check JavaScript types in `core/` without emitting files.
- Run `npm run check:style` to check changed lines against the Git base (override with `-- --base <ref>`).
- Run `npm run check:architecture` to verify layer import boundaries and `process.env` restrictions in `core/`.
- Tests: `npm test` (Node built-in test runner, no dependencies). Run `npm run build:cli` and `npm run build:app`
  first, as CI does; without the app build the web interface tests skip.
  Test workers skip filesystem and SQLite flushes by default. Durability and crash tests always use real flushes.
  Set `CAIRN_TEST_NO_FSYNC=0` in the environment to run the whole suite with real flushes, as nightly CI does.
- Prototype acceptance: `npm run design:check` (requires a browser; see [Checking the prototypes](design/README.md#checking-the-prototypes)).
- README screenshots: `npm run screenshots` rewrites `docs/images/` from fictional data (dates change, so run it only
  when the UI changed). It needs Playwright's Chromium: `npx playwright-core install chromium`, or `CAIRN_BROWSER_PATH`.
  `npm run demo:gif` records the README demo the same way and also needs `ffmpeg`.
- Never put personal data (names, e-mail addresses, home paths, machine names) into files, commit messages,
  branch names or pull request descriptions. Use `example.com` and invented names in tests.
- A user-visible change adds a changelog fragment, `changelog.d/<issue>.<breaking|added|changed|fixed>.md`, instead
  of a line in `CHANGELOG.md`; [changelog.d/README.md](changelog.d/README.md) describes the format. The release step
  collects the fragments, so parallel pull requests do not conflict in `CHANGELOG.md`.
- Releases follow the checklist in [docs/releasing.md](docs/releasing.md).

## B1.5 live-update acceptance

Run `npm run test:live` alone on a machine with native file watching, loopback access and Chrome.
It sets `CAIRN_LIVE_STRICT=1`, runs the SSE and browser tests sequentially, and requires a CLI claim
and the resulting Board update within two seconds. A skipped integration test is not acceptance.
The normal suite asserts the same event and card movement with a 15-second budget under parallel load.
Browser failures include every HTTP response with status 400 or above and its URL; console errors are not filtered.

The watcher debounces for 150 ms with a maximum scheduled wait of one second. These timers cannot
preempt a busy event loop or synchronous index refresh. Chokidar's `atomic` coalesces an unlink/add
pair for an atomic save into a change; notifications describe the resulting state, not every intermediate
write. Scheduling and filesystem/index work can delay delivery under load. OS watcher exhaustion or
lost native notifications can still miss a live update; focus reconciliation and the five-minute refresh
recover the final state, but do not guarantee two-second delivery in that fallback mode.

Hidden tabs close their SSE stream and reconnect when visible. With HTTP/1.1, six or more visible
windows on the same origin can still exhaust the browser's connection pool and delay page fetches.
