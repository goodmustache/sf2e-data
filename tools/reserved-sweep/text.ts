// SPDX-License-Identifier: Apache-2.0
const SMALL = new Set([
  "of",
  "the",
  "and",
  "in",
  "a",
  "to",
  "for",
  "on",
  "or",
  "by",
  "with",
  "from",
  "at",
  "as",
  "an",
]);

/** Curly quotes to straight, whitespace runs to one space. */
export function fold(s: string): string {
  return s
    .replace(/[\u2019\u2018]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\s+/g, " ");
}

/** Title-cases only the all-caps words; small words stay lowercase except first; a letter after `-` is capitalised. */
export function titleCase(s: string): string {
  const words = s.split(/\s+/).filter((w) => w !== "");
  return words
    .map((w, i) => {
      if (w !== w.toUpperCase() || w === w.toLowerCase()) return w;
      const l = w.toLowerCase();
      if (i > 0 && SMALL.has(l)) return l;
      const cs = Array.from(l);
      return cs
        .map((c, k) => (k === 0 || cs[k - 1] === "-" ? c.toUpperCase() : c))
        .join("");
    })
    .join(" ");
}

const WORD = /[\p{L}\p{N}]/u;

/** Index of the next whole-word occurrence of `needle` at or after `from`, or -1. */
export function findWord(hay: string, needle: string, from: number): number {
  if (needle === "") return -1;
  let at = from;
  for (;;) {
    const i = hay.indexOf(needle, at);
    if (i < 0) return -1;
    const j = i + needle.length;
    const before =
      i === 0 ? "" : String.fromCodePoint(hay.codePointAt(i - 1) ?? 0);
    const prev =
      i >= 2 && /[\uDC00-\uDFFF]/.test(hay[i - 1] ?? "")
        ? hay.slice(i - 2, i)
        : before;
    const next =
      j >= hay.length ? "" : String.fromCodePoint(hay.codePointAt(j) ?? 0);
    if ((prev === "" || !WORD.test(prev)) && (next === "" || !WORD.test(next)))
      return i;
    at = i + 1;
  }
}

export function containsWord(hay: string, needle: string): boolean {
  return findWord(hay, needle, 0) >= 0;
}
