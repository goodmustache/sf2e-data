// SPDX-License-Identifier: Apache-2.0
// The word diff of a `differs` result (AON-009).

const wordsOf = (text: string): string[] =>
  text.split(/\s+/).filter((w) => w !== "");

/** Marks words as `[-only in the book-]` and `{+only on the page+}`. */
export function wordDiff(book: string, aon: string): string {
  const a = wordsOf(book);
  const b = wordsOf(aon);
  // common[i][j] is the length of the longest common sequence of a from i and b from j.
  const common = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  );
  const at = (i: number, j: number): number => common[i]?.[j] ?? 0;
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      common[i]![j] =
        a[i] === b[j]
          ? at(i + 1, j + 1) + 1
          : Math.max(at(i + 1, j), at(i, j + 1));

  const out: string[] = [];
  let gone: string[] = [];
  let added: string[] = [];
  const flush = (): void => {
    if (gone.length > 0) out.push(`[-${gone.join(" ")}-]`);
    if (added.length > 0) out.push(`{+${added.join(" ")}+}`);
    gone = [];
    added = [];
  };
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length)
    if (i < a.length && j < b.length && a[i] === b[j]) {
      flush();
      out.push(a[i]!);
      i++;
      j++;
    } else if (j >= b.length || (i < a.length && at(i + 1, j) >= at(i, j + 1)))
      gone.push(a[i++]!);
    else added.push(b[j++]!);
  flush();
  return out.join(" ");
}
