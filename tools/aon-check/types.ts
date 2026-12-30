// SPDX-License-Identifier: Apache-2.0
// Shared types of aon-check: addresses, page segments, book items and results (AON-001 to AON-014).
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
/** An action's page whose text took a placeholder's position. */
export interface FilledPage {
  url: PageUrl;
  /** The filled page that holds the placeholder; unset when the entry's first page does. */ outer?: FilledPage;
}
export interface Segment {
  kind: SegmentKind;
  /** Decoded text as printed, with action icons as `[one-action]` tokens. */ text: string;
  heading?: Heading;
  /** For a grade's heading, "Tactical" in "Name (Tactical)". */ grade?: string;
  traits?: string[];
  field?: { label: string; value: string };
  row?: { columns: string[]; cells: string[] };
  /** For a placeholder, the action's page. */ action?: PageUrl;
  /** The page that the segment is from, unless it is the entry's first page; one object for each filled placeholder. */ page?: FilledPage;
  /** Another number than the segment before means that a page's text begins or ends between the two; unset before the first such place. */ stretch?: number;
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
  /** Its rows in shared tables; unset when no table has one and nothing is wrong with looking for one. */ rows?: ItemRows;
}

/** One statistic of a row; a column such as "HP (BT)" gives two. */
export interface Statistic {
  /** The column's heading as printed, without a footnote mark; "HP" and "BT" for a column of both. */ label: string;
  /** The cell as printed, without footnote marks. An empty cell is a problem of its row and gives no statistic. */ value: string;
  /** The footnote marks removed from the cell, as printed. */ marks?: string[];
  /** Traits that only the notes of marks state: the table has no column of traits, or a dash in it. */ fromMarks?: true;
}
/** A row of a shared table that names the item (AON-011). */
export interface TableRow {
  /** The table. */ block: Block;
  /** The row's index in `block.cells`. */ row: number;
  /** The first cell as printed, marks included: the `row` of an erratum's link. */ cell: string;
  /** The first cell without marks, "Lock, commercial". */ name: string;
  /** The grade that the row's name or the table's header states, as printed. */ grade?: string;
  /** The variant or quantity in the name, as printed without its parentheses. */ variant?: string;
  /** "Martial"; unset for a table without categories. */ category?: string;
  /** "Ranged"; unset for a table without types. */ type?: string;
  /** In the order of the columns, without the name; a mark that states a trait is a "Traits" statistic, added to the column's when there is one. */ statistics: Statistic[];
  /** Other blocks that the row depends on: a table with an equal row, and a block whose note defines a mark. */ notes?: Block[];
  /** Why the row can't match, one line each without book text beyond names; empty when nothing is wrong. */ problems: string[];
}
/** A grade that the item's own text states with its values ("Type …; Level …; Price …"). */
export interface PrintedGrade {
  /** The block of the item that holds the line. */ block: string;
  grade: string;
  /** The line's fields other than the type. */ statistics: Statistic[];
}
/** One of Player Core's three improvement tables (AON-013). */
export interface Improvements {
  block: Block;
  /** The grades in printed order, the commercial one included. */ rows: {
    /** The row's index in `block.cells`. */ row: number;
    grade: string;
    /** Without the grade; a dash stays a dash. */ statistics: Statistic[];
  }[];
}
/** The kinds of table that have an improvement table. */
export type GradedFamily = "weapon" | "armor" | "shield";
/** What the item's kind of table is. */
export type ItemFamily =
  GradedFamily | "grenade" | "ammunition" | "unarmed" | "gear";
export interface ItemRows {
  /** Unset when no row tells it. */ family?: ItemFamily;
  /** In printed order; rows equal in every cell are one. Empty only when `problems` isn't. */ rows: TableRow[];
  /** The grade lines in the item's own text, which win over every table; unset when it has none. */ printed?: PrintedGrade[];
  /** The grade that a weapon's, armor's or shield's row stands for; unset for other items, and when it is uncertain, which is then a problem. */ start?: string;
  /** The table that gives the other grades; unset when none applies to the item. */ improvements?: Improvements;
  /** Why the item as a whole can't match, such as an uncertain starting grade or a base weapon in another book. */ problems: string[];
}
/** An erratum linked to the item's entry or to one of its rows. */
export interface LinkedErratum {
  id: string;
  /** Every link of the erratum to the item is. */ fuzzy: boolean;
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
/** Which statistic of which row a result is about. */
export interface ResultCell {
  /** The row's index in the cells of the result's `block`. */ row: number;
  /** The row's name without marks. */ name: string;
  /** The label of the statistic, "Category" or "Type". */ column: string;
  /** The grade that the value is for, when the item has grades. */ grade?: string;
}
export interface BlockResult {
  item: string;
  block?: string;
  textSha?: string;
  class?: Block["class"];
  result: ResultName;
  note?: string;
  mark?: Mark;
  /** For `match-ref`, the references left out. */ refs?: string[];
  /** For a row of a shared table, whose id is then `block`. */ cell?: ResultCell;
  /** The result keeps the item from being confirmed although it has a note. */ blocking?: true;
  book?: string;
  aon?: string;
  url?: string;
  reserved?: string[];
  errata?: string[];
}
export interface ItemResult {
  id: string;
  confirmed: boolean;
  /** `<kind> <textSha>` by block id, in printed order, of every block the entry had when it was checked. */ blocks?: Record<
    string,
    string
  >;
  /** `<kind> <textSha>` by block id, of every block that its rows depend on (`sourcesOf`); unset when there is none. */ sources?: Record<
    string,
    string
  >;
  results: BlockResult[];
  notes: string[];
  clarifications: string[];
}

/** Starts each row of a table whose columns can't be resolved. */
export const UNCLEAR_TABLE = "[unclear table]";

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
