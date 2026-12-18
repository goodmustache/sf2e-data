# ORC and CUP compliance gaps (sf2e-data) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Adopt sf2e-schema v0.9.0, check each TextBlock's origin against its source licence, populate the Reserved-term list, and close sf2e-data's CUP notice gaps.

**Architecture:**

- The reserved-term scan reaches the retyped fields through `TextBlock.markdown` and names each hit by the field holding the block.
- A new validator pass (DATA-030) walks every `TextBlock` in a document and checks its origin against the source's `license`.
- `reserved-terms.yaml` is built from the corpus as terms only. An ORC-text sweep keeps it from flagging mechanics text.

**Tech Stack:** Bun, TypeScript 7, @bufbuild/protobuf reflection, vitest, GitHub Actions (bash).

**Spec:** telescope `docs/superpowers/specs/2026-12-15-orc-cup-gaps-design.md` (branch `orc-cup-gaps`); sub-issues telescope#222, #223, #224. Starts after sf2e-schema v0.9.0 is tagged.

## Global Constraints

- Commit unsigned (`git -c commit.gpgsign=false commit`); run `bun scripts/repo-guard.mjs` before every commit. Review fixes amend their commit (fixup + autosquash onto `origin/main`).
- Never paste corpus text into the repo, issues or PRs. `reserved-terms.yaml` holds terms only. Query the corpus with `bun run corpus …` in the main sf2e-data checkout (`raw/corpus/` is not in the worktree).
- Never read `Starfinder PDFs/Supplement/`. From scenario PDFs, use only Chronicle Sheet pages, except a scenario's ORC attribution, which may be read from any page.
- AoN: one page at a time, names only, no bulk crawling.
- Licence rule for DATA-030:

  | Source licence          | Allowed origins                    |
  | ----------------------- | ---------------------------------- |
  | `LICENSE_ORC`           | any                                |
  | `LICENSE_CUP_REFERENCE` | any but `TEXT_ORIGIN_VERBATIM_ORC` |
  | `LICENSE_ORIGINAL`      | only `TEXT_ORIGIN_ORIGINAL`        |

- Error message: ``Text origin `<ORIGIN>` in <Parent.field> is not allowed for a <LICENSE> source``, with enum names as in JSON.
- No history breadcrumbs.

## Review Focus

1. A TextBlock nested in an override's PATCH partial with a disallowed origin → reported against the override file. Test in Task 2.
2. A Reserved term in `FeatBody.trigger.markdown` → the message names `FeatBody.trigger`, not `TextBlock.markdown`. Test in Task 1.
3. A banned term at the start of a sentence ("Eox is…") → still flagged, because matching is case-sensitive. Test in Task 1.
4. An ORC feat name containing a banned term (e.g. a whole `allowAsName: true` phrase) → not flagged, while the bare term in other prose is. Test in Task 3.
5. A banned term equal to an ORC rules term → the collision test fails. Test in Task 3.

---

### Task 1: Adopt sf2e-schema v0.9.0 (#222)

**Files:**

- Modify: `package.json:30` (pin `#v0.9.0`), `bun.lock`, `tools/reserved.ts` (`SCANNED_FIELDS`, the `walk` in `reservedHits`), `tools/presence.ts:36`, `tools/test/reserved.test.ts`, `CLAUDE.md`, `sources/README.md` and `README.md:28` (each states the schema version the data follows: v0.9.0), `docs/specs/data-pipeline.md` (DATA-002, DATA-016)

**Interfaces:**

- Produces: `reservedHits(name, json, terms): { term: string; field: string }[]`. For text inside a `TextBlock`, `field` is the name of the field holding the block (`Entity.text`, `Note.text`, `FeatBody.trigger`), not `TextBlock.markdown`.

- [ ] **Step 1: Bump the pin.**
  - Set the pin and run `bun install`.
  - The coverage test (`reserved.test.ts:273-287`) now fails for `Note.markdown` and the four FeatBody fields. Remove them from `SCANNED_FIELDS`; `TextBlock.markdown` covers them.
- [ ] **Step 2: Write failing tests** in `reserved.test.ts`.
  - Update the `trigger` test (:61-66): `trigger: { origin: TEXT_ORIGIN_ORIGINAL, markdown: "Zed appears" }` still gives `Reserved term \`Zed\` in FeatBody.trigger`.
  - Update every existing expectation of `in TextBlock.markdown` for entity text to `in Entity.text`.
  - Add `[DATA-016] a term in a Note's text names Note.text`.
  - Add `[DATA-016] a banned term at a sentence start is found`: "Zed is here." is flagged.
  - Replace "Eox" in the fixtures at :187-241 with an invented name (`Quillon`).
