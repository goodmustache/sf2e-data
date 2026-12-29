// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import type {
  Block,
  BookEntry,
  BookResult,
  ExcerptEntry,
} from "../../extract/types.ts";

export function block(
  over: Partial<Block> & Pick<Block, "id" | "entry" | "kind">,
): Block {
  return {
    book: "Test Book",
    headings: ["Chapter", "Glowmoth"],
    page: "3",
    pdfPage: 5,
    class: "orc",
    conf: 1,
    basis: "test",
    textSha: "abc",
    stage: "s",
    ...over,
  };
}

export function result(blocks: Block[]): BookResult {
  return {
    blocks,
    pageMap: { printed: [], source: "none", mismatches: [] },
    images: [],
    report: {
      unknownTypes: [],
      needsReview: 0,
      staleOverrides: [],
      warnings: [],
    },
  };
}

/** The count and hash that `entries` pins for the blocks `rows` [EXTRACT-045]. */
export const pinsOf = (
  rows: [kind: string, text: string, cells?: string[][]][],
): Pick<ExcerptEntry, "blocks" | "blocksSha"> => ({
  blocks: rows.length,
  blocksSha: createHash("sha256")
    .update(
      JSON.stringify(
        rows.map(([kind, text, cells]) => [kind, text, cells ?? null]),
      ),
    )
    .digest("hex"),
});

/** The two entries of `excerptBook` that tests list. */
export const EXCERPT: ExcerptEntry[] = [
  {
    heading: "Glow Mite",
    type: "SPELL",
    level: "1",
    pdfPages: [2],
    under: ["Hymns", "Hymns"],
    ...pinsOf([
      ["heading", "GLOW MITE SPELL 1"],
      ["trait-line", "LIGHT"],
      ["rules", "A mite of light circles the target until dawn."],
    ]),
    namedIn: [{ book: "player-core", page: "10" }],
  },
  {
    heading: "Lamp Hymn",
    type: "SPELL",
    level: "3",
    pdfPages: [3, 4],
    under: ["Hymns", "Hymns"],
    ...pinsOf([
      ["heading", "LAMP HYMN SPELL 3"],
      ["trait-line", "LIGHT SONIC UNCOMMON"],
      ["rules", "Range 30 feet"],
      [
        "rules",
        "You hum a tune that every lamp in the area repeats until the lamps burn out.",
      ],
      ["outcome", "Success The target hears one verse."],
    ]),
    namedIn: [{ book: "player-core", page: "11" }],
  },
];

export const ENTRY: BookEntry = {
  sha256: "0".repeat(64),
  id: "tb",
  title: "Test Book",
  kind: "core",
  profile: "tagged",
};
