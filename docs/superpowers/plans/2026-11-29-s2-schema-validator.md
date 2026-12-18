# S2: Schema Validator and Bundler Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move sf2e-data's loader, validator and bundler onto sf2e-schema v0.1.0, using its generated types, strict JSON Schema, `fromJson` and protovalidate, plus the S2 semantic checks and a Reserved-term check.

**Architecture:** The validator runs three passes:

- **Per file:** each YAML document is validated as its own message.
- **Per release:** each release is assembled into a `ReleaseBundle` and protovalidated.
- **Cross-file:** release order, a JSON-level fold of entities and overrides, the reference closure (at each release and on the final state), entity-local rules and Reserved terms.

The bundler serializes the same `assembleBundle` output the validator checked.

**Tech Stack:** Node 26 (runs `.ts` directly), TypeScript 7 (`tsc`), vitest 5, `yaml` 2.9.1, `@goodmustache/sf2e-schema#v0.1.0`, `@bufbuild/protobuf` ^2.17, `@bufbuild/protovalidate`, `ajv` (draft 2020-12).

**Spec:** `docs/superpowers/specs/2026-11-29-s2-schema-validator-design.md`. Executors read it alongside this plan. The semantics come from `sf2e-schema/docs/model.md` and `sf2e-schema/docs/migration/s2-sf2e-data.md`. A copy of the schema repo lives at `../sf2e-schema`, and its installed package is at `node_modules/@goodmustache/sf2e-schema`.

## Global Constraints

