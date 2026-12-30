// SPDX-License-Identifier: Apache-2.0
// The word diff of a `differs` result (AON-009).

/** Marks words as `[-only in the book-]` and `{+only on the page+}`. */
export function wordDiff(book: string, aon: string): string {
  throw new Error("not implemented", { cause: [book, aon] });
}