- [ ] **Step 3: Run them.** Run `bun run test tools/test/reserved.test.ts`. Expected: FAIL on the field names.
- [ ] **Step 4: Name TextBlock hits by their parent field.** In `walk`, when a message field holds a `TextBlock` (`f.message.typeName === "sf2e.v1.TextBlock"`), scan its `markdown` under the parent's `<Message>.<field>`. This covers repeated fields too. Update the Note fields in `presence.ts:36`.
- [ ] **Step 5: Update the specs.**
  - DATA-002: Note's required field is `text`.
  - DATA-016:
    - scanned book text is every `TextBlock.markdown`, and a hit names the field holding the block;
    - an `allowAsName: true` term is never flagged, and keeping names out of flavor and lore is human review's job;
    - matching is case-sensitive, so a term at a sentence start matches.
- [ ] **Step 6: Verify.** Run `bun run test && bun run validate && bun run validate:fixtures`. Expected: PASS.
- [ ] **Step 7: Commit.** Message: `feat: adopt sf2e-schema v0.9.0 TextBlock fields (DATA-016)`.

### Task 2: Check TextBlock origin against source licence — DATA-030 (#223)

**Files:**

- Create: `tools/origin.ts`
- Modify: `tools/validate.ts` (call it beside `reservedChecks`), `tools/test/validate.test.ts`, `docs/specs/data-pipeline.md` (DATA-030), `.claude/agents/data-reviewer.md` (check 3), `.claude/skills/legal-check/SKILL.md`

**Interfaces:**

- Produces:
  - `textOrigins(name: MessageName, json: unknown): { field: string; origin: TextOrigin }[]`: every set `TextBlock` in the document, nested and repeated ones included, with `field` named as in Task 1.
  - `originAllowed(license: License, origin: TextOrigin): boolean`: the table in Global Constraints.
- Consumes: `messageDesc` from `tools/schema.ts`; `checkMessage` gating as in `reservedChecks`, so only documents that passed the schema are walked.

- [ ] **Step 1: Write failing tests** in `validate.test.ts`. Build each tree from the `helpers.ts` builders, with the source licence set per case:
  - `[DATA-030] a CUP_REFERENCE source rejects VERBATIM_ORC entity text`. Expect exactly ``Text origin `TEXT_ORIGIN_VERBATIM_ORC` in Entity.text is not allowed for a LICENSE_CUP_REFERENCE source``.
  - `[DATA-030] an ORIGINAL source rejects PARAPHRASE in FeatBody.trigger`.
  - `[DATA-030] an ORC source accepts every origin` (`it.each` over the three origins).
  - `[DATA-030] a CUP_REFERENCE source accepts PARAPHRASE and ORIGINAL`.
  - `[DATA-030] a disallowed origin in an override's PATCH partial is reported against the override file`.
  - `[DATA-030] a disallowed origin in a REPLACE override entity is reported`.
  - `[DATA-030] a document that fails the schema is not walked` (no DATA-030 error added).
  - `[DATA-030] a misshapen REMOVE override gets only its shape error`.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement `tools/origin.ts` and an `originChecks(result, report)` in `validate.ts`.**
  - Skip misshapen REMOVE overrides (`isMisshapenRemove`, as `reservedChecks` does at `validate.ts:401`), because DATA-012 gives them only their shape error.
  - Each document is checked against the licence of the source whose release holds the file.
  - Release files (`SourceRelease`) carry no TextBlock and are skipped.
- [ ] **Step 4: Update the spec and the review rules.**
  - DATA-030 (rule and table) in `data-pipeline.md`.
  - data-reviewer check 3 and legal-check: "a TextBlock's origin fits its source licence (DATA-030)".
- [ ] **Step 5: Verify.** Run `bun run test && bun run validate:fixtures`. Expected: PASS. The fixture sources are ORIGINAL with ORIGINAL text.
- [ ] **Step 6: Commit.** Message: `feat: check TextBlock origin against source licence (DATA-030)`.

### Task 3: Populate reserved-terms.yaml (#224)

**Files:**

- Modify: `reserved-terms.yaml`, `sources/README.md`, `tools/test/reserved.test.ts`
- Workspace (gitignored `raw/`, main checkout): `raw/orc-cup/sweep.md` — candidate list, AoN results, ORC-text sweep table

- [ ] **Step 1: Write failing tests.**
  - `[DATA-016] no banned term equals an ORC rules term`.
    - It loads `reserved-terms.yaml`.
    - It asserts that no `allowAsName: false` term equals, whole and case-sensitively, an entry of a test constant `ORC_RULES_TERMS`: the class names, `android`, `akashic download`, `Terrain Expertise`, `Skill Module`, `Creature Speech`, and every Player Core skill and trait name. Take those names from the corpus as names only.
  - `[DATA-016] an allowAsName phrase containing a banned term is not flagged`, with a banned `Zed` and an allowed `Zed Knight`:
    - "a Zed Knight" passes;
    - "Zed alone" is flagged.
