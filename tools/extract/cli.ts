// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { readBlocksFile } from "./blocks.ts";
import { checkCitations, formatProblem } from "./citations.ts";
import { defaultOut } from "./outdir.ts";
import { normalizeForSearch } from "./normalize.ts";
import { run } from "./spawn.ts";
import type { Block } from "./types.ts";

export const WARNING = "Reserved or unclassified: read, never paste";
const USAGE = [
  "usage: corpus <command> [--json] [--limit n]",
  "  find <name>            entries by name or alias",
  "  grep <phrase>          phrase search over block text",
  "  show <id>              a block or an entry",
  "  page <book> <printed>  blocks on a printed page",
  "  cite <id>              Rules line and page only",
  "  errata <id>            errata links for an entry or an errata item",
  "  check-citations <path>...  Rules: citations checked against corpus heading paths",
];

interface Io {
  out: (s: string) => void;
  corpus?: string;
}
interface Flags {
  json: boolean;
  limit: number;
  args: string[];
  badLimit: boolean;
}
type Row = Record<string, unknown>;

interface Ctx {
  db: DatabaseSync;
  root: string;
  io: Io;
  flags: Flags;
  books: Map<string, Map<string, Block>>;
}
/** Returns false when the command reports a failure. */
type Command = (ctx: Ctx) => boolean;

function parseFlags(argv: string[]): Flags {
  const flags: Flags = { json: false, limit: 20, args: [], badLimit: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? "";
    if (a === "--json") flags.json = true;
    else if (a === "--limit") {
      const n = Number(argv[++i]);
      if (Number.isInteger(n) && n > 0) flags.limit = n;
      else flags.badLimit = true;
    } else flags.args.push(a);
  }
  return flags;
}

const pageOf = (v: unknown): string =>
  v === null || v === undefined ? "?" : str(v);
const isWarned = (cls: string): boolean => cls !== "orc";

function bookOf(id: string): string {
  const i = id.indexOf("/");
  return i < 0 ? id : id.slice(0, i);
}

function loadBlock(ctx: Ctx, id: string): Block | undefined {
  const book = bookOf(id);
  let blocks = ctx.books.get(book);
  if (blocks === undefined) {
    blocks = new Map();
    for (const b of readBlocksFile(join(ctx.root, book, "blocks.jsonl")))
      blocks.set(b.id, b);
    ctx.books.set(book, blocks);
  }
  return blocks.get(id);
}

function textOf(b: Block | undefined): string {
  if (b === undefined) return "";
  if (b.cells !== undefined)
    return b.cells.map((r) => r.join(" | ")).join("\n");
  return b.text ?? "";
}

function all(ctx: Ctx, sql: string, ...params: (string | number)[]): Row[] {
  return ctx.db.prepare(sql).all(...params);
}

const str = (v: unknown): string =>
  typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
const headingsOf = (v: unknown): string[] => JSON.parse(str(v)) as string[];
const RULES = "Rules:";
const rulesLine = (title: unknown, headings: unknown): string =>
  `${RULES} ${[str(title), ...headingsOf(headings)].join(" › ")}`;
const where = (r: Row): string =>
  `${r["file"] === null ? "?" : str(r["file"])}:${r["line"] === null ? "?" : str(r["line"])}`;

function blockRow(ctx: Ctx, r: Row): Row {
  const b = loadBlock(ctx, str(r["id"]));
  return {
    id: str(r["id"]),
    rules: rulesLine(r["title"], r["headings"]),
    page: r["page"],
    pdfPage: r["pdf_page"],
    file: r["file"],
    line: r["line"],
    kind: str(r["kind"]),
    class: str(r["class"]),
    ...(isWarned(str(r["class"])) ? { warning: WARNING } : {}),
    text: textOf(b),
  };
}

function printBlock(ctx: Ctx, row: Row, header: boolean): void {
  const { io } = ctx;
  if (header)
    io.out(
      `${str(row["id"])} p${pageOf(row["page"])} class=${str(row["class"])}`,
    );
  if (row["warning"] !== undefined) io.out(WARNING);
  if (row["text"] !== "") io.out(str(row["text"]));
}

/** Links whose target is the entry (or section) id or the id of one of its blocks. */
function errataOf(ctx: Ctx, entry: string, blockIds: string[] = []): Row[] {
  const ids = [entry, ...blockIds];
  const marks = ids.map(() => "?").join(",");
  return all(
    ctx,
    `SELECT errata, "primary", fuzzy FROM errata WHERE target IN (${marks}) ORDER BY rowid`,
    ...ids,
  ).map((r) => ({
    errata: str(r["errata"]),
    primary: r["primary"] === 1,
    fuzzy: r["fuzzy"] === 1,
  }));
}

