// SPDX-License-Identifier: Apache-2.0
import type { Block, BookEntry, BooksConfig } from "./types.ts";

type Verdict = Pick<Block, "class" | "conf" | "basis">;

const norm = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();

function reservedPath(
  block: Block,
  entry: BookEntry,
  config: BooksConfig,
): boolean {
  const path = block.headings.map(norm);
  const under = (prefixes: string[][] = []): boolean =>
    prefixes.some(
      (p) =>
        p.length > 0 &&
        p.length <= path.length &&
        p.every((level, i) => norm(level) === path[i]),
    );
  if (!under(entry.notReserved) && under(entry.reserved)) return true;
  const names = new Set(config.reservedHeadings.map(norm));
  return path.some((level) => names.has(level));
}

/** Rule 8 [EXTRACT-020]: a heuristic class with its confidence and basis. Italics are never read. */
export function classify(
  block: Block,
  ctx: { entry: BookEntry; config: BooksConfig; inEntry: boolean },
): Verdict {
  const { kind } = block;
  if (kind === "stat-block" || kind === "trait-line" || kind === "table")
    return { class: "orc", conf: 0.9, basis: "kind" };
  if (kind === "outcome") return { class: "orc", conf: 0.9, basis: "kind" };
  if (kind === "map-label")
    return { class: "unknown", conf: 0.3, basis: "map-label" };
  if (kind === "caption")
    return { class: "unknown", conf: 0.3, basis: "caption" };
  if (ctx.inEntry) return { class: "orc", conf: 0.8, basis: "entry" };
  if (kind === "boilerplate")
    return { class: "unknown", conf: 0.3, basis: "boilerplate" };
  if (reservedPath(block, ctx.entry, ctx.config))
    return { class: "reserved", conf: 0.7, basis: "reserved-section" };
  if (kind === "errata-item" || kind === "faq-item")
    return { class: "mixed", conf: 0.5, basis: "errata" };
  return { class: "unknown", conf: 0.3, basis: "default" };
}