- [ ] **Step 2: Run them.** Expected: the first passes vacuously while the list is `[]`, so add `expect(terms.length).toBeGreaterThan(0)`. Then it fails.
- [ ] **Step 3: Build the candidate list from the corpus.** Cover every attributed work: Player Core, GM Core, Alien Core, Galaxy Guide, Galactic Ancestries, Tech Core, Absalom Station, and Chronicle Sheets 1-01 and 1-04 to 1-08.
  - Categories: deities, planets, systems, regions, Absalom Station districts, setting-coined planes, organizations, corporations and factions, events, ships and ship models, named characters, derived adjectives.
  - Lore topics and creature names used as rules options get one AoN page lookup each:
    - hosted there → `allowAsName: true`;
    - no trace → `allowAsName: false`.
  - `Drift` and `Gap` → `allowAsName: true`.
  - Not listed:
    - common English plane names;
    - Paizo, Pathfinder, Starfinder;
    - bare `Akashic`, `Akashic Record` and `Society`.
- [ ] **Step 4: Run the ORC-text sweep.** For each `allowAsName: false` term, run `bun run corpus grep` over ORC-class blocks of every book. Each hit gets one of two fixes:
  - a whole-phrase `allowAsName: true` entry (feat, heritage, archetype, creature and item names, Chronicle boon names);
  - or, where the bare term runs through mechanics prose, the term itself becomes `allowAsName: true`.

  Record each hit and its decision in the workspace sweep table.

- [ ] **Step 5: Write the file.**
  - Write `reserved-terms.yaml`, sorted, one entry per term.
  - `sources/README.md`: rerun the sweep when a book or errata joins the corpus.
- [ ] **Step 6: Verify.** Run `bun run test && bun run validate`. Expected: PASS, with no hits on the current data.
- [ ] **Step 7: Commit.** Message: `data: populate Reserved terms (DATA-016)`.
- [ ] **Step 8: Rules review.** Before review, fresh agents check the list and sweep table against the books, one agent per book.

### Task 4: AoN rule and CUP notices (#222)

**Files:**

- Modify: `.claude/agents/data-reviewer.md:25`, `.claude/skills/legal-check/SKILL.md`, `LEGAL.md:9,23-24,38`, `CLAUDE.md:82`, `scripts/repo-guard.mjs:109`, `test/repo-guard.test.ts`, `test/site.test.ts`, `docs/specs/data-pipeline.md` (new **[DATA-031]**: "Per T REPO-002": repo-guard fails when LEGAL.md lacks any notice text T REPO-002 lists), `.github/workflows/publish.yml` (:292, :534-606), `test/helpers/` (gh stub body, as in sf2e-schema), `test/publish.test.ts`, `test/workflow.test.ts`, `docs/specs/release.md` (RELEASE-003 cross-reference)

- [ ] **Step 1: Write failing tests.**
  - `[DATA-031] repo-guard fails when LEGAL.md lacks each required notice line`: `it.each` over the required strings. It adds the trade-dress sentence, the `**Free.**` bullet and `"Game mechanics in this repository, whether reproduced, paraphrased or summarized"`. Removing any one fails the guard.
  - `[RELEASE-005] the site footer carries LEGAL.md's CUP paragraph verbatim`, reading `tools/site/index.html`.
  - The release-notes tests, as in sf2e-schema Task 3: CUP_NOTICE equals LEGAL.md; the delta body; the semver order; an empty section still fails.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.**
  - The repo-guard list.
  - LEGAL.md:
    - contact → `https://github.com/goodmustache/telescope/issues`;
    - the five scenario credit and copyright lines, as in sf2e-schema;
    - `Invasion’s` with a curly apostrophe.
  - `publish.yml`: `env.CUP_NOTICE` and the appended notice.
  - The gh stub records the release body.
- [ ] **Step 4: Bring the review rules in line with `CLAUDE.md:35-40` and `sources/README.md:35`.** The rule goes in data-reviewer `:25` and in legal-check:
  - copy only ORC mechanics text that matches the book;
  - never AoN's own additions (rewritten cross-references, summaries, tables), or Reserved lore that AoN hosts under the CUP;
  - read one page at a time.
- [ ] **Step 5: Add the scenario-attribution exception to `CLAUDE.md:82`.**
- [ ] **Step 6: Verify.** Run `bun run test && bun scripts/repo-guard.mjs && bun run attribution:check`. Expected: PASS.
- [ ] **Step 7: Commit.** Message: `docs: complete CUP notices, AoN rule and scenario attribution`.

### Task 5: Update living specs and run spec-gap-audit

- [ ] Run `bun run spec:check`, the `spec-gap-audit` skill and `bun scripts/repo-guard.mjs`, then `legal-check` on the branch. Fix any gaps by amending the commit each belongs to.
