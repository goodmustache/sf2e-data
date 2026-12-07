# Versioning

sf2e-data uses [Semantic Versioning](https://semver.org/). A release is a git tag `vX.Y.Z` on `main`, with a GitHub Release that carries the bundle archive `sf2e-data-vX.Y.Z.tar.gz`, the release's site and its `version.json`. `version` in `package.json` stays `0.0.0` until the first data release.

## Cutting a release

Merge a PR to `main` that sets both of these, and nothing else is manual for a normal release:

- `version` in `package.json`.
- The `## X.Y.Z` section of `CHANGELOG.md`, which becomes the start of the release notes.

CI's `bun run release:check` enforces both. On the push, `.github/workflows/publish.yml` sees the changed version, builds it with the schema pinned in `package.json`, tags the pushed commit, creates the release and updates the Pages root. The tag is lightweight and not signed; the commit is typically one that GitHub signed.

GitHub may refuse to tag a commit whose workflow files differ from `main`'s. Don't merge a workflow edit until a pending release is published. If the tag is refused, push it by hand and re-run the workflow (this recovery is untested).

A force-push to `main` can leave the push's `before` commit outside the pushed commit's history, though a tag such as `delta` may still hold it. Then the push's semver planning fails, because `before` isn't an ancestor of the pushed commit. Start a manual semver run of `publish.yml` to release instead. Delta is unaffected.

A failed release isn't retried. A later push that keeps the version prints a warning. Before the next bump, re-run the failed run, or wait until no run is publishing the version and start a manual semver run. The manual run releases the current commit of `main`. If a later version is merged first, the failed version is skipped, and its changelog section is in no release's notes, because notes start with the released version's own section only. Publishing a new release also fails if its commit has left `main`. Going back to an already released version releases nothing, and the plan warns.

## Channels

| Channel | Published when | Release | Pages |
|---|---|---|---|
| delta | Every push to `main`, a manual run, and every 6 hours only if something changed or the published build is missing or incomplete | Prerelease and moving tag `delta` | `/delta/` |
| semver | A push that changes `version` (a version below the highest merged release tag fails unless it is already released, which releases nothing), or a manual run | Tag and release `vX.Y.Z` | The root |

Delta is built with the schema's `delta`, and a change to the schema's `delta` makes the next scheduled run rebuild it. Semver is built with the schema pinned in `package.json`. Every scheduled run also redeploys Pages, so a failed deploy is retried. Until a first semver release with a site exists, the root serves delta. Because `delta` moves, `git fetch --tags` refuses to update an existing local `delta` unless you pass `--force`.

To run a channel by hand, start `publish.yml` with `channel` set to `delta` or `semver`. A manual semver run publishes the version on `main` if it has no tag, and otherwise rebuilds the highest tag, which must contain `scripts/release.mjs`. A rebuild adds a newer site to that tag's release and leaves the uploaded files in place. If the tag has no release yet, `## X.Y.Z` must exist in `CHANGELOG.md` on `main`.

## Choosing the schema

`SF2E_SCHEMA_REPO` and `SF2E_SCHEMA_VERSION` are repository variables; an empty one is unset. `SF2E_SCHEMA_REPO` defaults to the repository in the `package.json` pin, and `SF2E_SCHEMA_VERSION` (semver only) to its tag. Only the schema install steps and the delta plan read them, and a fork's own variables never apply to the pull requests it opens here. While a variable asks for a schema other than the pin's, CI installs with `--no-frozen-lockfile`, so that run doesn't prove the committed lockfile is consistent.

The schedule compares the delta commit of the configured schema repository with the recorded one, so it misses a changed `SF2E_SCHEMA_VERSION` and a changed repository whose delta commit is the same. After changing a variable, run `publish.yml` by hand for each channel. A manual semver run of a version that already has a tag rebuilds the highest tag; the rebuild adds a newer site to that release, and the release's archive and `version.json` asset keep the schema they were built with.

## What each part of the version means

| Bump | When | Examples |
|---|---|---|
| **MAJOR** | A new bundle path (`v2`) or an incompatible manifest change | Moving the bundles from `v1/` to `v2/`, renaming or removing a manifest field |
| **MINOR** | New sources, releases or entities, or a schema pin change | A new source, a new release of a source, new entities, `@goodmustache/sf2e-schema` moving to a new tag |
| **PATCH** | Corrections | Fixing a typo or an incorrect value in existing data |

While the version is `0.x`, a MINOR release may break compatibility. From `1.0.0` the rules above are strict.
