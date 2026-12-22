# Release Notes After an Update and Backup Before It: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** After an update the user sees in a few lines what changed, and the Update button saves the data folder first.

**Architecture:** Notes ship as one JSON file per release and are read by a new core module. The server compares its
version with the last one it ran, kept in the local state folder, and adds one item to the notification list; Settings
shows the same notes. The install route takes a snapshot with `createBackup` before it writes the update request.

**Tech Stack:** Node.js 24.24+, Astro SSR, vanilla JS modules, `semver`, `node:test`, Playwright headless shell.

**Spec:** `docs/superpowers/specs/2026-12-22-update-notes-design.md`

## Global Constraints

- Read `AGENTS.md`, and `DESIGN.md` before UI work. Tokens only; no hand-written colors, spacing, radii or durations.
- Every visible string is in both `src/i18n/en.json` and `src/i18n/tr.json`. Note lines are drawn with `textContent` or
  Astro escaping, never as HTML.
- Notes: `release-notes/X.Y.Z.json` = `{ "en": ["…"], "tr": ["…"] }`; 1 to 5 lines per language, the same number in
  both, at most 160 characters each, no line breaks.
- State file: `update-version.json` with `running`, `from`, `at`. Panel item key: `notes:X.Y.Z`, listed for 14 days.
- Automatic snapshots: `.cairn/backup`, suffix `-before-update`, newest 3 kept.
- No failure in reading or writing notes or version state may stop the server or a page.
- Browser tests run only with `CAIRN_BROWSER_PATH` set to the Playwright headless shell, never a desktop Chrome.
- During a task run only the related test files. Before each pull request run `npm test` in parallel shards
  (`--test-shard`), `check:types`, `check:style`, `check:architecture`, `design:lint`, `build:app` and `test:pack`.
