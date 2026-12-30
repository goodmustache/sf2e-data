# aon-check Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two commands: `aon-check` compares corpus text with Archives of Nethys (AoN) pages, and `coverage` reports how much stored text is verbatim.

**Architecture:** `tools/aon-check/` is a line of pure modules (list, page parser, book items, normalizer, comparer, report) around one module that uses the network. `cli.ts` joins them with an injected request function, clock and sleep. `tools/coverage.ts` is separate and reads only the data root.

**Tech Stack:** Bun 1.5, TypeScript, `HTMLRewriter` (built in), `yaml`, vitest. No new dependency.

**Spec:** [design](../specs/2026-12-29-s7b-aon-check-design.md), approved 2026-12-29. Card: telescope#407.

## Where we are

| Part                      | Status          |
| ------------------------- | --------------- |
| Design                    | Approved        |
| Plan                      | Approved        |
| Pull request 1: coverage  | **In progress** |
| Pull request 2: aon-check | **In progress** |

## Global Constraints

- The design's rules hold word for word; a task that finds one unworkable stops and reports it.
- A wrong `match` is the worst result. When a module can't tell, the answer is `differs`.
- Only `tools/aon-check/fetch.ts` reaches the network. No test makes a request or waits. No agent runs `aon-check` against AoN before task 9.
- Tests hold invented text only: no words from the books, the corpus, AoN or `raw/`. Sample pages for reading are in the main checkout's `raw/aon/samples/`, never committed.
- Every file starts with `// SPDX-License-Identifier: Apache-2.0`. No new dependency.
- Tests cite `[AON-NNN]` or `[DATA-043]`. Spec text is written before code.
- Text from a page, the corpus or an error goes to the terminal through `escapeForLog` or `errorForLog` (`scripts/cli.mjs`).
- `tools/extract/` stays free of URLs (EXTRACT-025).
- Commit unsigned with `bun run wf commit`. Run tests with `bun run wf t <files>`; the full suite with `bun run wf gate`. Both take the machine-wide test lock; leave its paths at their defaults.
- Docs, comments and messages describe the current state, with no history.

## Review Focus

| Input or condition                                | Expected                                                                | Task |
| ------------------------------------------------- | ----------------------------------------------------------------------- | ---- |
| The clock went back, so the log holds later times | Refuse until those times have passed the limit; never treat them as old | 3    |
| A run is killed while it writes a page            | The cached page is whole or absent; the next run takes over the lock    | 3    |
| One page serves several list items                | One request, one count                                                  | 3    |
| A list names an id that the corpus lacks          | Refused before the first request                                        | 8    |
| The corpus was rebuilt after a check              | The old result is shown as stale, never as confirmed                    | 7    |

## Streams

| Stream                  | Task | Owns                                                                                                             | Pull request |
| ----------------------- | ---- | ---------------------------------------------------------------------------------------------------------------- | ------------ |
| D. Coverage             | 2    | `tools/coverage.ts`, `tools/origin.ts`, `tools/reserved.ts` (walker), `docs/specs/data-pipeline.md`, their tests | 1            |
| A. Pages in             | 3    | `pairs.ts`, `cache.ts`, `fetch.ts`                                                                               | 2            |
| B. Page side            | 4    | `page.ts`, `locate.ts`                                                                                           | 2            |
| C. Text rules           | 5    | `normalize.ts`, `tables.ts`, `crossref.ts`                                                                       | 2            |
| E. Book side and output | 7    | `item.ts`, `diff.ts`, `report.ts`                                                                                | 2            |
| F. Matching             | 6    | `compare.ts`                                                                                                     | 2            |
| G. Command              | 8    | `check.ts`, `cli.ts`, `package.json`                                                                             | 2            |
| H. Documents            | 10   | the files of task 10                                                                                             | 2            |

Paths without a folder are in `tools/aon-check/`; each has a test `tools/test/aon-check/<name>.test.ts` owned by the same stream. Each stream has its own worktree and branch.

| Wave | Parallel tasks                                                                                                              | Depends on                                                                 |
| ---- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 0    | 1 scaffold; 2 coverage                                                                                                      | plan approval                                                              |
| 1    | 3 (A); 4 (B); 5 (C); 7 (E); 6 (F) and 8 steps 1 to 3 (G) against the stubs; 10 (H). Pull request 1: review, approval, merge | 1. F needs C's commits to see its tests pass, and takes them as each lands |
| 2    | 8 steps 4 and 5; mutation checks on A, B, C, E and F                                                                        | tasks 3 to 7 merged                                                        |
| 3    | 9 real-page run; spec-gap audit; then 11 pre-PR review                                                                      | 8, 10                                                                      |

