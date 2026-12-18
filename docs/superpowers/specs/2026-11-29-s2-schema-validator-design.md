# S2: sf2e-data authoring format, validator and bundler on sf2e-schema v0.1.0

## Context and intent

sf2e-data's tools (`tools/load.ts`, `validate.ts`, `bundle.ts`) were written against hand-written, provisional Phase-0 record shapes. sf2e-schema S1 shipped the real model as **v0.1.0**, which breaks those shapes:

- body members replace `type`;
- enum names are prefixed;
- there is no `ADD` override;
- PATCH uses `entity` + `fieldMask`;
- `supersedes` is `ReleaseRef[]`.

S2 moves sf2e-data onto the schema so that:

- S7 (Player Core ingestion) has a validator that catches bad data and Reserved Material before it's committed;
- S3 (Telescope ruleset resolution) can consume real `ReleaseBundle`/`Manifest` JSON that conforms to the pinned schema.

Most requirements come from `sf2e-schema/docs/migration/s2-sf2e-data.md` and from the "Release order", "Overrides", "Reference conventions", "Validation layers" and "Reference closure" sections of `sf2e-schema/docs/model.md`.

## Goals

1. **Pin the schema.** Depend on `@goodmustache/sf2e-schema` at `github:goodmustache/sf2e-schema#v0.1.0`. Replace the provisional types in `tools/load.ts` with the generated types from `@goodmustache/sf2e-schema/ts/...` (compiled `*_pb.js` + `.d.ts`). Pin `@bufbuild/protobuf` to the schema's `^2.17` range so only one copy is installed.
2. **Validator, in three passes** (the chosen approach):
   - **Per file:** each YAML document is validated as its own message (`Source`, `SourceRelease`, `Entity`, `Override`) in three layers:
     - the strict JSON Schema, using `Ajv2020` with `strict: false` and every `gen/jsonschema/*.strict.json` file loaded through `addSchema`, because the schemas `$ref` sibling files by relative `$id`. Copy the pattern in `sf2e-schema/test/helpers/model.ts:21-30`. Locate the directory with `import.meta.resolve("@goodmustache/sf2e-schema/package.json")`.
     - protobuf-es `fromJson`.
     - `@bufbuild/protovalidate`. This pass catches `override.replace_entity_body`, which is a message-level rule on `Override`.

     Every error names the file it came from.

   - **Per release:** the release is assembled into a `ReleaseBundle` and protovalidate runs on it, for `release_bundle.entity_body`. That rule is the only one tied to the container. Running protovalidate on a single `Entity` file never catches a missing body, so this pass is what does.
   - **Cross-file:** the duties below, the Phase-0 checks that survive (see DATA-002), and the Reserved-term check.
3. **Bundler.** It emits a schema-conformant `ReleaseBundle` for each release and a `Manifest` (`v1/index.json`), both with `schemaVersion: "0.1.0"`. It serializes the same assembled bundle the validator checked, and the output stays deterministic (DATA-005).
4. **Reserved-term check** (decided): a list of `{ term, allowAsName }` (one per root, see "My calls"). It scans the author-written prose fields (see "My calls") for whole-word, case-sensitive hits. A hit on an `allowAsName: false` term is a validation **error**. `allowAsName: true` terms are known names and are allowed everywhere; listing one records that it was reviewed.
5. **Fixture migration.** Move the fixture source to the new format:
   - `kind: SOURCE_KIND_RULEBOOK`, `license: LICENSE_ORIGINAL`.
   - The pocket lantern's `bulk` trait becomes `item.bulk` (`BULK_KIND_LIGHT`).
   - Add the ORIGINAL vocabulary entities the closure needs (`trait.general`, `trait.tech`).
6. **Docs.** Update the living spec `docs/specs/data-pipeline.md`, `sources/README.md` (drop "provisional" and document the new shapes and the term lists) and the data-rule enum names in `CLAUDE.md`.

## Non-goals

