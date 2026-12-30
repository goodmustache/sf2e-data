// SPDX-License-Identifier: Apache-2.0
import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { normalizeForSearch } from "../normalize.ts";
import type { Block, ErrataLink, Manifest } from "../types.ts";
import { entryName, type Placement } from "./markdown.ts";

const SCHEMA = `
CREATE TABLE blocks(id TEXT PRIMARY KEY, book TEXT, title TEXT, entry TEXT, kind TEXT, page TEXT, pdf_page INTEGER, headings TEXT, class TEXT, needs_review INTEGER, file TEXT, line INTEGER);
CREATE VIRTUAL TABLE blocks_fts USING fts5(id UNINDEXED, text, tokenize = 'unicode61 remove_diacritics 2');
CREATE TABLE entries(id TEXT PRIMARY KEY, book TEXT, name TEXT, aliases TEXT, headings TEXT, page TEXT, file TEXT, line INTEGER);
CREATE TABLE errata(errata TEXT, target TEXT, "primary" INTEGER, fuzzy INTEGER, row TEXT);
CREATE TABLE books(id TEXT, title TEXT, kind TEXT, file TEXT);
`;

function readLines<T>(path: string, parse: (line: string) => T): T[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map(parse);
}

/** The name without its parenthetical, and the parenthetical alone. */
export function aliasesOf(name: string): string[] {
  const m = /^(.*?)\s*\(([^()]*)\)\s*$/.exec(name);
  if (m === null) return [];
  return [m[1] ?? "", m[2] ?? ""].filter((a) => a !== "" && a !== name);
}

function searchText(b: Block): string {
  return normalizeForSearch(
    b.cells === undefined
      ? (b.text ?? "")
      : b.cells.map((r) => r.join(" ")).join(" "),
  );
}

const TMP_SUFFIXES = ["", "-journal", "-wal", "-shm"];

/**
 * Builds `corpus.sqlite` beside the book folders; readers see the old file or the new one.
 * `entries` holds every block group, sections included, so `find` can locate headings that are not TYPE entries.
 */
export async function buildCorpusDb(
  out: string,
  manifest: Manifest,
): Promise<void> {
  const final = join(out, "corpus.sqlite");
  const tmp = `${final}.tmp`;
  for (const suffix of TMP_SUFFIXES) rmSync(`${tmp}${suffix}`, { force: true });
  const db = new DatabaseSync(tmp);
  try {
    db.exec(SCHEMA);
    db.exec("BEGIN");
    const insBlock = db.prepare(
      "INSERT INTO blocks VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
    );
    const insFts = db.prepare("INSERT INTO blocks_fts (id, text) VALUES (?,?)");
    const insEntry = db.prepare("INSERT INTO entries VALUES (?,?,?,?,?,?,?,?)");
    const insBook = db.prepare("INSERT INTO books VALUES (?,?,?,?)");
    for (const src of manifest.sources) {
      insBook.run(src.id, src.title, src.kind, src.file);
      const blocks = readLines(
        join(out, src.id, "blocks.jsonl"),
        (l) => JSON.parse(l) as Block,
      );
      const linesPath = join(out, src.id, "lines.json");
      const placement: Placement = existsSync(linesPath)
        ? (JSON.parse(readFileSync(linesPath, "utf8")) as Placement)
        : {};
      const seen = new Set<string>();
      for (const b of blocks) {
        const at = placement[b.id];
        const file = at === undefined ? null : `${src.id}/${at[0]}`;
        const line = at?.[1] ?? null;
        insBlock.run(
          b.id,
          src.id,
          src.title,
          b.entry,
          b.kind,
          b.page,
          b.pdfPage,
          JSON.stringify(b.headings),
          b.class,
          b.needsReview === undefined || b.needsReview.length === 0 ? 0 : 1,
          file,
          line,
        );
        insFts.run(b.id, searchText(b));
        if (!seen.has(b.entry)) {
          seen.add(b.entry);
          const name = entryName(b);
          insEntry.run(
            b.entry,
            src.id,
            name,
            JSON.stringify(aliasesOf(name)),
            JSON.stringify(b.headings),
            b.page,
            file,
            line,
          );
        }
      }
    }
    const insErrata = db.prepare(
      'INSERT INTO errata (errata, target, "primary", fuzzy, row) VALUES (?,?,?,?,?)',
    );
    for (const l of readLines(
      join(out, "errata.jsonl"),
      (x) => JSON.parse(x) as ErrataLink,
    )) {
      insErrata.run(
        l.errata,
        l.target,
        l.primary ? 1 : 0,
        l.fuzzy ? 1 : 0,
        l.row ?? null,
      );
    }
    db.exec("COMMIT");
  } catch (e) {
    db.close();
    for (const suffix of TMP_SUFFIXES)
      rmSync(`${tmp}${suffix}`, { force: true });
    throw e;
  }
  db.close();
  renameSync(tmp, final);
}
