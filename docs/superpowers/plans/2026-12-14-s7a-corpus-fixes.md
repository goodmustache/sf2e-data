# S7a follow-ups: corpus defects (#163), then the citation sweep (#162)

## Context

Card S7a (telescope#143) stays open until two follow-ups are done:

- **#163:** corpus defects parked during the S7a run.
- **#162 (Task O):** fix the existing citations to the every-printed-level rule.

`check-citations` currently flags 94 citations:

- telescope `main`: 23;
- sf2e-schema: 66 + 6 fixture strings (2 of the strings are also in the 66);
- sf2e-data plan doc: 2.

Read-only research, five agents over the code, the corpus and the PDFs, found two things:

- **35 of the 94 can't be fixed yet.** The corpus itself is wrong for them: boxes sit under the wrong heading, "1st Level" lines are dropped, and Key Terms is split one block per line. So #163 lands first, the corpus is rebuilt, and #162 is fixed against the rebuilt corpus.
- **Text order is broken.** `mapStruct` drops the order between a node's own text and its child elements. About 1,300 paragraphs across six books come out reordered ("…beginning on 442.page"). The garbled Galactic Ancestries glossary heading is one symptom.

**Outcome:**

- every #163 item fixed, with a test and a `verify.yaml` expectation;
- `check-citations` clean in all three repos;
- sf2e-schema v0.8.2 released with the corrected annotations.

Page numbers below are PDF page numbers.

## Rulings (mine; your approval of this plan confirms them)

1. **"1ST LEVEL" lines are path levels.** They are printed in the H2 typeface (Audiowide), so the every-printed-level rule applies, and five existing citations already include them. This changes every feat id. It covers about 160 lines across Player Core, Galactic Ancestries, Galaxy Guide, Tech Core and Absalom Station.
2. **Art captions get a new `caption` kind; they are not dropped.** Caption detection is heuristic: dropping a block would silently delete real text, while a wrongly kinded block can still be fixed by override. Captions get class `unknown`, basis `caption`.
3. **Glossary entries never become path levels.** That would add about 1,000 run-in levels. The `Glossary & Index › envoy (trait)` lines (`slots.ts:297`, `bodies.proto:238`) are deleted: the `Class Feats` citation beside each already covers the rule.
   3a. **Sanctification is `Deities › Sanctification` (your ruling).** D5 places a box titled by an outline sidebar node at that node's depth.
   3b. **Lore subcategories:** the printed path `Skills › Skills › Medicine (Wis) › Medicine Trained Actions › Treat Disease › Common Starfinder Lore Subcategories` is accepted as printed. The box interrupts Treat Disease.
4. **The plan-doc "Fixture Manual" hits:** `check-citations` skips `docs/superpowers/`. Those dated cycle records quote example citations; they don't cite rules.
5. **The model.test.ts fixtures:** `trimTail` strips `*/` even when it is followed by `",`. The fixtures use real paths: `Conditions Appendix › List of Conditions › Off-Guard`, `Equipment › Weapons › Weapon Statistics › Range` and `Playing the Game › Area`. That fixes the checker bug and keeps the test meaningful.
6. **Schema pins:** consumers keep `v0.8.0`. The annotation values change only the descriptors embedded in `gen/` (regenerated in T12), not the types consumers use; a pin bump is each consumer's own spec.

## Design (sf2e-data, branch `s7a-corpus-fixes`, spec `docs/specs/extraction.md`)

| ID   | Fix                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Code                                                                                                   | Spec                                                 |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| D1   | **Struct order.** Keep the /K order between a node's own MCIDs and its child elements (`StructNode` records where each child sits). `inlineMcids`, the non-leaf branch of `joinPage`, and the same walk in `profiles/web.ts:6-9,21` take them interleaved. `tables.ts` keeps working through `allMcids` and `inlineMcids`. The fixture writer (`tools/test/pdf-fixture.ts:264-272`, `FixtureStruct`) gains interleaved /K, so a reader test can fail first. Fixes the reordered paragraphs and the Galactic Ancestries "Glossary Indexand" heading.                                       | `pdf/reader.ts:42-54`, `join.ts:106,183-215`, `profiles/web.ts`, `tools/test/pdf-fixture.ts`           | EXTRACT-008/009, EXTRACT-029                         |
| D2   | **Loose lines.** In the tagged profile, consecutive untagged lines in one column, with the same font and size and a line pitch of at most 1.5 × size, form one paragraph. `joinPage` gains an option for this, and `web.ts:39` keeps the old behaviour. Fixes Key Terms (PC pdf 11-12).                                                                                                                                                                                                                                                                                                   | `join.ts:265`                                                                                          | EXTRACT-008                                          |
| D3   | **Outline-matched terms.** A plain P that isn't sentence-like, is set larger than body text, and exactly matches an unused, non-sidebar outline node on its page becomes a heading at that node. Gives `Introduction › Playing the Game › Key Terms › <Term>`.                                                                                                                                                                                                                                                                                                                            | `paths.ts:216,514`                                                                                     | EXTRACT-010                                          |
| D4   | **Printed order.** A pre-pass in `buildPaths` after `joinWrappedTitles`: a run of non-main-Sect units moves earlier, never later, to just before the first earlier main-flow unit printed below it that overlaps it or lies to its right. Box and Sect detection still uses tag order, stored per unit before the move. Fixes PC pdf 20, 25, 37 and 439, GG settlements (pdf 83, 91) and Tech Core pdf 211.                                                                                                                                                                               | `paths.ts:170`                                                                                         | EXTRACT-010; `stages.ts` paths stage 6→7             |
| D5   | **Outline-sidebar depth.** A box titled by an outline sidebar node sits under the path levels shallower than that node's depth. Set as `base`; the stack is left alone, so the main text after the box keeps its level. Gives Sanctification `Deities › Sanctification`. This is deliberate: reading order alone would give `› The Cycle ›`. A test pins the boxes that must keep their reading-order paths: Magical Traditions, Damage Dice, Weapon Categories and Alternate Ancestry Boosts.                                                                                            | `paths.ts:491`                                                                                         | EXTRACT-010                                          |
| D5b  | **Damage Types.** Player Core pdf 402 prints "Damage Types" as its own page-title section, a sibling of "Immunity, Weakness, and Resistance" (pdf 401). The corpus nests it under `… › Resistance`. T4 diagnoses the cause (likely in the D4/D5 box placement) and fixes it, with a `verify.yaml` expectation of `Playing the Game › Damage Types`. The fix is a rule, not a special case: T4 checks every page-title section in every book against its printed siblings.                                                                                                                 | `paths.ts`                                                                                             | EXTRACT-010                                          |
| D6   | **Transposed letters.** `sameName` also accepts two swapped adjacent letters, in keys of 6+ letters (no digits). Fixes AC pdf 24 Atlapak. Also affects PC pdf 190 and 210, GM pdf 182 and AC pdf 184, whose ids gain their node match.                                                                                                                                                                                                                                                                                                                                                    | `paths.ts:50`                                                                                          | EXTRACT-010 item 2                                   |
| D7   | **Level lines.** A paragraph that is only `Nth LEVEL`, set in a non-body heading face, is a path level; level lines close each other by style. They also leave the preceding feat's body.                                                                                                                                                                                                                                                                                                                                                                                                 | `paths.ts:216,573`                                                                                     | EXTRACT-010/011                                      |
| D8   | **Appendix sibling.** A styled title whose outline node is a sibling of a rooted appendix opens its own top level, giving `Glossary & Index` rather than `Conditions Appendix › Glossary & Index`.                                                                                                                                                                                                                                                                                                                                                                                        | `paths.ts`                                                                                             | EXTRACT-030                                          |
| D9   | **Absalom minor headings.** The signature: one non-body font; size from body − 0.5 to under 1.1 × body; ≥4 letters, all capitals; one run; followed within 2.5 × size by body text, or within 4 × size by a line ≥1.1 × body. Becomes `H3` with `needsReview`. Tiers: section if tracked (≥1.1 × size per character), else sub. Same-font lines within 2 × size join. In paths, a minor heading with no outline node nests and closes only minors of its tier or lower. Also fix the letter-spacing in `headingText` ("Nuar He Ritages"). Expected: 97 headings; fixes pdf 106, 140, 141. | `profiles/absalom.ts:11,425-465`, `types.ts` (`Unit.minor`), `paths.ts:553`, `headings.ts`             | EXTRACT-016 (Absalom profile), EXTRACT-030 placement |
| D10  | **Merge renames.** When an entry merge renames a level, the heading's path and the units below it get the merged path, using the printed heading's casing when the names differ only in case. Fixes AC pdf 22 Arqsheth; also AC pdf 35-39, 75-76 and 111-112, and Tech Core pdf 225-238.                                                                                                                                                                                                                                                                                                  | `entries.ts:112-145`                                                                                   | none (code fix)                                      |
| D11  | **Family heading.** A heading with ≥2 stat blocks under it before the next heading is a family level and is not merged; its stat blocks nest under it (`Squox › Squox`, `Squox › Trained Squox`). This reverses `entries.test.ts:163`. Count the corpus impact before committing.                                                                                                                                                                                                                                                                                                         | `entries.ts`                                                                                           | EXTRACT-011                                          |
| D12  | **Boxed stat blocks.** Entry headings inside a box are parsed. The entry's path is the box path, merging with the box title when the names match or one extends the other. It ends with the box, and the main-flow entry resumes after it. In `kindOf`, the stat-block check comes before the sidebar check. Fixes Tech Core pdf 198-200, GM pdf 211, 214, PC pdf 351 and Tech Core pdf 129.                                                                                                                                                                                              | `entries.ts:101`, `assemble.ts:52`                                                                     | EXTRACT-011, EXTRACT-007                             |
| D13  | **Back matter.** An open entry closes when a unit's path is empty or its first level changes (fixes GG pdf 177). An empty-path block after the first pathed block gets a `back-matter` id instead of `front-matter` (PC pdf 462, AC pdf 222, GG pdf 177-179).                                                                                                                                                                                                                                                                                                                             | `entries.ts:142-148`, `assemble.ts:77`                                                                 | EXTRACT-030, EXTRACT-007                             |
| D14  | **Caption kind.** Art captions are marked where they are made and get kind `caption`; table captions keep their kind.                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `paths.ts:451`, `assemble.ts:44-61`, `classify.ts:22`, `types.ts:6`, `overrides.ts:11`, `verify.ts:25` | EXTRACT-007/009/011                                  |
| D15  | **Number labels and diagram keys.** A heading candidate must contain a letter. Number labels become `caption` when a page has 3 or more (fixes PC pdf 21-22 and the ancestry pages; Galactic Ancestries HP values stay rules). A box whose title equals a level already on the path, and whose paragraphs are a numbered key, is a diagram key: it opens no level and its units are `caption` (PC pdf 417, 418).                                                                                                                                                                          | `headings.ts:41`, `paths.ts:111,477`                                                                   | EXTRACT-010/030                                      |
| D16a | **Minors (independent files).** Spawn guard also catches a single-quoted `'bun'` import and a `= Bun;` destructure. `corpus show` uses one query. `PROTO_RULE` made linear. `trimTail` loops until stable. `check-citations` skips `docs/superpowers/`. The EXTRACT-011 example cites GG p117.                                                                                                                                                                                                                                                                                            | env test, `cli.ts`, `citations.ts`, spec                                                               | EXTRACT-011, 027                                     |
| D16b | **Refactors after D1.** One bbox-union helper replaces three copies (`join.ts:62`, `tables.ts:10`, `profiles/absalom.ts:390`); fix the stale `tables.ts` comment. Refactors, so the existing tests are the check.                                                                                                                                                                                                                                                                                                                                                                         | `join.ts`, `tables.ts`, `profiles/absalom.ts`                                                          | none                                                 |

**Stage numbers:** every `stages.ts` stage whose output changes is bumped, so manifests rebuild: `reader`/`join` for D1/D2, `profiles` and `paths` for D9, `paths` for D3-D8/D15, and `entries`/`assemble`/`classify` for D10-D14. W1 tasks don't touch `stages.ts`; T1's and T3's bumps are made in the W1 merge step. Later tasks bump their own.

## Citation sweep (#162)

**Mapping:** each flagged citation gets the path from the research triage:

- **35 (a):** take the checker's suggestion, or the case fix for Proficiency Without Level. **Exception:** Damage Types (`item.proto:34`, `bodies.proto:685`) becomes `Playing the Game › Damage Types` (D5b).
- **16 (b):**
  - Attribute Boosts gains `Step 7: Record Class Details`;
  - `<Name>` backgrounds become `<Name> Background`, **except** `slots-choice.ts:134`. Its code enforces the feat-level cap, so it cites `Ancestries & Backgrounds › Ancestry Entries › Ancestry Feats`, the same path `pools.ts:19` cites;
  - Envoy Skills becomes `Classes › Envoy › Skills`.
- **Alternate Ancestry Boosts** (`attributes.ts:113`, `bodies.proto:485,524`): also cite `… › Step 7: Record Class Details › Attribute Modifier Overview › Attribute Flaws`, which states the same option.
- **35 (c):** re-checked against the rebuilt corpus. Expected paths:
  - Magical Traditions → `Spells › Focus Spells › Spellcasters with Focus Spells › Magical Traditions`;
  - Weapon Categories → `… › Weapon Descriptions › Martial Melee Weapons › Weapon Categories`;
  - Damage Dice → `Equipment › Weapons › Improvised Weapons › Damage Dice`;
  - Alternate Ancestry Boosts → `… › Step 8: Buy Equipment › Alternate Ancestry Boosts`;
  - Voluntary Flaws → `… › Step 10: Finishing Details › Class DC › Optional: Voluntary Flaws`;
  - Sanctification → `Introduction › Religion › Deities › Sanctification`, including `bodies.proto:725,832` (which also lack `Deities`);
  - the five "1st Level" feats stay as they are;
  - Key Terms → `Introduction › Playing the Game › Key Terms › <Term>`.
- **8 (d):** envoy (trait) and the fixtures, per rulings 3–5.
- **Errata and FAQ:** none of the Player Core errata, the Winter 2025 errata or the Player Core FAQ touch these rules.

**New failures:** D7 and the box moves change paths that pass today, e.g. telescope `prerequisites.ts` cites `… › Human Ancestry Feats › General Training`, which gains `1st Level`. After the W4 rebuild, rerun `check-citations` on all three repos, and send every newly failing citation through the rules review before W5 starts. Every citation to a box that D4, D5 or D5b moved is re-checked against the PDF page, not only against the checker.

**Where:**

- **sf2e-schema:** the proto annotations and the `model.test.ts` fixtures, in a worktree from `origin/main` (v0.8.1; the local `main` is stale, and v0.8.1 already fixed `CLAUDE.md:45`). Then `bun run generate` and commit `gen/` (the `*_pb.js` descriptors embed the options). Then release **v0.8.2** (PATCH, annotation values only): package.json, CHANGELOG, README and versioning pins, per `docs/versioning.md`.
- **telescope:** code comments in `packages/builder` and `packages/character`.
- **sf2e-data:** the plan-doc hits, covered by the skip in D16a.

## Tasks and waves (SDD: Sonnet implements, Opus reviews; sub-issues under #143)

| Wave                              | Tasks                                                                                                                                                                                                      | Notes                                                           |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| W0                                | Snapshot the current corpus to `raw/snap/stage6/` (blocks.jsonl per book), before any build                                                                                                                | Baseline for every later diff                                   |
| W1 (parallel, separate worktrees) | T1 = D1 (reader, join, web profile, fixture writer); T2 = D16a (env test, cli, citations, spec); T3 = D10 (entries.ts)                                                                                     | No shared files; stage bumps are made when the three are merged |
| W2 (serial, paths.ts)             | T4 = D4+D5+D5b; T5 = D6+D8; T6 = D2+D3; T7 = D7; T8 = D9 (Opus implements: judgement-heavy)                                                                                                                | One checkout, in this order                                     |
| W3 (serial)                       | T9 = D11+D12+D13; T10 = D14+D15; T10b = D16b                                                                                                                                                               | entries/assemble/classify, then refactors                       |
| W4                                | T11: `extract --force`, `extract:verify`, then a corpus-wide diff against the snapshot (ids, path, kind and textSha), a look at page images for each fixed page, and new expectations for every fixed page | See the expectation rules below                                 |
| W5 (parallel repos)               | T12: sf2e-schema citations, `generate` and release prep v0.8.2; T13: telescope citations (worktree from `origin/main`; the main checkout stays on `s5g-gear-inventory`)                                    | `check-citations` clean in each                                 |
| W6                                | Living spec update, spec-gap-audit, spec compaction, then the pre-PR loop (per standard-prompt)                                                                                                            | Then I show you the PR descriptions                             |

**Expectations (T11):**

- **Expected to change**, and nothing else:
  - `vesk-feat-with-errata` (:15) and `feat-split` (:65) gain `1st Level`;
  - `galaxy-guide-map-page-outside-entry` (:284) gets the `back-matter` id;
  - `sidebar-subheading-body-persistent-damage` gets its printed parent;
  - `absalom-three-action-ability` (:185), if D9 moves the `terminite-queen@p106` stat block under a new minor level;
  - in the local `raw/verify/text.yaml`, the double-draw id and the same terminite-queen id.
- **Must stay green unchanged:** all other expectations, in particular the box-end guards (:141-172).
- If a must-stay expectation fails, the change has a bug.
- **The snapshot diff must account for every changed id or path** by the D item that explains it. D1's text changes are counted against its expected ~1,300 paragraphs.

**Merge order:** sf2e-data first (the citations match only the rebuilt corpus), then sf2e-schema (release v0.8.2), then telescope.

**Every task:**

- test-first, with invented fixtures only (no book text); for refactors, the existing tests are the check;
- unsigned commits, one per task theme;
- repo-guard before each commit;
- tests run serially (`lockf`);
- one update to you per wave.

## Reviews: what they changed (both clean)

- **Plan review** (Opus, 3 rounds) made these changes:
  - W1 has no shared files: the bbox and tables refactor moved to W3, and the stage bumps happen at the W1 merge.
  - D1 extends the fixture writer and covers web.ts.
  - sf2e-schema works from `origin/main`, and T12 runs `generate`.
  - There is a W0 snapshot and a diff over ids, paths, kinds and text hashes.
  - It lists the expectations allowed to change and those that must stay unchanged.
  - Newly failing citations go through rules review.
  - Every changed stage is bumped.
  - Merge order is fixed.
- **Rules review** (2 rounds) made these changes:
  - Damage Types is a page-title section (D5b).
  - The fixtures use real paths.
  - `slots-choice.ts:134` cites the Ancestry Feats cap.
  - The envoy (trait) lines are deleted.
  - Alternate Ancestry Boosts also cites Attribute Flaws.
  - The Sanctification ruling is yours.
  - A D5 test pins the reading-order boxes.
  - Citations to moved boxes are re-checked against the PDF.
- **Open:** nothing. All rulings are listed above.

## Verification

- Each repo's full check list passes.
- `extract:verify` passes, with new expectations for every #163 page.
- `bun run corpus check-citations` reports `N citations ok` for sf2e-data, sf2e-schema and telescope.
- After the merges: v0.8.2 is tagged by Publish, and #162, #163 and #143 move to Done.