- No real game data (that's S7), and no extraction or `aon-check` (S7a/b).
- No Telescope changes. The bundle URL path stays `v1/`, since no consumer exists yet.
- No changes to sf2e-schema.

## Anti-goals

- Re-implementing by hand what the generated layers already check. Drift between hand-written checks and the schema is what S1 removed.
- Publishing anything that hasn't passed the full validator.
- Reserved-term warnings that never fail CI. A hit on an `allowAsName: false` term must fail CI.

## Decided

- **Approach:** per file, then per release, then cross-file (above). Rejected:
  - bundle-only: errors come back as JSON paths that must be mapped back to files, and one bad file hides the others;
  - hand-written checks only: they duplicate the schema.
- **Reserved terms:** a global list with `allowAsName`, and hits are errors, not warnings. Rejected:
  - a per-release sidecar allow-list: more precise, but more upkeep;
  - a schema field: it would put an authoring concern into the published data and need a cross-repo change.

## Calls made during design

- **Redefinition across releases is valid.** model.md ("Release order") says a later entity with the same id replaces the earlier one. A duplicate id is only an error within one release.
- **Release order and resolved state.** The validator orders every release in the validated root(s) the way model.md specifies: topologically by `supersedes`, then by `releaseDate`, source-kind rank and `source.id`. It then folds them at the JSON level, in that order:
  - a definition sets the id;
  - REPLACE swaps the entity;
  - PATCH copies the `fieldMask` paths;
  - REMOVE deletes the id.

  Override targets may be entities defined earlier in the same bundle (model.md:43). Checks run at two points:
  - **At each release:** override targets and reference closure, against the state as of that release. Cross-source references resolve, for example a later book using a Player Core trait.
  - **On the final state:** reference closure again, so a later REMOVE that strands an earlier reference is an error. Root-wide uniqueness of `GrantSpellcasting.id` is also checked here, counting only the latest version of each entity.

- **Folders use the id-prefix spelling:** `entities/class-feature/class-feature.<slug>.yaml`. The folder equals the id prefix (the body member's proto name, with `_` changed to `-`).
- **Dates must be quoted.** `yaml` 2.x's default core schema already returns an unquoted date as a string, so a type check can't catch it. The loader uses `parseDocument`, and the date scalars must be `QUOTE_DOUBLE` or `QUOTE_SINGLE`: `releaseDate`, `retrievedOn`, `provenance.releaseDate` and `supersedes[].releaseDate`.
- **Reserved-term lists, one per root:**
  - `reserved-terms.yaml` at the repo root is for `sources/`;
  - `fixtures/reserved-terms.yaml` holds invented terms;
  - the validator reads the list that sits next to the data root.

  The committed fixtures contain only `allowAsName: true` hits, so `validate:fixtures` stays green. The error path is covered by unit tests on temporary data trees.

- **The Reserved-term scan covers these fields:**
  - `TextBlock.markdown`, `Note.markdown`;
  - `Effect.label`, `Modifier.label`, the body `label` fields and `ChoiceSet.prompt`;
  - FeatBody `prerequisitesText`, `frequency`, `trigger` and `requirements`;
  - `ActionCost.activityText`, `ItemBody.usage`, `Trait.value`;
  - `Override.reason`, `Override.errataRef`, `SourceRelease.label`.

  It doesn't scan `Entity.name`, ids, enums, `source.yaml`, or reference strings (`Selector.key`, `Term.value`, `Trait.name`, `subclassKind`, `fieldMask`). The scanned fields are an explicit list, kept up to date by a test that fails when the schema has a string field that is neither scanned nor skipped.

- **Dependencies:** the schema (git tag), `@bufbuild/protobuf`, `@bufbuild/protovalidate` and `ajv`. No `ajv-formats`, because no schema uses `format`. All of them are build-time only.
- **The fieldMask path check** uses the generated `Entity` descriptor (JSON field names and the body oneof members), not a hand-kept list.
- Errors keep the `ERROR <path>: <message>` format.

## S2 validator duties (each becomes a requirement)

1. **fieldMask paths:** they exist on `Entity` and are lowerCamelCase. A body-member path names the target's own body member. `id` may not appear in a mask.
2. **Entity shape:** bundle and REPLACE entities have `name` and a body. The id prefix equals the body member (`_` → `-`), and the folder equals the id prefix.
3. **Override shape:** REPLACE and PATCH carry `entity`, PATCH also carries `fieldMask`, and REMOVE carries neither. `entity.id == targetId` for REPLACE and PATCH.
4. **Required oneofs and origin:** empty required oneofs are rejected (`Expr.value`, `Predicate.test`, `Effect.kind`, `GrantEntity.source`, `ChoiceSet.options`, `Immunity.target`), and `TextBlock.origin` is set. Protovalidate covers this; tests prove it.
5. **Entity-local ids:** `Effect.id` and `ChoiceSet.id` are unique within an entity.
6. **supersedes:** no cycle, and every `ReleaseRef` resolves to a known release.
7. **Toggles:** `toggleId` is set exactly when `activation == ACTIVATION_TOGGLED`, and `Effect.label` is set only then (effect.proto:63).
8. **Reference conventions:** `Selector.key`, `Term.value` and `Ref.entityId` follow them, and `PROFICIENCY_AT_LEAST` sets `selector` and `rank`.
9. **Choice references:** `GrantSpellcasting.choiceIds` and `Term.choiceId` resolve to a `ChoiceSet` in the same entity. For `CHOICE_EQUALS`, `Term.value` is an entity id.
10. **Spellcasting ids:** `GrantSpellcasting.id` is unique across the final state, and every `SPELL_ATTACK`/`SPELL_DC` selector key names one.
11. **Reference closure:** the model.md list, including trait names as `trait.<name>`, resolves at each release and in the final state.
12. **Provenance:** `provenance.sourceId` and `provenance.releaseDate` equal the containing source and release. This applies to bundle entities, to REPLACE entities, and to PATCH entities only when `provenance` is in the `fieldMask`.
13. **Dates:** date scalars are quoted (see "My calls").

## Requirement IDs

- **Changes:**
  - DATA-001: the layout uses `entities/<id-prefix>/`.
  - DATA-002: these Phase-0 checks stay on top of the schema layers: non-empty `text`, required `provenance`, file name equals id, folder equals `releaseDate`, no duplicate ids in a release, and one override per target. The `ADD` op is removed.
  - DATA-003: `TEXT_ORIGIN_*` values.
  - DATA-004: the fixture trademark exemption is keyed on `LICENSE_ORIGINAL`.
  - DATA-005: bundles and the manifest are schema `ReleaseBundle`/`Manifest` at 0.1.0.
- **Adds:**
  - DATA-007: strict JSON Schema per file.
  - DATA-008: `fromJson` per file.
  - DATA-009: protovalidate per file and per assembled bundle.
  - DATA-010: release order, the `supersedes` cycle check and `ReleaseRef` resolution.
  - DATA-011: reference closure, at each release and on the final state.
  - DATA-012: override shape, fieldMask and target resolution.
  - DATA-013: entity-local id uniqueness and choice references.
  - DATA-014: spellcasting ids and selectors.
  - DATA-015: reference conventions, toggles and toggle labels.
  - DATA-016: Reserved terms.
  - DATA-017: the schema pin, and the bundle `schemaVersion` matching it.
  - DATA-018: quoted dates.
  - DATA-019: provenance consistency.
- **Removes:** none.

## Left to the builder

- How `tools/` is split into modules (e.g. `schema-layers.ts`, `semantic.ts`, `reserved.ts`, `order.ts`).
- How ajv and protovalidate errors are reworded into messages.
- Test layout: extending `tools/test/helpers.ts` (its `ENTITY` helper needs rewriting for body members) and splitting `pipeline.test.ts`.

## Critical files

- **To change:**
  - `sf2e-data/tools/load.ts`, `validate.ts`, `bundle.ts`, `attribution.ts` and `tools/test/*`;
  - `sf2e-data/fixtures/sources/fixture-core/**`, plus the new files `reserved-terms.yaml` and `fixtures/reserved-terms.yaml`;
  - `package.json`;
  - `sf2e-data/docs/specs/data-pipeline.md`, `sources/README.md` and `CLAUDE.md`.
- **Reference:**
  - `sf2e-schema/docs/migration/s2-sf2e-data.md` and `sf2e-schema/docs/model.md`;
  - `sf2e-schema/proto/sf2e/v1/*.proto` and `sf2e-schema/gen/**`;
  - `sf2e-schema/test/helpers/model.ts`, for the ajv, fromJson and protovalidate wiring to reuse.

## Verification

1. Run the full check suite: `pnpm typecheck && pnpm test && pnpm validate && pnpm validate:fixtures && pnpm bundle --include-fixtures && pnpm attribution:check && pnpm spec:check && pnpm guard`.
2. Re-validate the `dist/v1/*` output with the strict `ReleaseBundle`/`Manifest` schemas plus `fromJson`.
3. Run `spec-gap-audit`, the `data-reviewer` agent and `legal-check`.
