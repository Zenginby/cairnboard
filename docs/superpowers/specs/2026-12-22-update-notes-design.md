# Release notes after an update, backup before it (#151, #69 slice 3)

Status: approved · 2026-12-22

## Intent

Updating should feel safe and explain itself: the data folder is saved before the update, and afterwards the user sees
in a few plain lines what changed. Today Settings shows "Updated to X" once and nothing about the content.

## Goals

- After the version changes, the notification panel shows one item with the new version's notes, in the UI language.
- The notes can be read again in Settings → Updates.
- The Update button saves a snapshot of the data folder first.

## Non-goals

- Notes for the version offered but not yet installed (the link to the GitHub release stays).
- A pop-up or a new floating button. Showing the full CHANGELOG in the app.
- A backup for manual updates; those users can run `cairn backup`.
- A `cairn update` command.

## Approaches

- **A. Notes shipped in the package (chosen).** Works offline and always matches the version. A typo in a published
  note is fixed only by the next release.
- **B. Notes fetched from GitHub.** Can be edited later, but needs a connection, adds an outside request and needs a
  parseable two-language release text.
- `CHANGELOG.md` as the source was rejected: long, technical, English only, and not in the npm package.

## Notes

- One file per release, `release-notes/X.Y.Z.json`: `{ "en": ["…"], "tr": ["…"] }`. Plain text, 3 to 5 lines per
  language (1 to 5 for a patch), at most 160 characters each, the same number in both. The folder is added to `files`
  in `package.json`.
- `npm run release:verify` fails when the file of the current version is missing or invalid. A file for 0.11.0 is
  part of this change.
- `npm run release:notes -- X.Y.Z` prints the GitHub Release text from the English lines, the CHANGELOG link and the
  update command. `docs/releasing.md` gains the step; the maintainer approves the Turkish text in the release PR.

## When the notes appear

The server keeps the last version it ran in the local state folder (`update-version.json`: `running`, `from`, `at`).

| At server start | Result |
|---|---|
| Stored version is older | Save the new one with `from`; show the notes of every version after `from`, newest first |
| Same version | Nothing changes |
| Stored version is newer (downgrade) | Save it without `from`; no notes |
| No file, but `update-check.json` or `update-result.json` exists | A user from before this feature: show this version's notes |
| No file and no other update state | A new installation: save the version; no notes |

This covers the button, manual npm updates, `npx` and linked checkouts. A damaged file counts as missing. A state folder
that cannot be written never stops the server; the panel item is then not shown, and Settings still lists the notes.

The panel item has the key `notes:X.Y.Z`. As for other items, each browser remembers what it has read or cleared. The
server stops listing it 14 days after the update.

## What the user sees

    Updates
      Cairnboard 0.12.0 is installed            New
      • See what changed after an update, right here
      • Your data is backed up before an update
      What's new →

The panel shows the running version's lines. "What's new" opens Settings → Updates, where a "What's new in X" block
always lists the running version's notes and, after a jump over several versions, the ones between, with a link to
the full release notes. Browser notifications treat it like any other new item.

## Backup before an update

- The server takes the snapshot when the Update button is pressed, before it stops, using `createBackup`. The update
  request is written only after the snapshot is complete.
- Snapshots go to `.cairn/backup` with the suffix `-before-update`. The newest 3 with that suffix are kept. Snapshots
  made by hand or before a restore are never removed, and `cairn backup --keep` leaves these ones alone.
- If the backup fails, nothing is installed and the server keeps running. The page says that the backup failed, gives
  the reason (another write in progress, no space, no permission) and lists the manual update commands.
- The result after the restart names the snapshot. The user restores it with `cairn restore`.
- The running version takes the backup, so the first automatic one happens on the update after the release that adds
  this feature.

## Tests

- Version state: every row of the table, several versions at once, damaged file, read-only state folder.
- Notes files: valid, missing language, uneven line counts, too long; the packed npm file contains them.
- Backup: taken before the request is written, failure leaves the server running and writes no request, only the old
  `-before-update` snapshots are pruned, and `--keep` ignores them.
- Browser: the panel item appears once, stays read after a reload, reopens from Settings, in English and Turkish.

## Order of work

1. Notes files, release check and `release:notes`.
2. Version state, panel item and Settings block (closes #151).
3. Backup before the update (closes #69).

Steps 1 and 2 are one pull request, step 3 a second one. Documentation (English and Turkish) and changelog fragments go
with each.
