# S7a slice 1: annotated PDF corpus — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `bun run extract` turns every PDF in `Starfinder PDFs/` into an annotated, searchable corpus in gitignored `sf2e-data/raw/corpus/`, and `bun run corpus …` reads it by entry, phrase, page or citation.

**Architecture:** `tools/extract/` is a staged pipeline: a pdfjs reader produces a raw document model; per-page stages (geometry drop, joining, tables) produce `Unit`s; book-level stages (path stack, entry headings, profiles) place them under headings; assembly turns them into `Block`s with ids, kinds and classes; overrides correct them; writers emit `blocks.jsonl`, Markdown, `toc.md`; corpus-wide passes link errata and build sqlite, README and manifest. A runner wraps it with the output guard, build keys and atomic per-book renames. Every stage is a pure function over the contract types in `tools/extract/types.ts`, tested against invented PDFs from `tools/test/pdf-fixture.ts`.

**Tech Stack:** Bun 1.4.5, TypeScript 7 (`tsc`), vitest 5 (`bun --bun vitest run`), `pdfjs-dist` 6.5.438 (legacy build), `node:sqlite` `DatabaseSync` with FTS5, `yaml` 2.9.1 (already a dependency), external `pdftoppm` and `tesseract` (local only).

**Spec:** `sf2e-data/docs/superpowers/specs/2026-12-13-s7a-extraction-corpus-design.md` (approved). Card: telescope#143. Executors read both.

