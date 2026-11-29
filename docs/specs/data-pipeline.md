---
status: draft
owner: goodmustache
---
# Data pipeline

The data pipeline turns the YAML under `sources/` (and, for tests and previews, `fixtures/sources/`) into validated, deterministic JSON bundles that are published to GitHub Pages at `https://goodmustache.github.io/sf2e-data/v1/`. It is implemented by `tools/load.ts`, `tools/validate.ts`, `tools/bundle.ts` and `tools/attribution.ts`. It also enforces the licensing rules that let this repository store game data under the ORC License. Records follow the sf2e-schema v0.1.0 model, and every file is checked against the schema's generated layers before the pipeline's own cross-file checks run.

## Requirements

- **[DATA-001]** Data is organized as `<root>/<sourceId>/source.yaml` and `<root>/<sourceId>/<YYYY-MM-DD>/{release.yaml, entities/<id-prefix>/<id>.yaml, overrides/*.yaml}`, where `<id-prefix>` is the entity's body member name with `_` changed to `-` (e.g. `entities/class-feature/class-feature.<slug>.yaml`). The loader reads this layout and returns each source, release, entity and override with its file path.
- **[DATA-002]** On top of the schema layers, validation fails on malformed YAML, empty `text`, missing `provenance`, an entity id that does not match its file name, duplicate entity ids within a release, a release folder name that does not match its `releaseDate`, more than one override for the same target, a bundle or REPLACE entity without a `name` or a body, an entity id whose prefix differs from its body member name (with `_` as `-`), and an entity folder that differs from its id prefix. The `ADD` override op does not exist.
- **[DATA-003]** Every text block declares `origin` as one of `TEXT_ORIGIN_VERBATIM_ORC`, `TEXT_ORIGIN_PARAPHRASE` or `TEXT_ORIGIN_ORIGINAL`, and the required oneofs are set (`Expr.value`, `Predicate.test`, `Effect.kind`, `GrantEntity.source`, `ChoiceSet.options`, `Immunity.target`). Validation fails otherwise.
- **[DATA-004]** Every non-fixture source declares a verbatim `attribution` and `trademarkNotice` (a fixture source with `license: LICENSE_ORIGINAL` may omit `trademarkNotice`). `ATTRIBUTION.md` is generated from them, and CI fails if the committed file is stale.
- **[DATA-005]** Bundling is deterministic: the same input always produces byte-identical output. Each release is emitted as a schema `ReleaseBundle` and `v1/index.json` as a schema `Manifest`, both at schema version 0.1.0, and the manifest lists every source release with its bundle path and sha256.
- **[DATA-006]** No PDFs or `raw/` files are tracked. `scripts/repo-guard.mjs` fails if any are.
- **[DATA-007]** Every YAML document is validated against the strict JSON Schema of its message (`Source`, `SourceRelease`, `Entity`, `Override`), and every error names its file.
- **[DATA-008]** Every YAML document converts with protobuf-es `fromJson` for its message, and a failure is reported against its file.
- **[DATA-009]** `@bufbuild/protovalidate` runs on every file's message and on each assembled `ReleaseBundle`, so rules such as `override.replace_entity_body` and `release_bundle.entity_body` fail validation.
- **[DATA-010]** Releases are ordered topologically by `supersedes`, with ties broken by `releaseDate`, source-kind rank and `source.id`; a `supersedes` cycle, or a `ReleaseRef` that resolves to no known release, fails validation.
- **[DATA-011]** Reference closure is checked at each release against the state as of that release, and again on the final folded state, so a later REMOVE that strands a reference fails validation; trait names resolve as `trait.<name>`.
- **[DATA-012]** An override's shape matches its op (REPLACE and PATCH carry `entity` with `entity.id == targetId`, PATCH also carries a `fieldMask`, REMOVE carries neither), its target is defined earlier in the folded state, and every `fieldMask` path is a lowerCamelCase path that exists on `Entity`, never names `id`, and names the target's own body member when it is a body member path.
- **[DATA-013]** `Effect.id` and `ChoiceSet.id` are unique within an entity, `GrantSpellcasting.choiceIds` and `Term.choiceId` resolve to a `ChoiceSet` in the same entity, and `Term.value` is an entity id for `CHOICE_EQUALS`.
- **[DATA-014]** `GrantSpellcasting.id` is unique across the final state, counting only the latest version of each entity, and every `SPELL_ATTACK` and `SPELL_DC` selector key names one.
- **[DATA-015]** `Selector.key`, `Term.value` and `Ref.entityId` follow the reference conventions, `PROFICIENCY_AT_LEAST` sets `selector` and `rank`, `toggleId` is set exactly when `activation` is `ACTIVATION_TOGGLED`, and `Effect.label` is set only then.
- **[DATA-016]** Author-written prose fields are scanned for whole-word, case-sensitive hits of the Reserved terms listed in `reserved-terms.yaml` next to the data root; a hit on an `allowAsName: false` term is a validation error, and `allowAsName: true` terms are allowed everywhere.
- **[DATA-017]** `@goodmustache/sf2e-schema` is pinned to the `v0.1.0` tag, and each bundle and the manifest carry a `schemaVersion` equal to the pinned schema's version.
- **[DATA-018]** The date scalars `releaseDate`, `retrievedOn`, `provenance.releaseDate` and `supersedes[].releaseDate` are quoted strings in YAML; an unquoted date fails validation.
- **[DATA-019]** `provenance.sourceId` and `provenance.releaseDate` equal the containing source and release for bundle entities, REPLACE entities, and PATCH entities whose `fieldMask` includes `provenance`.
