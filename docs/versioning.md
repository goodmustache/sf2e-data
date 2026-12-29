# Versioning

sf2e-data uses [Semantic Versioning](https://semver.org/). A release is a git tag `vX.Y.Z` on `main`, with a GitHub Release that carries the bundle archive `sf2e-data-vX.Y.Z.tar.gz`, the release's site and its `version.json`. `version` in `package.json` stays `0.0.0` until the first data release, which waits for the first records in `sources/`. Telescope's first semver release comes after it, because a semver site needs data on the semver channel.

## Cutting a release

Merge a PR to `main` that sets both of these, and nothing else is manual for a normal release:

- `version` in `package.json`.
- The `## X.Y.Z` section of `CHANGELOG.md`, which becomes the start of the release notes.

CI's `bun run release:check` enforces both (RELEASE-001). On the push, `.github/workflows/publish.yml` sees the changed version (RELEASE-002), builds it with the schema pinned in `package.json`, tags the pushed commit, creates the release and updates the Pages root. The tag is lightweight and not signed; the commit is typically one that GitHub signed.

A refused tag, a force-push to `main`, a failed release, and going back to an already released version are handled as in [T Cutting a release](https://github.com/goodmustache/telescope/blob/main/docs/versioning.md#cutting-a-release); here a manual semver run is `publish.yml` with `channel` set to `semver`, and the notes start with the released version's own `CHANGELOG.md` section only (RELEASE-003). GitHub may refuse to tag a commit whose workflow files differ from `main`'s, so don't merge a workflow edit until a pending release is published.

## Channels

| Channel | Published when                                                                                                                                              | Release                           | Pages     |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | --------- |
| delta   | Every push to `main`, a manual run, and every 6 hours only if something changed or the published build is missing or incomplete                             | Prerelease and moving tag `delta` | `/delta/` |
| semver  | A push that changes `version` (a version below the highest merged release tag fails unless it is already released, which releases nothing), or a manual run | Tag and release `vX.Y.Z`          | The root  |

Delta is built with the schema's `delta`, semver with the schema pinned in `package.json` (RELEASE-011); a change to the schema's `delta` makes the next scheduled run rebuild delta (RELEASE-004). Every scheduled run also redeploys Pages, so a failed deploy is retried. Until a first semver release with a site exists, the root serves delta. Because `delta` moves, `git fetch --tags` refuses to update an existing local `delta` unless you pass `--force`.

To run a channel by hand, start `publish.yml` with `channel` set to `delta` or `semver`. A manual semver run publishes the version on `main` if it has no tag, and otherwise rebuilds the highest tag, which must contain `scripts/release.mjs`; a rebuild adds a newer site to that tag's release and leaves the uploaded files in place. If the tag has no release yet, `## X.Y.Z` must exist in `CHANGELOG.md` on `main`.

## Choosing the schema

`SF2E_SCHEMA_REPO` and `SF2E_SCHEMA_VERSION` are repository variables (RELEASE-011); an empty one is unset. `SF2E_SCHEMA_REPO` defaults to the repository in the `package.json` pin, and `SF2E_SCHEMA_VERSION` (semver only) to its tag. A fork's own variables never apply to the pull requests it opens here. While a variable asks for a schema other than the pin's, CI installs with `--no-frozen-lockfile`, so that run doesn't prove the committed lockfile is consistent.

The schedule compares the delta commit of the configured schema repository with the recorded one, so it misses a changed `SF2E_SCHEMA_VERSION` and a changed repository whose delta commit is the same. After changing a variable, run `publish.yml` by hand for each channel. A manual semver run of a version that already has a tag rebuilds the highest tag; the rebuild adds a newer site to that release, and the release's archive and `version.json` asset keep the schema they were built with.

## Schema lines

A schema **line** is a `MAJOR.MINOR` of sf2e-schema, with all its patches. Telescope supports two lines at a time, and its policy is in [T Schema and data versions](https://github.com/goodmustache/telescope/blob/main/docs/versioning.md#schema-and-data-versions). Here:

- **Telescope releases first.** Telescope releases support for a new line before a semver release here is built with it. `publish.yml` checks this and fails the release otherwise (RELEASE-017). The check reads telescope's releases, not its site, so also make sure that release is deployed. A rebuild is not checked, and neither is the first release of a tag that already exists, so before you rebuild with another `SF2E_SCHEMA_VERSION` or release such a tag, make sure telescope's live release supports its line.
- **The first semver release here comes before telescope's.** Until telescope has a semver release, any line may be released here.
- **Release on each line before the pin moves on.** Once telescope has a semver release, release here on the current line before moving the `package.json` pin to the next one, or the two repositories could wait for each other. Nothing checks this.
- **Forks.** A fork is checked against `<owner>/telescope`, with its own owner. Without that repository or a semver release in it, any line passes. If forks of both repositories wait for each other, follow [telescope's README](https://github.com/goodmustache/telescope#forking).
- **Delta has no lines.** It always uses the schema's latest delta.

## Release scripts

`.github/workflows/publish.yml` runs these (rules: [specs/release.md](specs/release.md), which builds on [telescope's release spec](https://github.com/goodmustache/telescope/blob/main/docs/specs/release.md)); run them by hand only to debug a release.

- `bun scripts/release.mjs plan ...`: which version to release.
- `bun scripts/delta.mjs plan ...`: whether delta rebuilds; `--event schedule` needs `GH_REPO` and `GH_TOKEN`.
- `bun scripts/upstream.mjs install --channel <delta|semver> --out <file>`: resolves and installs the schema; overrides need `GITHUB_ACTIONS=true`.
- `bun scripts/schema-order.mjs check --upstreams <file> --rebuild <true|false>`: whether telescope's live release supports the schema line; needs `GH_TOKEN`.
- `bun scripts/build-site.mjs --channel <delta|semver> --commit <sha> --upstreams <file> --out <dir>`: a channel's site.
- `bun scripts/build-archive.mjs --site <dir> --prefix <name> --out <file>`: the bundle archive.
- `bun scripts/pages.mjs --out <dir>`: assembles Pages from release assets; needs `GH_REPO` and `GH_TOKEN`.

The site scripts need an absent or empty output directory.

## What each part of the version means

| Bump      | When                                                        | Examples                                                                                               |
| --------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| **MAJOR** | A new bundle path (`v2`) or an incompatible manifest change | Moving the bundles from `v1/` to `v2/`, renaming or removing a manifest field                          |
| **MINOR** | New sources, releases or entities, or a schema pin change   | A new source, a new release of a source, new entities, `@goodmustache/sf2e-schema` moving to a new tag |
| **PATCH** | Corrections                                                 | Fixing a typo or an incorrect value in existing data                                                   |

While the version is `0.x`, a MINOR release may break compatibility. From `1.0.0` the rules above are strict.
