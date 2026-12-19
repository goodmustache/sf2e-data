// SPDX-License-Identifier: Apache-2.0
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Block, BlockKind, Class } from "../extract/types.ts";

export interface SweepBlock {
  book: string;
  id: string;
  kind: BlockKind;
  class: Class;
  entry: string;
  headings: string[];
  page: string | null;
  text: string;
}

export class CorpusError extends Error {}

/** Every run of whitespace, Unicode whitespace included, as one space, so the sweep's patterns can match plain spaces. */
const oneSpace = (s: string): string => s.replace(/\s+/g, " ");

function textOf(b: Block): string {
  if (b.text !== undefined && b.text !== "") return b.text;
  return (b.cells ?? []).map((r) => r.join(" | ")).join(" ; ");
}

const isStr = (v: unknown): v is string => typeof v === "string";
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** True when `v` has the fields the sweep reads, with the types it relies on. */
function isBlock(v: unknown): v is Block {
  if (!isObj(v)) return false;
  return (
    isStr(v.id) &&
    isStr(v.kind) &&
    isStr(v.class) &&
    isStr(v.entry) &&
    Array.isArray(v.headings) &&
    v.headings.every(isStr) &&
    (v.page === null || isStr(v.page)) &&
    (v.text === undefined || isStr(v.text)) &&
    (v.cells === undefined ||
      (Array.isArray(v.cells) &&
        v.cells.every((r) => Array.isArray(r) && r.every(isStr))))
  );
}

/** Reads a book's `blocks.jsonl` ([] when missing); a line that is not JSON or not a well-formed block is a CorpusError naming the book and line. */
function readBook(root: string, book: string): Block[] {
  const path = join(root, book, "blocks.jsonl");
  if (!existsSync(path)) return [];
  const out: Block[] = [];
  readFileSync(path, "utf8")
    .split("\n")
    .forEach((l, i) => {
      if (l === "") return;
      let v: unknown;
      try {
        v = JSON.parse(l);
      } catch {
        throw new CorpusError(
          "malformed blocks.jsonl in book " + book + " at line " + (i + 1),
        );
      }
      if (!isBlock(v))
        throw new CorpusError(
          "malformed block in book " + book + " at line " + (i + 1),
        );
      out.push(v);
    });
  return out;
}

/** Every block of every manifest book, in manifest order; a book without `blocks.jsonl` is skipped. */
export function readCorpus(root: string): SweepBlock[] {
  const path = join(root, "manifest.json");
  if (!existsSync(path))
    throw new CorpusError(`no manifest.json under ${root}`);
  let ids: string[];
  try {
    const m: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!isObj(m) || !Array.isArray(m.sources))
      throw new Error("sources is not a list");
    ids = m.sources.map((s: unknown) => {
      if (!isObj(s) || !isStr(s.id))
        throw new Error("a source has no string id");
      return s.id;
    });
  } catch (e) {
    throw new CorpusError(`unreadable manifest.json: ${(e as Error).message}`);
  }
  return ids.flatMap((book) =>
    readBook(root, book).map((b) => ({
      book,
      id: b.id,
      kind: b.kind,
      class: b.class,
      entry: b.entry,
      headings: b.headings.map(oneSpace),
      page: b.page,
      text: oneSpace(textOf(b)),
    })),
  );
}
