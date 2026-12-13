# Changelog fragments

A pull request with a user-visible change adds its `CHANGELOG.md` lines here as a small file instead of editing
`CHANGELOG.md`, so open pull requests do not conflict on the same lines.

- Name: `<issue>.<type>.md`, for example `161.fixed.md`. Without an issue, use a short lowercase name such as
  `pomodoro-sound.added.md`.
- Type: `breaking`, `added`, `changed` or `fixed`; it picks the `### Breaking`, `### Added`, `### Changed` or
  `### Fixed` section of the release.
- Content: one or more Markdown list items written as they should appear in `CHANGELOG.md`, starting with `- `;
  continuation lines are indented by two spaces.

```md
- `cairn help` lists `start` first (#123).
```

`npm test` checks the fragments; `node scripts/changelog.mjs --check` checks them alone. The release step
(`npm run release:changelog -- X.Y.Z`, see [docs/releasing.md](../docs/releasing.md)) writes them into one dated
section and deletes them.
