// SPDX-License-Identifier: Apache-2.0
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Block } from "../types.ts";

/** The `Block` fields in contract order; the written object follows it. */
const FIELD_ORDER: (keyof Block)[] = [
  "id",
  "book",
  "headings",
  "entry",
  "kind",
  "entryType",
  "level",
  "actions",
  "traits",
  "variants",
  "page",
  "pdfPage",
  "pageEnd",
  "bbox",
  "text",
  "cells",
  "class",
  "conf",
  "basis",
  "refs",
  "ocr",
  "needsReview",
  "textSha",
  "stage",
];

export function blockLine(block: Block): string {
  const out: Record<string, unknown> = {};
  for (const key of FIELD_ORDER) {
    if (block[key] !== undefined) out[key] = block[key];
  }
  return JSON.stringify(out);
}

export function writeJsonl(dir: string, blocks: Block[]): void {
  writeFileSync(
    join(dir, "blocks.jsonl"),
    blocks.map((b) => `${blockLine(b)}\n`).join(""),
  );
}
