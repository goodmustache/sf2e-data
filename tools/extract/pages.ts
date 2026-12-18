// SPDX-License-Identifier: Apache-2.0
import type { BookEntry, PageMap, RawDoc } from "./types.ts";

const WEB_KINDS: ReadonlySet<string> = new Set(["errata", "faq", "blog"]);

/** Rule 6 [EXTRACT-015]: `/PageLabels` when any exist, else the footer number; none for web kinds. */
export function pageMap(
  doc: RawDoc,
  entry: BookEntry,
  footers: (string | undefined)[],
): PageMap {
  const n = doc.pdfPages;
  if (WEB_KINDS.has(entry.kind))
    return {
      printed: Array<string | null>(n).fill(null),
      source: "none",
      mismatches: [],
    };
  const labels = doc.pageLabels;
  const footerAt = (i: number): string | null => footers[i] ?? null;
  const offset = entry.kind === "scenario" ? 0 : 1;
  const expected = (i: number): string | null =>
    i + 1 - offset >= 1 ? String(i + 1 - offset) : null;
  if (labels?.some((l) => l !== null && l !== "")) {
    const printed = Array.from(
      { length: n },
      (_, i) => labels[i] || footerAt(i),
    );
    const mismatches: number[] = [];
    printed.forEach((p, i) => {
      const f = footerAt(i);
      if (labels[i] && f !== null && p !== f) mismatches.push(i + 1);
    });
    return { printed, source: "labels", mismatches };
  }
  const printed = Array.from(
    { length: n },
    (_, i) => footerAt(i) ?? expected(i),
  );
  const mismatches: number[] = [];
  footers.forEach((f, i) => {
    if (f !== undefined && i < n && f !== expected(i)) mismatches.push(i + 1);
  });
  return {
    printed,
    source: footers.some((f) => f !== undefined) ? "footer" : "none",
    mismatches,
  };
}

/** All PDF pages (1-based) carrying the printed label. */
export function printedToPdf(map: PageMap, printed: string): number[] {
  const out: number[] = [];
  map.printed.forEach((p, i) => {
    if (p === printed) out.push(i + 1);
  });
  return out;
}