/** The shared class when every block agrees, otherwise `mixed`. */
function entryClass(blocks: Row[]): string {
  const classes = new Set(blocks.map((b) => str(b["class"])));
  const [only] = classes;
  return classes.size === 1 && only !== undefined
    ? only
    : classes.size === 0
      ? "unknown"
      : "mixed";
}

const errataLine = (r: Row): string =>
  `errata: ${str(r["errata"])} [${r["primary"] === true ? "primary" : "secondary"}]${r["fuzzy"] === true ? " fuzzy" : ""}`;

const BLOCKS =
  "SELECT id, title, headings, page, pdf_page, file, line, kind, class FROM blocks";

function entryView(ctx: Ctx, e: Row): Row {
  const blocks = all(
    ctx,
    `${BLOCKS} WHERE entry = ? ORDER BY rowid`,
    str(e["id"]),
  ).map((r) => blockRow(ctx, r));
  const title = all(
    ctx,
    "SELECT title FROM books WHERE id = ?",
    str(e["book"]),
  )[0]?.["title"];
  return {
    id: str(e["id"]),
    rules: rulesLine(title, e["headings"]),
    page: e["page"],
    pdfPage: blocks[0]?.["pdfPage"] ?? null,
    file: e["file"],
    line: e["line"],
    class: entryClass(blocks),
    blocks,
    errata: errataOf(
      ctx,
      str(e["id"]),
      blocks.map((b) => str(b["id"])),
    ),
  };
}

function printEntry(ctx: Ctx, v: Row): void {
  const { io } = ctx;
  io.out(str(v["rules"]));
  io.out(
    `p${pageOf(v["page"])} (pdf ${str(v["pdfPage"])}) ${where(v)} class=${str(v["class"])}`,
  );
  for (const b of v["blocks"] as Row[]) printBlock(ctx, b, false);
  for (const r of v["errata"] as Row[]) io.out(errataLine(r));
}

function emit(ctx: Ctx, rows: Row[], print: (r: Row) => void): void {
  if (ctx.flags.json) ctx.io.out(JSON.stringify(rows, null, 2));
  else for (const r of rows) print(r);
}

/** An entry or a block by id in one query, entries first; `what` is 0 for an entry. Columns an entry lacks are NULL. */
const SHOW_LOOKUP = `SELECT 0 AS what, id, book, NULL AS title, headings, page, NULL AS pdf_page, file, line, NULL AS kind, NULL AS class, NULL AS entry FROM entries WHERE id = ?1
  UNION ALL SELECT 1, id, NULL, title, headings, page, pdf_page, file, line, kind, class, entry FROM blocks WHERE id = ?1 ORDER BY what LIMIT 1`;

const ENTRIES =
  "SELECT id, book, name, aliases, headings, page, file, line FROM entries";

function findEntries(ctx: Ctx, name: string): Row[] {
  const q = normalizeForSearch(name);
  const rows = all(ctx, `${ENTRIES} ORDER BY rowid`);
  const names = (r: Row): string[] =>
    [str(r["name"]), ...(JSON.parse(str(r["aliases"])) as string[])].map(
      normalizeForSearch,
    );
  const exact = rows.filter((r) => names(r).includes(q));
  if (exact.length > 0) return exact;
  const prefix = rows.filter((r) => names(r).some((n) => n.startsWith(q)));
  if (prefix.length > 0) return prefix;
  const words = q.split(" ").filter((w) => w !== "");
  return rows.filter((r) =>
    names(r).some((n) => words.every((w) => n.includes(w))),
  );
}

function need(ctx: Ctx, n: number, usage: string): boolean {
  if (ctx.flags.args.length >= n) return true;
  ctx.io.out(`usage: corpus ${usage}`);
  return false;
}

const fail = (ctx: Ctx, message: string): boolean => {
  ctx.io.out(message);
  return false;
};

