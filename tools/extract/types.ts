// SPDX-License-Identifier: Apache-2.0
export type Glyph =
  "one-action" | "two-actions" | "three-actions" | "reaction" | "free-action";
export type Bbox = readonly [x0: number, y0: number, x1: number, y1: number]; // PDF user space, origin bottom-left
export type Profile =
  "tagged" | "scenario" | "web" | "sheet" | "map" | "excerpt";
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
  | "boilerplate"
  | "caption";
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
/**
 * One tree per page. `mcidAt[i]` is how many of `children` precede `mcids[i]` in the node's /K
 * order; when present it has the same length as `mcids`; absent means every own MCID comes before every child. Use `kidsInOrder` to read both lists in /K order.
 */
export interface StructNode {
  role: string;
  mcids: number[];
  children: StructNode[];
  mcidAt?: number[];
}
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
  /** Ordinal of the nearest enclosing `Sect` on its page. */ sect?: number;
  ocr?: boolean;
  needsReview?: string[];
  noMcid?: boolean;
  /** An art caption, number label or diagram key line: printed beside the text, never a path level. */ caption?: true;
}
/** A unit with its section path (no entry level yet). `heading` marks units that are themselves path levels. */
export interface Placed extends Unit {
  headings: string[];
  /** Glyph tokens printed in a path level's heading. */ actions?: Glyph[];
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
  level?: string;
  /** A paragraph of prose inside a stat-block entry (a description or a box beside the stat lines), not a stat line. */ prose?: true;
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
  styledHeadingFonts?: string[];
  glyphFont?: string;
  /** Fonts in which a paragraph inside a stat-block entry is prose, never a stat line [EXTRACT-007]. */ proseFonts?: string[];
}
/** An outline node, by its title and page in the PDF. */
export interface OutlineRef {
  title: string;
  pdfPage: number;
}
/** A correction of the PDF's outline: the node's new title, its new parent, or both [EXTRACT-010]. */
export interface OutlineCorrection extends OutlineRef {
  as?: string;
  under?: OutlineRef;
}
/** Where a Starfinder book names an excerpt entry; `errata` is the document that added the name to that page. */
export interface NamedIn {
  book: string;
  page: string;
  errata?: string;
}
/** One entry that the `excerpt` profile reads [EXTRACT-045]. */
export interface ExcerptEntry {
  heading: string;
  type: string;
  level: string;
  pdfPages: number[];
  /** The printed levels above the entry, in title case. */ under: string[];
  /** How many blocks the entry has. */ blocks: number;
  /** The hash of those blocks' kinds, text and table cells, in order. */ blocksSha: string;
  namedIn: NamedIn[];
}
/** Names read by hand from a table of an `excerpt` book; they add no block [EXTRACT-045]. */
export interface ExcerptNames {
  /** The id prefix of the entities that have these names. */ kind: "language";
  /** The printed page of the table. */ page: string;
  names: string[];
  namedIn: NamedIn[];
}
export interface BookEntry {
  sha256: string;
  id: string;
  title: string;
  kind: SourceKind;
  profile: Profile;
  errataFor?: string[];
  reserved?: string[][];
  /** Heading paths whose blocks a `reserved` path does not make reserved [EXTRACT-020]. */ notReserved?: string[][];
  mapPages?: number[];
  sheetPages?: number[];
  ocrPages?: number[];
  outline?: OutlineCorrection[];
  /** The only entries read from an `excerpt` book. */ entries?: ExcerptEntry[];
  /** Names that data may use besides the entries. */ names?: ExcerptNames[];
  /** Per-book values merged over the profile's (measured fonts, bands). */
  settings?: Partial<ProfileSettings>;
  unregistered?: boolean;
}
export interface BooksConfig {
  books: BookEntry[];
  profiles: Record<Profile, ProfileSettings>;
  entryTypes: string[];
  keepCaps: string[];
  reservedHeadings: string[];
  /** Folders under `--pdfs`, relative to it, that are never listed, hashed or read. */ skipDirs?: string[];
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
  /** The hash of the `entries` an excerpt book was built with. */ entriesSha?: string;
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
  /** The stale entries of `errata-links.yaml`, each `<item> <textSha>` [EXTRACT-023]. */ staleErrataLinks?: string[];
  errors: { file: string; message: string }[];
}
export interface ErrataLink {
  errata: string;
  target: string;
  primary: boolean;
  fuzzy: boolean;
  /** The first cell, as printed, of the one row of the target table that the item is about. */ row?: string;
}
/** A target of a hand-kept link. */
export interface ErrataLinkTarget {
  /** A block id. */ target: string;
  /** For one row of a table, the row's first cell as printed. */ row?: string;
  /** A prefix of the target's `textSha`; only a heading target can go without one. */ textSha?: string;
}
/** One entry of `errata-links.yaml`: the full list of an item's targets, the first one primary [EXTRACT-023]. */
export interface ErrataLinkEntry {
  /** The block id of the errata item or FAQ answer. */ item: string;
  /** A prefix of the item's `textSha`. */ textSha: string;
  targets: ErrataLinkTarget[];
}

export type RunFn = (
  cmd: string,
  argv: string[],
) => Promise<{ code: number; stdout: string; stderr: string }>;