- Schema pin: `"@goodmustache/sf2e-schema": "github:goodmustache/sf2e-schema#v0.1.0"`; bundle and manifest `schemaVersion` = `"0.1.0"` (read from the schema's `package.json`, never hard-coded twice).
- `@bufbuild/protobuf` pinned to `^2.17.0` (single copy with the schema's). No `ajv-formats`.
- Error output format stays `ERROR <path>: <message>`; every error names a file path.
- Entity folder = id prefix = body member proto name with `_` → `-` (e.g. `entities/class-feature/class-feature.<slug>.yaml`).
- Release order: topological by `supersedes`; ties by `releaseDate` asc, then source-kind rank `RULEBOOK, ADVENTURE, SCENARIO, GUIDE, ERRATA, FAQ`, then `source.id` asc.
- Reserved terms: `reserved-terms.yaml` sits next to the data root (`<repo>/reserved-terms.yaml` for `sources/`, `fixtures/reserved-terms.yaml` for `fixtures/sources/`). A whole-word, case-sensitive hit on an `allowAsName: false` term is an **error**.
- Tests cite requirement ids as `[DATA-NNN]`. Requirement IDs never get renumbered (`docs/specs/README.md`).
- Every commit is signed (`git commit -S`) and ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. No pushes and no PR are part of this plan.
- Fixture content is ORIGINAL and invented. No Paizo text, ever.

## Review Focus

1. **Override then redefinition in a later release.** Suppose release A defines `feat.x`, B PATCHes it, and C redefines it. The final state is C's entity, and the closure check runs against C's references. _(Pinned in Task 5.)_
2. **Unquoted dates nested in an override entity** (`entity.provenance.releaseDate: 2026-01-01`) are reported, not only the top-level ones. _(Task 2.)_
3. **A YAML file whose content passes the strict schema but makes `fromJson` throw** (a double-set oneof, e.g. both `feat:` and `item:`). It produces one readable error naming the file, and the validator keeps going with the other files. _(Task 1 and Task 3.)_
4. **A trait name with a value** (`traits: [{name: tech}]` versus a term value `tech`). Both resolve to `trait.tech`, and `Trait.value` is scanned for Reserved terms but never treated as an id. _(Tasks 6 and 8.)_
5. **A multi-word body member** (`classFeature` in JSON, `class_feature` in proto, `class-feature` as the id prefix and folder). It is accepted in every place, and the mismatched spellings `classFeature/` and `class_feature/` are rejected as folders. _(Task 3.)_

---

### Task 0: Living spec first

**Files:**

- Modify: `docs/specs/data-pipeline.md`

- [ ] **Step 1:** Set `status: draft`. Rewrite DATA-001…005 per the design's "Requirement IDs → Changes", and add DATA-007…019 with one sentence each, taken from the design's duties list (the mapping is in the design's "Requirement IDs" section). Drop the "provisional until S1" sentence.
- [ ] **Step 2:** Run `node scripts/spec-check.mjs`. Expected: it passes, with warnings for the untested draft IDs.
- [ ] **Step 3:** Commit: `docs(spec): S2 requirements for schema-based validation`.

### Task 1: Schema dependency and per-file schema layers

**Files:**

- Modify: `package.json`, `pnpm-lock.yaml`
- Create: `tools/schema.ts`
- Test: `tools/test/schema.test.ts`

**Interfaces:**

- Produces (`tools/schema.ts`):
  - `type MessageName = "Source" | "SourceRelease" | "Entity" | "Override" | "ReleaseBundle" | "Manifest"`
  - `schemaVersion(): string`: the `version` field of `@goodmustache/sf2e-schema/package.json` (`"0.1.0"`).
  - `checkMessage(name: MessageName, json: unknown): string[]`. It runs the strict JSON Schema, then `fromJson`, then protovalidate, and returns human-readable problems (empty means valid). If the strict schema or `fromJson` fails, it doesn't run the later layers.
  - `messageDesc(name: string): DescMessage` and `enumDesc(name: string): DescEnum`, resolved from a registry of every `gen/ts/sf2e/v1/*_pb.js` file.
  - `BODY_MEMBERS: readonly { json: string; proto: string; prefix: string }[]`, derived from the `Entity` `body` oneof (e.g. `{ json: "classFeature", proto: "class_feature", prefix: "class-feature" }`).
  - `bodyMemberOf(entity: Record<string, unknown>): string | undefined`: the JSON name of the body member that is set.

- [ ] **Step 1: Add the dependencies.** Run `pnpm add github:goodmustache/sf2e-schema#v0.1.0 @bufbuild/protobuf@^2.17.0 @bufbuild/protovalidate ajv`. Expected: `node_modules/@goodmustache/sf2e-schema/gen/ts/sf2e/v1/entity_pb.js` exists.
- [ ] **Step 2: Write the failing tests** in `tools/test/schema.test.ts`:
  - `[DATA-017] schemaVersion is the pinned 0.1.0`: `expect(schemaVersion()).toBe("0.1.0")`.
  - `[DATA-007] strict schema rejects an unprefixed enum`: `checkMessage("Source", {...valid, kind: "RULEBOOK"})` is non-empty and mentions `kind`.
  - `[DATA-007] strict schema rejects the Phase-0 type and level fields` on `Entity`.
  - `[DATA-008] fromJson rejects a double-set body`: an entity with both `feat: {}` and `item: {}` gives exactly one problem, and it doesn't throw.
  - `[DATA-009] protovalidate rejects an empty required oneof`: an effect with `{ id: "e", activation: "ACTIVATION_PASSIVE" }` and no kind.
  - `[DATA-009] protovalidate rejects a REPLACE override whose entity has no body`.
  - `BODY_MEMBERS has 20 members including class-feature`: the length is 20, and the `class_feature` entry's prefix is `class-feature`.
- [ ] **Step 3:** Run `pnpm vitest run tools/test/schema.test.ts`. Expected: FAIL (module not found).
- [ ] **Step 4: Implement `tools/schema.ts`.** Locate the package with `dirname(fileURLToPath(import.meta.resolve("@goodmustache/sf2e-schema/package.json")))`. Load ajv the way `../sf2e-schema/test/helpers/model.ts:21-30` does: `Ajv2020({ strict: false, allErrors: true })`, then `addSchema` for every `gen/jsonschema/*.json`, and look schemas up as `sf2e.v1.<Name>.jsonschema.strict.json`. Build the registry with `createRegistry` over every `*_pb.js` file export of `kind === "file"`. Import those files through top-level `await`. Use `createValidator()` from protovalidate. Format ajv errors as `<instancePath> <message>`.
- [ ] **Step 5:** Run `pnpm vitest run tools/test/schema.test.ts && pnpm typecheck`. Expected: PASS.
- [ ] **Step 6:** Commit: `feat(tools): pin sf2e-schema v0.1.0 and add per-file schema layers`.

### Task 2: Loader on the schema, with quoted dates

**Files:**

- Modify: `tools/load.ts`
- Modify: `tools/test/helpers.ts`
- Test: `tools/test/load.test.ts` (move the loader tests out of `pipeline.test.ts`)

**Interfaces:**

- Consumes: nothing from Task 1.
- Produces (`tools/load.ts`):
  - `type Json = Record<string, unknown>`. The loader no longer exports the hand-written record interfaces or `TEXT_ORIGINS` / `OVERRIDE_OPS`.
  - `Doc` becomes `{ path: string; data: Json }`. `LoadedEntity` keeps `typeDir` and `fileId`. `LoadedOverride`, `LoadedRelease`, `LoadedSource`, `LoadResult` and `rel` keep their names.
  - `loadRoot(root)` records each unquoted date as an issue: ``date `<jsonPath>` must be quoted``.
- Produces (`tools/test/helpers.ts`):
  - `tempRoot(files): string`: writes `files` under `<tmp>/sources/` and returns that path. A top-level `"../reserved-terms.yaml"` key writes next to the root.
  - New-format constants `SOURCE`, `RELEASE(date)` and `ENTITY(id, { date?, origin?, body? })`. `ENTITY` derives the body member from the id prefix (`feat` → `feat: { level: 1, category: FEAT_CATEGORY_GENERAL }`, `trait` → `trait: {}`) and quotes every date.
  - `validTree(extra)`: includes `entities/trait/trait.general.yaml`, plus a `feat.example` that carries `traits: [{name: general}]`, plus an empty `../reserved-terms.yaml` (`[]`).

- [ ] **Step 1: Write the failing tests:**
  - `[DATA-018] an unquoted releaseDate in release.yaml is an issue`.
  - `[DATA-018] unquoted dates are found in retrievedOn, provenance.releaseDate, supersedes[].releaseDate and inside an override entity`: one tree with all four. Expect four issues, each with its JSON path.
  - `[DATA-018] single- and double-quoted dates are accepted`.
  - Keep both existing `[DATA-001]` loader tests, rewritten to use the new helpers.
- [ ] **Step 2:** Run `pnpm vitest run tools/test/load.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Switch `readYaml` to `parseDocument(text, { prettyErrors: true, uniqueKeys: true })`. Report `doc.errors[0]` as a parse error, as today. Walk the document's `Pair` nodes: a key named `releaseDate` or `retrievedOn` whose value is a `Scalar` with type other than `QUOTE_DOUBLE` / `QUOTE_SINGLE` produces an issue. Then `data = doc.toJS()`.
- [ ] **Step 4:** Run `pnpm vitest run tools/test/load.test.ts`. Expected: PASS. Don't run typecheck yet; `validate.ts` still uses the removed exports until Task 3.
- [ ] **Step 5:** Commit together with Task 3; the two are one reviewable unit. Don't commit here.

### Task 3: Validator: per-file layers, Phase-0 checks, entity shape, and fixture migration

**Files:**

- Modify: `tools/validate.ts` (rewrite)
- Modify: `tools/attribution.ts` (only if it references removed exports)
- Modify: `fixtures/sources/fixture-core/**`
- Create: `fixtures/sources/fixture-core/2026-01-01/entities/trait/trait.general.yaml` and `trait.tech.yaml`
- Create: `reserved-terms.yaml` (`[]` with a header comment), `fixtures/reserved-terms.yaml`
- Modify: `sources/README.md`
- Test: `tools/test/validate.test.ts` (move the `[DATA-002/003/004]` tests here and rewrite them)

**Interfaces:**

- Consumes: `checkMessage`, `BODY_MEMBERS` and `bodyMemberOf` (Task 1); `loadRoot` and `Json` (Task 2).
- Produces:
  - `validateLoaded(result: LoadResult, options?: ValidateOptions): ValidationError[]`, with the same name and shape as today.
  - `ValidateOptions`, `ValidationError`, `validateRoot` and `ID_RE` (now `/^[a-z][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)+$/`).
  - An internal hook, `crossFileChecks(result, errors)`, which Tasks 4–8 extend.

- [ ] **Step 1: Write the failing tests:**
  - `[DATA-007]` a `source.yaml` with `kind: RULEBOOK` fails, and the error path is that file.
  - `[DATA-008]` a double-set body fails with one error, and a second, valid entity in the same release raises no errors of its own (Review Focus 3).
  - `[DATA-009]` an entity file with no body passes the per-file pass but fails the per-release pass, with an error that names the entity's file.
  - `[DATA-002]` the existing cases (malformed YAML, missing fields, id ≠ file name, duplicate id in a release, folder ≠ releaseDate). Also: empty `text` fails, missing `provenance` fails, and two overrides of the same target in one release fail.
  - `[DATA-003]` `origin: VERBATIM_ORC` (unprefixed) fails; each `TEXT_ORIGIN_*` value passes; a missing origin fails.
  - `[DATA-004]` the existing attribution tests, now with `LICENSE_ORIGINAL`.
  - `[DATA-001]` the id prefix must equal the body member: `feat.x` with an `item:` body fails. `class-feature.x` in `entities/class-feature/` passes. The same file under `entities/classFeature/` fails, and so does one under `entities/class_feature/` (Review Focus 5).
  - `[DATA-019]` `provenance.sourceId` or `releaseDate` that differs from the containing source or release fails.
  - `[DATA-001] loads the committed fixture source cleanly`: `validateRoot(FIXTURE_ROOT)` gives `[]`.
- [ ] **Step 2:** Run `pnpm vitest run tools/test`. Expected: FAIL.
- [ ] **Step 3: Implement `validate.ts`.**
  1. Map the loader issues to errors.
  2. Run `checkMessage` on every source, release, entity and override document, prefixing each problem with the file path.
  3. Run the Phase-0 checks that survive (listed in the design's DATA-002), adapted to `Json`.
  4. Check the id prefix against `BODY_MEMBERS` and the folder against the prefix.
  5. Check provenance for bundle entities and REPLACE entities.
  6. Keep the fixture trademark exemption, keyed on `LICENSE_ORIGINAL`.
  7. Per release, protovalidate the bundle from `assembleBundle`. Define `assembleBundle(source, release): Json` in a new `tools/assemble.ts`: `{ schemaVersion: schemaVersion(), source, release, entities: sorted by id, overrides: sorted by targetId }`. Map a violation on `entities[i]` back to that entity's path.
  8. Call `crossFileChecks`, a no-op stub for now.
- [ ] **Step 4: Migrate the fixtures.**
  - **Source:** `kind: SOURCE_KIND_RULEBOOK`, `license: LICENSE_ORIGINAL`.
  - **Entities:** drop `type`; move `level` into the body. The feat gets `feat: { level: 1, category: FEAT_CATEGORY_GENERAL }`. The item gets `item: { level: 0, bulk: { kind: BULK_KIND_LIGHT } }`, and its `bulk` trait is removed.
  - **Text:** `origin: TEXT_ORIGIN_ORIGINAL`, and every date quoted.
  - **Override:** `op: OVERRIDE_OP_REPLACE`.
  - **New vocabulary:** add `trait.general` and `trait.tech` (`trait: {}`, ORIGINAL text).

  Update `sources/README.md`: remove the "Provisional shape" note, replace the Records table with a pointer to sf2e-schema `model.md` plus the layout rules above, and document both `reserved-terms.yaml` files.

- [ ] **Step 5:** Run `pnpm test && pnpm typecheck && pnpm validate && pnpm validate:fixtures`. Expected: PASS, 0 errors.
- [ ] **Step 6:** Commit (this includes Task 2): `feat(tools): validate data against sf2e-schema v0.1.0 per file and per release`.

### Task 4: Release order and `supersedes`

**Files:**

- Create: `tools/order.ts`
- Modify: `tools/validate.ts`
- Test: `tools/test/order.test.ts`

**Interfaces:**

- Produces:
  - `interface OrderedRelease { source: LoadedSource; release: LoadedRelease; key: string }`, where `key` is `` `${sourceId}@${releaseDate}` ``.
  - `orderReleases(sources: LoadedSource[]): { order: OrderedRelease[]; errors: ValidationError[] }`. Releases caught in a cycle are reported once, as one error that lists every key in the cycle, and are left out of `order`.

- [ ] **Step 1: Write the failing tests** (`[DATA-010]`):
  - Dates order two rulebooks.
  - On the same date, an `SOURCE_KIND_ERRATA` release follows a rulebook, and a FAQ follows the errata.
  - On the same date and kind, the order is by `source.id`.
  - A same-date rulebook that supersedes a FAQ comes after it (model.md's example).
  - A `supersedes` cycle of A→B→A gives one error naming both keys.
  - A `ReleaseRef` to an unknown release gives an error on that `release.yaml`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3: Implement** Kahn's algorithm. At each step, pick the ready release with the smallest `[releaseDate, kindRank, sourceId]`. Wire it into `crossFileChecks`.
- [ ] **Step 4:** Run `pnpm test && pnpm typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(tools): order releases and check supersedes (DATA-010)`.

### Task 5: Resolved state, override shape and fieldMask

**Files:**

- Create: `tools/state.ts`
- Modify: `tools/validate.ts`
- Test: `tools/test/state.test.ts`

**Interfaces:**

- Consumes: `OrderedRelease` (Task 4), `BODY_MEMBERS` / `bodyMemberOf` / `messageDesc` (Task 1).
- Produces:
  - `interface Resolved { json: Json; path: string }`, where `path` is the file that last set the entity.
  - `foldReleases(order: OrderedRelease[]): { snapshots: Map<string, ReadonlyMap<string, Resolved>>; final: ReadonlyMap<string, Resolved>; errors: ValidationError[] }`, with `snapshots` keyed by `OrderedRelease.key` and holding the state after that release.
  - `applyPatch(target: Json, patch: Json, mask: string): Json`.
  - `fieldMaskErrors(mask: string, targetBody: string | undefined): string[]`.

  Within a release, entities are applied first, then overrides in `targetId` order.

- [ ] **Step 1: Write the failing tests** (`[DATA-012]` unless noted):
  - **Override shape:**
    - REPLACE without `entity` fails;
    - PATCH without `fieldMask` fails;
    - REMOVE with `entity` fails;
    - REMOVE with `fieldMask` fails;
    - `entity.id` ≠ `targetId` fails for both REPLACE and PATCH.
  - **fieldMask paths:**
    - `feat.level,traits` on a feat target passes;
    - `item.level` on a feat target fails, with a message naming the body mismatch;
    - `Feat.level` (not lowerCamelCase) fails;
    - `nope` fails;
    - `id` fails.
  - **Targets:** an override of an id that isn't in the state as of its release fails, and an override of an entity defined earlier in the same release passes.
  - **PATCH semantics:** `applyPatch({feat:{level:1,category:"FEAT_CATEGORY_GENERAL"}, name:"A"}, {feat:{level:2}, name:"B"}, "feat.level")` gives `feat.level` 2, keeps `category`, and keeps `name` "A". A masked path that is absent from the patch deletes it on the target.
  - **Provenance (`[DATA-019]`):** a PATCH entity carrying a mismatched `provenance` fails only when `provenance` is in the mask.
  - **Review Focus 1:** A defines `feat.x`, B PATCHes it, and C redefines it. `final.get("feat.x").path` is C's file, and B's snapshot has B's patched level.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3: Implement.** Resolve mask paths against `messageDesc("Entity")` by matching each segment to a field's `jsonName`. Every segment but the last must be a message field.
- [ ] **Step 4:** Run `pnpm test && pnpm typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(tools): fold releases and check override shape and fieldMask (DATA-012)`.

### Task 6: Reference closure

**Files:**

- Create: `tools/refs.ts`
- Modify: `tools/validate.ts`
- Test: `tools/test/refs.test.ts`

**Interfaces:**

- Consumes: `foldReleases` (Task 5).
- Produces:
  - `collectRefs(node: unknown): { refs: Set<string>; stray: string[] }`, ported from `../sf2e-schema/test/model.test.ts:268-327` (same `CLOSURE_KEYS`, `LOCAL_ID_KEYS`, `ENTITY_KEY_TARGETS`, `ENTITY_VALUE_TERMS` and `TRAIT_VALUE_TERMS`).
  - `closureErrors(entities: Iterable<Resolved>, available: ReadonlyMap<string, Resolved>): ValidationError[]`. A `stray` key is reported too, as an error: an unknown `*Id` key means the closure list is out of date.

- [ ] **Step 1: Write the failing tests** (`[DATA-011]`):
  - A trait name with no `trait.<name>` entity fails (Review Focus 4: `traits: [{name: tech, value: "x"}]` resolves `trait.tech`, never `x`).
  - A `grantLanguage.fixed` id with no entity fails.
  - A reference to an entity in an earlier release of another source passes.
  - A reference to an entity in a _later_ release fails at the referencing release.
  - A REMOVE in a later release that strands an earlier reference fails on the final state, and the error names the referencing file.
  - A `TERM_KIND_HAS_ENTITY` value and a `SELECTOR_TARGET_SKILL` key are both checked.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3: Implement** the checks. For each release, check the refs of that release's entities and override entities against its snapshot. Then check every entity in `final` against `final`. Wire this into `crossFileChecks`, and de-duplicate identical messages.
- [ ] **Step 4:** Run `pnpm test && pnpm typecheck && pnpm validate:fixtures`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(tools): check the reference closure (DATA-011)`.

### Task 7: Entity-local rules, conventions and spellcasting

**Files:**

- Modify: `tools/refs.ts`, `tools/validate.ts`
- Test: `tools/test/refs.test.ts`

**Interfaces:**

- Produces:
  - `entityLocalErrors(entity: Json): string[]`, covering DATA-013 and DATA-015.
  - `spellcastingErrors(final: ReadonlyMap<string, Resolved>): ValidationError[]`, covering DATA-014.

  Enum-name checks use `enumDesc("WeaponCategory" | "ArmorCategory" | "Attribute")`.

- [ ] **Step 1: Write the failing tests:**
  - **`[DATA-013]`**
    - Two effects with the same `id` fail.
    - Two `choiceSet` effects with the same `choiceSet.id` fail.
    - A `GrantSpellcasting.choiceIds` entry with no `ChoiceSet` in the same entity fails.
    - A `Term.choiceId` with no such `ChoiceSet` fails.
    - A `CHOICE_EQUALS` value `"lore=x"` fails.
  - **`[DATA-015]`**
    - `ACTIVATION_TOGGLED` without `toggleId` fails.
    - `toggleId` on `ACTIVATION_PASSIVE` fails.
    - `label` on `ACTIVATION_PASSIVE` fails.
    - A `TOGGLE_ACTIVE` term naming an unknown toggle fails.
    - These `SELECTOR_TARGET_*` keys fail: SAVE `"fort"`, SKILL `"athletics"`, SPEED `"land"`, WEAPON_PROFICIENCY `"SIMPLE"`, and any key on a no-key target.
    - `PROFICIENCY_AT_LEAST` without `selector` or `rank` fails.
    - `REF_KIND_CONDITION_VALUE` without `entityId` fails.
    - Each valid counterpart passes.
  - **`[DATA-014]`**
    - Two different entities in the final state granting the same `GrantSpellcasting.id` fail.
    - A REPLACE of the granting entity doesn't collide with its earlier version.
    - A `SPELL_DC` key naming no granted id fails.
    - An empty `SPELL_DC` key passes.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3: Implement**, following the convention tables in `../sf2e-schema/docs/model.md` ("Reference conventions"). Run `entityLocalErrors` on bundle entities and on REPLACE and PATCH entities, and `spellcastingErrors` on the final state.
- [ ] **Step 4:** Run `pnpm test && pnpm typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(tools): entity-local, convention and spellcasting checks (DATA-013/014/015)`.

### Task 8: Reserved terms

**Files:**

- Create: `tools/reserved.ts`
- Modify: `tools/validate.ts`, `fixtures/reserved-terms.yaml`, one fixture text block
- Test: `tools/test/reserved.test.ts`

**Interfaces:**

- Consumes: `messageDesc`, `enumDesc` and the registry (Task 1).
- Produces:
  - `interface ReservedTerm { term: string; allowAsName: boolean }`.
  - `loadReservedTerms(root: string): { terms: ReservedTerm[]; issues: LoadIssue[] }`. It reads `join(dirname(root), "reserved-terms.yaml")`. A missing file is an issue (`missing reserved-terms.yaml next to <root>`), and each item is checked for its shape.
  - `SCANNED_FIELDS` and `SKIPPED_STRING_FIELDS`: `readonly string[]` of `<Message>.<proto_field>` (e.g. `"TextBlock.markdown"`).
  - `reservedHits(name: MessageName, json: unknown, terms: ReservedTerm[]): { term: string; field: string }[]`. It walks the `fromJson` message by descriptor and tests the scanned string fields with `new RegExp(`(?<![\\p{L}\\p{N}])${escape(term)}(?![\\p{L}\\p{N}])`, "u")`.
- `SCANNED_FIELDS` contains exactly the design's list:
  - `TextBlock.markdown`, `Note.markdown`;
  - `Effect.label`, `Modifier.label`, every body `label`, `ChoiceSet.prompt`;
  - `FeatBody.prerequisites_text`, `.frequency`, `.trigger`, `.requirements`;
  - `ActionCost.activity_text`, `ItemBody.usage`, `Trait.value`;
  - `Override.reason`, `Override.errata_ref`, `SourceRelease.label`.

  `SKIPPED_STRING_FIELDS` holds every other string field, at minimum ids, `Entity.name`, `Selector.key`, `Term.value`, `Trait.name`, `subclassKind`, every `Source.*` string and `ReleaseBundle.schema_version`.

- [ ] **Step 1: Write the failing tests** (`[DATA-016]`):
  - A hit on an `allowAsName: false` term in `TextBlock.markdown` fails. The error names the term and the field.
  - The same term inside `Override.reason` fails.
  - The same term in `Entity.name` passes.
  - An `allowAsName: true` term passes anywhere.
  - Matching is whole-word and case-sensitive: `Zed` doesn't hit `Zedra`, and `zed` doesn't hit `Zed`.
  - A term containing regex metacharacters (`A.B (x)`) is matched literally.
  - A missing `reserved-terms.yaml` is an error.
  - Coverage: every string field of every `sf2e.v1` message in the registry is in exactly one of `SCANNED_FIELDS` and `SKIPPED_STRING_FIELDS`, and both lists name only real fields.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3: Implement**, and wire it into `validateLoaded`: run the scan on entity, override and release documents. Add an invented `allowAsName: true` term to `fixtures/reserved-terms.yaml` (e.g. `Qorvel Reach`, with a comment saying it's invented) and use it once in a fixture text block, so the committed fixtures exercise the allowed path.
- [ ] **Step 4:** Run `pnpm test && pnpm typecheck && pnpm validate && pnpm validate:fixtures`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(tools): Reserved-term check (DATA-016)`.

### Task 9: Bundler and manifest on the schema

**Files:**

- Modify: `tools/bundle.ts`, `tools/assemble.ts`
- Test: `tools/test/bundle.test.ts` (move the `[DATA-005]` tests here)

**Interfaces:**

- Consumes: `assembleBundle` (Task 3), `checkMessage` and `schemaVersion` (Task 1).
- Produces: `bundle({ roots, outDir }): BundleResult` (unchanged signature). `SCHEMA_VERSION` is removed in favour of `schemaVersion()`. The manifest is `{ schemaVersion, sources: [{ id, title, kind, license, releases: [{ releaseDate, label, path, sha256, entityCount, overrideCount }] }] }`, which matches `sf2e.v1.Manifest`.

- [ ] **Step 1: Write the failing tests:**
  - `[DATA-005]` the existing byte-identical, manifest and refuses-invalid tests, kept.
  - `[DATA-005]` every bundle file passes `checkMessage("ReleaseBundle", …)` with no problems, and so does the manifest with `checkMessage("Manifest", …)`.
  - `[DATA-017]` `schemaVersion` is `"0.1.0"` in each bundle and in the manifest.
  - `[DATA-005]` the bundle body equals `stableStringify(assembleBundle(...))`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3: Implement.** The bundler uses `assembleBundle` and drops its own record-building code.
- [ ] **Step 4:** Run `pnpm test && pnpm bundle --include-fixtures && pnpm bundle`. Expected: PASS, and `dist/v1/fixture-core/2026-01-01.json` contains `"schemaVersion": "0.1.0"`. Don't commit `dist/` changes unless `dist/` is already tracked; check `git status` first.
- [ ] **Step 5:** Commit: `feat(tools): emit schema ReleaseBundle and Manifest (DATA-005, DATA-017)`.

### Task 10: Living spec, docs and audit

**Files:**

- Modify: `docs/specs/data-pipeline.md`, `CLAUDE.md` (data rules: `TEXT_ORIGIN_*` names, `<id-prefix>` folders, the reserved-terms lists), `README.md` if it shows record shapes

- [ ] **Step 1:** Set `docs/specs/data-pipeline.md` to `status: implemented`. Confirm DATA-001…019 describe the behavior as built (DATA-006 is unchanged).
- [ ] **Step 2:** Run `pnpm typecheck && pnpm test && pnpm validate && pnpm validate:fixtures && pnpm bundle --include-fixtures && pnpm attribution:check && pnpm spec:check && pnpm guard`. Expected: all pass, and spec:check reports no untested ids.
- [ ] **Step 3:** Run the `spec-gap-audit` skill, the `data-reviewer` agent on `fixtures/` and `reserved-terms.yaml`, and the `legal-check` skill (dependencies changed). Fix anything real, amending the commit it belongs to (rebase-edit plus `--amend`, re-signed; no fixup commits).
- [ ] **Step 4:** Commit: `docs: mark the data pipeline spec implemented for S2`.

### Task 11: Fresh branch review, then back to plan mode

- [ ] **Step 1:** Dispatch a **fresh subagent with no conversation context** (general-purpose). Prompt: review branch `s2-schema-validator` in `/Users/anand/workspace/goodmustache/sf2e-data` against `main` for correctness. Point it at the design doc, this plan, `../sf2e-schema/docs/model.md` and `../sf2e-schema/docs/migration/s2-sf2e-data.md`. Ask for a ranked list of concrete defects with file:line evidence, and no fixes.
- [ ] **Step 2:** When it reports, **enter plan mode** and triage the findings with the user: fix, skip or discuss. Don't push, and don't open a PR, before that triage is approved.
