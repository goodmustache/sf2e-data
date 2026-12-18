# Design: annotated PDF corpus (S7a slice 1, sf2e-data)

Card: goodmustache project #1, S7a "Extraction toolchain" (telescope#143). This is the first slice. It reads every PDF in `Starfinder PDFs/` into an annotated corpus that Claude sessions and the later S7b (`aon-check`) and S7c (ingestion) tools read, in place of the PDFs.

## Intent

Sessions in all three repos read the rulebooks with `pdftotext` page ranges and page images. That is slow, and pages have to be found by hand. It is also lossy: sentences break across lines, so a phrase search can miss a rule. The corpus is pre-extracted text that can be read by heading, entry name or phrase. Each block carries the annotations citations need:

- the book;
- the heading path;
- the printed page.

The PDFs never change, but new ones get added, so builds are incremental.

## Goals

1. Every PDF in the folder is in the corpus: core books, Absalom Station, errata, FAQ and blog, Society scenarios, and the Supplement sheets and map.
2. Each block records:
   - book title;
   - heading path, with every printed level, in title case;
   - printed page and PDF page;
   - block kind and entry metadata;
   - a heuristic ORC/Reserved classification.
3. Errata and FAQ items are linked to the blocks they change, in a corpus-wide index. A `corpus` CLI finds an entry or a phrase and prints the `Rules:` line, page, file, class, errata links and text. `check-citations` checks existing citations against the corpus.
4. The corpus is never committed. It lives in gitignored `raw/`, and the extractor refuses any output path outside `raw/` or not ignored by git.
5. Adding a PDF rebuilds only that PDF; changing a book's config or overrides rebuilds that book; errata links are recomputed corpus-wide on every build. A PDF not yet registered still builds.
6. Once every PDF is processed and verified, the Claude development docs in all three repos point sessions to the corpus.

## Non-goals

- Storing data under `sources/`. That is S7c.
- Comparing text with Archives of Nethys. That is S7b.
- Exact ORC/Reserved classification. The `class` field is a heuristic, not legal clearance.
- Claude-assisted structuring. It would send Reserved text to an API.

## Approaches

