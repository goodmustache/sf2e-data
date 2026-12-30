// SPDX-License-Identifier: Apache-2.0
// Reads an entry, or a run-in paragraph, from the corpus (AON-001).
import type { RefContext } from "./crossref.ts";
import type { BookItem } from "./types.ts";

/** Throws when the id isn't in the corpus. */
export function loadItem(corpus: string, id: string): BookItem {
  throw new Error("not implemented", { cause: [corpus, id] });
}

/** Titles from `books.yaml`, headings from the corpus. */
export function refContext(corpus: string): RefContext {
  throw new Error("not implemented", { cause: [corpus] });
}

/** Unset unless known traits cover the whole line. */
export function traitsOf(
  line: string,
  known: ReadonlySet<string>,
): string[] | undefined {
  throw new Error("not implemented", { cause: [line, known] });
}

export function errataFor(
  corpus: string,
  item: BookItem,
): { id: string; fuzzy: boolean }[] {
  throw new Error("not implemented", { cause: [corpus, item] });
}