- **Merge order:** pull request 1 from `aon-check-coverage`, with the design and this plan. Then A, B, C, E, F, G and H into `aon-check`, rebased on `main`, and pull request 2. Both pull requests touch `package.json`, `CLAUDE.md` and `tools/reserved.ts`, in different places.
- **One stream only:** the end-to-end part of task 8, which needs the real modules together; the mutation checks run beside it. Task 1 is alone only if task 2 is waiting for approval.
- **Test slots:** at most two test processes run at once, so agents write while others test.
- **Reviews:** a `task-reviewer` reads each task's commit range while the next task is written. Task 6 gets a second agent that only runs random comparisons: it changes one word, digit or sign in invented entries and reports any `match`.

## Task 1: Scaffold

**Files:** create `tools/aon-check/types.ts`, a stub of every module below (each function throws `new Error("not implemented")`), and `docs/specs/aon-check.md`; modify `tools/reserved.ts` with its test: `export function termsIn(text: string, terms: ReservedTerm[]): string[]`, on the word matching that `reservedHits` uses.

- [ ] **Step 1:** Write `docs/specs/aon-check.md` with `status: draft`, `owner: goodmustache`, a purpose paragraph and AON-001 to AON-010, moving the design's sections into requirements under the design's numbering. One paragraph or short list per requirement.
- [ ] **Step 2:** Write `types.ts`:

```ts
import type { Block } from "../extract/types.ts";

/** `key` is `<section>/<id>-<slug>[/<sub-page>]`: the page's identity, and its cache name with `/` as `__`. */
export interface PageUrl {
  href: string;
  key: string;
}
export interface Pair {
  id: string;
  urls: PageUrl[];
  as?: string;
}
export interface CachedPage {
  url: PageUrl;
  fetchedOn: string;
  html: string;
}
export type PageResult =
  { page: CachedPage } | { url: PageUrl; reason: string };

export interface Heading {
  name: string;
  type?: string;
  level?: string;
  /** The printed expression without brackets, `one-action to three-actions`; empty when there is none. */ actions: string;
  /** Text of the heading that is none of the others, such as "(RARE)". */ rest?: string;
  depth: number;
}
export type SegmentKind =
  | "heading"
  | "ability"
  | "traits"
  | "field"
  | "paragraph"
  | "list-item"
  | "table-row"
  | "placeholder";
export interface Segment {
  kind: SegmentKind;
  /** Decoded text as printed, with action icons as `[one-action]` tokens. */ text: string;
  heading?: Heading;
  /** For a grade's heading, "Tactical" in "Name (Tactical)". */ grade?: string;
  traits?: string[];
  field?: { label: string; value: string };
  row?: { columns: string[]; cells: string[] };
  /** For a placeholder, the action's page. */ action?: PageUrl;
}
export interface PageModel {
  url: PageUrl;
  segments: Segment[];
  clarifications: string[];
}

export interface BookBlock {
  block: Block;
  text: string;
  heading?: Heading;
  plain?: boolean;
  /** A trait line's own traits; unset when its text can't be split into known traits. */ traits?: string[];
}
export interface BookItem {
  id: string;
  book: string;
  bookTitle: string;
  name: string;
  entryType?: string;
  level?: string;
  actions: string;
  blocks: BookBlock[];
  /** Entries below this one in the corpus path, by name. */ children: {
    id: string;
    name: string;
  }[];
  byBlock: boolean;
}

export type ResultName =
  | "match"
  | "match-ref"
  | "differs"
  | "book-only"
  | "aon-only"
  | "wrong-page"
  | "no-page"
  | "placeholder";
export type Mark = "moved" | "trait-value";
export interface BlockResult {
  item: string;
  block?: string;
  textSha?: string;
  class?: Block["class"];
  result: ResultName;
  note?: string;
  mark?: Mark;
  /** For `match-ref`, the references left out. */ refs?: string[];
  book?: string;
  aon?: string;
  url?: string;
  reserved?: string[];
  errata?: string[];
}
export interface ItemResult {
  id: string;
  confirmed: boolean;
  results: BlockResult[];
  notes: string[];
  clarifications: string[];
}

/** Field labels whose order may differ from the book's. Any other bold text ends a run of them. */
export const SORTABLE_LABELS: readonly string[] = [
  "Access",
  "Area",
  "Bulk",
  "Cast",
  "Cost",
  "Craft Requirements",
  "Defense",
  "Duration",
  "Frequency",
  "Hands",
  "Level",
  "Prerequisites",
  "Price",
  "Range",
  "Requirements",
  "Targets",
  "Traditions",
  "Trigger",
  "Type",
  "Usage",
];
```

