# Original Absalom Station PDF implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development.

**Goal:** The corpus of Absalom Station comes from the original PDF, and nothing that existed only for the scanned copy is left.

**Architecture:** Register the original with the `tagged` profile, add four small general rules and one config key, then remove the old profile.

**Tech stack:** Bun, vitest, tsrs, Oxlint.

**Spec:** `docs/superpowers/specs/2026-12-27-absalom-original-design.md` (telescope#340).

## Global constraints

- Living spec before code; the failing test before the fix. Tests cite `[EXTRACT-NNN]`.
- Tests use invented names, never book text beyond a heading. Extraction output goes to scratch folders with `--out`, never into the repo.
- Until the last task, no block of another book changes except by the box rule of task 1 and by task 3.
- A retired requirement's tests go in the same commit. Each requirement stays within 800 words.

## Tasks

### Task 1: Read the original (EXTRACT-006, 013, 032, 039, DATA-032)

- [ ] `books.yaml`: the entry `absalom-station` gets sha256 `85d50a8d9594b803bd35cb2a435bdeab0b88d6936a8252dc7542b9b8584ece84` and `profile: tagged`, no settings.
- [ ] Failing test: a chapter title set twice on one spot opens its chapter level once. Same spot means at most 0.5 pt apart. Controls stay: the same word twice at different places, sizes or fonts, and a repeated space. Rule `dropOverprints(items: TextItem[]): TextItem[]` in `geometry.ts`. Commit.
- [ ] Failing test: a styled line alone in its Sect directly before a larger styled line that opens another Sect is a caption. Controls stay headings: one naming an outline node, one with text in its Sect, one before a title of its size. Rule in `isCaption`. Commit.
- [ ] Failing test (EXTRACT-032): a heading that opens a later Sect and has the name of an open level titles a box directly under that level, its text is kind `sidebar`, and the next page's text returns to the level open before it. A caption printed beside the box but read inside it doesn't end the box (page 76). Controls stay headings: one alone in its Sect, one in the page's first Sect, one with no namesake open. Rule beside `faceTitle` in `paths.ts`. Commit.
- [ ] Failing test (DATA-032): an entry with only a "NEIGHBORHOOD" trait line is no rules entry; one with another trait still is. Rule in `tools/reserved-sweep/entries.ts`. Commit.

### Task 2: Outline corrections (EXTRACT-006, 010)

- [ ] Failing tests: `outline: [{ title, pdfPage, as?, under?: { title, pdfPage } }]` renames a node, and moves it with its children under the node `under`, placed by page and last on its page. Titles match by `key()`. A `title` or `under` that matches no node or several, and an `under` inside the moved node, fail the build with that title. The build key covers `outline`.
- [ ] Apply the corrections to the outline before `buildPaths`; nine entries for the months, Vesk Quarter and the Eyeswide Agency. Commit.

### Task 3: Spaces at a style change (EXTRACT-008)

- [ ] Failing test: a printed space with a gap of 0.1 × size between two fonts stays; one of 0.05 is dropped. Change the limit in `join.ts`. Commit.

### Task 4: Remove the old profile

- [ ] Remove the code, config, tests and fixtures the design lists; retire EXTRACT-016, 038 and 040 and edit the requirements it names. Commit.
- [ ] Remove `glyphMap` and its reader; its fixtures use the glyph font instead. Commit.

### Task 5: Compare and close

- [ ] Bump the changed stages and update `verify.yaml`. Extract all books. Absalom Station: compare every page with print, split by page range over four agents, and its words with the scanned copy's corpus. Other books: every changed block differs only as the design's "Effect" says.
- [ ] In a scratch clone whose `raw/corpus` is the new output, since both commands read that folder: `extract:verify`; no stale override; `corpus check-citations` for the three repos, where only the seven that telescope#338 changes may fail; `reserved:sweep`, whose only change may be the one in the design's "Effect", committed. The test with a renamed file.
- [ ] No file outside `docs/superpowers` names the scanned copy, its hash or "(Original)".
- [ ] `legal-check`: the attribution on page 163 against `LEGAL.md` in all three repos, and `reserved-terms.yaml`.
- [ ] Update living specs and run spec-gap-audit; compact the specs; full checks and tests; pre-PR review.

### Task 6: After the merge, each with the owner's approval

- [ ] Update the main checkout, update the Absalom entry in `raw/verify/text.yaml`, and rebuild the shared corpus from a folder of links without the scanned copy.
- [ ] `check-citations` for the three repos there; merge telescope#338's change.
- [ ] Tell the owner to delete the scanned copy, drop "(Original)" from the new file's name, and run a plain `bun run extract`, which must skip every book.

## Review focus

- A word legitimately printed twice in a row at one place in two layers of different color: read once (task 1).
- A correction whose `under` node is inside the node it moves: fails the build, no endless loop (task 2).
- Two unlike fonts meeting inside one word (an italic letter, a drop cap): no space is added (task 3).
- An unregistered PDF with no tags: still read, with no crash (task 4).
- A section whose first subsection repeats its name in a Sect of its own, at full column width: read as a box; no such case in the seven books may be a real section (task 1).
