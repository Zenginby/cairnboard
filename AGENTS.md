# Agent instructions

- First command in a fresh clone: `npm run hooks:install`.
- Run `npm test` before every commit; it must pass.
- Code, file, data-key and command names are English.
- Never write private project, person, organisation or machine names into files, commit messages or PR descriptions.
- Never read or copy files from other repositories on this machine; write everything here from the spec you were given.
- Do not push, merge, rebase, reset or open pull requests unless the maintainer asks.
- A UI screen is built from `DESIGN.md` plus its frozen prototype (`design/README.md` lists them and the stage each belongs to); do not copy prototype code and do not edit prototypes except to fix a `npm run design:check` finding.
- An owner-only action runs in the web interface (a signed-in form) or behind a typed confirmation in a terminal
  (`dangerous: true` or `requireOwnerTerminal`); no command an agent may run performs one. `--actor` is a name the
  caller chooses: claims and `undo` compare it so that agents do not get in each other's way, but it never proves
  ownership. A new skill target adds its shell variable to `AGENT_SHELLS` in `cli/confirm.mjs`. The rule and its
  limits: "Who may do what" in `docs/settings.md`.
- Before any UI work, read `DESIGN.md`; never hand-write colors, spacing, radii, durations or easings; run `npm run design:build` after editing `DESIGN.md` or `design/themes/`.
- Every user-visible change adds its CHANGELOG line as a fragment file in `changelog.d/` in the same commit
  (`changelog.d/<issue>.<breaking|added|changed|fixed>.md`, see `changelog.d/README.md`); do not edit
  `## [Unreleased]` in `CHANGELOG.md`, so open pull requests do not conflict there.
- Releases follow `docs/releasing.md`.
- Pick the version by the size of the change (see "Choosing the version" in `docs/releasing.md`): patch for fixes,
  small improvements, docs and security patches; minor for a feature users will notice or, before 1.0, a breaking
  change. Release when changes have collected, not after every merge; release a pending fix or security patch
  promptly. Ask the maintainer before pushing the release and creating the GitHub Release. The `post-merge` hook and
  `npm run release:verify` warn while `changelog.d/` or `## [Unreleased]` still has lines.