- [ ] **Step 3:** Declare the parts of `HTMLRewriter` that `page.ts` needs in `tools/aon-check/html-rewriter.d.ts`: Bun has it at run time, but the type check knows only `node`. Test and add `termsIn` ([DATA-016]). Add the stubs with the signatures of tasks 3 to 7. Run `bun run checks`: exit 0. Commit `feat(aon-check): add the spec and module interfaces`.

## Task 2: `coverage` (stream D, pull request 1)

**Files:** create `tools/coverage.ts`, `tools/test/coverage.test.ts`; modify `tools/reserved.ts`, `tools/origin.ts`, `package.json`, `docs/specs/data-pipeline.md`, `CLAUDE.md` (Commands line).

**Interfaces.** `DocumentVisitor.text` gets a fourth argument `path: string`, the JSON path (`feat.trigger`, `text`, `effects[0].note`); `textOrigins` returns `{ field, path, origin }[]`. Existing callers keep working. Produces:

```ts
export interface CoverageBlock {
  file: string;
  path: string;
  origin: string;
  entityType: string;
}
export interface ReleaseCoverage {
  key: string;
  counts: Record<string, Record<string, number>>;
  share?: number;
  others: CoverageBlock[];
  repeats: number;
}
export function coverageOf(result: LoadResult): ReleaseCoverage[]; // release order, throws on a document that doesn't fit the schema
```

