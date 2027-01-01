# sf2e-data

Versioned, machine-readable game data for **Starfinder Second Edition**. The data follows [sf2e-schema](https://github.com/goodmustache/sf2e-schema) and is grouped by source and release date, so every release of every source is kept. Consumers choose which releases to use. When releases conflict, the later one wins.

## Legal

This is an unofficial fan project and is not affiliated with Paizo.

- **Game data:** licensed under the [ORC License](LICENSE).
- **Tools:** the code under `tools/` is licensed under Apache-2.0.
- **Scripts and tests:** the code under `scripts/` and `test/` is licensed under Apache-2.0.
- **Notices:** see [LEGAL.md](LEGAL.md) for the required notices and attribution.
- **Not included:** the source PDFs and any other copyrighted source files.

## Layout

```
sources/<sourceId>/source.yaml                               # a source and its attribution
sources/<sourceId>/<YYYY-MM-DD>/release.yaml                 # one release of that source
sources/<sourceId>/<YYYY-MM-DD>/entities/<id-prefix>/<id>.yaml  # one entity per file, e.g. feat.quick-reload
sources/<sourceId>/<YYYY-MM-DD>/overrides/<targetId>.yaml    # changes to entities from earlier releases
fixtures/sources/                                            # invented test data (same layout, never published)
reserved-terms.yaml                                          # Reserved terms checked in prose (fixtures/reserved-terms.yaml for fixtures)
tools/                                                       # TypeScript tooling (Apache-2.0)
docs/specs/                                                  # living specs
```

See [sources/README.md](sources/README.md) for the record fields. They follow sf2e-schema v0.13.0.

## Using the data

The data is published to GitHub Pages. Start from the manifest:

```
https://goodmustache.github.io/sf2e-data/v1/index.json
```

It lists every source, and each release of that source with its release date, bundle path and sha256. Each bundle (`v1/<sourceId>/<releaseDate>.json`) contains the source, the release, its entities and its overrides. Pin the releases you use, apply them in the release order sf2e-schema's `docs/model.md` gives ("Release order"), and combine sources by the relations each source declares. Verify each bundle against the manifest's sha256.

### Channels

Two channels are published, each with a GitHub Release and a place on the Pages site. See [docs/versioning.md](docs/versioning.md) for when each builds and what a version means.

| Channel | URL                                                                 | Release                           |
| ------- | ------------------------------------------------------------------- | --------------------------------- |
| semver  | `https://goodmustache.github.io/sf2e-data/v1/index.json` (the root) | Tag and release `vX.Y.Z`          |
| delta   | `https://goodmustache.github.io/sf2e-data/delta/v1/index.json`      | Prerelease and moving tag `delta` |

The root serves delta until a semver release has a site. Each site has a `version.json` (`channel`, `version`, `commit` and `upstreams`, which records the schema repository, ref and commit it was built with). Each release also carries the bundle archive: `sf2e-data-vX.Y.Z.tar.gz` for semver, and `sf2e-data-<sha>-<run>-<attempt>.tar.gz` for delta. It holds `v1/`, `LICENSE`, `NOTICE`, `LEGAL.md` and `ATTRIBUTION.md`.

## Development

Requires Bun 1.5.0+. Bun runs the TypeScript tools directly; there is no build step. Set `DO_NOT_TRACK=1` in your shell: the repository's `bunfig.toml` turns Bun's crash reports off, but the guards, Claude Code hook, language-server wrapper and schema install run Bun with an empty `--config`, so they read only the variable.

```sh
bun install
bun run validate            # validate sources/
bun run validate:fixtures   # validate fixtures/sources/
bun run test                # vitest
bun run typecheck           # tsrs (type check)
bun run lint                # type-aware Oxlint (.oxlintrc.json) and bun fmt --check together
bun run format              # bun fmt, oxlint --fix, then bun fmt
bun run bundle              # write dist/ (add --include-fixtures to preview with fixture data)
bun run attribution         # regenerate ATTRIBUTION.md after changing a source.yaml
bun run spec:check          # living-spec traceability
bun run guard               # no PDFs or raw/ tracked; legal notices present
bun run release:check       # version, tags and CHANGELOG.md agree
bun run checks              # spec:check, release:check, lint, typecheck, validate, validate:fixtures and attribution:check together
```

`bun install` installs the schema pinned in `package.json`. CI installs it through `bun scripts/upstream.mjs install --channel semver` and runs all of these. Pushes to `main` publish the channels with `.github/workflows/publish.yml`.

## Forking

A fork publishes both channels under its own name with no code change. Once:

1. Enable Actions and the schedule on the fork. GitHub disables schedules in new forks, and again after 60 days without activity.
2. Set Pages to "GitHub Actions" (Settings, Pages, Source).
3. Leave immutable releases off, because publishing adds assets to the delta release, prunes old ones (an asset uploaded in the last 50 minutes is never pruned) and moves its tag. Rebuilding a semver release also adds an asset to a published release. Immutable releases don't allow any of this.
4. Update the contact in [LEGAL.md](LEGAL.md). This is legal text, and the one intended edit.

A fork builds with the schema pinned in `package.json` (semver) and the schema's `delta` (delta). Builds run the full checks against the configured schema, so an incompatible schema fails publishing. To use another schema, set these repository variables (Settings, Secrets and variables, Actions, Variables). An empty variable counts as unset.

| Variable              | Meaning                                                      | Default                                  |
| --------------------- | ------------------------------------------------------------ | ---------------------------------------- |
| `SF2E_SCHEMA_REPO`    | The schema repository, `owner/name`                          | The repository in the `package.json` pin |
| `SF2E_SCHEMA_VERSION` | A schema tag, `vX.Y.Z`; semver builds only, delta ignores it | The tag in the `package.json` pin        |

Only the schema install steps and the delta plan read them, and a fork's own variables never apply to the pull requests it opens here. A schema repository set in `SF2E_SCHEMA_REPO` must publish its own delta channel (Actions enabled there); semver builds need only its tags, but all of the original's `vX.Y.Z` tags, because the release checks work out the supported schema versions from them. After changing a variable, run `publish.yml` by hand for each channel: the schedule compares the delta commit of the configured schema repository with the recorded one, so it misses a changed `SF2E_SCHEMA_VERSION` and a changed repository whose delta commit is the same. If you also fork telescope, your semver releases must use a schema version that its live release supports. See [docs/versioning.md](docs/versioning.md).

## Contributing with Claude Code

1. Run `scripts/setup-claude.sh` once per clone. It sets `core.hooksPath` to `guard-git/githooks`, whose hooks refuse a commit or a branch update that would add a PDF or `raw/` output, and installs the Claude Code plugins enabled in `.claude/settings.json`. `guard-git/` is the shared [guard-git](https://github.com/goodmustache/guard-git) subtree; its [README](guard-git/README.md) describes how the maintainer pulls a new release.
2. Work specs-first: update the living spec in `docs/specs/` before the code, and cite requirement IDs in tests (see [docs/specs/README.md](docs/specs/README.md)).
3. Run the `data-reviewer` agent on new or changed data, and the `legal-check` skill before merging anything that touches game data, notices or dependencies.

[telescope's `docs/rulings.md`](https://github.com/goodmustache/telescope/blob/main/docs/rulings.md) is the project's single record of rulings against the official rules. Where the books are silent, ambiguous or conflicting, or where we deviate on purpose, the ruling goes there. When this repo's work makes or depends on a ruling, add or update its entry there, in a telescope PR.

[CLAUDE.md](CLAUDE.md) has the full project rules.