| Approach                                          | Trade-off                                                                                                                                                                                                                    | Verdict                                                                   |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| **pdfjs-dist under Bun**                          | Apache-2.0, like `tools/LICENSE`. It stays in the repo's TypeScript/Bun stack, needs no CI change, and is covered by the existing checks. It reads the tag tree, outline, page labels and fonts. All 20 PDFs take about 7 s. | **Chosen**                                                                |
| PyMuPDF and Docling (the card's original wording) | PyMuPDF is AGPL-3.0 and truncates uppercase headings that include action icons. Docling downloads models at runtime. Either would add Python to CI.                                                                          | Rejected                                                                  |
| poppler `pdftotext` only                          | It has no tag tree and no font data, and it breaks sentences across lines.                                                                                                                                                   | Rejected. poppler is used only as an external `pdftoppm` for page images. |

Search uses `node:sqlite` (`DatabaseSync`, FTS5). `@types/node` already types it; `bun:sqlite` fails `typecheck` because `tsconfig.json` sets `types: ["node"]`.

## Output location

- **Where:** `raw/corpus/` in the main checkout. `raw/` is gitignored and `guard-git/forbidden.mjs` refuses `raw/` paths, so two existing layers keep it out of git (DATA-006, DATA-022). The output guard keeps every corpus path under `raw/`.
- **Default `--out`:** resolved through `git rev-parse --git-common-dir` to the main worktree's `raw/corpus`. Worktrees therefore share one corpus.
- **Output guard:** the extractor refuses any `--out` that fails either of two checks.
  - The resolved path (`realpath` of the nearest existing ancestor, plus the remaining path) must sit under a `raw/` path segment, so `guard-git`'s `forbidden()` refuses it.
  - `git -C <resolved ancestor> check-ignore -q <full path, with a trailing slash>` must exit 0. Exit 1 means not ignored; any other exit (including "outside repository") is an error.
  - Running git from the target's own repo makes the default output work from a linked worktree and on a fresh checkout where `raw/` doesn't exist yet.
  - There is no outside-git escape hatch.
  - Any git error is a refusal.
- **Corpus `.gitignore`:** the extractor writes one containing `*` in the corpus root.
- **Other repos:** telescope and sf2e-schema sessions use the absolute path, or `bun run --cwd ../sf2e-data corpus …`.
- **S7b/S7c output:** candidate blocks go to sibling `raw/` folders.

## Corpus layout

```
sf2e-data/raw/corpus/
  .gitignore            *
  README.md             generated: usage, books, "class is a heuristic, not legal clearance; never paste corpus text into repos, issues, PRs"
  manifest.json         per source: id, title, kind, file, sha256, pdfPages, page map, extractor stage versions, counts, unlinked errata, duplicates, needsReview count
  corpus.sqlite         FTS5 on joined, normalised text; entries table (name, aliases, heading path, page, file:line)
  <bookId>/toc.md       heading tree with printed page, PDF page, entry id and file
  <bookId>/blocks.jsonl master copy, one block per line (S7b/S7c read this)
  <bookId>/<section>.md reading view, one file per section (about 2–8k tokens)
  <bookId>/img/         page images (maps, sheets, OCR'd pages)
```

**Block fields:**

| Field                                | What it holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                 | `<entryId>#<kind>-<n>`: the entry (or section) id from its heading path, plus the block's kind and its ordinal among blocks of that kind inside the entry. A rule change renumbers blocks only within one entry. Entry ids for headings not in the outline always end in their page (`@p221`, or `@pdf3` where there is no printed page), so ids never change when a clash appears later. A same-page clash adds the entry's position in reading order on that page (`@p221-2`). |
| `book`                               | Book title                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `headings[]`                         | Every printed level, in title case                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `entry`                              | Id of the entry the block belongs to                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `kind`                               | heading, rules, trait-line, outcome, stat-block, table, sidebar, flavor, list, errata-item, faq-item, form, map-label, boilerplate                                                                                                                                                                                                                                                                                                                                               |
| `entryType`, `level`                 | Entry type and level; `level` allows `n+` and negative values                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `actions`                            | Action cost                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `traits[]`                           | Traits                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `variants[]`                         | Item grade and type lines                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `page`, `pdfPage`, `pageEnd`, `bbox` | Printed page, PDF page, last page, position                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `text` / `cells`                     | Joined text, or table cells                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `class`, `conf`, `basis`             | Classification, confidence and how it was decided                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `refs[]`                             | Resolved cross-references                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `ocr`, `needsReview`                 | Text came from OCR; block needs a human look                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `textSha`                            | Hash of the text                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `stage`                              | Extractor version                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

**Markdown view:** one paragraph per line, so `rg "phrase"` works. Each entry is a `###` heading followed by an `<!-- id=… p=… pdf=… type=… traits=… class=… -->` comment. Tables are Markdown tables. Action glyphs become `[one-action]`, `[two-actions]`, `[three-actions]`, `[reaction]` and `[free-action]`.

**CLI (`bun run corpus <cmd>`):** subcommands are below. Output is compact by default, with `--json` available.

- `find <name>`: prints the `Rules:` line, page, file:line, `class` and the text.
- Every text-printing command shows `class`. For `reserved`, `mixed` or `unknown` blocks, compact output prints a one-line warning ("Reserved or unclassified: read, never paste") before the text.
- `grep <phrase>`: searches the FTS table.
- `show <id>`, `page <book> <printed>`, `cite <id>`, `errata <id>`.
- `check-citations <paths…>`: checks each `Rules:` line and sf2e-schema `RulesCitation` against the corpus heading paths. Reviewers and the follow-up citation fix use it.

**Build:** `bun run extract [--pdfs <dir>] [--out <dir>] [--force]`.

- It skips a book only when its **build key** is unchanged: PDF sha256, extractor stage versions, a hash of every `books.yaml` setting that applies to it (its own entry, its profile's section, and the global TYPE and keep-caps lists), and a hash of its overrides file. Editing any of these rebuilds that book.
- Each book is written to a temp folder and renamed into place.
- **Errata linking is a whole-corpus pass** after the per-book builds (rule 9). It runs on every build, so an errata PDF added before or after its book gets linked.
- Links are stored corpus-wide, in `errata.jsonl` and an sqlite table, never inside a book's `blocks.jsonl`. Per-book builds therefore stay independent.
- `find`, `show` and `errata <id>` print each block's links.
- After any change it rebuilds sqlite, README and manifest.
- It skips its own output folder.
- An unknown sha256 (a new PDF) is built with the title and id derived from the filename and flagged `unregistered`. It never fails: a new PDF needs no commit before it can be read. `books.yaml` registers it later.
- A duplicate sha256 is skipped and listed in `manifest.duplicates`.

## Extraction rules (measured on the real PDFs)

### 1. Text

- `getStructTree` plus `getTextContent({includeMarkedContent})`, with text attached to the nearest ancestor MCID using a marked-content stack. Chrome ligature spans have no MCID.
- Text with no MCID is placed by position. In #1-05/06/07 that is the whole Chronicle Sheet page.
- Font names come after `getOperatorList()`, with `fontExtraProperties` set.
- Do not branch on MarkInfo: `pdfinfo` reports "Tagged: no", yet the struct tree is present.

### 2. Joining

- Concatenate items within and across MCIDs with **no** separator. Words split mid-word ("bless|ed", "Star|fi|nder", "INNOV|ATION").
- Spaces come only from explicit `" "` items and from `hasEOL`. A `hasEOL` adds a space, except after a hyphen or dash.
- Inline Em/Span children join without padding.
- No dehyphenation: the 69–74 line-end hyphens in Player Core are compounds.
- Strip control characters. NFKC is applied to ligature codepoints only.
- **Drop caps:** a lone 1–2 capital-letter P followed by a lowercase-start P are merged.

### 3. Headings: the path stack

The path is built from these sources:

1. **Outline:** chapters, nesting, and the `Sidebar:`, `Map:`, `Handout:` and `Chart:` marks. It is used for structure only, never for wording: it has typos ("Charater", "Altapak"). The outline prefixes "Chapter N:", "Sidebar:" etc. are stripped.
2. **Struct H1–H3:** their levels are unreliable (e.g. Player Core PDF 79 "LOW-LIGHT VISION" is H1), so each one is placed by matching it to the outline node on that page, case and spacing ignored, else under the current outline node.
3. **Styled-P headings:** chapter titles (GG Sofachrome, Player Core "CONDITIONS APPENDIX"), ancestry titles (GA "ANDROID") and sidebar titles. Each is matched to the outline by page and text.
   - A sidebar with no outline node (Alien Core has only one `Sidebar:` mark) is detected structurally: a Sect after the main flow, or a boxed region whose first P is in the sidebar-title font, set per profile in `books.yaml`.
   - That sidebar title becomes a path level under the current section.
4. **Entry headings:** a styled P matching `^(name)(\s*\[glyph\])*\s*(TO\s*\[glyph\])?\s*(TYPE)\s*[–−-]?\d+\+?$`, where the name may run straight into TYPE with no space.
   - TYPE is FEAT, SPELL, CANTRIP, FOCUS, CREATURE, ITEM, UPGRADE, AUGMENTATION, HAZARD, CURSE, DISEASE, VEHICLE, STARSHIP, COMPUTER, SCENE, RESEARCH, OBSTACLE, SETTLEMENT, RITUAL, CRYSTAL or LEVEL.
   - The list lives in `books.yaml`.
   - The build report lists every styled-P heading of the form `… WORD n` whose WORD is not in the list, so a new type shows up instead of its body silently joining the previous entry.
   - Scenario forms are `EVENT n: … DIFFICULTY` and `… OBSTACLE n`.
   - Glyphs are stripped from the name and go to `actions`. A stray `[` before a glyph (GA PDF 216 "PAUSE BUTTON [ [free-action]") is tolerated and the heading flagged `needsReview`.

**Excluded:**

- Level bands ("5TH LEVEL").
- Class-feature level suffixes ("SILVER TONGUE 19TH"), which are stripped into `level`.
- Inline subactions (bold run inside a paragraph).
- Art captions.
- TOC and index pages, by outline page ranges.

**Deduplication:** applies to stat-block types only (CREATURE, STARSHIP, HAZARD, VEHICLE). Feats never merge, so GG p118 H1 "KNIGHT OF GOLARION" with the feat "KNIGHT OF GOLARION DEDICATION" stays two levels. For those types, an entry heading and the H2 above it are merged into one path level, using the entry's name, when either one is a prefix of the other.

- The H2 extends the entry: H2 "TYPODAEMON (MISTAKE DAEMON)" with entry "TYPODAEMON".
- The entry extends the H2: "KORUVI" with entry "KORUVI ENDLING", or "HAESHI-SHAA" with entry "HAESHI-SHAA (SHAA FORM)".
- The two are equal: the H2 plus "… STARSHIP n".

An intervening H3 (e.g. "Haeshi Form") stays as its own level.

**Top level:** a chapter or appendix with its own styled-P title page starts a new top level, even where the outline nests it. The Player Core outline puts Conditions Appendix under Playing the Game, but the path is `Conditions Appendix › List of Conditions › Off-Guard`.

**Case:** title case.

- Use the outline's casing when it matches the printed text letter for letter.
- Otherwise use the printed text in title case. The words a, an, the, and, but, or, nor, for, of, to, in, on, at, by and as are lowercase except first and last.
- Tokens containing digits or `!`, with no vowels, or in the `books.yaml` keep-caps list (SRO, ZO!, VESK-8, AbadarCorp style casing) are kept.
- `books.yaml` and override files begin with a header comment: names in them belong to Paizo, are used as descriptive references under the Community Use Policy, and are not covered by the Apache-2.0 grant.
- Parentheses are kept as printed.
- Where a heading's casing is uncertain, it is fixed with overrides.

**Across pages:** the heading stack and current entry carry over page breaks, so a page that opens mid-entry continues that entry.

### 4. Drop

- Artifact content.
- Geometry bands are set **per profile in `books.yaml`, as fractions of page size**. Absalom Station (752×970) and the scenarios get their own. The defaults below are for the 603×783 core pages.
- A geometry backstop for **all** tagged books: the side-tab band (x>540), the running header (y≈755), the chapter tab (y≈744) and the footer band (y<40). The footer band is used as the page-number cross-check before it is dropped. This catches P-tagged tabs, headers and footers in Alien Core, GA, GG (e.g. p14), and some GM/Tech pages.
- Map pages are exempt; their profile is in step 7.

### 5. Tables

- Tagged Table/TR/TH/TD.
- **De-ghost split tables:** keep only rows whose MCIDs are on the current page, then merge the fragments across pages (GM p55/56, p93/94; Tech p100/101).
- Banner rows are kept as group labels.
- Trait lines are one-row Tables, including ones nested in a P with sibling Spans (GG p115), which are split out.

### 6. Printed page

- /PageLabels if present, otherwise the footer number (Audiowide 10pt, y≈19 in PDF coordinates), cross-checked.
- Core books: printed = PDF − 1.
- Society: printed = PDF.
- Absalom Station: printed = PDF − 1, from the footer.
- Errata, FAQ and blog: none.
- Errata "(page N)" uses printed pages.

### 7. Profiles (in committed `books.yaml`, keyed by sha256: id, title, kind, profile)

- **`tagged`** (default): rules 1–6.
- **`absalom`:** untagged, fonts renamed per page.
  - Headings from size relative to a **per-page body-size mode**, plus geometry removal of the tab strip and trait chips. Heading levels come from layout position, and every heading is `needsReview`.
  - Glyph map: Ȱ is one-action, U+E002 two-actions, U+E001 three-actions (verified by render on p108), U+E003 free action (verified by render on p123), U+E004 reaction, U+E000 fi.
  - U+F00xx → ASCII − 0xF0000, with case normalisation for "AG" dates.
- **`scenario`:** the tagged rules plus Chronicle Sheet pages as `form` blocks, with their item stat blocks kept as orc. The ORC Notice page is `boilerplate`, and image pages are OCR'd.
- **`web`** (errata, FAQ, blog): headings from H1/H2.
  - Errata items come from `L>LI>Lbl+P`.
  - FAQ questions are detected by font, and each Q+A pair is one `faq-item`.
- **`sheet` / `map`:** page images plus de-duplicated labels and prose.
  - Applies to the Supplement files, Tech p261–262, Tech p169 and p171, and GG p178–179.
  - Doubled strings are collapsed.
  - Chosen by page size or the outline's `Map:`/`Chart:` marks.
- **Two icons in a row** (Society #1-01 p15) are flagged `needsReview`.

### 8. Classification (heuristic, with `conf` and `basis`)

- **orc:** stat blocks, outcomes, trait lines, tables, and any TYPE-n entry with its body. Being an entry overrides a reserved section.
- **reserved:** sections whose outline or struct heading is setting or narrative. Examples:
  - GM Core chapter 3.
  - Galaxy Guide port descriptions, and ancestry Physical Description / Society / Beliefs.
  - Scenario read-aloud and adventure narrative, following each scenario's ORC Notice list: proper nouns, characters, dialogue, locations, plots, storylines.
- **mixed / unknown:** everything else, with low `conf`.
- Italic is **not** a signal: it isn't used for flavor in these books.
- Scenario CS/S/F/CF outcome lines are `mixed` in all scenario sections (e.g. #1-05 p5); they are orc only inside stat blocks.
- Scenario obstacle headings and "Adjusting Difficulty" sidebars with no H tag come from entry-heading rule 4 (`… OBSTACLE n`) and the outline's `Sidebar:` marks.

### 9. Errata and FAQ linking

- An errata item's **first** "(page N)" or "page N-M" is a printed page. It is converted to PDF page(s) through the book's page map.
- Link targets are **any heading-bearing block** on those pages: entries, and also sections, class features and deity entries (e.g. Silver Tongue, Transcendence, Damoritosh). Class features are matched with their level suffix stripped. Targets are matched by name appearing anywhere in the item, after normalising case and quotes.
- When no exact match exists, a one-edit-per-word fuzzy match on names of 6+ letters is tried. It catches typos such as "Golarian", and any match it makes is flagged `needsReview`.
- If several entries match, the one named **earliest** in the item wins; the others are recorded as secondary links. If none matches, the item goes to `manifest.unlinked`.
- The FAQ and the Winter blog link by name only.

### 10. Corrections

Committed `tools/extract/overrides/<bookId>.yaml`, keyed by entry id plus a `textSha` prefix, so renumbering within an entry does not orphan them. Values are restricted to enums, ids, pages and heading strings: each string is at most 80 characters, with no sentence punctuation, and a schema test enforces this. Stale overrides are reported.

## Tooling and tests

- **Code:** in `tools/extract/`.
- **Package scripts:** `extract`, `corpus` and `extract:verify`.
- **Dependency:** `pdfjs-dist`. Its optional native `@napi-rs/canvas` is not used at runtime. Both go through `legal-check`.
- **Network:** none. `standardFontDataUrl` and `cMapUrl` point at local `node_modules` paths, and a test greps `tools/extract/` for `https?://`.
- **External programs:** `pdftoppm` and `tesseract` are local-only prerequisites.
  - They run via `spawn` with an argv array.
  - Tesseract uses a local `--tessdata-dir`.
  - Tests stub `spawn`, and CI never runs either program.
- **Fixtures:** `tools/test/pdf-fixture.ts` is a small hand-written PDF object writer, so there is no new dependency.
  - It writes tagged PDFs with invented ORIGINAL content to a temp folder: a struct tree with MCIDs, an outline with `Sidebar:` marks, /PageLabels, two columns, a sidebar, a split table, nested trait tables, a drop cap, a footer number and a Type3 icon font drawn with abstract shapes (never Paizo's action-icon artwork).
  - It also writes an untagged PDF with private-use glyphs for the `absalom` profile.
  - No PDF is ever written inside the repo.
- **Real-book checks:** `extract:verify` runs locally only. It spot-checks real pages: heading path, printed page, joined text and glyphs.
  - Committed expectations hold only ids, heading paths, pages, kinds, glyph tokens and `textSha` hashes, never book text.
  - Any text-level expectation lives in gitignored `raw/verify/`. The pages are:
  - Off-Guard;
  - a Vesk ancestry feat and its errata link, plus errata linked to a class feature (Silver Tongue) and to a deity entry;
  - a ritual and a crystal entry;
  - a spell with an icon;
  - a feat split across pages;
  - an Alien Core creature, including a heading whose level runs into the name;
  - a versatile heritage;
  - a starship;
  - an item with variants;
  - a split GM Core table;
  - a sidebar;
  - a Galaxy Guide settlement;
  - an Absalom Station three-action ability;
  - a Society event and an obstacle;
  - an OCR'd page;
  - a map page.
- **Ignore test:** asserts that `git check-ignore raw/corpus/x.jsonl` succeeds.

## Claude development docs (after every PDF is processed)

These change only once a full run of all PDFs passes `extract:verify`, so no doc ever points sessions at a corpus that is missing or partial.

- **sf2e-data `CLAUDE.md`:** layout table, commands, the PDF hard rule ("read rules from the corpus; the PDFs are the fallback") and the extraction bullets.
- **telescope and sf2e-schema `CLAUDE.md`:** the corpus path and commands next to the PDF hard rule, plus "never paste corpus text into repos, issues or PRs".
- **The `data-reviewer` agent:** keeps its ban on `raw/` and the PDFs, and names `raw/corpus/`.
- **The workspace `standard-prompt.md` ("Rulebooks", "Rules review"):**
  - look up the corpus first;
  - cite the printed page;
  - fall back to the PDF or page image for tables, icons and `needsReview` blocks;
  - run `bun run extract` after adding a PDF;
  - the stale "the PDF folder holds no errata" sentence is fixed.
- **Citation wording:** "headings exactly as printed" becomes "every printed level, in title case", with the example `Conditions Appendix › List of Conditions › Off-Guard`. The existing exclusions stay: TOC-only names and side tabs are never path levels. A new path level that names a proper noun is checked against `reserved-terms.yaml` (DATA-016) before it goes into committed code or data. This changes in `standard-prompt.md`, sf2e-data, telescope and sf2e-schema `CLAUDE.md` (sf2e-schema line 45 has the `["Conditions Appendix","Off-Guard"]` example), the C1 design, and the `RulesCitation` doc comment in sf2e-schema `proto/sf2e/v1/annotation.proto` (a docs-only PR there). The book title comes from `books.yaml`, because the PDFs' Title metadata is empty.
- **Follow-up:** run `check-citations` over the existing citations in all three repos and fix them to the every-level rule.

## Requirements

A new living spec, `docs/specs/extraction.md` (status draft until implemented), with `EXTRACT-NNN` requirements covering:

- inputs and output location, and the ignore refusal;
- manifest, incremental build, duplicates and unregistered PDFs;
- block fields;
- the citation path and case rule;
- extraction rules 1–10, including the profiles;
- override constraints;
- CLI;
- no network;
- `spawn` with argv arrays.

`CLAUDE.md` changes as described above.

## Accepted limits

- Item variant lines (Tech Core grade and type lines) stay as lines inside their entry. `variants[]` is filled heuristically.
- In-world garbled text is classified `unknown`.
- Absalom Station headings are size-based and all `needsReview`.
