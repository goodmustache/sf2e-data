// SPDX-License-Identifier: Apache-2.0
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Block } from "../../extract/types.ts";

/** Writes an invented corpus: `manifest.json` (sources in the given order) and each book's `blocks.jsonl`. */
export function writeCorpus(
  dir: string,
  books: Record<string, Partial<Block>[]>,
): void {
  mkdirSync(dir, { recursive: true });
  const ids = Object.keys(books);
  writeFileSync(
    join(dir, "manifest.json"),
    JSON.stringify({
      generated: "x",
      duplicates: [],
      sources: ids.map((id) => ({ id })),
    }),
  );
  for (const [id, blocks] of Object.entries(books)) {
    mkdirSync(join(dir, id), { recursive: true });
    const lines = blocks.map((b, i) =>
      JSON.stringify({
        id: `${id}:${i}`,
        book: id,
        headings: [],
        entry: "",
        kind: "rules",
        page: null,
        pdfPage: 1,
        class: "orc",
        conf: 1,
        basis: "",
        textSha: "",
        stage: "",
        ...b,
      }),
    );
    writeFileSync(
      join(dir, id, "blocks.jsonl"),
      lines.map((l) => `${l}\n`).join(""),
    );
  }
}
