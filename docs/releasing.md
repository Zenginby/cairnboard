# Releasing Cairnboard

A release is not done until the GitHub Release exists. The `post-merge` hook warns while `changelog.d/` has
fragments or `## [Unreleased]` in `CHANGELOG.md` still has lines.

Pull requests add their CHANGELOG lines as fragment files in `changelog.d/` (format in
[changelog.d/README.md](../changelog.d/README.md)), not in `CHANGELOG.md`, so open pull requests do not conflict.
Lines written under `## [Unreleased]` before this rule are still collected.

## Choosing the version

Choose the version by the size of the change, judged from the fragments in `changelog.d/` and any
`## [Unreleased]` lines as a whole:

| Change | Version | Example |
|---|---|---|
| Bug fix, small improvement, docs, security patch | patch (0.4.0 → 0.4.1) | the skill folder for the Antigravity CLI |
| A new feature or command users will notice | minor (0.4.0 → 0.5.0) | `npx cairnboard`, configurable fields |
| Before 1.0: a change that breaks the file format or the CLI | minor, with a `### Breaking` section in the CHANGELOG | a data format change |
| After 1.0: a breaking change | major | |

A small adjustment to an existing screen or command is a patch, not a feature.

## When to release

Release when changes have collected, not after every merge. Release promptly when a fix or security patch is
waiting for users. A release with any minor-level line is a minor release.

## Steps

1. Run `npm run release:changelog -- X.Y.Z` (add `--date YYYY-MM-DD` for another day than today). It writes the
   fragments in `changelog.d/` and any `## [Unreleased]` lines into one dated section `## [X.Y.Z] - YYYY-MM-DD`
   under an empty `## [Unreleased]`, ordered Breaking, Added, Changed, Fixed, and deletes the fragments it used.
   It stops without changing anything on a malformed fragment. Read the new section and edit its wording if needed.
   Write `release-notes/X.Y.Z.json` with matching `en` and `tr` arrays of 3 to 5 short lines each (1 to 5 for a
   patch). Each line is plain text up to 160 characters. Have the maintainer approve the Turkish lines in the
   release pull request.
2. Bump the version in all five version-bearing files:
   - Run `npm version X.Y.Z --no-git-tag-version` to update `package.json` and `package-lock.json`.
   - Update `README.md` (`**Status:**` line), `README.tr.md` (`**Durum:**` line), and `test/fixtures/schema.json`
     (`"cli"`).
   - Run `npm run release:verify` to confirm every file agrees.
3. Review dependencies as described in [Dependencies](#dependencies), then run `npm test` and verify it passes.
4. Run `npm run release:check` and verify it is clean before anything is pushed.
   It and the Git hooks read `security/identity-allowlist.txt` from the Git index. List one GitHub noreply address
   per line and use `#` for comments; a staged edit counts. The comma-separated
   `CAIRN_ALLOW_IDENTITIES` adds to the file and `user.email` for identity checks (release:check reads the
   repository-local setting; the hooks read it from any Git scope and keep the repository-local one too).
5. Stage the new notes file and the deleted fragments with the rest
   (`git add -A CHANGELOG.md changelog.d release-notes`) and commit the release with message `Release X.Y.Z`.
6. Create an annotated tag: `git tag -a vX.Y.Z -m "Release X.Y.Z"`.
7. Push the branch, then the tag (only with maintainer approval).
8. Pushing the tag starts the `Publish` workflow (`.github/workflows/publish.yml`). It checks that the tag is on
   `main`, matches the version files and is not yet on npm, builds the package, runs the pack smoke test and publishes
   with npm trusted publishing: no npm token is stored anywhere. Watch it with `gh run watch` and check the result
   with `npm view cairnboard version`. To publish an existing tag again after a failed run, start the workflow by hand:
   `gh workflow run publish.yml --ref main -f tag=vX.Y.Z`.

   The npm package trusts only this workflow file and the `npm` GitHub environment, which accepts `v*` tags and
   `main`. Renaming the file or the environment breaks publishing until the trusted publisher on npmjs.com is
   recreated.
   A tag push runs the workflow file from the tagged commit, so the `Release tags` ruleset lets only repository
   admins create, move or delete `v*` tags.

9. Set `notes_file="$(mktemp)"` and generate the GitHub Release body with
   `npm run --silent release:notes -- X.Y.Z > "$notes_file"`.
   Create the GitHub Release with maintainer approval using that file.
   `gh release create vX.Y.Z --verify-tag --title "Cairnboard X.Y.Z" --notes-file "$notes_file"`.
10. Finish with `npm run release:verify -- --tag --github`.
11. Review `ROADMAP.md`: remove what shipped (it is in the CHANGELOG now), update **Now** and **Next** and their
    issues, and set `Last reviewed` to the new version.

## Dependencies

Dependabot (`.github/dependabot.yml`) checks npm packages once a month. It opens one pull request for runtime minor
and patch updates, one for dev ones, and a separate pull request for each major update. Security updates are never
grouped. `@types/node` stays on the major of the lowest Node version in `engines`. Security pull requests and alerts
arrive only while Dependabot alerts and security updates are on in the repository's security settings.

Before a release, and when a Dependabot pull request or alert arrives:

1. Run `npm outdated` and `npm audit --omit=dev` (runtime packages; `npm audit` adds the dev ones).
2. Take minor and patch updates once `npm test` and the checks pass. Decide each major update in its own pull request
   after reading its release notes.
3. Handle an advisory by severity and by whether the code runs in Cairnboard:
   - High or critical in a runtime package: fix it before the release, by an update or, when the parent package has
     no fixed version, an `overrides` entry in `package.json`; release it promptly as a security patch.
   - High or critical in a dev package: update it before the release. If no fix exists, record it below only when
     the code never handles user data or input from outside the repository.
   - Moderate or low, usually transitive: take an update if one exists. Otherwise check whether the vulnerable code
     runs at build time or at run time. If it does not run, record it under
     [Accepted advisories](#accepted-advisories) with the reason and check it again at the next release; if it runs,
     treat it as high.
   - Never take an `npm audit fix --force` that downgrades a package.
4. A dependency update gets a CHANGELOG line only when users notice it: a security fix in a runtime package or a
   change in behaviour. Add it as a `changelog.d/` fragment when the update is merged, since a Dependabot pull
   request cannot.

### Accepted advisories

Remove a row when an update resolves it.

| Advisory | Path | Why accepted | Recorded |
|---|---|---|---|
| GHSA-4x64-245j-54h4, GHSA-2xp8-p559-r942, GHSA-9j36-46c5-8qff (`css-what`); GHSA-42h4-gpjh-8xhf, GHSA-67qx-9g9r-35qr (high) and four moderate ones (`domutils`) | `astro` → `svgo` → `css-select` 6 → `css-what` 7, `domutils` 3 | Astro loads `svgo` only through `svgoOptimizer`, which `astro.config.mjs` does not use; the app builds and starts with `svgo` removed. `overrides` in `package.json` gives this repository the fixed versions, but npm ignores a dependency's `overrides`, so an installed Cairnboard still has the old, unused ones until svgo accepts css-select 7. | after 0.8.0, 2026-12-13; `domutils` 2026-12-24 |