const QUERIES: Record<string, Command> = {
  find(ctx) {
    if (!need(ctx, 1, "find <name>")) return false;
    const found = findEntries(ctx, ctx.flags.args.join(" ")).map((e) =>
      entryView(ctx, e),
    );
    if (found.length === 0)
      return fail(ctx, `no entry named "${ctx.flags.args.join(" ")}"`);
    emit(ctx, found, (v) => printEntry(ctx, v));
    return true;
  },
  grep(ctx) {
    if (!need(ctx, 1, "grep <phrase>")) return false;
    const phrase = normalizeForSearch(ctx.flags.args.join(" "))
      .split('"')
      .join('""');
    const hits = all(
      ctx,
      "SELECT id FROM blocks_fts WHERE blocks_fts MATCH ? ORDER BY rank LIMIT ?",
      `"${phrase}"`,
      ctx.flags.limit,
    );
    const rows = hits
      .flatMap((h) => all(ctx, `${BLOCKS} WHERE id = ?`, str(h["id"])))
      .map((r) => blockRow(ctx, r));
    emit(ctx, rows, (r) => printBlock(ctx, r, true));
    return true;
  },
  show(ctx) {
    if (!need(ctx, 1, "show <id>")) return false;
    const id = ctx.flags.args[0] ?? "";
    const found = all(ctx, SHOW_LOOKUP, id)[0];
    if (found === undefined) return fail(ctx, `no block or entry "${id}"`);
    if (found["what"] === 0) {
      emit(ctx, [entryView(ctx, found)], (v) => printEntry(ctx, v));
      return true;
    }
    const row = {
      ...blockRow(ctx, found),
      errata: errataOf(ctx, str(found["entry"]), [id]),
    };
    emit(ctx, [row], (r) => {
      ctx.io.out(str(r["rules"]));
      printBlock(ctx, r, true);
      for (const l of r["errata"] as Row[]) ctx.io.out(errataLine(l));
    });
    return true;
  },
  page(ctx) {
    if (!need(ctx, 2, "page <book> <printed>")) return false;
    const [book = "", printed = ""] = ctx.flags.args;
    const ids = all(
      ctx,
      "SELECT id FROM books WHERE id = ? OR lower(title) = lower(?)",
      book,
      book,
    );
    const id = str(ids[0]?.["id"]);
    const rows = all(
      ctx,
      `${BLOCKS} WHERE book = ? AND page = ? ORDER BY rowid`,
      id,
      printed,
    ).map((r) => blockRow(ctx, r));
    if (rows.length === 0)
      return fail(ctx, `no blocks on page ${printed} of "${book}"`);
    emit(ctx, rows, (r) => printBlock(ctx, r, true));
    return true;
  },
  cite(ctx) {
    if (!need(ctx, 1, "cite <id>")) return false;
    const id = ctx.flags.args[0] ?? "";
    const row =
      all(ctx, `${BLOCKS} WHERE id = ?`, id)[0] ??
      all(
        ctx,
        `SELECT e.id AS id, b.title AS title, e.headings AS headings, e.page AS page FROM entries e JOIN books b ON b.id = e.book WHERE e.id = ?`,
        id,
      )[0];
    if (row === undefined) return fail(ctx, `no block or entry "${id}"`);
    const cite = {
      id,
      rules: rulesLine(row["title"], row["headings"]),
      page: row["page"],
    };
    emit(ctx, [cite], (r) => {
      ctx.io.out(str(r["rules"]));
      ctx.io.out(`p${pageOf(r["page"])}`);
    });
    return true;
  },
  "check-citations"(ctx) {
    if (!need(ctx, 1, "check-citations <path>...")) return false;
    const { ok, problems } = checkCitations(ctx.flags.args, ctx.db);
    for (const p of problems) ctx.io.out(formatProblem(p));
    if (problems.length === 0) ctx.io.out(`${ok} citations ok`);
    return problems.length === 0;
  },
  errata(ctx) {
    if (!need(ctx, 1, "errata <id>")) return false;
    const id = ctx.flags.args[0] ?? "";
    const rows = all(
      ctx,
      'SELECT errata, target, "primary", fuzzy FROM errata WHERE errata = ?1 OR target = ?1 ORDER BY rowid',
      id,
    ).map((r) => ({
      errata: str(r["errata"]),
      target: str(r["target"]),
      primary: r["primary"] === 1,
      fuzzy: r["fuzzy"] === 1,
    }));
    if (rows.length === 0) return fail(ctx, `no errata links for "${id}"`);
    emit(ctx, rows, (r) =>
      ctx.io.out(
        `${str(r["errata"])} -> ${str(r["target"])} [${r["primary"] === true ? "primary" : "secondary"}]${r["fuzzy"] === true ? " fuzzy" : ""}`,
      ),
    );
    return true;
  },
};

export async function main(argv: string[], io: Io): Promise<number> {
  const [command = "", ...rest] = argv;
  const query = QUERIES[command];
  if (query === undefined) {
    for (const l of USAGE) io.out(l);
    return 1;
  }
  const flags = parseFlags(rest);
  if (flags.badLimit) {
    io.out("--limit needs a positive integer");
    return 1;
  }
  const root = io.corpus ?? (await defaultOut(process.cwd(), run));
  const dbPath = join(root, "corpus.sqlite");
  if (!existsSync(dbPath)) {
    io.out("corpus not built: run bun run extract");
    return 1;
  }
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return query({ db, root, io, flags, books: new Map() }) ? 0 : 1;
  } finally {
    db.close();
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2), {
    out: (s) => process.stdout.write(`${s}\n`),
  });
}
