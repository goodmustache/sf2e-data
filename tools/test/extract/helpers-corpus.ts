// SPDX-License-Identifier: Apache-2.0
import type { Block, BookEntry, BookResult } from "../../extract/types.ts";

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

export const ENTRY: BookEntry = {
  sha256: "0".repeat(64),
  id: "tb",
  title: "Test Book",
  kind: "core",
  profile: "tagged",
};
