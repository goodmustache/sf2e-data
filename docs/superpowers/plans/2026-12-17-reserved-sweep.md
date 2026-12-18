# Reserved-terms sweep Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `bun run reserved:sweep [--check]` recomputes `reserved-terms.yaml` from the local corpus, keeping pinned hand calls, and reports each change with ids only.

**Architecture:** Small pure modules under `tools/reserved-sweep/` (corpus read → entry detection → mechanics-text selection → phrase derivation → longest-first matching → decisions → list writer/report), driven by `runSweep()` and a thin CLI. `tools/reserved.ts` gains the optional `pinned` key and an exported text parser the sweep reuses.

**Tech Stack:** TypeScript run by Bun 1.4.5, vitest, `yaml` (already a dependency).

**Spec:** `docs/superpowers/specs/2026-12-16-reserved-sweep-design.md` (approved). Living spec: `docs/specs/data-pipeline.md` (DATA-016, new DATA-032).

**Reference rules (read, never copy text):** `/Users/anand/workspace/goodmustache/sf2e-data/raw/orc-cup/sw3-main.go` (the Go program; where it and the design summary differ, the program wins, except the design's stated changes: glossary trait definitions count for every term, "Description" stat lines are never mechanics, books come from the manifest). `raw/orc-cup/sweep.md` (same folder) holds hand calls: names and reasons only, used in Task 7. Both are gitignored and name setting terms: never paste them into the repo, plan, commits or PR.

## Global Constraints

- Every new file under `tools/` starts with `// SPDX-License-Identifier: Apache-2.0` (Apache-2.0 code).
- No Paizo proper noun (no term of `reserved-terms.yaml`) anywhere under `tools/`; book ids come from `raw/corpus/manifest.json`, never code. The Go program's plane-name set is not ported.
- Corpus text never leaves the corpus: not in output, tests, fixtures, commits or PR text. Report lines carry term, bool, book id, printed page, block id only. Tests use invented names (e.g. `Qorvel`, `Zandrith`, `Vey Mora`) in temp-dir fixtures.
- List format: printable ASCII; sorted by term in code-unit order (`a < b` on strings, as today: `ATech` before `Aatedzi`); one entry per line `- { term: "<t>", allowAsName: <bool> }` or `- { term: "<t>", allowAsName: <bool>, pinned: "<reason>" }` (values via `JSON.stringify`); apostrophe twins are one term, written with the straight `'`.
- The file's leading `#` lines are copied byte-for-byte by the writer.
- Matching: whole-word (letter/number boundaries, Unicode), case-sensitive except heading/name blocks (case-insensitive), apostrophes and quotes folded (`’‘`→`'`, `“”`→`"`), whitespace runs → one space, longest term first; a hit whose start is inside an earlier (longer) hit's span is shielded.
- Never read `Supplement/` (the corpus already excludes it; the sweep reads only `raw/corpus`).
- Tests cite `[DATA-032]` (sweep) or `[DATA-016]` (loader) in their names.
- Commit unsigned (`git -c commit.gpgsign=false commit`), run `bun scripts/repo-guard.mjs` before each commit, `DO_NOT_TRACK=1`. Use the LSP for `.ts`.

## Review Focus

1. A pinned entry whose term the corpus no longer contains: it must stay unchanged and never be dropped or reported as a change (test in Task 5).
2. A term with both straight and curly apostrophes in the corpus and the list: one entry, straight form, hits from both forms count (test in Task 3).
3. `--check` on a list whose only difference is entry order or header whitespace: header is byte-kept, so a header change is not caused by the tool; order is normalised and counts as a change (test in Task 6).
4. A block with empty `text` and `cells`, or a manifest book whose `blocks.jsonl` is missing: skipped without crash; a missing `manifest.json` is exit 2 (tests in Tasks 2 and 6).
5. A derived phrase equal to an existing term in another casing (`Foo Bar` vs `Foo bar`): both kept as separate entries, grouped true by the casing-twin rule (test in Task 5).

---

### Task 1: Spec first, then `pinned` in the loader

**Files:**

- Modify: `docs/specs/data-pipeline.md` (add DATA-032; DATA-016 mentions `pinned` and points to DATA-032 instead of "the rerun mechanics-only ORC-text sweep in `sources/README.md`")
- Modify: `tools/reserved.ts`
- Test: `tools/test/reserved.test.ts`

**Interfaces:**

- Produces: `ReservedTerm { term: string; allowAsName: boolean; pinned?: string }`; `parseReservedTerms(text: string, path: string): { terms: ReservedTerm[]; issues: LoadIssue[] }` (the body of `loadReservedTerms` after the read; `loadReservedTerms` calls it).

- [ ] **Step 1: Write DATA-032** in `docs/specs/data-pipeline.md` after the last DATA requirement: inputs (`raw/corpus/manifest.json` books' `blocks.jsonl`, `reserved-terms.yaml`), pins (`pinned: "<non-empty reason>"`, never changed or dropped, take part in matching/derivation/redundancy with their value), the rules (entry detection, mechanics selection, derivation, matching, decisions, Lore, all-caps heritage — one compact list from the design's Design §1–6), output (header kept, sorted, format), report line shapes (`+ <term> <bool> <book> p<page> <block id>`, `- <term> (redundant|no hit)`, `~ <term> <old>-><new> <evidence>`, `? <term> lore lookup <book> p<page> <block id>`), exit codes 0/1/2, and that CI runs only fixture tests. Edit DATA-016 as listed above.
- [ ] **Step 2: Failing tests** in `tools/test/reserved.test.ts` (the `pinned` tests cite both `[DATA-016]` and `[DATA-032]`, so `spec:check` finds a test for the new requirement): `[DATA-016] accepts a non-empty pinned reason` (entry `{term: "Qorvel", allowAsName: false, pinned: "hand call"}` loads with `pinned === "hand call"`); `[DATA-016] rejects an empty or non-string pinned` (`pinned: ""`, `pinned: 3` → one issue each); `[DATA-016] rejects unknown keys` (`note: "x"` → issue naming the key). Today's loader ignores unknown keys; the design requires rejecting them, so the loader starts doing so (the real and fixture lists have none). A whitespace-only `pinned` is an issue too.
- [ ] **Step 3:** Run `bun --bun vitest run tools/test/reserved.test.ts` → the new tests FAIL.
- [ ] **Step 4:** Implement `parseReservedTerms` and `pinned` (allowed keys exactly `term`, `allowAsName`, `pinned`); `loadReservedTerms` keeps its signature and messages.
- [ ] **Step 5:** `bun run test && bun run validate && bun run validate:fixtures && bun run spec:check && bun run typecheck && bun run lint` → all pass (the real list has no `pinned` yet).
- [ ] **Step 6:** repo-guard, commit `feat(reserved): pinned entries and the sweep requirement (DATA-032)`.

### Task 2: Corpus reader and text helpers

**Files:**

- Create: `tools/extract/blocks.ts` (shared `readBlocksFile(path: string): Block[]`, `[]` when missing) — `tools/extract/errata.ts` `readBlocks` and `tools/extract/cli.ts` `loadBlock` use it.
- Create: `tools/reserved-sweep/corpus.ts`, `tools/reserved-sweep/text.ts`
- Test: `tools/test/reserved-sweep/corpus.test.ts`, `tools/test/reserved-sweep/text.test.ts`, `tools/test/reserved-sweep/fixture.ts` (helper writing an invented corpus to a temp dir: `writeCorpus(dir, books: Record<string, Partial<Block>[]>)` → writes `manifest.json` with `sources[].id` in the given order and each `blocks.jsonl`, filling required Block fields with defaults)

**Interfaces:**

- Produces:
  - `interface SweepBlock { book: string /* manifest id */; id: string; kind: BlockKind; class: Class; entry: string; headings: string[]; page: string | null; text: string }`
  - `readCorpus(root: string): SweepBlock[]` — throws `CorpusError` when `manifest.json` is missing or unparsable; books in manifest order; a missing `blocks.jsonl` is skipped; a table's text is its `cells` rows joined by `" | "` within a row and `" ; "` between rows when `text` is empty.
  - `fold(s: string): string`; `titleCase(s: string): string` (Go `titleCase`: only all-caps words change; small words `of the and in a to for on or by with from at as an` lowercase except first; capitalise after `-`); `findWord(hay: string, needle: string, from: number): number` (next whole-word index or -1); `containsWord(hay, needle): boolean`.

- [ ] **Step 1: Failing tests:** `[DATA-032] reads books in manifest order with manifest ids`; `[DATA-032] joins table cells with " | " and " ; "`; `[DATA-032] skips a book whose blocks.jsonl is missing`; `[DATA-032] missing manifest throws CorpusError`; `fold` curly→straight and whitespace; `titleCase("ZANDRITH OF THE VEY")` → `"Zandrith of the Vey"`, `"QORVEL-BORN"` → `"Qorvel-Born"`, mixed-case words unchanged; `findWord` rejects `Qorvelian` for `Qorvel`, accepts `Qorvel's` and non-ASCII boundaries (`éQorvel` no match).
- [ ] **Step 2:** run → FAIL. **Step 3:** implement; refactor `errata.ts`/`cli.ts` onto `readBlocksFile` with no behaviour change. **Step 4:** `bun run test` → PASS. **Step 5:** repo-guard, commit `feat(reserved-sweep): corpus reader and text helpers`.

### Task 3: Rules entries and mechanics text

**Files:**

- Create: `tools/reserved-sweep/entries.ts`, `tools/reserved-sweep/mechanics.ts`
- Test: `tools/test/reserved-sweep/entries.test.ts`, `tools/test/reserved-sweep/mechanics.test.ts`

**Interfaces:**

- Consumes: `SweepBlock`, `fold`, `titleCase`.
- Produces:
  - `interface EntryInfo { counted: boolean; noRules: boolean; spellList: boolean; spell: boolean; langs: boolean; hack: boolean; research: boolean; grantsLore: boolean }` — `grantsLore` when the heading ends in BACKGROUND or FEAT (with level) or the path is a heritage path.
  - `entryInfo(blocks: SweepBlock[]): Map<string, EntryInfo>` — port of Go `entryInfo` (suffix, spell, no-rules, research regexes; heritage paths `/heritages/` or `-heritages/`; DEDICATION parent; trait line; label-led `rules`/`stat-block` not of class `reserved`; LANGUAGES / ADDITIONAL LANGUAGES; `hack` for `/hacking/sample-stat-blocks/`, `spellList` for `spell-lists`).
  - `sentences(t: string): string` (marker-sentence filter; Go `mechSent`, `sentSplit`).
  - `interface MechBlock { block: SweepBlock; text: string /* folded; title-cased when name */; name: boolean /* heading or short form cell */ }`
  - `selectMechanics(blocks: SweepBlock[], info: Map<string, EntryInfo>): MechBlock[]` — port of Go `mechanics` + the title-casing in `main`, with two changes: a `stat-block` whose text starts with the label `Description` is never mechanics; glossary (`headings` joined, contains `glossary` case-insensitively) blocks count only as trait definitions, for every term.

- [ ] **Step 1: Failing tests**, one per rule, each on a 1–3-block invented fixture: entry detection (each suffix family incl. level `3+`, heritage path, DEDICATION parent, trait line, label-led rules/stat block, reserved-class label block not counting, LANGUAGES); flags (spell entry rules block whole; CREATURE entry rules block excluded; hacking `#rules-1` excluded and `#rules-2` whole; RESEARCH: sidebars, stat blocks and rules blocks other than `#rules-1` count whole, `#rules-1` gets the ordinary rules-block handling — the Go program's rule; the design's summary inverts it); skips (class `reserved`; heading paths containing each skip phrase: ORC notice, credits, table of contents, example of play, sample character, ads "available now"; `Population` in table/stat/rules); headings count only in rules entries; trait lines, tables, outcomes whole; stat blocks only in rules entries, stat-label-led whole, ≥25 words with no digit → marker sentences, `Description`-led excluded (`/^Description(?![a-z])/`, so `Description` glued to the next capitalised word is caught too); forms ≤10 words without final period → name, longer → sentences; glossary trait definition with `(trait)` kept, a page-list glossary line or one without `(trait)` excluded; label-led rules kept whole with the `Usage …; Bulk …` prefix sentence-filtered; other rules blocks → marker sentences only (a sentence with `+2`, one with `2d6`, one with `DC 15`, one with none).
- [ ] **Step 2:** run → FAIL. **Step 3:** implement (regexes copied from the Go program; they contain no setting term). **Step 4:** PASS. **Step 5:** repo-guard, commit `feat(reserved-sweep): rules entries and mechanics text`.

### Task 4: Phrase derivation and matching

**Files:**

- Create: `tools/reserved-sweep/phrases.ts`, `tools/reserved-sweep/match.ts`
- Test: `tools/test/reserved-sweep/phrases.test.ts`, `tools/test/reserved-sweep/match.test.ts`

**Interfaces:**

- Consumes: `MechBlock`, `fold`, `findWord`, `containsWord`.
- Produces:
  - `derivePhrases(mech: MechBlock[], terms: string[]): string[]` — Go lines 289–367: heading/name text minus the suffix regex, listed-term casing restored, 1–6 words, `phrRe`, contains a listed term and is not one; plus each other casing of those phrases and of every listed multi-word term found whole-word in non-name mechanics text; single-word results dropped; result excludes listed terms; sorted.
  - `interface Hits { own: number; shielded: number; first?: SweepBlock }`
  - `matchTerms(mech: MechBlock[], terms: string[]): Map<string, Hits>` — every term (listed + derived) ordered longest first (stable, by `length`), scanned per block with a per-block coverage array; name blocks case-insensitive; `first` is the first own-hit block in corpus order.

- [ ] **Step 1: Failing tests:** `[DATA-032] derives "Qorvel Reach" from heading "QORVEL REACH FEAT 4"`; restores listed casing (`AbcCorp` listed, heading `ABCCORP AGENT` → `AbcCorp Agent`); drops >6-word and single-word results and a phrase equal to a listed term; adds the casing `Qorvel reach` found in a rules sentence; adds other casings of a listed multi-word term; shielding (`Qorvel Reach` and `Qorvel` listed, text `Qorvel Reach` → `Qorvel Reach` own 1, `Qorvel` shielded 1); unshielded bare hit elsewhere counts own; name blocks match case-insensitively, others not (`qorvel` in rules text is no hit); apostrophe twin (`Vey’s Gate` in text, `Vey's Gate` listed → own hit).
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS. **Step 5:** repo-guard, commit `feat(reserved-sweep): phrase derivation and matching`.

### Task 5: Decisions, Lore and the all-caps heritage rule

**Files:**

- Create: `tools/reserved-sweep/decide.ts`
- Test: `tools/test/reserved-sweep/decide.test.ts`

**Interfaces:**

- Consumes: `ReservedTerm`, `EntryInfo`, `MechBlock`, `derivePhrases`, `matchTerms`, `Hits`.
- Produces:
  - `type Change = { op: "+"; term: string; value: boolean; at: SweepBlock } | { op: "-"; term: string; why: "redundant" | "no hit" } | { op: "~"; term: string; from: boolean; to: boolean; at?: SweepBlock } | { op: "?"; term: string; at: SweepBlock }`
  - `decide(list: ReservedTerm[], blocks: SweepBlock[]): { entries: ReservedTerm[]; changes: Change[] }` — runs entryInfo → selectMechanics → derive (from listed terms, pins included) → all-caps heritage phrases → match → decisions:
    - pinned entries: copied unchanged, never in `changes`; they count in matching, derivation and redundancy with their pinned value;
    - true iff own hit > 0, or multi-word with a true casing twin (same lowercase);
    - granted Lore: `<X> Lore` found (Go `loreRe`) in mechanics text of an entry with `grantsLore`, where `X` contains a listed term → true entry (added if missing);
    - other Lore: `<X> Lore` in mechanics text, not granted, not listed, and `X` holds an occurrence of a false listed term not covered by a true listed term inside `X` (so `X Lore` would not be redundant) → a `?` change (no entry added);
    - all-caps heritage: a heading of a heritage-path entry whose raw text is all caps and whose title-case form (suffix removed) contains a false listed term and never appears in non-name mechanics text → add the title-case form and the running-text form (listed-term words keep their casing, other words lowercase) as true, unless an entry with that lowercase form is already true;
    - drop: a true phrase whose contained listed terms (at least one, decided values) are all true → `- redundant`; a false phrase containing a listed false term whose occurrence in the phrase is not covered by a true listed term inside the phrase → `- redundant`; a derived phrase with no own hit is never added; a listed unpinned term is never dropped for "no hit" (it becomes false); `- no hit` is for a listed unpinned term with no own hit that is among the candidates of one extra `derivePhrases` run with the "is not a listed term" filter off (one run, not one per term) and contains another listed term; any other listed term without a hit becomes false (so a maintainer's new candidates stay listed);
    - `+` for each new entry, `~` for each flipped value (evidence: `first` hit for →true, none for →false).

- [ ] **Step 1: Failing tests** (invented fixtures): own hit → true; no hit → false; casing twin true; pins never change (pinned false term with own hit stays false; pinned true term absent from corpus stays, no change line); pinned value used in redundancy (pinned-true bare term makes a phrase containing it redundant); true phrase with all contained terms true dropped; false phrase containing a false term dropped; new derived phrase added with `+` and evidence; granted Lore (background heading `ZANDRITH SCOUT BACKGROUND`, rules line granting `Zandrith Lore`, `Zandrith` listed false) → `Zandrith Lore` true; other Lore (same text in a non-granting entry) → `?` change and no entry; all-caps heritage (`VEY MORA DRIFTER` heading, `Vey Mora` listed false, no running text) → `Vey Mora Drifter` and `Vey Mora drifter` true; same with `Vey Mora Drifter` already true → nothing added; Review Focus 1 and 5.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS. **Step 5:** repo-guard, commit `feat(reserved-sweep): decisions, Lore and all-caps heritage names`.

### Task 6: List writer, report and CLI

**Files:**

- Create: `tools/reserved-sweep/list.ts`, `tools/reserved-sweep/sweep.ts` (exports `runSweep`, and runs `main` when `import.meta.main`)
- Modify: `package.json` (`"reserved:sweep": "bun tools/reserved-sweep/sweep.ts"`)
- Test: `tools/test/reserved-sweep/list.test.ts`, `tools/test/reserved-sweep/sweep.test.ts`, `tools/test/reserved-sweep/no-terms.test.ts`

**Interfaces:**

- Consumes: `parseReservedTerms`, `readCorpus`, `CorpusError`, `decide`, `Change`.
- Produces:
  - `readList(path: string): { header: string; terms: ReservedTerm[] }` — `header` is every leading line starting with `#`, with its newlines, byte-for-byte; throws `ListError` on parse issues.
  - `formatList(header: string, terms: ReservedTerm[]): string` — twins merged to the straight form, sorted, one line each, trailing newline; throws `ListError` on a non-printable-ASCII term.
  - `formatChange(c: Change): string` — the four shapes in DATA-032; `p?` when the page is null.
  - `runSweep(opts: { corpus: string; list: string; check: boolean }): { code: 0 | 1 | 2; lines: string[] }` — 2 with one `error: …` line for `CorpusError`/`ListError`; check mode writes nothing, 1 when the formatted text differs from the file or a `?` change exists; write mode writes only when the text differs, returns 0.
  - CLI: `bun tools/reserved-sweep/sweep.ts [--check] [--corpus <dir>] [--list <file>]`, defaults: corpus `defaultOut(cwd, run)` from `tools/extract/outdir.ts` (the main checkout's `raw/corpus`, so it works in a linked worktree), list `reserved-terms.yaml` at the repo root (`import.meta.dir`); unknown argument → exit 2.

- [ ] **Step 1: Failing tests:** header kept byte-for-byte (a header with trailing spaces and a blank `#` line); sort, twins, ASCII (curly twin merged; non-ASCII term → ListError); `pinned` written as the third key; report lines carry ids only (a fixture block text containing the marker word `SECRETPROSE` never appears in `lines`); `--check` exits 0 on a fixture list already in sweep form and leaves the file unchanged (mtime/content); `--check` exits 1 when a value would flip, and on a `?` Lore; order-only difference → 1 (Review Focus 3); write mode rewrites and then `--check` → 0; exit 2 for missing manifest, malformed list, unknown CLI flag (spawn `bun tools/reserved-sweep/sweep.ts --bogus`). `no-terms.test.ts`: `[DATA-032] tools/ names no listed term` — reads the real `reserved-terms.yaml` and fails if any term occurs whole-word (case-sensitive) in a file under `tools/reserved-sweep/` or `tools/test/reserved-sweep/`.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** `bun run test`, `typecheck`, `lint` PASS. **Step 5:** repo-guard, commit `feat(reserved-sweep): list writer, report and the reserved:sweep command`.

### Task 7: Calibrate on the real corpus and pin the hand calls (orchestrator, not a subagent: reads the corpus)

**Files:** Modify `reserved-terms.yaml` (pins, derived entries, header lines 9–15 only). Workspace (gitignored, never committed): `raw/orc-cup/sweep-ts/` in the main checkout for diffs and the evidence file.

- [ ] **Step 1:** Run the Go program on today's terms for a baseline (`go run` a scratchpad copy with the list's terms) and `bun run reserved:sweep --check --list <copy>` writing the would-be list to the workspace. Classify every difference TS vs Go: port bug (fix in the owning task's commit via fixup) or an intended design change (glossary for all terms, Description lines, manifest order).
- [ ] **Step 2:** Classify every remaining difference TS vs today's list: a hand call in `sweep.md` (Method "Calls made by hand", Round 3/4 hand exceptions, drops and removals), an AoN Lore lookup, #234's calls (Azlanti Star Empire false, Invasion's Edge true), #234 all-caps-heading entries the tool does not derive, or other unreproducible → add `pinned: "<short reason>"` to the entry (reason phrases such as `iconic character`, `AoN: hosted`, `AoN: not hosted`, `narrative tail, #234`, `boon name`, `section heading`, `not Reserved`). A phrase dropped by hand (absent from today's list, e.g. a section heading or NPC name) that the tool would add back is listed as a new `allowAsName: false` entry with a pin (`section heading`, `NPC name`), since a pin cannot record a drop; likewise a negative AoN Lore lookup whose `X Lore` would raise `?` is listed as a new `allowAsName: false` entry pinned `AoN: not hosted`; an entry today's list lacks that the tool adds is accepted (design: new entries), recorded with evidence.
- [ ] **Step 3:** Update header lines describing the format and the rerun step (lines 9–15) to mention `pinned` and `bun run reserved:sweep`; lines 1–8 byte-identical (`git diff` shows no change there).
- [ ] **Step 4:** `bun run reserved:sweep --check` → exit 0. `git diff origin/main -- reserved-terms.yaml` → only header lines 9–15, `pinned` fields, the added derived entries, the pinned-false hand drops and the pinned-false AoN Lore entries. Write the evidence file: pins grouped by cause, new entries with `book p<page> block id`.
- [ ] **Step 5:** `bun run validate` passes; repo-guard; commit `data(reserved): pin hand calls and accept derived entries`.

### Task 8: Docs, living specs and spec-gap-audit

**Files:** Modify `sources/README.md` (paragraph at line 31: the long sweep prose → the command, the pin rule, and the review step "read the change report; pin any judgement the rules miss"; keep the list-format, fixture-list, legal-header sentences), `docs/specs/data-pipeline.md` (DATA-032 reconciled with what Tasks 2–7 built), `CLAUDE.md` Commands block (add `bun run reserved:sweep [--check]`).

- [ ] **Step 1:** Edit the docs. **Step 2:** run the `spec-gap-audit` skill (or `spec-auditor` agent) on the branch; fix gaps. **Step 3:** spec compaction (one sonnet agent on the touched spec files; repo's spec checks). **Step 4:** `bun run spec:check`, `bun run test` PASS; repo-guard; commit `docs: reserved:sweep in the specs and sources README`.

### Task 9: Pre-PR review loop

- [ ] **Step 1:** Full checks: `bun run test`, `typecheck`, `lint`, `validate`, `validate:fixtures`, `spec:check`, `guard`, `attribution:check`, `release:check`, `reserved:sweep --check`.
- [ ] **Step 2:** Fresh opus `reviewer` on the whole branch (base `origin/main`), findings file in `raw/orc-cup/sweep-ts/`. Verify, group by cause, fix with `fix-wave` (amending the owning commit), resume the same reviewer; repeat until the cycle ends. List waived findings.
- [ ] **Step 3:** PR description: summary, pins grouped by cause, new entries with evidence (ids only), Extended merge description (≤200 words, one code block, unwrapped). Show the maintainer; wait for OK before signing and pushing.