- [ ] **Step 1:** Write DATA-043 from the design's `coverage` section.
- [ ] **Step 2:** Write failing tests, each named with `[DATA-043]`: nested blocks (a variant's effect note) are counted with their path; a PATCH counts a text block when its mask names the block, a parent of it or its `markdown`, with the origin from the override's own block, and not when it names only its `page`; a REPLACE counts all its text and adds to `repeats`; so does a PATCH of a list; a REMOVE counts nothing; an override's type comes from its target's id prefix; releases come in `orderReleases` order; a release without text has `share` undefined. Command: a missing root, a YAML error, a schema error in each of `source.yaml`, `release.yaml`, an entity and an override, and a release order error each exit 2 with the file named; an empty root prints that there are no releases and exits 0; `--json` parses; no text of any block appears in the output.
- [ ] **Step 3:** Run `bun run wf t tools/test/coverage.test.ts`: FAIL, module missing.
- [ ] **Step 4:** Implement. Use `loadRoot`, `checkMessage` on every source, release, entity and override, and `orderReleases`; any problem or order error is exit 2. `share` is verbatim blocks over all blocks. Print the notes the design asks for: repeated text counts twice; paraphrased Reserved Material is correct and 100% is not the goal.
- [ ] **Step 5:** Tests pass; `bun run coverage fixtures/sources` equals a hand count written in the commit's report; `bun run coverage` on `sources/` exits 0. Commit `feat(coverage): report verbatim text per release`.

## Task 3: List, cache and fetching (stream A; AON-001 to AON-003, AON-010)

**Interfaces:**

```ts
// pairs.ts
export const AON_ORIGIN = "https://2e.aonsrd.com";
export function parsePageUrl(text: string): PageUrl; // throws, naming the rule broken
export function parseList(yaml: string): Pair[]; // throws, listing every bad item
// cache.ts
export interface Store {
  root: string;
} // raw/aon, already through guardOut
export function readPage(store: Store, url: PageUrl): CachedPage | undefined;
export function writePage(store: Store, page: CachedPage): void; // temporary file, then rename
// fetch.ts
export interface Net {
  request: typeof fetch;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  pid: number;
  alive: (pid: number) => boolean;
}
export const LIMITS = {
  gapMs: 5_000,
  perRun: 25,
  perDay: 100,
  dayMs: 86_400_000,
  timeoutMs: 20_000,
  maxBytes: 5_000_000,
  serverErrorWaitMs: 3_600_000,
  blockedWaitMs: 86_400_000,
} as const;
export type Mode = "cache" | "refresh" | "offline";
export function fetchPages(
  store: Store,
  urls: PageUrl[],
  mode: Mode,
  net: Net,
): Promise<{ pages: Map<string, PageResult>; stopped?: string }>;
```

- [ ] **Step 1:** Failing tests for `pairs.ts`. Accepted: `/feats/100-name`, `/equipment/weapons/8-name`, `/ancestries/2-name/heritages`. Refused: another host, `http:`, a port, credentials, a query, a fragment, no slug, an index page, `..` and encoded slashes. A list refuses an unknown key, a missing `id` or `urls`, an empty `urls`, a repeated id, and reports all bad items at once.
- [ ] **Step 2:** Failing tests for `fetch.ts` with a fake `Net`: requests are at least 5 seconds apart, also across two runs; the 26th page of a run and the 101st in 24 hours refuse the whole list before any request; cached pages don't count; one page named twice is requested once; `redirect: "manual"`, and a redirect fails only its page and reports the new address; a 404 fails only its page; a 429 and a 403 stop the batch, keep the pages already fetched and refuse requests for 24 hours, a 500 for one hour; a timeout, a wrong content type and a body over 5 MB stop the batch; the body is cut off while reading, not after; every request sent is logged before it is sent; an unreadable log refuses; a live lock refuses, a dead process's lock is taken over, and the lock is released after an error; log times in the future refuse; `offline` never calls `request`; the User-Agent is exactly `sf2e-data-aon-check` and no cookie is sent.
- [ ] **Step 3:** Failing test for AON-010: under `tools/aon-check/`, only `fetch.ts` and `cli.ts` name `fetch`, and no file imports `node:http`, `node:https`, `node:net` or `bun`.
- [ ] **Step 4:** Run, see them fail; implement; run, see them pass. The lock is a file created with the `wx` flag that holds the process id. The log is `requests.jsonl`: `{ at, key }` before a request, then `{ at, key, status }` after it. Only the first kind counts as a request; the waits come from the second.
- [ ] **Step 5:** Commit `feat(aon-check): read the list and fetch pages within fixed limits`.

## Task 4: Page parser and entry lookup (stream B; AON-004, AON-005)

Sample pages are in the main checkout's `raw/aon/samples/`: a feat, a spell, a creature, an upgrade with its action page, an item with grades, a weapon, a hazard, a heritage page and a class.

**Interfaces:**

```ts
// page.ts
export function parsePage(page: CachedPage): Promise<PageModel>;
// locate.ts
export type Located = {
  segments: Segment[];
  heading: Heading;
  notes: string[];
};
export function locate(
  model: PageModel,
  item: BookItem,
  as?: string,
): Located[]; // empty: wrong page
export function pageNames(model: PageModel): string[]; // for the wrong-page message
export function fillPlaceholders(
  segments: Segment[],
  pages: PageModel[],
  children: BookItem["children"],
): { segments: Segment[]; notes: string[]; unused: PageUrl[] };
```

Markup seen on the sampled pages:

| Markup                                                                                                                                                                                                                                                                                                 | Becomes                                                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<h1..h6 class="title">` with a name, `span.feature-level` ("Spell 8", "Item 2+") and `span.action`                                                                                                                                                                                                    | `heading`; the SFS icon is dropped; "Name (Tactical)" under "Name" sets `grade`                                                                                                                                 |
| `ul.traits > li.trait`                                                                                                                                                                                                                                                                                 | one `traits` segment                                                                                                                                                                                            |
| `<b>` or `<strong>` whose text is in `SORTABLE_LABELS`, or is Effect, Special, Heightened, Damage or a degree of success                                                                                                                                                                               | `field`                                                                                                                                                                                                         |
| any other `<b>` or `<strong>`, wherever it stands, except a list child's first text                                                                                                                                                                                                                    | `ability`, up to the next field or the end of the line                                                                                                                                                          |
| `span.action` text `[reaction]`                                                                                                                                                                                                                                                                        | the token, as is                                                                                                                                                                                                |
| `.semicolon-delimited-list`, `.comma-delimited-list`                                                                                                                                                                                                                                                   | the separator is added between children. A child that starts with bold text is a `field`, whatever its label; the text of any other child (trait parentheses, spell lists) stays in the segment around the list |
| `.dos-entry` with `span.dos-name`                                                                                                                                                                                                                                                                      | one `field`; the name is the label                                                                                                                                                                              |
| a line of the six ability scores (`Str` to `Cha`)                                                                                                                                                                                                                                                      | one `field`, with `, ` between the scores                                                                                                                                                                       |
| `<br>`, `<hr>`, and every opening or closing block tag (`p`, `div`, `li`, `ul`, `table`, headings), except inside the two list classes                                                                                                                                                                 | segment ends                                                                                                                                                                                                    |
| `div.template-build-action` with `data-actions-id` and `data-url`                                                                                                                                                                                                                                      | `placeholder` with the action's page; the partial's query is dropped                                                                                                                                            |
| `span.action-definition` with `b.action-definition-name`                                                                                                                                                                                                                                               | `heading` when the page has no other                                                                                                                                                                            |
| `table`                                                                                                                                                                                                                                                                                                | one `table-row` per body row with its column headings; `—` cells kept                                                                                                                                           |
| `details.clarification`                                                                                                                                                                                                                                                                                | `clarifications`, never a segment                                                                                                                                                                               |
| `.agreement-banner-wrapper`, `.page-navigation-wrapper`, `.sources`, `.trait-text-list`, `.creature-recall-knowledge`, `.creature-elite-weak-links`, `.adjustable-stat-message`, `.image-mappings`, "Feats Requiring …", "Archetypes", the creature family's part, "Vehicle Type", "Complexity Simple" | dropped                                                                                                                                                                                                         |

"Complexity Complex" becomes the trait `Complex`, because the books print it as a trait. An element that isn't in the table keeps its text, so unknown markup shows up as `aon-only` or `differs`.

- [ ] **Step 1:** Failing tests on small invented pages, one per table row, plus: named, decimal and hexadecimal character references, `&amp;lt;` decoded once; text split over several chunks; nested `div`s; a page without `<main>` throws; an ability's name without an icon, and one with a traits parenthesis, become `ability`; an unlisted bold name in mid-line starts an `ability`; an attack line keeps its Damage behind it; a trait parenthesis or a spell list without one of its commas gives another text; degrees of success after an Effect, and Skills after Languages, are segments of their own; the ability score line; two icons joined by "to" and by "or" give different `actions`.
- [ ] **Step 2:** Failing tests for `locate`: name compared without case and with plain quotes; `as`; "Background" after a background's name on either side only (`sameHeading` ignores it too); an action page without `<h1>`; several headings with the name return all; the part ends at a heading of the same or higher level, or at one of `children`, and that child is noted, also for an item whose id ends in `@pN`; a wrong level, type or action still returns the part; no heading returns `[]`.
- [ ] **Step 3:** Failing tests for `fillPlaceholders`: the page's segments take the placeholder's place; a page that no placeholder names is in `unused`; an action that is one of `children` is a note; an unfilled placeholder stays.
- [ ] **Step 4:** Run, see them fail; implement; run, see them pass. `HTMLRewriter` reports text and tags as events, so build segments with a stack, and decode character references after joining a text node's chunks.
- [ ] **Step 5:** Commit `feat(aon-check): turn a page into ordered segments`.

## Task 5: Text rules (stream C; AON-006, AON-008)

**Interfaces:**

```ts
// normalize.ts
export function normalizeText(text: string): string; // the design's table, prose rules only
export function normalizeLabel(text: string): string; // also lower case; headings, labels, traits
export function sameHeading(
  book: Heading,
  aon: Heading,
): { equal: boolean; note?: string };
export function sameTraits(
  book: string[],
  aon: string[],
): { equal: boolean; mark?: Mark };
export function splitTraits(text: string): string[]; // commas outside brackets
// tables.ts
export function sameTable(cells: string[][], rows: Segment[]): boolean;
// crossref.ts
export interface RefContext {
  titles: string[];
  headings: ReadonlySet<string>;
} // normalized with normalizeLabel
export interface Ref {
  start: number;
  end: number;
  text: string;
}
export function pageRefs(book: string, context: RefContext): Ref[];
/** Whether `book` equals `parts` in order, and which references were left out. A `;` or `,` at a boundary is ignored only between two `field` parts, and case only in a field's label. */
export function equalParts(
  book: string,
  parts: Segment[],
  context: RefContext,
): { equal: boolean; refs: string[] };
```

- [ ] **Step 1:** Failing tests, one per row of the design's normalizing table, and one per item in its list of changes that must break a `match` and concerns one text: a digit, die, sign, unit, hyphen, comma or capital in prose; a removed "not"; another, missing or extra icon; a dash against an empty cell; a comma changed where a paragraph, a list item or a `<br>` ends.
- [ ] **Step 2:** Failing tests for headings ("2" and "2+" are a note; Upgrade, Augmentation or Crystal in the book against Item on AoN is a note, and the reverse isn't; Cantrip against Spell differs; "one to three actions" against "one or three actions" differs; an unequal `rest` differs) and traits (order ignored; value on one side only is `trait-value`; "versatile A, C, E, or F" compares as one string).
- [ ] **Step 3:** Failing tests for cross-references: each accepted form missing on AoN; each replaced by some of its own words; refused: other link text, an added number, a parenthesis with a rule and a page, a whole missing sentence, a title that is no corpus heading, a change right beside a reference, a block that is only a reference.
- [ ] **Step 4:** Failing tests for `sameTable`. Equal: a table with several rows whose header row equals the page's column headings, and a one-cell band row equal to one on the page. Unequal: swapped headings, a changed cell, a missing row, no row equal to the headings, a title row that the page lacks. The corpus doesn't say which rows are headers, so the header is the first row with more than one filled cell.
- [ ] **Step 5:** Run, see them fail; implement; run, see them pass. Commit `feat(aon-check): normalize text, tables and page references`.

## Task 6: Matching (stream F; AON-007, AON-009)

**Interface:** `export function compareItem(item: BookItem, located: Located[], context: RefContext): ItemResult` in `compare.ts`. It tries each `Located`, keeps the one with the most confirmed blocks and names it. Task 8 adds `url`, `reserved`, `errata`, `clarifications` and stale marks. The tests may use the page parser's output only through hand-made segments; one test in task 8 goes from HTML to the result.

The algorithm, in this order:

1. **Grades.** A segment with `grade` becomes the fields `Type <grade>` and `Level <n>` in front of its own fields. A book line opens a grade when it has both "Type …" and "Level <n>". Blocks and segments under a grade match only there.
2. **Alignment.** Dynamic programming over block and segment positions. Block `i` may take segments `j..k` when `equalParts` holds. A heading or trait line takes one segment, a table its neighbouring `table-row` segments, each compared by its own function. Maximise the matched characters.
3. **Field order.** A run is the longest unbroken stretch of `field` segments whose labels are in `SORTABLE_LABELS`; a grade ends it, and a run in which a label occurs twice isn't sorted. When neighbouring blocks take segments `j..k` (one block for an ability, several for an item's fields), each run that lies wholly inside `j..k` may be put in the order of its labels in those blocks. No other segment moves, degrees of success included.
4. **Leftovers.** An unmatched block equal to an unused segment elsewhere is `differs` with `moved`. Otherwise it pairs with the most similar unused segments between its matched neighbours (token overlap of at least one half) as `differs`; otherwise `book-only`. Unused segments are `aon-only`, unfilled placeholders `placeholder`.
5. **Notes and `confirmed`,** by the design's "Notes" paragraph.

- [ ] **Step 1:** Failing tests: every remaining item of the design's must-break list (swapped sentences, swapped grades, swapped column headings, an effect moved to the next grade, a degree of success or a Frequency, Trigger or Requirements field moved to the next ability, with and without an icon on that ability's name, two degrees of success swapped within an ability, the damage of a Melee and a Ranged line swapped, the Price of two neighbouring grades swapped, a wrong level on the second of two headings, a trait added or removed, a changed level, a grade's field that differs from the common part).
- [ ] **Step 2:** Failing tests for what must match: one block over several segments ("Usage …; Bulk …"); a table with several rows; a field in another order, in blocks of its own and inside one ability's block; a page that prints the matched heading twice, as creature pages do (the repeat is set aside only when it has the same level, type and actions, or none); "Name:" run-in text under the page's heading; a bullet-only block; a creature's plain heading before its full one; a repeated "Hands" field under each grade (note).
- [ ] **Step 3:** Failing tests for notes: each kind the design lists, and that `differs` is never one; a description's second paragraph missing from the block-id item is `aon-only`; a caption that is a whole sentence is not a note.
- [ ] **Step 4:** Run, see them fail; implement; run, see them pass. An entry with 200 blocks and 300 segments compares in under one second.
- [ ] **Step 5:** Commit `feat(aon-check): match blocks with segments in printed order`.

## Task 7: Book items and reports (stream E; AON-001, AON-003, AON-009)

**Interfaces:**

```ts
// item.ts
export function loadItem(corpus: string, id: string): BookItem; // throws when the id isn't in the corpus
export function refContext(corpus: string): RefContext; // titles from books.yaml, headings from the corpus
export function traitsOf(
  line: string,
  known: ReadonlySet<string>,
): string[] | undefined; // unset unless known traits cover the whole line
export function errataFor(
  corpus: string,
  item: BookItem,
): { id: string; fuzzy: boolean }[];
// diff.ts
export function wordDiff(book: string, aon: string): string; // [-only in the book-] {+only on the page+}
// report.ts
export function writeResults(
  store: Store,
  book: string,
  items: ItemResult[],
): void; // results/<book>.jsonl, one line per item, latest only
export function staleBlocks(
  store: Store,
  corpus: string,
  book: string,
): string[];
export function writeDifferences(store: Store): void; // differences.md, from all results
export function summary(items: ItemResult[], stale: string[]): string[]; // ids, counts, result names; no page text
export function details(items: ItemResult[]): string[]; // --show, after "Read, never paste"
export const CLOSING =
  "A match confirms wording only. The maintainer decides which part of each block is mechanics, class `orc` included.";
```

- [ ] **Step 1:** Failing tests for `item.ts` on an invented corpus folder. The book is the id's first path segment. The entry's name is the last of its `headings`, without a rarity or "(Heritage)" at its end, which goes to `rest`; any other parenthesis is part of the name. A heading's type, level and actions come from its text ("NAME [two-actions] SPELL 8"), not from the block's own fields, which repeat on every block of the entry; types come from `entryTypes` in `books.yaml`. Cases: a negative level, "2+", an ordinal ("NAME 3RD"), a type without a level, read only after an icon and removed from the name ("NAME [two-actions] CANTRIP"; "LEARN A SPELL" is a name), "[one-action]OR [two-actions]", no space between icon and type, a name that ends in a number, "(RARE)", "BACKGROUND". Text that is only the name sets `plain`; a name with an icon doesn't.
  - A block id gives the "Name:" paragraph, after any bullet, and those after it up to the next one or a heading.
  - `children` are the entries below the item in the path, with `@pN` removed from its id. When another entry has the same path without a suffix, they are that entry's.
  - Traits of a line come from its own text, split with the corpus's traits as vocabulary, and stay unset when two splits are possible; `Block.traits` joins all lines of an entry and can hide an added trait. A table whose filled cells are all traits is a trait line.
  - `errataFor` compares the part of a target before `#` and passes on `fuzzy`.
- [ ] **Step 2:** Failing tests for `report.ts`: a second run replaces everything stored for an item, results without a block included, and keeps the other items; notes and clarifications are stored and printed; a `differs` shows its word diff in `differences.md` and with `--show`; the output says that no linked erratum doesn't mean there is none; a changed `textSha` makes the block stale and unconfirmed; files are written to a temporary name and renamed; the summary holds no text of a block or page; `CLOSING` ends both the summary and `differences.md`; a hostile name (`HOSTILE_NAME`) is escaped.
- [ ] **Step 3:** Run, see them fail; implement; run, see them pass. Reserved terms come from `termsIn` (task 1).
- [ ] **Step 4:** Commit `feat(aon-check): read book items and write reports`.

## Task 8: Integration

**Files:** `tools/aon-check/check.ts`, `tools/aon-check/cli.ts`, `tools/test/aon-check/cli.test.ts`, `package.json`.

**Interfaces:** `checkPairs(pairs, pages, deps): Promise<ItemResult[]>`; `main(argv: string[], io: { out; err; cwd; net?: Partial<Net> }): Promise<0 | 1 | 2>`.

- [ ] **Step 1:** Failing tests for `cli.ts` with stubbed modules: exit 0 when all entries are confirmed, 1 for each other result, 2 for a bad list, an unknown id, a stopped batch or a refused limit; every id is looked up before the first request; `--refresh` with `--offline` and unknown options are refused; a single id with addresses works like a list; `--show` prints the warning first; output goes to the main checkout's `raw/aon/`, and a folder that git doesn't ignore is refused.
- [ ] **Step 2:** Run, see them fail; implement with `mainRoot`, `guardOut`, `loadReservedTerms`; run, see them pass. Add the `aon-check` script. Leave it out of the commands allowed without asking (DATA-038).
- [ ] **Step 3:** Commit `feat(aon-check): add the command`.
- [ ] **Step 4:** With A, B, C, E and F merged in that order, add end-to-end tests with invented pages and a fake `Net`: pages fetched before a stop are still compared and written; a linked erratum is noted for every result, and an `as` name with one is `differs`; from HTML, a Frequency moved to the next ability, whose name has no icon, is not a `match`.
- [ ] **Step 5:** Run the suite. Commit `test(aon-check): cover the command from page to report`.

## Task 9: Real pages (main session, not an agent)

- [ ] **Step 1:** Write a list for the sampled entries by hand under `raw/aon/lists/`. Fetch with the command itself, at most 25 pages in one run; the sample pages of that day count towards the 100.
- [ ] **Step 2:** Read each result against the PDF page. Ichor Lord must report its five known differences. Persistent Damage may report its sidebar (Player Core p. 438) as `aon-only`; record that in the spec's limits if so. Also expect, and record as limits: a "Special" line after the last grade that AoN prints in the common part; a run-in item that takes in a following ability without a colon; one paragraph that a page break splits into two blocks; table footnotes that AoN prints as paragraphs; a chapter whose id ends in `-2`, whose entries the path gives to its twin; a rarity or "(Heritage)" that only the book prints in a heading.
- [ ] **Step 3:** Fix what is wrong test-first, with an invented test for each. A wrong `match` stops the work until its cause is fixed.

## Task 10: Documents and rule wording

**Files:** `CLAUDE.md`, `sources/README.md`, `.claude/skills/legal-check/SKILL.md`, `.claude/agents/data-reviewer.md`, `.github/pull_request_template.md`.

- [ ] **Step 1:** Apply the design's "Changes to project rules" table word for word, and add `raw/aon/` and the command to Layout and Commands.
- [ ] **Step 2:** Search the repo for "one page at a time", "bulk crawl" and "under the Community Use Policy"; no statement may contradict the new wording. `LEGAL.md`, `LICENSE` and `NOTICE` stay unchanged.
- [ ] **Step 3:** Run `bun run checks`: exit 0. Commit `docs: allow small paced reads of Archives of Nethys`.

## Task 11: Close

- [ ] **Step 1:** Set the living spec to `status: implemented`, and run `spec-gap-audit`: IN SYNC.
- [ ] **Step 2:** Run `legal-check`, `bun run wf gate`, `bun run wf mutate --changed`, then the pre-PR review and its fix rounds.
- [ ] **Step 3:** File follow-ups as sub-issues of the card: shared statistics tables; the extraction faults that the design's reviews found, by book and page only.
- [ ] **Step 4:** Delete this plan in pull request 2. Stop for approval of the description, then of the merge.

## Issues

"Blocked by" names rows, counted from 1.

| Title                                              | Type    | Labels        | Repos     | Status | Blocked by          |
| -------------------------------------------------- | ------- | ------------- | --------- | ------ | ------------------- |
| Report verbatim text per release (`coverage`)      | Feature |               | sf2e-data | Ready  |                     |
| aon-check: spec and module interfaces              | Feature |               | sf2e-data | Ready  |                     |
| aon-check: list, cache and paced fetching          | Feature |               | sf2e-data | Ready  | 2                   |
| aon-check: page parser and entry lookup            | Feature |               | sf2e-data | Ready  | 2                   |
| aon-check: text rules, tables and cross-references | Feature |               | sf2e-data | Ready  | 2                   |
| aon-check: matching                                | Feature |               | sf2e-data | Ready  | 2                   |
| aon-check: book items and reports                  | Feature |               | sf2e-data | Ready  | 2                   |
| aon-check: command                                 | Feature |               | sf2e-data | Ready  | 2                   |
| Allow small paced reads of Archives of Nethys      | Chore   | documentation | sf2e-data | Ready  | 2                   |
| aon-check: end-to-end tests and real-page run      | Feature |               | sf2e-data | Ready  | 3, 4, 5, 6, 7, 8, 9 |