**Workspace:** sf2e-data branch `s7a-extraction-corpus` (main checkout). Task worktrees outside the repo at `/Users/anand/workspace/goodmustache/worktrees/s7a-<task>` (so the main checkout's vitest, Oxlint and `git status` never see them), ledger in `.superpowers/sdd/2026-12-13-s7a-extraction-corpus/` (gitignored).

## Global Constraints

- Every new source file starts with `// SPDX-License-Identifier: Apache-2.0`.
- No `http://` or `https://` anywhere under `tools/extract/` (EXTRACT-025). pdfjs gets `standardFontDataUrl` and `cMapUrl` as local `node_modules/pdfjs-dist/{standard_fonts,cmaps}/` paths, `isEvalSupported: false`, `useSystemFonts: false`, `fontExtraProperties: true`; import from `pdfjs-dist/legacy/build/pdf.mjs`.
- `pdfjs-dist` is an exact dependency `"6.5.438"`; `@napi-rs/canvas` is never imported.
- External programs (`git`, `pdftoppm`, `tesseract`) run only through `tools/extract/spawn.ts` `run()`: `spawn(cmd, argv[], { shell: false, env })`, env built from scratch by name (`PATH`, `HOME`, `LANG=C`), never `process.env` or a spread of it. Tests stub `run`; CI never runs `pdftoppm` or `tesseract`.
- Tests under `tools/test/` obey RELEASE-010 (child env from scratch, `testEnv()` from `test/helpers/env.ts`).
- All code under `tools/` and `tools/test/` obeys RELEASE-009 via DATA-021 (`tools/test/regexp.test.ts` scans `tools/`): a `RegExp` is a literal, or interpolates exactly one `escapeRegExp(...)` call (from `scripts/cli.mjs`); no hand-written escape strings (e.g. no `.replace(/\|/g, "\\|")`; use `split("|").join(...)` with a constant). So list-driven patterns (entry TYPEs, keep-caps) capture generically (`[A-Z]+`, `\S+`) and check membership in code. Each task runs `bun --bun vitest run tools/test/regexp.test.ts test/regexp.test.ts` before committing.
- `pdfjs` text is read with `disableNormalization: true`, so the only NFKC is EXTRACT-009's ligature rule.
- No PDF is written inside the repo: fixtures go to `mkdtempSync(join(tmpdir(), "sf2e-extract-"))`, removed in `afterEach`.
- Fixture content is invented ORIGINAL text; the icon font draws abstract shapes (squares, triangles), never Paizo's action-icon artwork. No Paizo names in fixtures.
- No book text in any committed file. Committed verify expectations hold only ids, heading paths, pages, kinds, glyph tokens and `textSha` prefixes; text expectations live in gitignored `raw/verify/`.
- `tools/extract/books.yaml` and every `tools/extract/overrides/*.yaml` begin with the header comment: `# Names in this file belong to Paizo Inc. and are used as descriptive references under the Paizo Community Use Policy. They are not covered by the Apache-2.0 grant of tools/LICENSE.`
- Override strings: ≤80 characters, no sentence punctuation (`.`, `;`, `!`, `?` followed by space or end) (EXTRACT-021).
- Corpus output never leaves `raw/`; never `git add` anything under `raw/`.
- Tests cite `[EXTRACT-NNN]` in their names. Commit unsigned: `git -c commit.gpgsign=false commit`. Run `node scripts/repo-guard.mjs` before every commit.
- Full suite runs serialised: `lockf -k "$SCRATCH/test.lock" bun run test`.
- Docs and code state the current design only; no history breadcrumbs.

## Review Focus

1. **A broken PDF in the folder** (encrypted, truncated, zero pages): that book is recorded in `manifest.errors` with its message, its previous corpus folder is kept, every other book still builds, and `extract` exits 1 at the end. → test in Task C (fake extractor throws).
2. **An interrupted build** (killed mid-book): the `.tmp-<bookId>-*` folder is removed on the next run and the previous `<bookId>/` stays intact until the rename. → test in Task C.
3. **File names with spaces, `#`, `'` and non-ASCII** (`Starfinder Society Scenario #1-01_ Invasion's Edge.pdf`): derived ids are `[a-z0-9-]` only, and `pdftoppm`/`tesseract` receive the path as one argv element. → tests in Tasks C and I2.
4. **`--out` through a symlink** (`raw/corpus` → `~/Documents/x`, or `docs/x` → `raw/y`): the guard judges the realpath, so the first is refused and only the real location matters. → test in Task C.
5. **`corpus` read while `extract` writes:** `corpus.sqlite`, `manifest.json`, `errata.jsonl` and `README.md` are written to a temp name and renamed, so a reader sees the old or new file, never a partial one. → test in Task J2 (sqlite) and Task C (manifest).

---

## Requirement IDs (Task 1 writes them; later tasks cite them)

| ID          | Covers                                                                                                                                                                                                                                                                                    |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| EXTRACT-001 | Inputs (`--pdfs`, default `../Starfinder PDFs` beside the repo, recursive `*.pdf`, own output folder skipped) and `--out` default via `git rev-parse --git-common-dir` → main worktree `raw/corpus`                                                                                       |
| EXTRACT-002 | Output guard: realpath of nearest existing ancestor + rest; a `raw/` segment; `git -C <ancestor> check-ignore -q <path>/` exit 0; any other exit or git error refuses; no escape hatch; corpus root `.gitignore` `*`; `raw/corpus/x.jsonl` ignored in this repo (ties DATA-006, DATA-022) |
| EXTRACT-003 | Layout and manifest fields (design "Corpus layout"); generated README text incl. "class is a heuristic, not legal clearance; never paste corpus text into repos, issues, PRs"; temp-and-rename writes                                                                                     |
| EXTRACT-004 | Build key (PDF sha256, stage versions, hash of the book's `books.yaml` settings, overrides hash); skip when unchanged; `--force`; per-book temp folder + rename; leftover temp folders removed; a book whose PDF is gone is pruned; corpus-wide passes run every build                    |
| EXTRACT-005 | Unregistered PDF (id and title from filename, `unregistered: true`, built with the default profile for its page size) and duplicate sha256 (skipped, `manifest.duplicates`); a failing book goes to `manifest.errors`, keeps its old output, exit 1                                       |
| EXTRACT-006 | `books.yaml` shape: keyed by sha256 → id, title, kind, profile, `errataFor`, per-book reserved paths and page ranges; profile settings; `entryTypes`; `keepCaps`; `reservedHeadings`; header comment                                                                                      |
| EXTRACT-007 | Block fields and id scheme (`<bookId>/<slug path>[@p<printed>\|@pdf<n>][-k]#<kind>-<n>`)                                                                                                                                                                                                  |
| EXTRACT-008 | Rule 1 text: struct tree + marked content stack, nearest-ancestor MCID, no-MCID items placed by position, fonts after `getOperatorList`, no MarkInfo branch, artifacts dropped                                                                                                            |
| EXTRACT-009 | Rule 2 joining: no separator, spaces from `" "` items and `hasEOL` (not after hyphen/dash), no dehyphenation, control chars stripped, NFKC on ligatures only, glyph tokens, drop caps                                                                                                     |
| EXTRACT-010 | Rule 3 path stack: outline for structure only (prefixes stripped), struct H1–H3 placed by outline match on page, styled-P headings, structural sidebars, top-level rule, carry over pages, TOC/index pages excluded                                                                       |
| EXTRACT-011 | Rule 3 entry headings: regex, TYPE list from `books.yaml`, unknown-TYPE report, scenario forms, glyphs → `actions`, stray `[` → `needsReview`, exclusions, stat-block dedupe                                                                                                              |
| EXTRACT-012 | Rule 3 case: outline casing when letters match, else title case with the small-word list, kept tokens                                                                                                                                                                                     |
| EXTRACT-013 | Rule 4 drop: geometry bands per profile as page fractions, backstop for all tagged books, footer read before drop, map pages exempt                                                                                                                                                       |
| EXTRACT-014 | Rule 5 tables: TR/TH/TD, de-ghosting by page MCIDs, cross-page merge, banner rows, trait lines incl. nested in P                                                                                                                                                                          |
| EXTRACT-015 | Rule 6 printed page: `/PageLabels` else footer number, cross-check, per-kind offsets, none for web; `page` and `pdfPage` on every block                                                                                                                                                   |
| EXTRACT-016 | Profile `absalom`                                                                                                                                                                                                                                                                         |
| EXTRACT-017 | Profile `scenario` and OCR (tesseract, local `--tessdata-dir`, `ocr: true`)                                                                                                                                                                                                               |
| EXTRACT-018 | Profile `web` (errata `L>LI>Lbl+P`, FAQ Q+A by font)                                                                                                                                                                                                                                      |
| EXTRACT-019 | Profiles `sheet`/`map`: page images via `pdftoppm`, de-duplicated labels, chosen by page size or outline `Map:`/`Chart:` marks or `books.yaml` page lists; two-icons-in-a-row `needsReview`                                                                                               |
| EXTRACT-020 | Rule 8 classification with `conf`/`basis`                                                                                                                                                                                                                                                 |
| EXTRACT-021 | Rule 10 overrides: file per book, keyed by entry id + `textSha` prefix, allowed fields, string limits, stale overrides reported                                                                                                                                                           |
| EXTRACT-022 | Writers: `blocks.jsonl`, section Markdown (one paragraph per line, entry comment line, Markdown tables, glyph tokens), `toc.md`, `corpus.sqlite` tables                                                                                                                                   |
| EXTRACT-023 | Rule 9 errata/FAQ linking, corpus-wide, `errata.jsonl` + sqlite table, never in `blocks.jsonl`                                                                                                                                                                                            |
| EXTRACT-024 | `corpus` CLI: `find`, `grep`, `show`, `page`, `cite`, `errata`; compact default, `--json`; class shown; warning line for reserved/mixed/unknown                                                                                                                                           |
| EXTRACT-025 | No network: no URL under `tools/extract/`; local pdfjs data paths                                                                                                                                                                                                                         |
| EXTRACT-026 | External programs via `run()` with argv arrays and env from scratch; missing `pdftoppm`/`tesseract` → pages flagged `needsReview` (`ocr-unavailable`/`image-unavailable`), build continues                                                                                                |
| EXTRACT-027 | `check-citations`: `Rules:` lines and proto `rules: { book: … headings: [ … ] }` options checked against corpus heading paths                                                                                                                                                             |
| EXTRACT-028 | `extract:verify`: committed expectations format (ids, paths, pages, kinds, glyph tokens, `textSha` prefixes only), optional `raw/verify/` text expectations, exit 1 on any miss                                                                                                           |
| EXTRACT-029 | Fixtures: invented ORIGINAL, temp dir only, abstract icon shapes                                                                                                                                                                                                                          |

## Module map

All under `sf2e-data/tools/extract/`; tests under `sf2e-data/tools/test/extract/`.

| File                                                                                     | Owner task | Responsibility                                          |
| ---------------------------------------------------------------------------------------- | ---------- | ------------------------------------------------------- |
| `types.ts`, `stages.ts`, `stubs` in each module                                          | 2          | Contract types; `STAGE_VERSIONS`                        |
| `spawn.ts`                                                                               | 2          | `run()` and `childEnv()`                                |
| `../test/pdf-fixture.ts`                                                                 | A          | PDF object writer + canned fixture docs                 |
| `config.ts`, `books.yaml`                                                                | C          | Load/validate `books.yaml`; per-book settings hash      |
| `outdir.ts`                                                                              | C          | Default out, output guard                               |
| `runner.ts`, `manifest.ts`, `readme.ts`, `extract.ts` (entry)                            | C          | Build orchestration                                     |
| `pdf/reader.ts`                                                                          | B          | pdfjs adapter → `RawDoc`                                |
| `pages.ts`, `geometry.ts`                                                                | D          | Page map; geometry drop + footer number                 |
| `join.ts`, `glyphs.ts`                                                                   | E          | Joining, normalisation, glyph tokens, drop caps         |
| `outline.ts`, `paths.ts`, `case.ts`                                                      | F          | Outline normalisation, path stack, title case           |
| `entries.ts`                                                                             | G          | Entry headings, exclusions, dedupe, unknown-TYPE report |
| `tables.ts`                                                                              | H          | Tables, de-ghosting, trait lines                        |
| `profiles/absalom.ts`, `profiles/web.ts`                                                 | I1         | Untagged and web profiles                               |
| `profiles/scenario.ts`, `profiles/sheet.ts`, `images.ts`, `ocr.ts`                       | I2         | Scenario, sheet/map, page images, OCR                   |
| `book.ts`, `assemble.ts`, `classify.ts`                                                  | J1         | Per-book pipeline, block assembly, classification       |
| `write/jsonl.ts`, `write/markdown.ts`, `write/toc.ts`, `write/sqlite.ts`, `normalize.ts` | J2         | Writers and FTS normalisation                           |
| `overrides.ts`, `overrides/README.md`                                                    | K          | Overrides                                               |
| `errata.ts`                                                                              | L1         | Corpus-wide linking                                     |
| `cli.ts` (entry `corpus`)                                                                | L2         | Query CLI                                               |
| `citations.ts`                                                                           | L3         | `check-citations`                                       |
| `verify.ts`, `verify.yaml`                                                               | M          | `extract:verify`                                        |

## Contracts (Task 2 writes `types.ts` verbatim from here)

```ts
export type Glyph =
  "one-action" | "two-actions" | "three-actions" | "reaction" | "free-action";
export type Bbox = readonly [x0: number, y0: number, x1: number, y1: number]; // PDF user space, origin bottom-left
export type Profile =
  "tagged" | "absalom" | "scenario" | "web" | "sheet" | "map";
export type SourceKind =
  "core" | "adventure" | "errata" | "faq" | "blog" | "scenario" | "supplement";
export type BlockKind =
  | "heading"
  | "rules"
  | "trait-line"
  | "outcome"
  | "stat-block"
  | "table"
  | "sidebar"
  | "flavor"
  | "list"
  | "errata-item"
  | "faq-item"
  | "form"
  | "map-label"
  | "boilerplate";
export type Class = "orc" | "reserved" | "mixed" | "unknown";

export interface TextItem {
  str: string;
  x: number;
  y: number;
  w: number;
  h: number;
  font: string;
  size: number;
  hasEOL: boolean;
  mcid?: number;
  artifact?: boolean;
}
export interface StructNode {
  role: string;
  mcids: number[];
  children: StructNode[];
} // one tree per page
export interface OutlineNode {
  title: string;
  pdfPage?: number;
  children: OutlineNode[];
}
export interface RawPage {
  pdfPage: number;
  width: number;
  height: number;
  items: TextItem[];
  struct?: StructNode;
}
export interface RawDoc {
  file: string;
  sha256: string;
  pdfPages: number;
  pageLabels?: (string | null)[];
  outline: OutlineNode[];
  pages: RawPage[];
}

export interface PageMap {
  printed: (string | null)[];
  source: "labels" | "footer" | "none";
  mismatches: number[];
}

/** A joined paragraph-level piece of a page, before placement. */
export interface Unit {
  pdfPage: number;
  pageEnd?: number;
  role: string;
  structPath: string[];
  text: string;
  cells?: string[][];
  headerRows?: number;
  bannerRows?: number[];
  font: string;
  size: number;
  bbox: Bbox;
  sidebar?: string;
  ocr?: boolean;
  needsReview?: string[];
  noMcid?: boolean;
}
/** A unit with its section path (no entry level yet). `heading` marks units that are themselves path levels. */
export interface Placed extends Unit {
  headings: string[];
  heading?: {
    level: number;
    source: "outline" | "struct" | "styled" | "sidebar";
  };
}
export interface EntryHead {
  name: string;
  type: string;
  level?: string;
  actions?: Glyph[];
  needsReview?: string[];
}
export interface EntryUnit extends Placed {
  entry?: EntryHead;
  entryPath: string[];
} // entryPath = headings incl. entry level

export interface Block {
  id: string;
  book: string;
  headings: string[];
  entry: string;
  kind: BlockKind;
  entryType?: string;
  level?: string;
  actions?: Glyph[];
  traits?: string[];
  variants?: string[];
  page: string | null;
  pdfPage: number;
  pageEnd?: number;
  bbox?: Bbox;
  text?: string;
  cells?: string[][];
  class: Class;
  conf: number;
  basis: string;
  refs?: string[];
  ocr?: boolean;
  needsReview?: string[];
  textSha: string;
  stage: string;
}

export interface ProfileSettings {
  bands: {
    sideTabX: number;
    headerY: number;
    chapterTabY: number;
    footerY: number;
  };
  footerFont?: string;
  sidebarTitleFont?: string;
  styledHeadingFonts?: string[];
  glyphFont?: string;
  glyphMap: Record<string, Glyph | string>;
} // codepoint "U+E002" → glyph token, or replacement text (e.g. "fi")
export interface BookEntry {
  sha256: string;
  id: string;
  title: string;
  kind: SourceKind;
  profile: Profile;
  errataFor?: string[];
  reserved?: string[][];
  mapPages?: number[];
  sheetPages?: number[];
  ocrPages?: number[];
  /** Per-book values merged over the profile's (measured fonts, glyph map, bands). */
  settings?: Partial<ProfileSettings>;
  unregistered?: boolean;
}
export interface BooksConfig {
  books: BookEntry[];
  profiles: Record<Profile, ProfileSettings>;
  entryTypes: string[];
  keepCaps: string[];
  reservedHeadings: string[];
}

export interface Override {
  entry: string;
  textSha: string;
  set: Partial<
    Pick<Block, "kind" | "class" | "entryType" | "level" | "page">
  > & { headings?: string[]; drop?: boolean };
}
export interface BookReport {
  unknownTypes: string[];
  needsReview: number;
  staleOverrides: string[];
  warnings: string[];
}
export interface BookResult {
  blocks: Block[];
  pageMap: PageMap;
  images: string[];
  report: BookReport;
}
export interface BuildContext {
  config: BooksConfig;
  entry: BookEntry;
  settings: ProfileSettings;
  pdfPath: string;
  bookDir: string;
  overrides: Override[];
  run: RunFn;
  tessdata: string;
}
export type ExtractBook = (ctx: BuildContext) => Promise<BookResult>;

export interface ManifestSource {
  id: string;
  title: string;
  kind: SourceKind;
  profile: Profile;
  errataFor?: string[];
  file: string;
  sha256: string;
  pdfPages: number;
  pageMap: PageMap;
  buildKey: string;
  stages: Record<string, number>;
  counts: Record<string, number>;
  needsReview: number;
  unregistered?: boolean;
  unknownTypes: string[];
  staleOverrides: string[];
}
export interface Manifest {
  generated: string;
  sources: ManifestSource[];
  duplicates: { file: string; sameAs: string }[];
  unlinked: string[];
  errors: { file: string; message: string }[];
}
export interface ErrataLink {
  errata: string;
  target: string;
  primary: boolean;
  fuzzy: boolean;
}

export type RunFn = (
  cmd: string,
  argv: string[],
) => Promise<{ code: number; stdout: string; stderr: string }>;
```

`stages.ts`: `export const STAGE_VERSIONS: Record<string, number> = { reader: 1, pages: 1, join: 1, paths: 1, entries: 1, tables: 1, profiles: 1, assemble: 1, classify: 1, overrides: 1, write: 1 }` and `export const STAGE = <first 8 hex of sha256 of JSON.stringify(STAGE_VERSIONS)>` (computed at load). A task that changes a stage's output bumps its number.

## Wave table

Each task runs in its own worktree from the wave's base commit, test-first, and commits once. The main session applies the commits in task order (`git cherry-pick`, or `git apply -3` for patches), then runs the full suite once (serialised). Task 2 commits a throwing stub per module so every task compiles; a task replaces only its own modules' stubs. **No task's tests call a function whose implementation is in its own or a later wave:** such dependencies are parameters (`build`'s `deps`) that tests fill with fakes, or the test uses synthetic inputs instead of upstream stages. End-to-end checks across stages live in J1 (`book.test.ts`), L2 (`cli.test.ts`) and M.

| Wave | Tasks (owned files)                                                                                                                                                                         | Depends on                                                                |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| W0   | 1 living spec (`docs/specs/extraction.md`); 2 scaffold (`types.ts`, `stages.ts`, `spawn.ts`, stubs, `package.json`, `bun.lock`, network test) — main session, in order                      | design                                                                    |
| W1   | A fixture writer (`tools/test/pdf-fixture.ts`); C runner (`config.ts`, `books.yaml`, `outdir.ts`, `runner.ts`, `manifest.ts`, `readme.ts`, `extract.ts`)                                    | W0                                                                        |
| W2   | B reader (`pdf/reader.ts`)                                                                                                                                                                  | A                                                                         |
| W3   | D (`pages.ts`, `geometry.ts`); E (`join.ts`, `glyphs.ts`); F (`outline.ts`, `paths.ts`, `case.ts`)                                                                                          | B                                                                         |
| W4   | G (`entries.ts`); H (`tables.ts`); I1 (`profiles/absalom.ts`, `profiles/web.ts`); I2 (`profiles/scenario.ts`, `profiles/sheet.ts`, `images.ts`, `ocr.ts`); K (`overrides.ts`, `overrides/`) | G: E,F · H: E · I1: D,E · I2: D,E,C · K: W0                               |
| W5   | J1 (`book.ts`, `assemble.ts`, `classify.ts`); J2 (`write/*`, `normalize.ts`)                                                                                                                | W4                                                                        |
| W6a  | L1 (`errata.ts`); L2 (`cli.ts`); L3 (`citations.ts`); M-code (`verify.ts`, `verify.yaml` schema test)                                                                                       | W5 (L2's tests inject a fake `linkErrata` writing a fixed `errata.jsonl`) |
| W6b  | M-run: full real run, `books.yaml` measured values, overrides, `verify.yaml` expectations                                                                                                   | W6a                                                                       |
| W7   | N Claude docs: sf2e-data, telescope, sf2e-schema (docs-only), standard-prompt, memories                                                                                                     | M-run passes                                                              |
| W8   | 99 living spec → implemented, spec-gap-audit, compaction; 100 pre-PR loop                                                                                                                   | W7                                                                        |

Sub-issues (parent #143), Status Ready, Step S7a, Repos as listed: A, B, C, D, E, F, G, H, I1, I2, J1, J2, K, L1, L2, L3, M (sf2e-data); N (sf2e-data, telescope, sf2e-schema); O follow-up (all three, below). Blocked-by as the "Depends on" column.

---

### Task 1: Living spec `docs/specs/extraction.md` (W0, main session)

**Files:** Create `sf2e-data/docs/specs/extraction.md`; Modify `sf2e-data/docs/specs/README.md` only if it lists spec files (it doesn't today; leave it).

- [ ] **Step 1:** Write the file with front matter `status: draft`, `owner: goodmustache`, a one-paragraph intro (what the corpus is, why, that it never leaves `raw/`), and `## Requirements` holding EXTRACT-001…029 as in the table above, each stated normatively from the design sections it names (values, lists, regex, glyph map, page offsets, forbidden strings copied verbatim from the design). Cross-references: DATA-006, DATA-022 as links to `data-pipeline.md`; RELEASE-010 for child envs.
- [ ] **Step 2:** `cd sf2e-data && bun run spec:check` → passes (draft status needs no tests); every requirement ≤800 words (GUARD-014 warns otherwise).
- [ ] **Step 3:** Commit `docs(extraction): living spec for the PDF corpus (draft)`.

### Task 2: Scaffold and contracts (W0, main session)

**Files:** Create `tools/extract/types.ts` (verbatim from Contracts), `tools/extract/stages.ts`, `tools/extract/spawn.ts`, one stub per module in the Module map exporting the signatures from each task's Interfaces block with bodies `throw new Error("not implemented")`, `tools/test/extract/network.test.ts`; Modify `package.json`, `bun.lock`.

**Produces:** `run: RunFn` (spawn, `shell: false`, collects stdout/stderr, resolves `code` — ENOENT resolves `{ code: 127, stderr: "not found" }` rather than rejecting); `childEnv(): Record<string, string>` = `{ PATH, HOME, LANG: "C" }` read by name.

- [ ] **Step 1: Failing tests** in `network.test.ts`:
  - `[EXTRACT-025] no URL under tools/extract/` — walk `tools/extract/**/*.{ts,yaml,md}`, assert no match of `/https?:\/\//`.
  - `[EXTRACT-026] run() passes argv as given and env from scratch` — call `run(process.execPath, ["--no-env-file", "-e", "console.log(JSON.stringify([process.argv.slice(1), Object.keys(process.env).sort()]))", "a b#'é"])`; assert argv tail equals `["a b#'é"]` and env keys ⊆ `["HOME","LANG","PATH", <bun-added keys>]` and excludes any key the test sets on `process.env` beforehand (set `process.env.SF2E_LEAK = "1"` in the test, restore after).
  - `[EXTRACT-026] run() of a missing program resolves code 127`.
  - `[EXTRACT-026] spawn appears only in spawn.ts` — grep `tools/extract/**/*.ts` for `child_process`; only `spawn.ts` matches.
- [ ] **Step 2:** Run `bun --bun vitest run tools/test/extract/network.test.ts` → FAIL (files missing).
- [ ] **Step 3:** Write the files; `package.json`: add `"pdfjs-dist": "6.5.438"` to dependencies, scripts `"extract": "bun tools/extract/extract.ts"`, `"corpus": "bun tools/extract/cli.ts"`, `"extract:verify": "bun tools/extract/verify.ts"`; `DO_NOT_TRACK=1 bun install`.
- [ ] **Step 4:** Test passes; `bun run typecheck`, `bun run lint` pass.
- [ ] **Step 5:** Check `bun.lock` adds only `pdfjs-dist` and its optional deps; note them for legal-check (Task 100). Commit `feat(extract): contracts and scaffold`.

### Task A: Fixture PDF writer (W1)

**Files:** Create `tools/test/pdf-fixture.ts`, `tools/test/extract/pdf-fixture.test.ts`.

**Interfaces — Produces:**

```ts
export type FixtureOp =
  | {
      kind: "text";
      text: string;
      x: number;
      y: number;
      font: "Body" | "Bold" | "Heading" | "Footer" | "Icon";
      size: number;
      mcid?: number;
      eol?: boolean;
    }
  | {
      kind: "artifact";
      text: string;
      x: number;
      y: number;
      font: "Body";
      size: number;
    }
  | { kind: "rect"; x: number; y: number; w: number; h: number };
export interface FixtureStruct {
  role: string;
  mcids?: { page: number; mcid: number }[];
  children?: FixtureStruct[];
}
export interface FixtureOutline {
  title: string;
  page: number;
  children?: FixtureOutline[];
}
export interface FixtureDoc {
  tagged: boolean;
  pages: { width: number; height: number; ops: FixtureOp[] }[];
  struct?: FixtureStruct[];
  outline?: FixtureOutline[];
  pageLabels?: { startPage: number; first: number; prefix?: string }[];
  puaFont?: boolean;
}
export function writePdf(doc: FixtureDoc): Uint8Array;
export function writeFixture(doc: FixtureDoc, name?: string): string; // absolute path in a temp dir removed afterEach
export function taggedBook(): FixtureDoc; // canned book, below
export function untaggedPuaBook(): FixtureDoc;
export function webErrata(): FixtureDoc;
export function scenarioDoc(): FixtureDoc;
```

- Fonts: `Body`=Helvetica, `Bold`=Helvetica-Bold, `Heading`=Helvetica-Bold with BaseFont renamed `FixtureHeading`, `Footer`=Courier (stands in for the footer font), `Icon`=a Type3 font `FixtureIcons` whose five glyphs are filled abstract shapes, codes 1–5 with a ToUnicode CMap to U+E100–U+E104. `puaFont: true` maps Body text through a ToUnicode CMap that emits U+F0041… for ASCII (the absalom shape) and uses U+E000–U+E004/U+0230 for the five icons.
- Writes a correct xref, `/StructTreeRoot` with `/ParentTree`, `/MarkInfo` absent (rule 1 must not depend on it), marked content `/P <</MCID n>> BDC … EMC`, `/Artifact BMC … EMC`, `/Outlines`, `/PageLabels` number tree.
- `taggedBook()` — title "Fixture Manual", id `fixture-manual`; 5 pages of 603×783; invented content; `/PageLabels` printed = PDF − 1 (p1 unlabelled, p2 "1" … p5 "4"); every page from p2 has its footer number (= its label) at y=19 in Footer 10, a running header at y=755 and side-tab text at x=560:
  - p1: TOC page (outline "Contents").
  - p2: chapter title page, alone: styled P "HAZARD APPENDIX" (Heading 24) and nothing else; outlined as "Hazzard Appendix" (typo) nested under "Chapter 2: Playing Along" (top-level rule and outline-wording tests).
  - p3: H1 "LIST OF HAZARDS" (outline child "List of Hazards"); styled-P entry heading `GLOWMOTH SWARM` + two-actions icon + ` CREATURE 3` with two body Ps; styled-P feat `QUICK TINKER` + one-action icon + ` FEAT 2` with a trait line (one-row Table nested in a P with a sibling Span: `UNCOMMON` `LIGHT` `TOOL`) and two-column body text containing a mid-word item split ("tink|ered"), a `hasEOL` after "well-" and a `hasEOL` between "lamp" and "glows", and the words "(see page 3)" in its last body P; a drop cap "T" P + "he lamp…" P; a sidebar `Sect` after the main flow, title P "LAMP SAFETY" in Heading 11, outlined `Sidebar: Lamp Safety`.
  - p4–p5: H2 "LAMP TABLES" (outline child "Lamp Tables" of "Hazzard Appendix", page 4) and a split Table (header row, banner row "Small Lamps", rows 1–3 on p4, rows 4–5 on p5; p5's struct also lists p4's row MCIDs, modelling ghosts).

- [ ] **Step 1: Failing tests** (`pdf-fixture.test.ts`), each opening the written file with `pdftotext`-free checks only (parse via `pdfjs-dist/legacy/build/pdf.mjs` directly, local data paths):
  - `[EXTRACT-029] writes inside the temp dir only` — path starts with `tmpdir()`, file removed after the test.
  - `[EXTRACT-029] tagged book opens with 5 pages, a struct tree on page 3 and the outline titles` — `getStructTree()` non-null; outline titles include `"Sidebar: Lamp Safety"` and `"Hazzard Appendix"`.
  - `[EXTRACT-029] page labels decode to printed = PDF − 1` — `getPageLabels()` page 2 → `"1"`, page 5 → `"4"`.
  - `[EXTRACT-029] icon glyphs decode to U+E100–U+E104` — text content of the entry-heading MCID contains ``.
  - `[EXTRACT-029] untagged PUA book has no struct tree and decodes to U+F0041 for "A"`.
  - `[EXTRACT-029] the Type3 icon procs draw only abstract shapes` — tokenise each CharProc stream: numbers aside, the operators are ⊆ `{d0, d1, re, m, l, h, f}` and the first operator is `d0` or `d1`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS; typecheck + lint. **Step 5:** Commit `test(extract): hand-written PDF fixture writer`.

### Task C: Config, output guard, runner, manifest (W1)

**Files:** Create `tools/extract/config.ts`, `tools/extract/books.yaml`, `tools/extract/outdir.ts`, `tools/extract/runner.ts`, `tools/extract/manifest.ts`, `tools/extract/readme.ts`, `tools/extract/extract.ts`; tests `tools/test/extract/{config,outdir,runner}.test.ts`.

**Interfaces:**

- Consumes: `types.ts`, `run`, `ExtractBook` (fake in tests; real `extractBook` from J1 via stub `book.ts`), `writeBook(dir: string, result: BookResult, entry: BookEntry): Promise<void>` (stub `write/index.ts`, J2), `buildCorpusDb(out: string, manifest: Manifest): Promise<void>` (J2), `linkErrata(out: string, manifest: Manifest): Promise<{ unlinked: string[] }>` (L1), `readOverrides(bookId: string): Override[]` (K).
- Produces:
  - `loadConfig(path?: string): BooksConfig` — throws with the YAML path of the first invalid field; `bookFor(config, sha256, file, pageSize): BookEntry` (registered entry, or unregistered: `id` = slug of filename without extension and without a ` - PZO…` suffix, `title` = filename stem, kind and profile, first match wins: filename contains `Blog` → kind `"blog"`, profile `"web"`; `FAQ` → `"faq"`, `"web"`; `Errata` → `"errata"`, `"web"` (case-insensitive; these get `errataFor` = every registered `core` id, and L1 links an unregistered source by name only, as for FAQ and blog); else `kind` `"supplement"` if path contains `/Supplement/` else `"scenario"` if `/Starfinder Society/` else `"core"`, with profile by page size: `"sheet"` when the PDF has ≤ 4 pages or its first page's area is ≥ 1.5× 603×783, else `"scenario"` for kind scenario, else `"tagged"`; `unregistered: true`); `pageSize` comes from `deps.probe`; `bookSettingsHash(config, entry): string` (sha256 of canonical JSON of entry + its profile settings + `entryTypes` + `keepCaps` + `reservedHeadings`); `slug(text: string): string` (NFKD, strip marks, lowercase, `[^a-z0-9]+`→`-`, trim `-`).
  - `defaultOut(cwd: string, run: RunFn): Promise<string>`; `guardOut(path: string, run: RunFn): Promise<string>` (returns resolved path or throws `refusing --out <path>: <reason>`).
  - `settingsFor(config: BooksConfig, entry: BookEntry): ProfileSettings` (profile settings with `entry.settings` merged over: `bands` and `glyphMap` merged key by key, other fields replaced).
  - `interface BuildDeps { extract: ExtractBook; writeBook: typeof writeBook; buildCorpusDb: typeof buildCorpusDb; linkErrata: typeof linkErrata; readOverrides: typeof readOverrides; overridesHash: typeof overridesHash; probe: (pdf: string) => Promise<{ pages: number; width: number; height: number }> }` and `realDeps(): BuildDeps` (imports J1, J2, L1, K and B's `readPdf(pdf, { pages: [1] })`; used only by `extract.ts`).
  - `build(opts: { pdfs: string; out: string; force: boolean; tessdata: string; config: BooksConfig; run: RunFn; log: (line: string) => void; deps: BuildDeps }): Promise<{ manifest: Manifest; exitCode: 0 | 1 }>`. Runner tests pass fakes for every dep.
- `books.yaml` lists all 20 PDFs by sha256 (compute with `shasum -a 256`), ids: `player-core`, `gm-core`, `alien-core`, `galaxy-guide`, `galactic-ancestries`, `tech-core`, `absalom-station`, `player-core-errata`, `player-core-faq`, `galaxy-guide-errata`, `winter-2025-errata`, `sfs-1-01` … `sfs-1-08` (those present), `character-sheet`, `starship-sheet`, `galaxy-map`; titles from the PDF cover text as the book prints it (e.g. "Starfinder Player Core"); errata `errataFor` (`player-core-errata` → `[player-core]`, `galaxy-guide-errata` → `[galaxy-guide]`, FAQ and blog → all core ids); profile settings for `tagged` with bands `sideTabX: 540/603, headerY: 750/783, chapterTabY: 740/783, footerY: 40/783`; other profiles' bands as placeholders `M-run` measures; `entryTypes` = the 21 TYPEs; `keepCaps` `[SRO, "ZO!", VESK-8, AbadarCorp]`; `reservedHeadings` `[Physical Description, Society, Beliefs]`.

- [ ] **Step 1: Failing tests.**
  - `config.test.ts`: `[EXTRACT-006] books.yaml starts with the CUP header comment`; `[EXTRACT-006] every entry has a 64-hex sha256, unique id and sha`; `[EXTRACT-006] an unknown profile is rejected with its path`; `[EXTRACT-005] an unregistered Society file gets a slug id, kind scenario and profile scenario` (input `Starfinder Society/Starfinder Society Scenario #1-09_ X's Café.pdf`, 20 pages of 603×783 → id `starfinder-society-scenario-1-09-x-s-cafe`); `[EXTRACT-005] an unregistered 1-page or oversized PDF gets profile sheet`; `[EXTRACT-005] an unregistered 2-page "… - Errata (2027-01-01).pdf" gets kind errata and profile web, not sheet`; `[EXTRACT-005] "… Errata - Paizo Blog (…).pdf" gets kind blog`; `[EXTRACT-006] settingsFor deep-merges bands and glyphMap` (book `settings.glyphMap: {"U+E101": "two-actions"}` keeps the profile's other glyph entries; book `bands.footerY` keeps the other three bands); `[EXTRACT-004] the settings hash changes when the book's profile bands change and not when another profile's do`.
  - `outdir.test.ts` (real git in a temp repo built with `git init` and env from `testEnv()`; `.gitignore` = `raw/`): `[EXTRACT-002] raw/corpus that does not exist yet is accepted`; `[EXTRACT-002] docs/x is refused (no raw segment)`; `[EXTRACT-002] raw/ in a repo that does not ignore it is refused`; `[EXTRACT-002] a symlink raw/corpus → outside dir is refused`; `[EXTRACT-002] a path outside any repo is refused`; `[EXTRACT-002] a git failure (run stub returns 128) is a refusal`; `[EXTRACT-001] defaultOut from a linked worktree is <main>/raw/corpus` (`git worktree add`); `[EXTRACT-002] raw/corpus/x.jsonl is ignored in this repo` (run `git check-ignore -q raw/corpus/x.jsonl` in the sf2e-data checkout itself).
  - `runner.test.ts` (fakes for every `BuildDeps` member — `extract` returns one block per book, `writeBook` writes a marker file, `linkErrata`/`buildCorpusDb` record calls, `probe` returns 4 pages of 603×783; PDFs are copies of `writeFixture(taggedBook())` in a temp `pdfs/` dir; `out` is `<temp repo>/raw/corpus`): `[EXTRACT-004] second build skips every book` (fake called 0 times); `[EXTRACT-004] --force rebuilds`; `[EXTRACT-004] changing the book's settings rebuilds only it`; `[EXTRACT-004] changing its overrides rebuilds only it`; `[EXTRACT-005] a renamed copy is listed in duplicates and not built`; `[EXTRACT-005] an unregistered PDF builds with unregistered true`; `[EXTRACT-004] a removed PDF's folder and manifest entry are pruned`; `[EXTRACT-004] linkErrata and buildCorpusDb run on every build, also when all books are skipped`; Review Focus 1 `[EXTRACT-005] a throwing book keeps its old folder, lands in errors, others build, exitCode 1`; Review Focus 2 `[EXTRACT-004] a leftover .tmp-<id>-* folder is removed and the old folder survives`; `[EXTRACT-001] the output folder inside --pdfs is skipped`; `[EXTRACT-001] a symlink to a PDF is read and a symlinked directory is not descended`; `[EXTRACT-003] corpus root holds .gitignore "*\n", README.md with the heuristic sentence, manifest.json`; Review Focus 5 `[EXTRACT-003] manifest.json is replaced by rename` (spy: no write to `manifest.json` path directly).
- [ ] **Step 2:** Run the three files → FAIL. **Step 3:** Implement. Build loop order: guard out → list PDFs (recursive, sorted, `*.pdf` case-insensitive, symlinks to files followed via `stat`, symlinked directories not descended, skip anything under `out`) → sha256 each (streamed) → duplicates → per book: key = sha256(sha256 + JSON(STAGE_VERSIONS) + settingsHash + overridesHash); skip if manifest has the same key and `<id>/` exists; else `extract` into `.tmp-<id>-<rand>/`, `writeBook`, `rename` over `<id>/` (remove old first) → prune → `linkErrata` → `buildCorpusDb` → `README.md` → `manifest.json` (temp + rename). `extract.ts` parses `--pdfs`, `--out`, `--force`, `--tessdata` (default `/opt/homebrew/share/tessdata`), prints one line per book (`built|skipped|error <id>`) and `process.exit(exitCode)`.
- [ ] **Step 4:** PASS; typecheck, lint. **Step 5:** Commit `feat(extract): runner, output guard and manifest`.

### Task B: pdfjs reader (W2)

**Files:** Create `tools/extract/pdf/reader.ts`; test `tools/test/extract/reader.test.ts`.

**Interfaces:** Consumes `writeFixture`, `taggedBook`, `untaggedPuaBook` (A). Produces `readPdf(path: string, opts?: { pages?: number[] }): Promise<RawDoc>`.

- Per page: `getOperatorList()` first (fonts load), then `getTextContent({ includeMarkedContent: true })`, walking `beginMarkedContentProps`/`beginMarkedContent`/`endMarkedContent` as a stack; an item's `mcid` is the nearest enclosing MCID; items inside an `Artifact` tag get `artifact: true`. `font` = `commonObjs.get(fontName).name` (real BaseFont, subset prefix `ABCDEF+` stripped); `size` = `hypot(transform[2], transform[3])`; `x,y` = `transform[4], transform[5]`.
- `struct` = `getStructTree()` mapped to `StructNode` (`role`; `mcids` from content children `id` `p<ref>R_mc<n>` → n, only for `type: "content"`); no branch on MarkInfo.
- `outline` from `getOutline()` with `dest` resolved to 1-based `pdfPage` via `getPageIndex`. `pageLabels` from `getPageLabels()`.
- `sha256` of the file bytes.

- [ ] **Step 1: Failing tests:** `[EXTRACT-008] items carry the nearest ancestor MCID` (fixture entry-heading items share one mcid); `[EXTRACT-008] artifact items are flagged`; `[EXTRACT-008] font names are real BaseFonts after the operator list` (`"FixtureHeading"`, `"FixtureIcons"`); `[EXTRACT-008] struct tree maps roles and mcids` (page 3 root contains roles `H1`, `P`, `Table`, `Sect`); `[EXTRACT-008] the untagged book has no struct and is read anyway`; `[EXTRACT-008] outline nodes resolve to pdf pages`; `[EXTRACT-015] page labels are returned`; `[EXTRACT-025] getDocument options use local paths` (spy the options object: `standardFontDataUrl` and `cMapUrl` start with the repo's `node_modules/pdfjs-dist/`, `isEvalSupported` false); `[EXTRACT-009] text is not NFKC-normalised by pdfjs` (fixture text containing U+00A0 and U+2009 comes back unchanged; `getTextContent` called with `disableNormalization: true`).
- [ ] **Steps 2–5:** FAIL → implement → PASS + typecheck + lint → commit `feat(extract): pdfjs reader`.

### Task D: Printed pages and geometry drop (W3)

**Files:** Create `tools/extract/pages.ts`, `tools/extract/geometry.ts`; tests `tools/test/extract/{pages,geometry}.test.ts`.

**Interfaces:** Consumes `RawDoc`, `RawPage`, `ProfileSettings`, `BookEntry`. Produces:

- `dropGeometry(page: RawPage, settings: ProfileSettings, opts: { map: boolean }): { kept: TextItem[]; footer?: string }` — drops `artifact`, then (unless `map`) items with `x > sideTabX·width`, `y > headerY·height`, `y > chapterTabY·height` (tab text), `y < footerY·height`; before dropping, `footer` = digits-only text of footer-band items in `settings.footerFont` (or any font if unset).
- `pageMap(doc: RawDoc, entry: BookEntry, footers: (string | undefined)[]): PageMap` — `labels` when `pageLabels` has any non-null; else `footer`; `none` for kinds errata/faq/blog. `mismatches` lists PDF pages where label and footer both exist and differ.
- `printedToPdf(map: PageMap, printed: string): number[]` (all PDF pages with that label).

- [ ] **Step 1: Failing tests:** `[EXTRACT-013] side tab, header, chapter tab and footer are dropped on core geometry` (synthetic RawPage 603×783 with items at x=560, y=755, y=744, y=19 and body at (100,400) → only body kept); `[EXTRACT-013] bands scale with page size` (752×970 page with absalom-like settings); `[EXTRACT-013] map pages keep everything but artifacts`; `[EXTRACT-013] footer number is read before it is dropped`; `[EXTRACT-015] labels win and mismatching footers are listed`; `[EXTRACT-015] footer used when no labels`; `[EXTRACT-015] web kinds have no printed pages`; `[EXTRACT-015] printedToPdf maps "1" to 2 in the fixture`; one integration test on `readPdf(writeFixture(taggedBook()))`: page 2 printed `"1"`, footer `"4"` read on p5, `source: "labels"`, `mismatches: []`; a synthetic doc whose p3 footer says `"7"` against label `"2"` → `mismatches: [3]`.
- [ ] **Steps 2–5:** FAIL → implement → PASS → commit `feat(extract): printed pages and geometry bands`.

### Task E: Joining, glyphs, drop caps (W3)

**Files:** Create `tools/extract/join.ts`, `tools/extract/glyphs.ts`; test `tools/test/extract/join.test.ts`.

**Interfaces:** Produces:

- `joinItems(items: TextItem[], settings: ProfileSettings): string` — concatenation with no separator; `" "` items kept; `hasEOL` adds one space unless the text so far ends in `-`, `–`, `—`; control chars (`\p{Cc}` except none) stripped; NFKC applied to codepoints U+FB00–U+FB06 only; glyph codepoints per `settings.glyphMap` become `[<glyph>]` (with one space either side collapsed); replacement-text entries (e.g. `"fi"`) inserted verbatim; runs of spaces collapsed; trimmed.
- `joinPage(page: RawPage, kept: TextItem[], settings: ProfileSettings): Unit[]` — walks `page.struct` in order; each leaf-text role (`P`, `H1`–`H6`, `LI`, `Lbl`, `LBody`, `Caption`, `TOCI`) with MCIDs becomes one Unit whose text joins every kept item with those MCIDs and its inline `Span`/`Em`/`Strong`/`Link` descendants; skips `Table` subtrees (H owns them) but records them as a placeholder Unit `{ role: "Table", text: "" }` in order so H can splice; `structPath` = ancestor roles; `font`/`size` = the first non-space item's; bbox = union. Kept items with no MCID become `noMcid` Units grouped by line (y within 2 pt) in reading order (column by x, then y descending), appended after struct units.
- `mergeDropCaps(units: Unit[]): Unit[]` — a P whose text is 1–2 capitals followed by a P starting lowercase merge into one (`"T" + "he lamp"` → `"The lamp"`).
- `glyphTokens(text: string): Glyph[]` — the glyph tokens in order.

- [ ] **Step 1: Failing tests:** `[EXTRACT-009] mid-word splits join without a space` (`["tink","ered"]` → `"tinkered"`); `[EXTRACT-009] hasEOL adds a space` (`"lamp"+EOL,"glows"` → `"lamp glows"`); `[EXTRACT-009] no space after a line-end hyphen and no dehyphenation` (`"well-"+EOL,"lit"` → `"well-lit"`); `[EXTRACT-009] control chars are stripped and only ligatures get NFKC` (`"ﬁre\u0007"` → `"fire"`; `"①"` stays); `[EXTRACT-009] glyph codepoints become tokens` (`"STEPFEAT 2"` with map U+E101→two-actions → `"STEP [two-actions] FEAT 2"`); `[EXTRACT-009] drop cap merges`; `[EXTRACT-009] a lone capital before a capital-start P does not merge`; `[EXTRACT-008] no-MCID items become units by position`; `[EXTRACT-009] inline Span children join without padding` (fixture trait P with Span); integration on fixture page 3 (via `readPdf` and `dropGeometry` stubbed as "keep non-artifact items", since D is in the same wave): unit list contains `"QUICK TINKER [one-action] FEAT 2"` (fixture map) and the two columns in order.
- [ ] **Steps 2–5:** FAIL → implement → PASS → commit `feat(extract): text joining and glyph tokens`.

### Task F: Outline and path stack (W3)

**Files:** Create `tools/extract/outline.ts`, `tools/extract/paths.ts`, `tools/extract/case.ts`; tests `tools/test/extract/{outline,paths,case}.test.ts`.

**Interfaces:** Produces:

- `normalizeOutline(nodes: OutlineNode[]): OutlineNode[]` — strips `^(Chapter|Appendix)\s+\d+:\s*` and `^(Sidebar|Map|Handout|Chart):\s*` from titles, recording the mark: returns nodes with an added `mark?: "sidebar" | "map" | "handout" | "chart"` (extend via local type `Outlined`); `skipPages(nodes): Set<number>` — PDF pages of nodes titled `Contents`, `Table of Contents`, `Index` through the next sibling's page − 1.
- `titleCase(printed: string, outlineTitle: string | undefined, keepCaps: string[]): string` — outline title if `outlineTitle.replace(/\s+/g,"").toLowerCase() === printed.replace(/\s+/g,"").toLowerCase()` and its letters equal the printed letters case-insensitively; else title case: words lowercased then capitalised; `a an the and but or nor for of to in on at by as` lowercase unless first or last; tokens with a digit or `!`, with no vowel (`[aeiouy]`, case-insensitive), or in `keepCaps` (case-insensitive match, emitted in the list's casing) kept as printed; hyphenated parts each cased; parentheses kept.
- `buildPaths(units: Unit[], outline: OutlineNode[], config: BooksConfig, entry: BookEntry): Placed[]` — walks units across pages keeping a stack:
  1. Outline nodes give structure: entering a node's page with a unit matching it sets the stack to that node's ancestry (titles cased by matching printed units).
  2. Struct `H1`–`H3` and styled-P headings (font in `settings.styledHeadingFonts` or size ≥ 1.4× the page's body-size mode) are matched to an outline node on the same page by `text` compare ignoring case and whitespace; a match takes the node's depth; no match → child of the current outline node, nesting by H level among unmatched headings.
  3. A styled-P chapter/appendix title alone on its page (no other non-heading unit above 20 chars) starts a new top level even when the outline nests it.
  4. Sidebars: an outline `sidebar` node, or a unit with `structPath` containing `Sect` placed after the page's main flow, or first unit in `sidebarTitleFont` → `sidebar` title becomes a level under the current section; following units in that Sect carry `sidebar`.
  5. Units on `skipPages` are dropped.
  6. Stack carries across page breaks.
     Heading units get `heading`, all units get `headings` (cased path).

- [ ] **Step 1: Failing tests:** `case.test.ts`: `[EXTRACT-012] outline casing used when letters match` (`"LIST OF HAZARDS"`, outline `"List of Hazards"` → `"List of Hazards"`); `[EXTRACT-012] typo outline ignored` (`"HAZARD APPENDIX"`, `"Hazzard Appendix"` → `"Hazard Appendix"`); `[EXTRACT-012] small words` (`"THE LAMP OF THE NIGHT"` → `"The Lamp of the Night"`, `"WHAT IT IS FOR"` → `"What It Is For"`); `[EXTRACT-012] kept tokens` (`"SRO REPAIR"` with keepCaps → `"SRO Repair"`, `"ZO! HOUR"` → `"ZO! Hour"`, `"VESK-8 UNIT"` → `"VESK-8 Unit"`, `"MK 2 RIG"` → `"MK 2 Rig"` (no vowel `MK`, digit `2`)); `[EXTRACT-012] parentheses kept` (`"GLOWMOTH (SWARM FORM)"` → `"Glowmoth (Swarm Form)"`). `outline.test.ts`: `[EXTRACT-010] prefixes stripped and marks recorded`; `[EXTRACT-010] TOC and index pages are skipped`. `paths.test.ts` (synthetic `Unit[]` and outline mirroring `taggedBook()`: p2 a lone Heading-24 unit "HAZARD APPENDIX"; p3 `H1` "LIST OF HAZARDS", body units, a `Sect` sidebar with title "LAMP SAFETY"; p4 `H2` "LAMP TABLES"; outline as in Task A): `[EXTRACT-010] an H1 placed by outline match, not by its level` (unit with role `H1` matching a depth-2 node gets depth 2); `[EXTRACT-010] the appendix with its own title page is a new top level` → body under `["Hazard Appendix", "List of Hazards"]`; `[EXTRACT-010] sidebar title becomes a level under the current section` → `["Hazard Appendix","List of Hazards","Lamp Safety"]` for sidebar body; `[EXTRACT-010] structural sidebar without outline node` (same fixture with the `Sidebar:` outline node removed → same path); `[EXTRACT-010] path carries over a page break`; `[EXTRACT-010] outline wording is never used` (no path level equals `"Hazzard Appendix"`).
- [ ] **Steps 2–5:** FAIL → implement → PASS → commit `feat(extract): outline and heading path stack`.

### Task G: Entry headings and dedupe (W4)

**Files:** Create `tools/extract/entries.ts`; test `tools/test/extract/entries.test.ts`.

**Interfaces:** Consumes `Placed[]` (F), `glyphTokens` (E), `titleCase` (F). Produces:

- `parseEntryHeading(text: string, types: string[]): EntryHead | undefined` — a literal pattern `^(?<head>.+?)\s*(?<level>[–−-]?\d+\+?)$`, then: strip trailing glyph tokens (and an optional `TO [glyph]`) from `head` after finding TYPE; TYPE = the longest member of `types` that is a suffix of the glyph-free `head` (so the name may run into TYPE with no space: `GLOWMOTHMACHINECREATURE` → name `GLOWMOTHMACHINE`, type `CREATURE`); glyph tokens between name and TYPE → `actions`; no TYPE suffix → not an entry; `level` keeps `n+` and normalises `–`/`−` to `-`; glyphs → `actions`; a stray `[` before a glyph token adds `needsReview: ["stray-bracket"]`; scenario forms `^EVENT\s+(\d+):\s*(.+?)\s+(?:DC\s*\d+\s+)?DIFFICULTY…` → type `EVENT`, and `^(.+?)\s+OBSTACLE\s+(\d+)$` → type `OBSTACLE`.
- `unknownTypeHeading(text: string, types: string[]): string | undefined` — styled text `^…\s+([A-Z]{3,})\s+\d+\+?$` whose WORD is not in `types` and not a level band.
- `assignEntries(units: Placed[], config: BooksConfig): { units: EntryUnit[]; unknownTypes: string[] }` — heading-styled units (struct H or styled P) that parse become entries; the entry name, title-cased, is appended to `headings` as `entryPath`; following units until the next heading at the same or higher level or next entry belong to it; exclusions: level bands `^\d+(ST|ND|RD|TH) LEVEL$`; class-feature suffix `^(.+?)\s+(\d+)(ST|ND|RD|TH)$` → heading level stays a section heading with `level` set and suffix stripped; inline bold runs inside a P are never entries; captions (`role: "Caption"`) never; dedupe for types `CREATURE, STARSHIP, HAZARD, VEHICLE`: if the last section level and the entry name (case-insensitive, whitespace-collapsed) are prefix-related, replace that level with the entry name; an intervening H3 blocks the merge.

- [ ] **Step 1: Failing tests:** `[EXTRACT-011] parses name, glyphs, type and level` (`"QUICK TINKER [one-action] FEAT 2"` → `{ name: "QUICK TINKER", type: "FEAT", level: "2", actions: ["one-action"] }`); `[EXTRACT-011] name runs into type` (`"GLOWMOTHMACHINECREATURE 9"` with types incl. CREATURE → name `"GLOWMOTHMACHINE"`); `[EXTRACT-011] negative and plus levels` (`"DUST MOTE CREATURE –1"` → level `"-1"`; `"LAMP FEAT 4+"` → `"4+"`); `[EXTRACT-011] TO glyph range` (`"RELIGHT [one-action] TO [three-actions] SPELL 1"` → actions `["one-action","three-actions"]`); `[EXTRACT-011] stray bracket flagged` (`"PAUSE [ [free-action] FEAT 1"` → needsReview `["stray-bracket"]`, name `"PAUSE"`); `[EXTRACT-011] scenario event and obstacle`; `[EXTRACT-011] level band and class-feature suffix are not entries` (`"5TH LEVEL"` → undefined; `"BRIGHT TONGUE 19TH"` section, level `"19"`); `[EXTRACT-011] unknown TYPE reported` (`"LANTERN GADGET 3"` → `"GADGET"` in `unknownTypes`, body not merged into previous entry: it starts a section); `[EXTRACT-011] creature dedupes with H2 prefix both ways` (H2 `"GLOWMOTH (LAMP MOTH)"` + entry `"GLOWMOTH"` → one level `"Glowmoth"`; H2 `"KITEFIN"` + `"KITEFIN ELDER"` → `"Kitefin Elder"`); `[EXTRACT-011] feats never dedupe` (H1 `"KNIGHT OF THE LAMP"` + feat `"KNIGHT OF THE LAMP DEDICATION"` → two levels); `[EXTRACT-011] intervening H3 blocks dedupe`; fixture integration: `GLOWMOTH SWARM` entryPath `["Hazard Appendix","List of Hazards","Glowmoth Swarm"]`.
- [ ] **Steps 2–5:** FAIL → implement → PASS → commit `feat(extract): entry headings`.

### Task H: Tables and trait lines (W4)

**Files:** Create `tools/extract/tables.ts`; test `tools/test/extract/tables.test.ts`.

**Interfaces:** Consumes `joinItems` (E). Produces:

- `pageTables(page: RawPage, kept: TextItem[], settings: ProfileSettings): Unit[]` — each `Table` struct node in order → Unit `{ role: "Table", cells, headerRows, bannerRows }`; rows from `TR` with `TH`/`TD` children (cell text via `joinItems` over that cell's MCIDs); a row is kept only if at least one of its MCIDs has a kept item on this page (de-ghost); a row whose single cell spans the table (one cell where others have >1) is a banner (index in `bannerRows`); a one-row table whose cells are all uppercase words ≤3 tokens, or nested under a `P`, becomes `{ role: "TraitLine", text: cells.join(" ") }`.
- `mergeTables(units: Unit[]): Unit[]` — a Table at the end of a page's flow followed by a Table at the start of the next page's flow with the same column count and (if present) equal header row merges; `pageEnd` set.
- `spliceTables(joined: Unit[], tables: Unit[]): Unit[]` — replaces E's `Table` placeholders in order.

- [ ] **Step 1: Failing tests:** `[EXTRACT-014] cells from TR/TH/TD`; `[EXTRACT-014] ghost rows from the previous page are dropped` (fixture p5 has 2 rows, not 5); `[EXTRACT-014] split table merges across pages with pageEnd` (header + banner + 5 rows, pdfPage 4, pageEnd 5); `[EXTRACT-014] banner row kept as group label` (`"Small Lamps"`); `[EXTRACT-014] trait line nested in a P is split out` (fixture p3 → `TraitLine` text `"UNCOMMON LIGHT TOOL"`); `[EXTRACT-014] different column counts never merge`.
- [ ] **Steps 2–5:** FAIL → implement → PASS → commit `feat(extract): tables and trait lines`.

### Task I1: Profiles `absalom` and `web` (W4)

**Files:** Create `tools/extract/profiles/absalom.ts`, `tools/extract/profiles/web.ts`; tests `tools/test/extract/{absalom,web}.test.ts`.

**Interfaces:** Consumes `RawDoc`, `dropGeometry`, `joinItems`. Produces:

- `absalomUnits(doc: RawDoc, settings: ProfileSettings): Unit[]` — U+F0020–U+F007E → ASCII (code − 0xF0000) before joining; the absalom glyph map `{ "U+0230": "one-action", "U+E002": "two-actions", "U+E001": "three-actions", "U+E003": "free-action", "U+E004": "reaction", "U+E000": "fi" }` (lives in `books.yaml` profile `absalom`); lines grouped by y (2 pt), paragraphs by gap > 1.5× line height or column change (x jump > 25% of width); per page, body size = mode of item sizes weighted by character count; a line with size ≥ 1.25× body is a heading, levels by size rank on the page (largest = 1), every heading unit `role: "H<n>"` and `needsReview: ["absalom-heading"]`; "AG" date tokens like `4722 ag` upper-cased to `AG`.
- `webUnits(doc: RawDoc, entry: BookEntry, settings: ProfileSettings): Unit[]` — H1/H2 struct headings as headings; errata kind: each `LI` with `Lbl`+`LBody`/`P` → one Unit `role: "ErrataItem"`; faq kind: a paragraph in the question font (`settings.styledHeadingFonts[0]`) starts a `FaqItem` that absorbs the following answer paragraphs until the next question or heading.

- [ ] **Step 1: Failing tests** (fixtures `untaggedPuaBook()`, `webErrata()`): `[EXTRACT-016] PUA text maps to ASCII`; `[EXTRACT-016] glyph map gives the five tokens and fi`; `[EXTRACT-016] headings by size relative to the page's body mode, all needsReview`; `[EXTRACT-016] two columns stay separate paragraphs`; `[EXTRACT-018] each L>LI>Lbl+P is one errata item with its "(page 12)" text`; `[EXTRACT-018] FAQ question + answers are one item`.
- [ ] **Steps 2–5:** FAIL → implement → PASS → commit `feat(extract): absalom and web profiles`.

### Task I2: Profiles `scenario`, `sheet`/`map`, page images, OCR (W4)

**Files:** Create `tools/extract/profiles/scenario.ts`, `tools/extract/profiles/sheet.ts`, `tools/extract/images.ts`, `tools/extract/ocr.ts`; tests `tools/test/extract/{scenario,sheet,ocr}.test.ts`.

**Interfaces:** Consumes `run` (stubbed in tests), `RawDoc`, `Unit`. Produces:

- `renderPage(pdfPath: string, pdfPage: number, outPng: string, run: RunFn): Promise<boolean>` — `pdftoppm -r 150 -png -f N -l N -singlefile <pdf> <outPng without .png>`; false (not throw) on non-zero code.
- `ocrPage(png: string, tessdata: string, run: RunFn): Promise<string | undefined>` — `tesseract <png> stdout --tessdata-dir <tessdata> -l eng`; undefined on failure. `tessdata` default `/opt/homebrew/share/tessdata`, overridable by `--tessdata` on `extract`.
- `scenarioAdjust(units: Unit[], doc: RawDoc): Unit[]` — pages whose units contain `CHRONICLE SHEET` (case-insensitive) become `role: "Form"`; the page whose first heading is `ORC Notice` (case-insensitive) → `role: "Boilerplate"`; units following an `Read-Aloud`-styled box (boxed `Sect` in the scenario's read-aloud font, profile setting) → `role: "Flavor"`.
- `ocrPages(doc: RawDoc, entry: BookEntry, ctx: { pdfPath: string; imgDir: string; tessdata: string; run: RunFn }): Promise<Unit[]>` — pages with no text items, or listed in `entry.ocrPages`: render, OCR, one Unit per paragraph with `ocr: true`; when either program fails, one Unit `{ text: "", needsReview: ["ocr-unavailable"] }`.
- `sheetUnits(doc: RawDoc, entry: BookEntry, ctx): Promise<{ units: Unit[]; images: string[] }>` — map/sheet pages (whole doc for `sheet`/`map` profiles; `entry.mapPages`/`sheetPages`; outline `map`/`chart` marks; page area ≥ 1.5× the book's median): render image; labels = joined text items de-duplicated (a string repeated at the same position, or doubled `"AA"`-style where the string is two equal halves, collapsed), `role: "MapLabel"`.
- `iconRunFlag(units: Unit[]): Unit[]` — a unit whose text has two adjacent glyph tokens gets `needsReview: ["icon-run"]`.

- [ ] **Step 1: Failing tests:** `[EXTRACT-026] renderPage passes the PDF path as one argv element` (stub records argv; path `"/tmp/a b/#1-01_ X's.pdf"`); `[EXTRACT-017] ocr argv uses --tessdata-dir and never a URL`; `[EXTRACT-026] missing tesseract flags ocr-unavailable and continues` (stub returns 127); `[EXTRACT-017] OCR text units carry ocr true`; `[EXTRACT-017] Chronicle Sheet page becomes form units, ORC Notice page boilerplate`; `[EXTRACT-019] doubled labels collapse` (`"LampLamp"` → `"Lamp"`, two identical labels at same xy → one); `[EXTRACT-019] map page chosen by outline Map: mark and by size`; `[EXTRACT-019] two icons in a row flagged`.
- [ ] **Steps 2–5:** FAIL → implement → PASS → commit `feat(extract): scenario, sheet and map profiles with OCR`.

### Task J1: Book pipeline, assembly, classification (W5)

**Files:** Create `tools/extract/book.ts`, `tools/extract/assemble.ts`, `tools/extract/classify.ts`; tests `tools/test/extract/{book,assemble,classify}.test.ts`.

**Interfaces:** Consumes everything in W1–W4 (incl. K's `applyOverrides`) and `ctx.settings` (from C's `settingsFor`). Produces:

- `extractBook: ExtractBook` — `readPdf` → per page `dropGeometry` (map pages exempt) → profile branch: `tagged`/`scenario`: `joinPage` + `pageTables` + `spliceTables` → `mergeDropCaps` → `mergeTables` → (`scenario`: `scenarioAdjust`, `ocrPages`) ; `absalom`: `absalomUnits`; `web`: `webUnits`; `sheet`/`map`: `sheetUnits` → `buildPaths` (skipped for `sheet`/`map`, whose units get `[<page label or "Page N">]`) → `assignEntries` → `iconRunFlag` → `assemble` → `classify` each → `applyOverrides` → `BookResult` with `pageMap` and report.
- `assemble(units: EntryUnit[], entry: BookEntry, pageMap: PageMap): Block[]` — kind: heading units → `heading`; `TraitLine` → `trait-line` (fills the entry's `traits` from its text, split on whitespace runs between cells); `Table` → `table`; `LI` → `list`; `sidebar` set → `sidebar`; text starting `Critical Success`, `Success`, `Failure`, `Critical Failure` followed by space → `outcome`; body units of a stat-block type entry → `stat-block`; `ErrataItem` → `errata-item`; `FaqItem` → `faq-item`; `Form` → `form`; `MapLabel` → `map-label`; `Boilerplate` → `boilerplate`; `Flavor` → `flavor`; else `rules`. Entry id: `bookId + "/" + slugs(entryPath).join("/")`; for a path whose last level did not come from the outline, append `@p<printed>` (or `@pdf<n>` when printed is null), and on a same-page clash `-<k>` by reading order (k from 2). Block id: `<entry>#<kind>-<n>`, n = 1-based ordinal of that kind within the entry. `variants`: lines inside an ITEM/UPGRADE/AUGMENTATION entry matching `^(TYPE|GRADE)\b|^[A-Z][a-z]+ (?:item|grade) \d+` (heuristic). `refs`: for each `page N` / `pages N–M` / `(page N)` in a block's text, the entry (or section) ids of every `heading` block on that printed page of the same book, entries and section headings alike (none on web kinds). `textSha`: hex sha256 of `text` or `JSON.stringify(cells)`. `stage`: `STAGE`. `page`: `pageMap.printed[pdfPage-1]`.
- `classify(block: Block, ctx: { entry: BookEntry; config: BooksConfig; inEntry: boolean; scenario: boolean }): Pick<Block, "class" | "conf" | "basis">` — in order: `stat-block|trait-line|table` (outside scenario outcome rule) → orc 0.9 `kind`; `outcome` → scenario and not in a stat block: mixed 0.5 `scenario-outcome`, else orc 0.9; block in a TYPE-n entry → orc 0.8 `entry` (overrides reserved); `boilerplate` → unknown 0.3 `boilerplate`; heading path under a `entry.reserved` prefix or containing a `reservedHeadings` level → reserved 0.7 `reserved-section`; scenario `flavor` or scenario non-entry rules → reserved 0.6 `scenario-narrative`; `errata-item|faq-item` → mixed 0.5 `errata`; else unknown 0.3 `default`. Never reads italics.

- [ ] **Step 1: Failing tests:** `assemble.test.ts`: `[EXTRACT-007] block id is entry + kind ordinal` (synthetic units: the CREATURE entry's second body unit → `"fixture-manual/hazard-appendix/list-of-hazards/glowmoth-swarm@p2#stat-block-2"`; the FEAT entry's first body paragraph → `"fixture-manual/hazard-appendix/list-of-hazards/quick-tinker@p2#rules-1"`; the outline-backed section heading → `"fixture-manual/hazard-appendix/list-of-hazards#heading-1"`); `[EXTRACT-007] a heading not in the outline gets @p<printed>`; `[EXTRACT-007] a same-page clash adds -2 by reading order`; `[EXTRACT-007] adding a block in one entry renumbers only that entry`; `[EXTRACT-007] null printed page gives @pdf<n>`; kind mapping table test (one case per kind); `[EXTRACT-007] textSha is sha256 of text`. `classify.test.ts`: `[EXTRACT-020]` one test per rule above, incl. `entry overrides reserved section` and `scenario outcome is mixed outside stat blocks`. `book.test.ts` (real stages, all merged by W4): `[EXTRACT-010] the fixture book end to end` — `extractBook` on `taggedBook()` yields the Glowmoth Swarm entry with `actions: ["two-actions"]`, `page: "2"`, `pdfPage: 3`, headings `["Hazard Appendix","List of Hazards","Glowmoth Swarm"]`, sidebar block `kind: "sidebar"` under `["Hazard Appendix","List of Hazards","Lamp Safety"]`; `[EXTRACT-014] … a merged table with pageEnd 5`; `[EXTRACT-013] … no block text contains the side-tab or header strings`; `[EXTRACT-016] untaggedPuaBook() through absalom yields needsReview headings`; `[EXTRACT-007] refs resolve "(see page 3)" in the Quick Tinker body to the Lamp Tables section id` (`refs` = `["fixture-manual/hazard-appendix/lamp-tables"]`).
- [ ] **Steps 2–5:** FAIL → implement → PASS → commit `feat(extract): book pipeline, blocks and classification`.

### Task J2: Writers and corpus database (W5)

**Files:** Create `tools/extract/write/index.ts`, `write/jsonl.ts`, `write/markdown.ts`, `write/toc.ts`, `write/sqlite.ts`, `tools/extract/normalize.ts`; tests `tools/test/extract/{writers,sqlite}.test.ts`.

**Interfaces:** Consumes `Block`, `BookResult`, `Manifest`, `ErrataLink`. Produces:

- `writeBook(dir: string, result: BookResult, entry: BookEntry): Promise<void>` — `blocks.jsonl` (one JSON object per line, field order as in the `Block` type), section `.md` files, `toc.md`; returns nothing; also records each block's `file:line` in `dir/lines.json` (`{ [blockId]: [file, line] }`) for sqlite.
- Markdown: files split at the top path level; a file over 32 000 characters splits at the second level. File name `NN-<slug>.md` (NN two-digit order). Per entry: `### <entry name>` then `<!-- id=<entry> p=<page> pdf=<pdfPage> type=<entryType> traits=<a,b> class=<class> -->`; headings above entry level as `#`/`##`; each block one line (paragraph text unchanged; glyph tokens already `[…]`); tables as Markdown tables (`|` in a cell written as `\|` via `cell.split("|").join(PIPE_ESCAPE)` with a module constant, per DATA-021, banner rows as a row with the label in the first cell and empty others).
- `toc.md`: indented list `- <heading> — p<page> (pdf <n>) <entry id> <file>`.
- `normalizeForSearch(text: string): string` — curly quotes → straight, `–—−` → `-`, NBSP → space, collapse whitespace, lowercase.
- `buildCorpusDb(out: string, manifest: Manifest): Promise<void>` — writes `corpus.sqlite.tmp`, renames to `corpus.sqlite`. Tables: `blocks(id TEXT PRIMARY KEY, book TEXT, title TEXT, entry TEXT, kind TEXT, page TEXT, pdf_page INTEGER, headings TEXT, class TEXT, needs_review INTEGER, file TEXT, line INTEGER)`; `blocks_fts` = `fts5(id UNINDEXED, text, tokenize = 'unicode61 remove_diacritics 2')` over `normalizeForSearch(text or cells joined)`; `entries(id TEXT PRIMARY KEY, book TEXT, name TEXT, aliases TEXT, headings TEXT, page TEXT, file TEXT, line INTEGER)` (aliases: the name with parenthetical removed, and the parenthetical alone); `errata(errata TEXT, target TEXT, "primary" INTEGER, fuzzy INTEGER)` from `errata.jsonl`; `books(id, title, kind, file)`.

- [ ] **Step 1: Failing tests:** `[EXTRACT-022] blocks.jsonl has one parseable block per line in order`; `[EXTRACT-022] markdown has one paragraph per line so a phrase split across PDF lines is one line` (block text `"lamp glows"` from two items appears on one line); `[EXTRACT-022] entry comment line carries id, p, pdf, type, traits, class`; `[EXTRACT-022] tables render as Markdown with escaped pipes`; `[EXTRACT-022] a long section splits at level two`; `[EXTRACT-022] toc lists pages and files`; `[EXTRACT-022] FTS finds a phrase across a former line break and ignores curly quotes` (`SELECT id FROM blocks_fts WHERE blocks_fts MATCH '"lamp glows"'`); `[EXTRACT-022] entries table has aliases for parenthetical names`; Review Focus 5 `[EXTRACT-022] corpus.sqlite is replaced by rename` (open a reader on the old db, rebuild, old handle still reads old rows; new open reads new).
- [ ] **Steps 2–5:** FAIL → implement → PASS → commit `feat(extract): corpus writers and sqlite`.

### Task K: Overrides (W4)

**Files:** Create `tools/extract/overrides.ts`, `tools/extract/overrides/README.md` (format, the header comment rule); test `tools/test/extract/overrides.test.ts`.

**Interfaces:** Produces:

- `readOverrides(bookId: string, dir?: string): Override[]` — reads `overrides/<bookId>.yaml` (absent → `[]`); validates: top-level header comment present; each item has `entry` (id), `textSha` (4–64 hex), `set` with only `kind` (BlockKind), `class` (Class), `entryType` (one of `entryTypes`), `level` (`^-?\d+\+?$`), `page` (`^\d+$` or null), `headings` (strings), `drop` (boolean); every string ≤80 chars and not matching `/[.;!?](\s|$)/`; throws with file and index.
- `overridesHash(bookId: string, dir?: string): string` (sha256 of file bytes, `""` when absent).
- `applyOverrides(blocks: Block[], overrides: Override[]): { blocks: Block[]; stale: string[] }` — match by `block.entry === o.entry && block.textSha.startsWith(o.textSha)`; `headings` replaces the path (and regenerates nothing else); `drop` removes; unmatched overrides → `stale` as `"<entry> <textSha>"`.

- [ ] **Step 1: Failing tests:** `[EXTRACT-021] a valid file applies kind and headings`; `[EXTRACT-021] match survives renumbering within the entry` (block id changes `#rules-2` → `#rules-3`, override still applies); `[EXTRACT-021] stale override reported`; `[EXTRACT-021] a string over 80 chars is rejected`; `[EXTRACT-021] sentence punctuation rejected` (`"Fix this. Now"`); `[EXTRACT-021] unknown field rejected` (`set.text`); `[EXTRACT-021] missing header comment rejected`; `[EXTRACT-021] every committed overrides file is valid` (globs `tools/extract/overrides/*.yaml`).
- [ ] **Steps 2–5:** FAIL → implement → PASS → commit `feat(extract): overrides`.

### Task L1: Errata and FAQ linking (W6a)

**Files:** Create `tools/extract/errata.ts`; test `tools/test/extract/errata.test.ts`.

**Interfaces:** Produces:

- `firstPageRef(text: string): { from: number; to: number } | undefined` — first `\(page (\d+)\)` or `pages? (\d+)(?:[–-](\d+))?`.
- `linkItems(items: Block[], targets: Map<string, { entry: BookEntry; blocks: Block[]; pageMap: PageMap }>, errataFor: string[]): { links: ErrataLink[]; unlinked: string[] }` — for errata kind: candidate targets = heading-bearing blocks (`kind: "heading"` and entry first blocks) on the PDF pages `printedToPdf` gives for the page range in each `errataFor` book; candidate name = last path level with any class-feature level suffix stripped; normalise item and names (lowercase, curly → straight quotes, collapse whitespace); exact match = name occurs in item; if none, fuzzy: names ≥6 letters where each word of the name matches an item word within edit distance 1 → `fuzzy: true` and the errata block gets `needsReview: ["fuzzy-link"]` recorded in the link only; several matches → earliest position in the item is `primary`, rest secondary; none → `unlinked` (errata block id). FAQ/blog kind, and any unregistered source: no page filter, candidates = every entry name in `errataFor` books, name ≥4 letters, exact only.
- `linkErrata(out: string, manifest: Manifest): Promise<{ unlinked: string[] }>` — reads each book's `blocks.jsonl`, writes `errata.jsonl` (temp + rename).

- [ ] **Step 1: Failing tests:** `[EXTRACT-023] first page ref wins` (`"(page 12) … see page 40"` → 12); `[EXTRACT-023] page range`; `[EXTRACT-023] links to an entry on the converted PDF page`; `[EXTRACT-023] links to a section heading and to a class feature with its level stripped`; `[EXTRACT-023] earliest-named match is primary`; `[EXTRACT-023] fuzzy one-edit match on a 6+ letter name is flagged` (`"Glowmoht"` → Glowmoth, fuzzy true); `[EXTRACT-023] 5-letter names never fuzzy-match`; `[EXTRACT-023] no match goes to unlinked`; `[EXTRACT-023] FAQ links by name across books`; `[EXTRACT-023] an unregistered errata source links by name only, ignoring its page refs`; `[EXTRACT-023] links are written to errata.jsonl, not blocks.jsonl`.
- [ ] **Steps 2–5:** FAIL → implement → PASS → commit `feat(extract): errata and FAQ linking`.

### Task L2: `corpus` CLI (W6a)

**Files:** Create `tools/extract/cli.ts`; test `tools/test/extract/cli.test.ts`.

**Interfaces:** Consumes `corpus.sqlite` (J2 schema), `errata.jsonl`, `defaultOut`. Produces `main(argv: string[], io: { out: (s: string) => void; corpus?: string }): Promise<number>` and the bin.

- `find <name>`: entries by name/alias (case-insensitive exact, then prefix, then FTS on name), each printed as: `Rules: <title> › <headings joined " › ">`, then `p<page> (pdf <n>) <file>:<line> class=<class>`, then the warning line `Reserved or unclassified: read, never paste` when class ∈ {reserved, mixed, unknown}, then the entry's block texts, then `errata: <id> [primary|secondary][ fuzzy]` lines.
- `grep <phrase>`: FTS `MATCH` with the phrase quoted after `normalizeForSearch`; prints `<id> p<page> class=<class>` + the warning when applicable + text, max 20 (`--limit`).
- `show <id>` (block or entry id), `page <book> <printed>` (all blocks on that printed page), `cite <id>` (only the `Rules:` line and `p<page>`), `errata <id>` (links for an entry or errata item, both directions). `--json` prints the rows as JSON. Missing corpus → `corpus not built: run bun run extract` exit 1.

- [ ] **Step 1: Failing tests** (build a corpus from the fixture via `build()` with `realDeps()` except `linkErrata`, replaced by a fake that writes a fixed `errata.jsonl` linking an invented errata block to the Glowmoth Swarm entry; output in a temp git repo's `raw/corpus`): `[EXTRACT-024] find prints the Rules line, page, file:line and class` (`"Rules: Fixture Manual › Hazard Appendix › List of Hazards › Glowmoth Swarm"`); `[EXTRACT-024] reserved/mixed/unknown text is preceded by the warning line` and orc is not; `[EXTRACT-024] grep finds a phrase split across PDF lines`; `[EXTRACT-024] cite prints one Rules line and the page`; `[EXTRACT-024] page lists blocks by printed page`; `[EXTRACT-024] errata shows links both ways`; `[EXTRACT-024] --json parses`; `[EXTRACT-024] missing corpus exits 1 with the hint`.
- [ ] **Steps 2–5:** FAIL → implement → PASS → commit `feat(extract): corpus query CLI`.

### Task L3: `check-citations` (W6a)

**Files:** Create `tools/extract/citations.ts`; wire as `corpus check-citations` in `cli.ts` via a one-line dispatch the main session merges (L2 owns `cli.ts`; L3 exports `checkCitations` and its test calls it directly); test `tools/test/extract/citations.test.ts`.

**Interfaces:** Produces `findCitations(file: string, text: string): { file: string; line: number; book: string; headings: string[] }[]` and `checkCitations(paths: string[], db: DatabaseSync): { ok: number; problems: { file: string; line: number; citation: string; reason: "unknown-book" | "no-path" | "case"; suggestion?: string }[] }`.

- `Rules: <book> › <h> › …` anywhere in a line (comments in any language, Markdown, YAML); proto options `rules: { book: "<b>" headings: [ "<h>", … ] }` across lines (whitespace and commas tolerant). Directories recurse over `*.{ts,mjs,js,md,yaml,yml,proto}`, skipping `node_modules`, `gen`, `dist`, `raw`.
- A citation is OK when some entries/blocks row of a book with that title has `headings` equal to the cited headings; `case` when equal ignoring case; `no-path` otherwise, with `suggestion` = the corpus path whose last level equals the cited last level (case-insensitive), if unique. CLI prints `<file>:<line> <reason> <citation>[ → <suggestion>]`, exit 1 if any problem.

- [ ] **Step 1: Failing tests:** `[EXTRACT-027] finds Rules lines in TS comments and Markdown`; `[EXTRACT-027] finds multi-line proto rules options`; `[EXTRACT-027] a full every-level path is ok`; `[EXTRACT-027] a level-skipping path is no-path with the full path suggested` (`Rules: Fixture Manual › Hazard Appendix › Glowmoth Swarm` → suggestion with `List of Hazards`); `[EXTRACT-027] case-only difference reported as case`; `[EXTRACT-027] unknown book`.
- [ ] **Steps 2–5:** FAIL → implement → PASS → commit `feat(extract): check-citations`.

### Task M: Full real run and `extract:verify` (W6a code, W6b run)

**Files:** Create `tools/extract/verify.ts`, `tools/extract/verify.yaml`, test `tools/test/extract/verify.test.ts`; Modify (W6b) `tools/extract/books.yaml` (measured profile values, glyph maps, page lists, reserved prefixes), `tools/extract/overrides/*.yaml`; gitignored `raw/verify/text.yaml`.

**Interfaces:** Produces `verify(corpus: string, expectations: Expectation[], text?: TextExpectation[]): { passed: number; failures: string[] }` with

```ts
interface Expectation {
  name: string;
  book: string;
  find?: string;
  id?: string;
  headings?: string[];
  page?: string;
  pdfPage?: number;
  kind?: BlockKind;
  actions?: Glyph[];
  textSha?: string /* prefix */;
  erratum?: string /* errata entry id linked */;
  ocr?: true;
  image?: true;
}
interface TextExpectation {
  name: string;
  id: string;
  contains: string[];
} // raw/verify only
```

- [ ] **Step 1 (W6a): failing tests:** `[EXTRACT-028] verify.yaml holds only allowed keys` (schema: keys above; no `text`/`contains` keys; every string ≤120 chars and no sentence punctuation outside heading strings); `[EXTRACT-028] verify reports a wrong page as a failure`; `[EXTRACT-028] text expectations are read only from raw/verify/`; `[EXTRACT-028] exit code 1 on any failure` (fixture corpus).
- [ ] **Step 2 (W6a):** FAIL → implement `verify.ts` (bin: `--corpus` default `defaultOut`, reads `verify.yaml` and, if present, `raw/verify/text.yaml`) → PASS → commit `feat(extract): extract:verify`.
- [ ] **Step 3 (W6b, after L1–L3 merge):** `bun run extract --force` on the real folder. Measure and commit to `books.yaml` (profile settings, and per-book values in each entry's `settings`): the tagged books' glyph font and codepoints (render the first entry heading with an icon per book via `pdftoppm` into the scratchpad and compare), footer font, styled heading fonts and sidebar-title fonts per book, absalom and scenario bands, map/sheet/ocr page lists (Tech p169, 171, 261–262; GG p178–179; #1-06 p2, p13; #1-05 p14), reserved prefixes (GM Core chapter 3, GG port descriptions, scenario narrative sections). Rerun until the build report lists no unknown TYPE that is a real entry type and no unexpected errors.
- [ ] **Step 4 (W6b):** Write `verify.yaml` expectations for every page the design lists (Off-Guard; a Vesk ancestry feat and its Player Core errata link; errata linked to Silver Tongue and to a deity entry; a ritual and a crystal entry; a spell with an icon; a feat split across pages; an Alien Core creature and the heading whose level runs into the name; a versatile heritage; a starship; an item with variants; a split GM Core table; a sidebar; a Galaxy Guide settlement; Absalom Station three-action ability; a Society event and an obstacle; an OCR'd page; a map page). For each: look it up with `bun run corpus find`, open the page image (`pdftoppm` to the scratchpad), and confirm heading path (every level, title case), printed page, joined text and glyphs by eye; record ids, paths, pages, kinds, glyphs and `textSha` prefixes only. Put phrase checks in `raw/verify/text.yaml`.
- [ ] **Step 5 (W6b):** Acceptance, all in one run log saved to `.superpowers/sdd/…/m-run.md` (no book text in it):
  - `bun run extract:verify` → 0 failures.
  - manifest has all 20 sources; `errors` empty; second `bun run extract` → every book `skipped`.
  - In a separate output `--out raw/corpus-check` (ignored, so the real corpus is never pruned or polluted) and `--pdfs` a scratchpad folder holding symlinks to two real PDFs plus a renamed copy of one → the copy is in `duplicates`; a copy with one byte appended → built `unregistered`. Remove `raw/corpus-check/` afterwards.
  - `bun run extract --out docs/x` → refused, exit ≠ 0; run from a `git worktree` → writes to the main checkout's `raw/corpus`.
  - `bun run corpus grep` finds a phrase that `pdftotext -layout` splits across lines (pick one from Player Core and record its block id).
  - `git status --porcelain` empty in sf2e-data, telescope and sf2e-schema.
- [ ] **Step 6:** Commit `feat(extract): measured book settings and verify expectations` (books.yaml, overrides, verify.yaml only).

### Task N: Claude development docs (W7, only after M passes)

**Files:** sf2e-data `CLAUDE.md`, `.claude/agents/data-reviewer.md`; telescope `CLAUDE.md` (branch `s7a-corpus-docs`); sf2e-schema `CLAUDE.md`, `proto/sf2e/v1/annotation.proto` (`RulesCitation` doc comment only), regenerated `gen/` (`bun run generate`; the comment reaches `gen/jsonschema/sf2e.v1.RulesCitation.jsonschema*.json` and `gen/ts/sf2e/v1/annotation_pb.d.ts`) and `docs/superpowers/specs/2026-12-11-c1-rules-citations-design.md` (citation wording and example, as the design lists; branch `s7a-corpus-docs`); workspace `/Users/anand/workspace/goodmustache/standard-prompt.md`; memories `starfinder-pdfs-never-commit.md`, `validate-models-against-rulebooks.md`, `rulings-decision-log.md`, `s7a-corpus-status.md`.

- [ ] **Step 1:** sf2e-data `CLAUDE.md`: layout row `raw/corpus/` (generated corpus; never committed); commands `bun run extract [--pdfs][--out][--force]`, `bun run corpus find|grep|show|page|cite|errata|check-citations`, `bun run extract:verify`; Hard rules PDF line: "read rules from the corpus (`raw/corpus/`); the PDFs are the fallback for tables, icons and `needsReview` blocks"; Data rules extraction bullet: S7b/S7c read `raw/corpus/<book>/blocks.jsonl`; citation paragraph: "every printed level, in title case" with `Conditions Appendix › List of Conditions › Off-Guard`, book title from `tools/extract/books.yaml`, new proper-noun levels checked against `reserved-terms.yaml` (DATA-016); "never paste corpus text into repos, issues or PRs; `class` is a heuristic, not legal clearance".
- [ ] **Step 2:** `data-reviewer.md`: the ban line names `raw/corpus/` explicitly.
- [ ] **Step 3:** telescope and sf2e-schema `CLAUDE.md`: next to the PDF hard rule, the corpus path `/Users/anand/workspace/goodmustache/sf2e-data/raw/corpus/` and `bun run --cwd ../sf2e-data corpus …`, the never-paste rule, and the every-level citation wording (sf2e-schema line with `["Conditions Appendix","Off-Guard"]` → `["Conditions Appendix","List of Conditions","Off-Guard"]`). sf2e-schema `annotation.proto` `RulesCitation.headings` comment: same example and "every printed level, in title case".
- [ ] **Step 4:** `standard-prompt.md` "Rulebooks" and "Rules review": look up the corpus first (`corpus find/grep`, `toc.md`), cite the printed page, fall back to the PDF/page image for tables, icons and `needsReview` blocks; run `bun run extract` after adding a PDF; rules-review agents get the corpus path with the PDF path; replace "the PDF folder holds no errata today" with "errata, FAQ and blog PDFs are in the folder and linked in the corpus (`corpus errata <id>`)"; citation wording as in Step 1.
- [ ] **Step 5:** Memories: point the three memories at the corpus; rewrite `s7a-corpus-status` to path, commands and status; update `MEMORY.md` hooks.
- [ ] **Step 6: Docs check.** In parallel, one fresh Sonnet subagent per repo given only that repo's `CLAUDE.md` and `standard-prompt.md`, asked "What does Off-Guard do? Cite it." Pass: answers from the corpus with `Rules: Starfinder Player Core › Conditions Appendix › List of Conditions › Off-Guard` and the printed page, without opening a PDF.
- [ ] **Step 7:** `bun run spec:check` (each repo), `node scripts/repo-guard.mjs`; commit per repo `docs: read rules from the corpus`. sf2e-schema: commit the proto comment with the regenerated `gen/` and run its full check list; version and changelog per its release rules for a comment-only change.

### Task O (follow-up sub-issue, own plan cycle after this PR merges)

Run `bun run corpus check-citations` over telescope, sf2e-schema protos and sf2e-data, and fix every path to the every-level rule. Proto annotation changes need an sf2e-schema release and pin bumps in consumers, so it gets its own design/plan per the standard prompt. Filed now as a sub-issue of #143, blocked by N; finished before #143 is Done.

### Task 99: Living spec implemented, spec-gap-audit, compaction (W8)

- [ ] **Step 1:** Update `docs/specs/extraction.md` to the as-built behaviour (any value M measured that the spec states), set `status: implemented`; `bun run spec:check` → every EXTRACT-NNN has a citing test.
- [ ] **Step 2:** `spec-gap-audit` skill (or `spec-auditor` agent) on sf2e-data; fix gaps (spec missing / spec wrong / code violates spec).
- [ ] **Step 3:** Spec compaction: one Sonnet agent per touched repo (sf2e-data; telescope and sf2e-schema only if a spec file changed) with repo path, base `3a7ee27`, spec paths; rerun `spec:check`.
- [ ] **Step 4:** Amend into the Task 1 commit (`--fixup` + autosquash).

### Task 100: Pre-PR review loop (last)

Per `standard-prompt.md` "Pre-PR review loop":

- [ ] **Step 1:** Full checks, each repo: sf2e-data `bun run spec:check && bun run release:check && bun run lint && bun run typecheck && bun run test && bun run validate && bun run validate:fixtures && bun run attribution:check && bun run bundle && node scripts/repo-guard.mjs`; telescope and sf2e-schema their CLAUDE.md check lists. `legal-check` skill on sf2e-data (new dependency `pdfjs-dist` and its optional deps from Task 2; network: none).
- [ ] **Step 2:** In parallel, fresh Opus reviewers: one per repo branch (sf2e-data base `3a7ee27`; telescope and sf2e-schema base `origin/main`) plus one cross-repo contracts reviewer (citation wording consistent across the three CLAUDE.md files, standard-prompt and `annotation.proto`). Inputs: repo path, base/head, spec paths, PDF path, findings file in `.superpowers/sdd/2026-12-13-s7a-extraction-corpus/review-<repo>.md`. Reviewers also run `bun run extract:verify` and spot-check corpus pages against page images.
- [ ] **Step 3–5:** Findings → plan mode, verify, group by cause, waive the rest; after approval one `fix-wave` agent per group, one at a time per repo; rerun Step 1; resume each reviewer with `SendMessage` and the fix commits; repeat until every cycle ends.
- [ ] **Step 6:** List waived and style-only findings for the user. Then the PR step of the standard prompt (descriptions shown first, sign on push).

## Execution notes (main session)

- On approval: copy this plan to `sf2e-data/docs/superpowers/plans/2026-12-13-s7a-extraction-corpus.md` and commit it on `s7a-extraction-corpus` (`docs: S7a extraction corpus plan`, unsigned, after repo-guard).
- Rules review: this plan adds no rules claims beyond the design's (all game-rule pages it names are the design's verify list, already reviewed); M's by-eye checks against page images cover them.

- Before W1: create sub-issues (table above) with `gh issue create -R goodmustache/telescope --parent 143 -p Telescope`, Status Ready, Step S7a, Repos; blocked-by links per the wave table; move each through In progress / In review / Done.
- Per wave: dispatch the wave's tasks in parallel (Sonnet implementers, `isolation: "worktree"` or explicit worktrees off the wave base), each with this plan path, the design path, its task id, and the Global Constraints; per-task spec + quality review (Opus) before merge; merge in task-id order; then one serialised full suite (`lockf -k`), typecheck and lint; one or two lines to the user per wave.
- Never two editors on one checkout; cross-repo work in N goes repo by repo.
