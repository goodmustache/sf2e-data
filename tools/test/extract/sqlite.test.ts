// SPDX-License-Identifier: Apache-2.0
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildCorpusDb, writeBook } from "../../extract/write/index.ts";
import type { Block, Manifest } from "../../extract/types.ts";
import { block, ENTRY, result } from "./helpers-corpus.ts";

let out: string;
beforeEach(() => {
  out = mkdtempSync(join(tmpdir(), "sf2e-extract-"));
});
afterEach(() => {
  rmSync(out, { recursive: true, force: true });
});

const manifest: Manifest = {
  generated: "now",
  duplicates: [],
  unlinked: [],
  errors: [],
  sources: [
    {
      id: "tb",
      title: "Test Book",
      kind: "core",
      profile: "tagged",
      file: "tb.pdf",
      sha256: "0".repeat(64),
      pdfPages: 1,
      pageMap: { printed: [], source: "none", mismatches: [] },
      buildKey: "k",
      stages: {},
      counts: {},
      needsReview: 0,
      unknownTypes: [],
      staleOverrides: [],
    },
  ],
};

async function book(blocks: Block[]): Promise<void> {
  const dir = join(out, "tb");
  mkdirSync(dir, { recursive: true });
  await writeBook(dir, result(blocks), ENTRY);
}

const q = (
  path: string,
  sql: string,
  ...args: string[]
): Record<string, unknown>[] => {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare(sql).all(...args);
  } finally {
    db.close();
  }
};

describe("corpus database", () => {
  it("[EXTRACT-022] FTS finds a phrase across a former line break and ignores curly quotes", async () => {
    await book([
      block({
        id: "b1",
        entry: "e1",
        kind: "rules",
        text: "The lamp glows softly",
      }),
      block({ id: "b2", entry: "e1", kind: "rules", text: "Don’t   stop" }),
      block({
        id: "b3",
        entry: "e1",
        kind: "table",
        cells: [["Alpha", "Beta"]],
      }),
    ]);
    await buildCorpusDb(out, manifest);
    const db = join(out, "corpus.sqlite");
    expect(
      q(db, `SELECT id FROM blocks_fts WHERE blocks_fts MATCH '"lamp glows"'`),
    ).toEqual([{ id: "b1" }]);
    expect(
      q(db, `SELECT id FROM blocks_fts WHERE blocks_fts MATCH '"don''t stop"'`),
    ).toEqual([{ id: "b2" }]);
    expect(
      q(db, `SELECT id FROM blocks_fts WHERE blocks_fts MATCH '"alpha beta"'`),
    ).toEqual([{ id: "b3" }]);
    const row = q(
      db,
      "SELECT book, title, file, line, needs_review FROM blocks WHERE id = 'b1'",
    )[0];
    expect(row).toMatchObject({
      book: "tb",
      title: "Test Book",
      needs_review: 0,
    });
    expect(String(row?.["file"])).toMatch(/^tb\/\d\d-chapter\.md$/);
    expect(typeof row?.["line"]).toBe("number");
  });

  it("[EXTRACT-022] entries table has aliases for parenthetical names", async () => {
    await book([
      block({
        id: "b1",
        entry: "e1",
        kind: "rules",
        headings: ["Chapter", "Glowmoth (Tool)"],
        text: "x",
      }),
    ]);
    await buildCorpusDb(out, manifest);
    const e = q(
      join(out, "corpus.sqlite"),
      "SELECT name, aliases, page FROM entries WHERE id = 'e1'",
    )[0];
    expect(e?.["name"]).toBe("Glowmoth (Tool)");
    expect(JSON.parse(String(e?.["aliases"]))).toEqual(["Glowmoth", "Tool"]);
    expect(e?.["page"]).toBe("3");
  });

  it("[EXTRACT-023] errata rows come from errata.jsonl and stay empty without it", async () => {
    await book([block({ id: "b1", entry: "e1", kind: "rules", text: "x" })]);
    await buildCorpusDb(out, manifest);
    expect(q(join(out, "corpus.sqlite"), "SELECT * FROM errata")).toEqual([]);
    writeFileSync(
      join(out, "errata.jsonl"),
      [
        { errata: "e", target: "t", primary: true, fuzzy: false },
        { errata: "e", target: "u", primary: false, fuzzy: true, row: "Saw" },
      ]
        .map((l) => `${JSON.stringify(l)}\n`)
        .join(""),
    );
    await buildCorpusDb(out, manifest);
    expect(
      q(
        join(out, "corpus.sqlite"),
        'SELECT errata, target, "primary", fuzzy, row FROM errata',
      ),
    ).toEqual([
      { errata: "e", target: "t", primary: 1, fuzzy: 0, row: null },
      { errata: "e", target: "u", primary: 0, fuzzy: 1, row: "Saw" },
    ]);
    expect(
      q(join(out, "corpus.sqlite"), "SELECT id, title, kind, file FROM books"),
    ).toEqual([{ id: "tb", title: "Test Book", kind: "core", file: "tb.pdf" }]);
  });

  it("[EXTRACT-022] a failing build rejects and leaves no temp files", async () => {
    mkdirSync(join(out, "tb"), { recursive: true });
    writeFileSync(join(out, "tb", "blocks.jsonl"), "not json\n");
    await expect(buildCorpusDb(out, manifest)).rejects.toThrow();
    expect(
      readdirSync(out).filter((f) => f.startsWith("corpus.sqlite")),
    ).toEqual([]);
  });

  it("[EXTRACT-022] corpus.sqlite is replaced by rename", async () => {
    await book([block({ id: "old", entry: "e1", kind: "rules", text: "old" })]);
    await buildCorpusDb(out, manifest);
    const reader = new DatabaseSync(join(out, "corpus.sqlite"), {
      readOnly: true,
    });
    reader.exec("BEGIN");
    expect(reader.prepare("SELECT id FROM blocks").all()).toEqual([
      { id: "old" },
    ]);
    try {
      await book([
        block({ id: "new", entry: "e1", kind: "rules", text: "new" }),
      ]);
      writeFileSync(join(out, "corpus.sqlite.tmp"), "stale");
      await buildCorpusDb(out, manifest);
      expect(existsSync(join(out, "corpus.sqlite.tmp"))).toBe(false);
      expect(reader.prepare("SELECT id FROM blocks").all()).toEqual([
        { id: "old" },
      ]);
    } finally {
      reader.close();
    }
    expect(q(join(out, "corpus.sqlite"), "SELECT id FROM blocks")).toEqual([
      { id: "new" },
    ]);
  });
});
