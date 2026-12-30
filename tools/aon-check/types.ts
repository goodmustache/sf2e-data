// SPDX-License-Identifier: Apache-2.0
// Shared types of aon-check: addresses, page segments, book items and results (AON-001 to AON-009).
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
  /** `<kind> <textSha>` by block id, in printed order, of every block the entry had when it was checked. */ blocks?: Record<
    string,
    string
  >;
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
