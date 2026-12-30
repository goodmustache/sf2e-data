// SPDX-License-Identifier: Apache-2.0
// Finds an entry's part of a page and joins its further pages (AON-005).
import type {
  BookItem,
  Heading,
  PageModel,
  PageUrl,
  Segment,
} from "./types.ts";

export type Located = {
  segments: Segment[];
  heading: Heading;
  notes: string[];
};

/** One part for each heading that has the entry's name; empty when the page is the wrong one. */
export function locate(
  model: PageModel,
  item: BookItem,
  as?: string,
): Located[] {
  throw new Error("not implemented", { cause: [model, item, as] });
}

/** The names on the page, for the `wrong-page` message. */
export function pageNames(model: PageModel): string[] {
  throw new Error("not implemented", { cause: [model] });
}

/** Puts the segments of each page in the place of the placeholder that names it; `unused` holds the pages that none names. */
export function fillPlaceholders(
  segments: Segment[],
  pages: PageModel[],
  children: BookItem["children"],
): { segments: Segment[]; notes: string[]; unused: PageUrl[] } {
  throw new Error("not implemented", { cause: [segments, pages, children] });
}
