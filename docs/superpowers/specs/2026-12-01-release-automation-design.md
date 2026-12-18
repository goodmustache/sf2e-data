# Delta and semver publishing for sf2e-data

## Context

sf2e-data deploys `dist/` from `main` through `pages.yml`, has no versions, and builds only against the schema pinned in `package.json`. sf2e-schema already publishes two channels with in-house scripts and one workflow (`publish.yml`); its design, `sf2e-schema/docs/superpowers/specs/2026-11-30-release-automation-design.md`, covers all three repos and is binding here. This document records what sf2e-data adds or changes.

**Outcome:** a merge to `main` publishes delta, built with the schema's delta. A change of `version` publishes semver, built with the pinned schema tag. A fork chooses its schema through `SF2E_SCHEMA_REPO` and `SF2E_SCHEMA_VERSION`, with no code edit.

**Non-goals:** telescope; a first data release (`version` stays `0.0.0`, so the Pages root serves delta); schema bump PRs; private upstreams.

**Anti-goals:** a committed override; one channel blocking the other; a cross-repo token; publishing fixtures.

## Approaches

| Decision        | Chosen                                                                                                          | Not chosen                                                                                                                              |
| --------------- | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Code            | sf2e-schema's scripts, workflow and tests, copied, with only the differences below, so later fixes port by diff | A shared workflow or release-please (rejected by the parent design)                                                                     |
| Script location | `scripts/` and `test/`, as in sf2e-schema; each copied or new file carries an Apache-2.0 SPDX header            | `tools/` (covered by `tools/LICENSE`, but paths and `release.mjs`'s rebuild check would diverge). `NOTICE` and `LICENSE` are not edited |
| Build id        | `<sha>-<run>-<attempt>`, unchanged; it already separates rebuilds of one commit                                 | An upstream commit in asset names                                                                                                       |

## Design

### Assets

The bundle archive is `sf2e-data-<sha>-<run>-<attempt>.tar.gz` on delta and `sf2e-data-vX.Y.Z.tar.gz` on semver. It holds exactly `v1/**`, `LICENSE`, `NOTICE`, `LEGAL.md` and `ATTRIBUTION.md`, under the directory `sf2e-data-<sha>` on delta and `sf2e-data-vX.Y.Z` on semver. The bundle name is `sf2e-data` even in a renamed fork. `version.json` records `upstreams: { "sf2e-schema": { repo, ref, commit } }`.

### Upstream resolution (`scripts/upstream.mjs`)

`upstream.mjs install --channel <delta|semver> --out <file>`:

1. **Request.** Variables, empty meaning unset. The repo must be `owner/name`, neither part `.` or `..`; the version `vX.Y.Z`. Defaults come from the `github:<repo>#<tag>` pin in `package.json`. Delta ignores the version.
2. **Resolve** through `gh api`. Semver: the tag's commit, annotated tags peeled. Delta: the `delta` tag's commit; that commit's current complete build (only `uploaded` assets) must have a readable `version.json` with that commit and channel `delta`, or it fails naming the repo. The tag is read before the release's assets. A 404 means missing; other failures fail. Rejected values are printed escaped.
3. **Install.** Semver equal to the pin: `pnpm install --frozen-lockfile`; a default run also checks that the tag still names the locked commit. Otherwise add `overrides:` to the runner's `pnpm-workspace.yaml` (Prettier-clean, quoted key) and install without a frozen lockfile. Overrides are refused outside Actions and when the file already has `overrides:`. `GH_TOKEN` is removed from pnpm's environment.
4. **Assert** that the lockfile's importer, `packages` and `snapshots` entries for `@goodmustache/sf2e-schema` are the requested repo (case-insensitive) and commit, and that the installed version is the expected one (the tag's, or delta's `version.json`).
5. **Report** the upstream JSON to `--out`, and `EXPECTED_SCHEMA_VERSION` to `GITHUB_ENV`.

A scheduled delta plan rebuilds when the schema's `delta` commit differs from the recorded one, or is absent.

### Site

`tools/bundle.ts` takes an optional `repository` that replaces the landing page's GitHub links. `scripts/build-site.mjs` bundles real sources only and writes `version.json`; it never deletes, so `out` must be absent or empty. `pnpm bundle` alone still clears `dist`.

### Workflows

`publish.yml` replaces `pages.yml`. Builds run the upstream install, `guard`, `typecheck`, `test`, `validate`, `validate:fixtures`, `attribution:check`, then the site and archive. Only the upstream steps get `GH_TOKEN` and the variables; `plan-delta` gets `SF2E_SCHEMA_REPO`. CI keeps its `check` job and adds the upstream install (`--channel semver`) and `release:check`, with full history and no persisted credentials.

### Versions

MAJOR is a new bundle path (`v2`) or an incompatible manifest change; MINOR is new sources, releases or entities, or a schema pin change; PATCH is corrections. In `0.x`, MINOR may break.

### Requirements

New `docs/specs/release.md`: RELEASE-001 to -005 and -007 as in sf2e-schema, with the bundle renamed; **-006** upstream resolution and fork settings; **-008** archive contents. Changed: DATA-005 (landing-page links derived, no literal schema version), DATA-017 (the pin is in `package.json`; `schemaVersion` is the installed schema's, which is the pin unless an override applies).

## Consequences

- A schema merge can break delta (DATA-020 compares rules with the installed schema). The last good delta stays live, and scheduled runs fail every 6 hours until the data adapts.
- `/v1/` serves delta, built with the schema's delta, until the first data release.
- Semver bytes depend on the fork's variables, and a rebuild replaces only the site, not the archive.
- CI needs the GitHub API for the tag check.
- After changing a variable, run `publish.yml` by hand for each channel; the schedule compares commits, not repositories.
