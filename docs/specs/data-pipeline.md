---
status: implemented
owner: goodmustache
---
# Data pipeline

The data pipeline turns the YAML under `sources/` (and, for tests and previews, `fixtures/sources/`) into validated, deterministic JSON bundles that are published to GitHub Pages at `https://goodmustache.github.io/sf2e-data/v1/`. It is implemented by `tools/load.ts`, `tools/validate.ts`, `tools/bundle.ts` and `tools/attribution.ts`. It also enforces the licensing rules that let this repository store game data under the ORC License. Record shapes are provisional until sf2e-schema S1, and JSON Schema validation is added in S2.

## Requirements

- **[DATA-001]** Data is organized as `<root>/<sourceId>/source.yaml` and `<root>/<sourceId>/<YYYY-MM-DD>/{release.yaml, entities/<type>/<id>.yaml, overrides/*.yaml}`. The loader reads this layout and returns each source, release, entity and override with its file path.
- **[DATA-002]** Validation fails on malformed YAML, missing required fields, an entity id that does not match its file name, duplicate entity ids within a release, a release folder name that does not match its `releaseDate`, and an override that targets an id no earlier release defines.
- **[DATA-003]** Every text block declares `origin` as one of `VERBATIM_ORC`, `PARAPHRASE` or `ORIGINAL`. Validation fails otherwise.
- **[DATA-004]** Every non-fixture source declares a verbatim `attribution` and `trademarkNotice` (a fixture source with `license: ORIGINAL` may omit `trademarkNotice`). `ATTRIBUTION.md` is generated from them, and CI fails if the committed file is stale.
- **[DATA-005]** Bundling is deterministic: the same input always produces byte-identical output. The manifest (`v1/index.json`) lists every source release with its bundle path and sha256.
- **[DATA-006]** No PDFs or `raw/` files are tracked. `scripts/repo-guard.mjs` fails if any are.
