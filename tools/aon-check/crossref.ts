// SPDX-License-Identifier: Apache-2.0
// Page references that a page may lack or reword (AON-008).
import type { Segment } from "./types.ts";

/** Book titles and corpus heading names, normalized with `normalizeLabel`. */
export interface RefContext {
  titles: string[];
  headings: ReadonlySet<string>;
}

export interface Ref {
  start: number;
  end: number;
  text: string;
}

export function pageRefs(book: string, context: RefContext): Ref[] {
  throw new Error("not implemented", { cause: [book, context] });
}

/** Whether `book` equals `parts` in order, and which references were left out. A `;` or `,` at a boundary is ignored only between two `field` parts, and case only in a field's label. */
export function equalParts(
  book: string,
  parts: Segment[],
  context: RefContext,
): { equal: boolean; refs: string[] } {
  throw new Error("not implemented", { cause: [book, parts, context] });
}
