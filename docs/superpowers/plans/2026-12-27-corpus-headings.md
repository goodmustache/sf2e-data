# Corpus headings implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development.

**Goal:** Each block's path names the headings printed above it, as the approved design says.

**Architecture:** Three general rules in the heading path of the tagged books, then a comparison of every book before and after.

**Tech stack:** Bun, vitest, tsrs, Oxlint.

**Spec:** `docs/superpowers/specs/2026-12-27-corpus-headings-design.md` (telescope#336).

## Global constraints

- Living spec before code; the failing test before the fix. Tests cite `[EXTRACT-NNN]`.
- Tests use invented names, never book text beyond a heading. Extraction output goes to scratch folders with `--out`, never into the repo.
- Words per page stay the same in every book. A changed row that no rule explains is a fault.
- Each requirement stays within 800 words.

## Tasks

### Task 1: A title over a trait line is no caption (EXTRACT-039)

- [x] Failing test in `paths.test.ts`: a styled line named like a stat block on its page, with a `TraitLine` overlapping it and starting at most its own size below, opens a level and its text is under it. Two controls stay captions: the trait line further away, and the trait line in the other column.
- [x] Rule in `isCaption`, before part (a). Commit.

### Task 2: Body text is no heading (EXTRACT-010, 011)

- [x] Failing tests: (a) a tagged H2 of over 150 characters with lowercase letters; (b) a tagged H2 ending in one full stop; (c) a short tagged H3 in the page's body font and size; (d) a 14 pt styled line ending in one full stop. Each is a `rules` block, and the block after it keeps the earlier path. Controls stay headings: an all-capital title in the body font, one ending in "INC.", one ending in "?" or "…".
- [x] `isSentence(text: string): boolean` in `headings.ts`, used by `isStyledHeading` and by one pass over tagged headings in `buildPaths`. Commit.

### Task 3: A larger, higher-tagged heading closes a level (EXTRACT-010 item 2, 040)

- [x] Failing test: H2 at 12 pt under a faction, then H1 at 12.5 pt with an outline node under that H2: the H1 is a child of the faction. Controls: larger with the same tag, and the same size with a higher tag, close nothing; a chapter level never closes.
- [x] Rule beside the 1.2 test. Known limit of the missing art labels in EXTRACT-013. Commit.

### Task 4: Compare

- [ ] In `verify.yaml`, change the two Hellknight expectations and add one check per fault. Bump the changed stages in `STAGE_VERSIONS`.
- [ ] Extract all books into a scratch folder, in parallel parts. Compare with `main`'s output: page, kind, path, text and words per page.
- [ ] `extract:verify`, no stale override, and `corpus check-citations` for sf2e-data, telescope and the sf2e-schema branch, run from a scratch clone of sf2e-data that holds the new output.

### Task 5: Close

- [ ] Update living specs and run spec-gap-audit; compact the specs; full checks and tests; pre-PR review.

## Review focus

- An all-capital title that ends in a full stop, such as an abbreviation: stays a heading (task 2).
- A small H1 in a sidebar or box: closes no level of the main flow (task 3 adds the test).