- Tasks 1 to 3 are pull request 1 (closes #151). Task 4 is pull request 2 (closes #69), from the updated `main`.

## Review Focus

1. The update check is switched off: the notes still appear, because `status()` returns null then. (Task 3)
2. More than 50 cards wait: the notes item is still listed. (Task 3)
3. The running version has no notes file: no panel item, no empty Settings block, no error. (Task 2)
4. Update is pressed twice while the backup runs: one snapshot, one request. (Task 4)
5. A write is in progress or the disk is full: the page names the reason, the button works again and no request file is
   left for the launcher. (Task 4)

---

### Task 1: Notes files and release tooling

**Files:**
- Create: `core/release-notes.mjs`, `release-notes/0.11.0.json`, `scripts/release-notes.mjs`,
  `test/release-notes.test.mjs`
- Modify: `package.json` (`files` gains `release-notes/`; script `release:notes`), `scripts/release-version.mjs`,
  `scripts/pack-smoke.mjs`, `test/release-version.test.mjs`, `docs/releasing.md`

**Interfaces:**
- Produces: `noteProblems(value: unknown): string[]` (empty when valid);
  `readNotes(version: string, root = repoRoot): { en: string[], tr: string[] } | null` (null when missing or invalid);
  `notesBetween(from: string | null, running: string, root = repoRoot): Array<{ version, en, tr }>`, newest first.

- [ ] **Step 1: Write the failing tests** in `test/release-notes.test.mjs`, with files in a `tempDir(t)`:

```js
assert.deepEqual(noteProblems({ en: ['a'], tr: ['b'] }), []);
for (const bad of [null, {}, { en: ['a'] }, { en: [], tr: [] }, { en: ['a', 'b'], tr: ['c'] },
  { en: [' '], tr: ['b'] }, { en: ['a\nb'], tr: ['b'] }, { en: ['x'.repeat(161)], tr: ['b'] },
  { en: Array(6).fill('a'), tr: Array(6).fill('b') }]) {
  assert.notEqual(noteProblems(bad).length, 0);
}
assert.equal(readNotes('../package', root), null);
// Files: 0.9.0, 0.10.0, 0.11.0, 0.12.0 and a damaged 0.10.1
assert.deepEqual(notesBetween('0.9.0', '0.11.0', root).map((item) => item.version), ['0.11.0', '0.10.0']);
assert.deepEqual(notesBetween(null, '0.11.0', root).map((item) => item.version), ['0.11.0']);
assert.deepEqual(notesBetween('0.11.0', '0.11.1', root), []);
```

- [ ] **Step 2: Run** `node --test test/release-notes.test.mjs`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `core/release-notes.mjs`.** Check names with `validVersion` before building a path; compare
  with `semver`.
- [ ] **Step 4: Add `release-notes/0.11.0.json`:**

```json
{
  "en": [
    "Back up your data folder with cairn backup and bring it back with cairn restore.",
    "Scripts can retry a journal entry the same day with --key without writing it twice.",
    "Export the journal as one Markdown file per day with cairn journal export.",
    "Refresh outdated agent skills one by one in Settings → Updates."
  ],
  "tr": [
    "Veri klasörünü cairn backup ile yedekle, cairn restore ile geri yükle.",
    "Betikler aynı gün içinde --key ile günlük kaydını iki kez yazmadan yeniden deneyebilir.",
    "Günlüğü cairn journal export ile her gün için bir Markdown dosyası olarak dışa aktar.",
    "Eskiyen ajan yeteneklerini Ayarlar → Güncellemeler'den tek tek yenile."
  ]
}
```

- [ ] **Step 5: Release check.** `checkReleaseVersion` takes a new `notes` field (the parsed file, or null). Add to
  `test/release-version.test.mjs`: `notes: null` gives `release-notes/<version>.json: missing or invalid JSON`, and an
  uneven file gives a problem that starts with `release-notes/<version>.json:`. Run the test, see it fail, implement.
- [ ] **Step 6: `npm run release:notes -- X.Y.Z`** prints to stdout, and exits 1 with the problems when the file is
  invalid. Test the exported `githubNotes(version, notes): string`, whose exact output is:

```text
**What's new**

- <each English line>

Full list of changes and fixes in the [CHANGELOG](https://github.com/Zenginby/cairnboard/blob/main/CHANGELOG.md).

Update with the button in Settings → Updates, or run `npm install -g cairnboard@<version>`, restart the
server and run `cairn post-update` to refresh agent skills.
```

  The last paragraph is one line in the output; it is wrapped here only for the line limit.

- [ ] **Step 7: Packaging and guide.** `scripts/pack-smoke.mjs` asserts that the installed package holds
  `release-notes/<package version>.json`. In `docs/releasing.md`, step 1 also writes the notes file and has the
  maintainer approve the Turkish lines in the release pull request; step 9 creates its notes file with `release:notes`.
- [ ] **Step 8: Run** `node --test test/release-notes.test.mjs test/release-version.test.mjs`, `npm run release:verify`
  and `npm run test:pack`. Expected: all pass.
- [ ] **Step 9: Commit** `Release notes: one short file per version, checked at release (#151)`.

### Task 2: Remember the version and pick the notes

**Files:**
- Modify: `server/updates.mjs`, `server/start.mjs`
- Test: `test/update-notes.test.mjs` (create)

**Interfaces:**
- Consumes: `notesBetween` from Task 1; `readUpdate(dir, 'version')` and `writeUpdate(dir, 'version', value)`.
- Produces, on the object `createUpdates` returns: `recordVersion(): void` and
  `notes(): { version: string, at: string, fresh: boolean, items: Array<{ version, en, tr }> } | null`.
  `items` always starts with the running version. `fresh` is true for 14 days after `at` when an update was recorded.
  `createUpdates` accepts `version = packageVersion` for tests.

- [ ] **Step 1: Write the failing tests**, one per row, with a fixed `now` and notes for 0.10.0, 0.11.0 and 0.12.0:

| State folder before `recordVersion()` at 0.12.0 | `fresh` | versions in `items` |
|---|---|---|
| `running: '0.10.0'` | true | 0.12.0, 0.11.0 |
| `running: '0.12.0', from: '0.11.0', at:` 13 days ago; file unchanged | true | 0.12.0 |
| the same, `at` 14 days ago | false | 0.12.0 |
| `running: '0.13.0'` | false | 0.12.0 |
| no version file, `update-check.json` or `update-result.json` present | true | 0.12.0 |
| empty | false | 0.12.0 |
| version file `{` and `update-check.json` present | true | 0.12.0 |

  Also: at 0.12.1, which has no notes file, `notes()` is null; with a state path that is a regular file,
  `recordVersion()` does not throw and `fresh` is false.
- [ ] **Step 2: Run** `node --test test/update-notes.test.mjs`. Expected: FAIL, `recordVersion` is not a function.
- [ ] **Step 3: Implement.** For a user without a version file store `from: null` with `at`; for a new installation or a
  downgrade store `at: null`. `fresh` requires `at`. Read the other state files before writing the version file.
- [ ] **Step 4: Call `updates.recordVersion()`** in `server/start.mjs` right after `createUpdates`, before any update
  check can write `update-check.json`.
- [ ] **Step 5: Run** the new file and `test/updates.test.mjs`. Expected: PASS.
- [ ] **Step 6: Commit** `Updates: remember the last version that ran and find its notes (#151)`.

### Task 3: Show the notes in the panel and in Settings

**Files:**
- Modify: `cli/views.mjs`, `server/api.mjs`, `server/updates.mjs` (`view`), `src/components/Notifications.astro`,
  `src/scripts/notifications.js`, `src/components/Updates.astro`, `src/styles/app.css`, `src/i18n/en.json`,
  `src/i18n/tr.json`, `docs/settings.md`, `docs/web-interface.md`, `docs/tr/ayarlar.md`
- Create: `changelog.d/151.added.md`
- Test: `test/notifications.test.mjs`, `test/settings-browser.test.mjs`

**Interfaces:**
- Consumes: `updates.notes()` from Task 2.
- Produces: `notificationsView(ctx, update = null, notes = null)`; item
  `{ key: 'notes:X.Y.Z', kind: 'notes', version, at, href: '/settings#settings-updates', notes: { en, tr } }`;
  `view.updates.notes` for Settings.

- [ ] **Step 1: Write the failing view tests:** a fresh `notes` value gives the item above; `fresh: false` gives none;
  with 60 waiting cards and an available update the first two items are `update` then `notes`; `notes` is listed when
  `update` is null.
- [ ] **Step 2: Run** `node --test test/notifications.test.mjs`. Expected: FAIL. **Implement** the view and pass
  `updates?.notes()` in `server/api.mjs`. Run again: PASS.
- [ ] **Step 3: Panel.** `notes` joins `kinds` and the `updates` group. The title is the text below, followed by a list
  of the lines in `texts.lang` (falling back to `en`). The browser notification body stays the title only.
- [ ] **Step 4: Settings.** Under the running version, `Updates.astro` draws a block for `view.updates.notes`: heading,
  the lines of each version (a version subheading only when there are several) and the link to
  `https://github.com/Zenginby/cairnboard/releases/tag/v<version>`. It does not depend on `updateCheck`.

| Key | English | Turkish |
|---|---|---|
| `notifications.kind.notes` | Updated | Güncellendi |
| `notifications.notes` | Cairnboard {version} is installed | Cairnboard {version} kuruldu |
| `settings.updates.whatsNew` | What's new in {version} | {version} sürümünde neler değişti |
| `settings.updates.fullNotes` | Full release notes | Sürüm notlarının tamamı |

- [ ] **Step 5: Browser test** in `test/settings-browser.test.mjs`, starting from a state folder with an older version:
  the badge counts the item; opening the panel shows the English lines with "New"; after a reload the item is there
  without "New"; its link opens Settings with the heading; with `language: tr` both places show the Turkish lines; a
  line containing `<b>` is shown as text; with `updateCheck` off both places still show the notes.
- [ ] **Step 6: Documentation and changelog.** `changelog.d/151.added.md`: `- After an update, the notification panel
  and Settings → Updates show what changed in a few lines, in English or Turkish (#151).`
- [ ] **Step 7: Run** the two test files, `npm run design:lint` and `npm run build:app`. Check the panel and Settings
  at 375 px and 1280 px, in light and dark.
- [ ] **Step 8: Commit** `Updates: show what changed after an update (#151)`. Full gate, review, pull request 1.

### Task 4: Back up before the update

**Files:**
- Modify: `core/backup.mjs`, `server/updates.mjs`, `server/settings.mjs`, `cli/commands/start.mjs`,
  `src/components/Updates.astro`, `src/components/SettingsPanel.astro`, `src/scripts/settings-dialog.js`, both i18n
  files, `docs/settings.md`, `docs/cli.md`, `docs/tr/ayarlar.md`, `docs/tr/cli.md`, `ROADMAP.md`
- Create: `changelog.d/69.added.md`
- Test: `test/backup.test.mjs`, `test/updates.test.mjs`, `test/server-settings.test.mjs`,
  `test/settings-browser.test.mjs`

**Interfaces:**
- Produces: `BEFORE_UPDATE = '-before-update'` from `core/backup.mjs`; `createBackup(ctx, { keep, suffix })` prunes only
  snapshots with the same suffix. `updates.request(ctx)` returns `{ afterFinish }`, `{ refused: true }` or
  `{ backup: 'busy' | 'space' | 'permission' | 'failed' }`. The request and result files gain `snapshot: string`.

- [ ] **Step 1: Failing prune test:** with 4 `-before-update`, 2 plain and 1 `-before-restore` snapshots,
  `createBackup(ctx, { keep: 3, suffix: BEFORE_UPDATE })` leaves 3 `-before-update` and all others;
  `createBackup(ctx, { keep: 1 })` leaves every `-before-update`. Run, see it fail, implement, run again.
- [ ] **Step 2: Failing request tests:** the snapshot exists before `update-request.json` does and is named in it;
  a second call returns `refused` and adds no snapshot; an ineligible update takes no snapshot; `createBackup` errors
  map as `conflict`/`locked` → `busy`, `ENOSPC`/`EDQUOT` → `space`, `EACCES`/`EPERM`/`EROFS` → `permission`, anything
  else → `failed`. After a failure no request file exists, and the next call may succeed.
- [ ] **Step 3: Implement `request(ctx)`.** Do every existing eligibility check first, then the backup, then
  `writeUpdate`. `createUpdates` takes `backup = createBackup` for tests. The route passes `openWrite()`.
- [ ] **Step 4: Route.** A backup failure answers 503 with title `settings.updates`, message
  `settings.updates.backup.<reason>` and the header `X-Cairn-Refused: backup-<reason>`. The form carries the four texts
  as `data-backup-<reason>`; `settings-dialog.js` shows the matching one, enables the button again and unhides the
  manual commands, which the page now renders `hidden` beside the button.

| Key | English | Turkish |
|---|---|---|
| `settings.updates.backup.busy` | The backup failed because files were changing. Nothing was installed. Try again in a moment. | Dosyalar değiştiği için yedek alınamadı. Hiçbir şey kurulmadı. Biraz sonra yeniden dene. |
| `settings.updates.backup.space` | The backup failed because the disk is full. Nothing was installed. | Disk dolu olduğu için yedek alınamadı. Hiçbir şey kurulmadı. |
| `settings.updates.backup.permission` | The backup failed because a file or folder could not be read or written. Nothing was installed. | Bir dosya ya da klasör okunamadığı veya yazılamadığı için yedek alınamadı. Hiçbir şey kurulmadı. |
| `settings.updates.backup.failed` | The backup failed. Nothing was installed. Run cairn backup in a terminal to see why. | Yedek alınamadı. Hiçbir şey kurulmadı. Nedenini görmek için terminalde cairn backup çalıştır. |
| `settings.updates.snapshot` | Backup before the update: {name} | Güncelleme öncesi yedek: {name} |

- [ ] **Step 5: Result.** `install` in `cli/commands/start.mjs` copies `snapshot` from the request to the result, also
  when the installation fails. `SettingsPanel.astro` shows `settings.updates.snapshot` only for a name that matches a
  snapshot name with the suffix. Test success, failed installation, a request without `snapshot` and a bad name.
- [ ] **Step 6: Browser test:** a failing backup shows the reason and the manual commands, the page stays usable and a
  second press installs; the result after the restart names the snapshot.
- [ ] **Step 7: Documentation, changelog, roadmap.** `changelog.d/69.added.md`: `- The Update button in Settings saves a
  snapshot of the data folder first and keeps the newest three; if the backup fails, nothing is installed (#69).`
  Remove the shipped item from **Now** in `ROADMAP.md`.
- [ ] **Step 8: Run** the four test files, then **commit** `Updates: back up the data folder before installing (#69)`.
  Full gate, review, pull request 2.
