# sf2e-data

Versioned, machine-readable game data for **Starfinder Second Edition**. The data follows [sf2e-schema](https://github.com/goodmustache/sf2e-schema) and is grouped by source and release date, so every release of every source is kept. Consumers choose which releases to use. When releases conflict, the later one wins.

## Legal

This is an unofficial fan project and is not affiliated with Paizo.

- **Game data:** licensed under the [ORC License](LICENSE).
- **Tools:** the code under `tools/` is licensed under Apache-2.0.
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

See [sources/README.md](sources/README.md) for the record fields. They follow sf2e-schema v0.2.0.

## Using the data

The data is published to GitHub Pages. Start from the manifest:

```
https://goodmustache.github.io/sf2e-data/v1/index.json
```

It lists every source, and each release of that source with its release date, bundle path and sha256. Each bundle (`v1/<sourceId>/<releaseDate>.json`) contains the source, the release, its entities and its overrides. Pin the releases you use by release date, apply them in ascending date order, and let later releases override earlier ones. Verify each bundle against the manifest's sha256.

## Development

Requires Node 26+ and pnpm. The tools are TypeScript files that Node runs directly (built-in type stripping); there is no build step.

```sh
pnpm install
pnpm validate            # validate sources/
pnpm validate:fixtures   # validate fixtures/sources/
pnpm test                # vitest
pnpm typecheck           # TypeScript 7
pnpm bundle              # write dist/ (add --include-fixtures to preview with fixture data)
pnpm attribution         # regenerate ATTRIBUTION.md after changing a source.yaml
pnpm spec:check          # living-spec traceability
pnpm guard               # no PDFs or raw/ tracked; legal notices present
```

CI runs all of these. Pushes to `main` publish `dist/` to GitHub Pages.

## Contributing with Claude Code

1. Run `scripts/setup-claude.sh` once per clone to install the Claude Code plugins enabled in `.claude/settings.json`.
2. Work specs-first: update the living spec in `docs/specs/` before the code, and cite requirement IDs in tests (see [docs/specs/README.md](docs/specs/README.md)).
3. Run the `data-reviewer` agent on new or changed data, and the `legal-check` skill before merging anything that touches game data, notices or dependencies.

[CLAUDE.md](CLAUDE.md) has the full project rules.
