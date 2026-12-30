// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  blockFields,
  cut,
  DEFAULT_FIELDS,
  type Field,
  FIELDS,
  filterBlocks,
  isField,
  KINDS,
  textOf,
  tsvLine,
} from "./block-query.ts";
import { readBlocksFile } from "./blocks.ts";
import { checkCitations, formatProblem } from "./citations.ts";
import { defaultOut } from "./outdir.ts";
import { normalizeForSearch } from "./normalize.ts";
import { run } from "./spawn.ts";
import type { Block } from "./types.ts";

export const WARNING = "Reserved or unclassified: read, never paste";
const USAGE = [
  "usage: corpus <command> [--json]",
  "  find <name>            entries by name or alias",
  "  grep <phrase>          phrase search over block text",
  "    find, grep: -e <query> (repeatable), --book <id> (repeatable), --limit n, --width n, --brief",
  "  blocks <book>          one tab-separated line per block",
  "    --pdf-page a-b, --page p, --heading <text>, --entry <text>, --kind k, --fields a,b, --limit n, --width n",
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
  limit?: number;
  brief: boolean;
  width?: number;
  queries: string[];
  books: string[];
  pdfPage?: string;
  page?: string;
  heading?: string;
  entry?: string;
  kind?: string;
  fields?: string;
  args: string[];
  /** The options given that only some commands take. */
  used: Set<string>;
  error?: string;
}
type Row = Record<string, unknown>;

interface Ctx {
  db: DatabaseSync;
  root: string;
  io: Io;
  flags: Flags;
  books: Map<string, Map<string, Block>>;
  warned: boolean;
}
/** Returns false when the command reports a failure. */
type Command = (ctx: Ctx) => boolean;

/** The options that take a value, with what each does with it. */
const VALUE_OPTIONS = new Map<string, (flags: Flags, value: string) => void>(
  Object.entries<(flags: Flags, value: string) => void>({
    "-e": (f, v) => f.queries.push(v),
    "--book": (f, v) => f.books.push(v),
    "--pdf-page": (f, v) => (f.pdfPage = v),
    "--page": (f, v) => (f.page = v),
    "--heading": (f, v) => (f.heading = v),
    "--entry": (f, v) => (f.entry = v),
    "--kind": (f, v) => (f.kind = v),
    "--fields": (f, v) => (f.fields = v),
  }),
);
const SEARCH = ["grep", "find"];
const OPTION_COMMANDS = new Map<string, string[]>(
  Object.entries<string[]>({
    "-e": SEARCH,
    "--book": SEARCH,
    "--brief": SEARCH,
    "--limit": [...SEARCH, "blocks"],
    "--width": [...SEARCH, "blocks"],
    "--pdf-page": ["blocks"],
    "--page": ["blocks"],
    "--heading": ["blocks"],
    "--entry": ["blocks"],
    "--kind": ["blocks"],
    "--fields": ["blocks"],
  }),
);

function parseFlags(argv: string[]): Flags {
  const flags: Flags = {
    json: false,
    brief: false,
    queries: [],
    books: [],
    args: [],
    used: new Set(),
  };
  const positive = (option: string, value: string | undefined) => {
    const n = Number(value);
    if (Number.isInteger(n) && n > 0) return n;
    flags.error ??= `${option} needs a positive integer`;
    return undefined;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? "";
    const take = VALUE_OPTIONS.get(a);
    if (a === "--json") flags.json = true;
    else if (a === "--brief") flags.brief = true;
    else if (a === "--limit") flags.limit = positive(a, argv[++i]);
    else if (a === "--width") flags.width = positive(a, argv[++i]);
    else if (take !== undefined) {
      const value = argv[++i] ?? "";
      if (value.trim() === "") flags.error ??= `${a} needs a value`;
      else take(flags, value);
    } else flags.args.push(a);
    if (OPTION_COMMANDS.has(a)) flags.used.add(a);
  }
  return flags;
}

const pageOf = (v: unknown): string =>
  v === null || v === undefined ? "?" : str(v);
const isWarned = (cls: string): boolean => cls !== "orc";
const cutLines = (text: string, width: number | undefined): string =>
  text
    .split("\n")
    .map((l) => cut(l, width))
    .join("\n");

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

/** With `-e`, `--book` or `--width` the warning is printed once per run, not before each block. */
function warn(ctx: Ctx): void {
  const { queries, books, width } = ctx.flags;
  const once = queries.length > 0 || books.length > 0 || width !== undefined;
  if (once && ctx.warned) return;
  ctx.warned = true;
  ctx.io.out(WARNING);
}

function printBlock(ctx: Ctx, row: Row, header: boolean): void {
  const { io } = ctx;
  if (header)
    io.out(
      `${str(row["id"])} p${pageOf(row["page"])} class=${str(row["class"])}`,
    );
  if (row["warning"] !== undefined) warn(ctx);
  if (row["text"] !== "") io.out(cutLines(str(row["text"]), ctx.flags.width));
}

/** What a link says besides its two ends: its rank, whether its name matched fuzzily and its table row. */
const linkInfo = (r: Row): Row => ({
  primary: r["primary"] === 1,
  fuzzy: r["fuzzy"] === 1,
  ...(typeof r["row"] === "string" ? { row: r["row"] } : {}),
});

const linkMarks = (r: Row): string =>
  `[${r["primary"] === true ? "primary" : "secondary"}]${r["fuzzy"] === true ? " fuzzy" : ""}${r["row"] === undefined ? "" : ` row ${JSON.stringify(r["row"])}`}`;

/** Links whose target is the entry (or section) id or the id of one of its blocks. */
function errataOf(ctx: Ctx, entry: string, blockIds: string[] = []): Row[] {
  const ids = [entry, ...blockIds];
  const marks = ids.map(() => "?").join(",");
  return all(
    ctx,
    `SELECT errata, "primary", fuzzy, row FROM errata WHERE target IN (${marks}) ORDER BY rowid`,
    ...ids,
  ).map((r) => ({
    errata: str(r["errata"]),
    ...linkInfo(r),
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
  `errata: ${str(r["errata"])} ${linkMarks(r)}`;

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

function findEntries(ctx: Ctx, name: string, books: string[]): Row[] {
  const q = normalizeForSearch(name);
  const rows = all(ctx, `${ENTRIES} ORDER BY rowid`).filter(
    (r) => books.length === 0 || books.includes(str(r["book"])),
  );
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

const bookIds = (ctx: Ctx): string[] =>
  all(ctx, "SELECT id FROM books ORDER BY rowid").map((r) => str(r["id"]));

/** A book by id or title; an unknown one is reported with the ids there are. */
function resolveBook(ctx: Ctx, book: string): string | undefined {
  const id = all(
    ctx,
    "SELECT id FROM books WHERE id = ? OR lower(title) = lower(?)",
    book,
    book,
  )[0]?.["id"];
  if (id !== undefined) return str(id);
  ctx.io.out(`unknown book "${book}"; books: ${bookIds(ctx).join(", ")}`);
  return undefined;
}

interface Search {
  usage: string;
  /** Matches for one query within `books` (every book when empty). */
  rows: (ctx: Ctx, query: string, books: string[]) => Row[];
  print: (ctx: Ctx, row: Row) => void;
  /** Said of a plain query without matches; absent, such a query prints nothing and succeeds. */
  none?: (query: string) => string;
}

/** A result as `--brief` or `--width` shapes it. */
const shape = (ctx: Ctx, row: Row): Row =>
  ctx.flags.brief
    ? { id: row["id"], page: row["page"], rules: row["rules"] }
    : {
        ...row,
        ...(row["text"] === undefined || ctx.flags.width === undefined
          ? {}
          : { text: cutLines(str(row["text"]), ctx.flags.width) }),
        ...(row["blocks"] === undefined
          ? {}
          : {
              blocks: (row["blocks"] as Row[]).map((b) => shape(ctx, b)),
            }),
      };

function search(ctx: Ctx, s: Search): boolean {
  const { queries, args, json, brief } = ctx.flags;
  if (queries.length > 0 && args.length > 0)
    return fail(ctx, "give the query as arguments or with -e, not both");
  if (queries.length === 0 && !need(ctx, 1, s.usage)) return false;
  const books: string[] = [];
  for (const b of ctx.flags.books) {
    const id = resolveBook(ctx, b);
    if (id === undefined) return false;
    books.push(id);
  }
  const print = (r: Row): void => {
    if (brief)
      ctx.io.out(`${str(r["id"])} p${pageOf(r["page"])} ${str(r["rules"])}`);
    else s.print(ctx, r);
  };
  const run = (query: string): Row[] =>
    s.rows(ctx, query, books).map((r) => shape(ctx, r));
  if (queries.length === 0) {
    const query = args.join(" ");
    const rows = run(query);
    if (rows.length === 0 && s.none !== undefined)
      return fail(ctx, s.none(query));
    emit(ctx, rows, print);
    return true;
  }
  const groups = queries.map((query) => ({ query, results: run(query) }));
  if (json) ctx.io.out(JSON.stringify(groups, null, 2));
  else
    for (const { query, results } of groups) {
      ctx.io.out(`== ${query}`);
      if (results.length === 0) ctx.io.out(`no match for "${query}"`);
      for (const r of results) print(r);
    }
  return s.none === undefined || groups.some((g) => g.results.length > 0);
}

const marks = (values: unknown[]): string => values.map(() => "?").join(",");

const FIND: Search = {
  usage: "find <name>",
  rows(ctx, name, books) {
    // A plain `find` takes no limit; any option of its own turns `--limit` on.
    const limit = [...ctx.flags.used].some((o) => o !== "--limit")
      ? ctx.flags.limit
      : undefined;
    return findEntries(ctx, name, books)
      .slice(0, limit)
      .map((e) => entryView(ctx, e));
  },
  print: printEntry,
  none: (name) => `no entry named "${name}"`,
};

const GREP: Search = {
  usage: "grep <phrase>",
  rows(ctx, query, books) {
    const phrase = normalizeForSearch(query).split('"').join('""');
    const within =
      books.length === 0
        ? ""
        : ` AND id IN (SELECT id FROM blocks WHERE book IN (${marks(books)}))`;
    return all(
      ctx,
      `SELECT id FROM blocks_fts WHERE blocks_fts MATCH ?${within} ORDER BY rank LIMIT ?`,
      `"${phrase}"`,
      ...books,
      ctx.flags.limit ?? 20,
    )
      .flatMap((h) => all(ctx, `${BLOCKS} WHERE id = ?`, str(h["id"])))
      .map((r) => blockRow(ctx, r));
  },
  print: (ctx, row) => printBlock(ctx, row, true),
};

/** A `--pdf-page` value, `n` or `a-b`. */
function pdfPageRange(value: string): [number, number] | undefined {
  const m = /^(\d+)(?:-(\d+))?$/.exec(value);
  const from = Number(m?.[1]);
  const to = Number(m?.[2] ?? m?.[1]);
  return from >= 1 && to >= from ? [from, to] : undefined;
}

function blocksCommand(ctx: Ctx): boolean {
  if (!need(ctx, 1, "blocks <book>")) return false;
  const [name = "", extra] = ctx.flags.args;
  if (extra !== undefined) return fail(ctx, `unexpected argument "${extra}"`);
  const { pdfPage, page, heading, entry, kind, width, limit } = ctx.flags;
  const pdfPages = pdfPage === undefined ? undefined : pdfPageRange(pdfPage);
  if (pdfPage !== undefined && pdfPages === undefined)
    return fail(ctx, "--pdf-page needs a page or a range a-b");
  if (kind !== undefined && !KINDS.includes(kind))
    return fail(ctx, `unknown kind "${kind}"; kinds: ${KINDS.join(", ")}`);
  const fields: Field[] = [];
  for (const f of ctx.flags.fields?.split(",") ?? DEFAULT_FIELDS) {
    if (!isField(f))
      return fail(ctx, `unknown field "${f}"; fields: ${FIELDS.join(", ")}`);
    fields.push(f);
  }
  const book = resolveBook(ctx, name);
  if (book === undefined) return false;
  const names = new Map(
    all(ctx, "SELECT id, name FROM entries WHERE book = ?", book).map((r) => [
      str(r["id"]),
      str(r["name"]),
    ]),
  );
  const blocks = filterBlocks(
    readBlocksFile(join(ctx.root, book, "blocks.jsonl")),
    { pdfPages, page, heading, entry, kind },
    names,
  ).slice(0, limit);
  if (blocks.length === 0) return fail(ctx, `no blocks match in "${book}"`);
  const warned = (b: Block): boolean =>
    fields.includes("text") && isWarned(b.class);
  if (fields.includes("text") && !fields.includes("class"))
    fields.splice(fields.indexOf("text"), 0, "class");
  const row = (b: Block): Row => blockFields(b, fields, width);
  if (ctx.flags.json) {
    const rows = blocks.map((b) => ({
      ...row(b),
      ...(warned(b) ? { warning: WARNING } : {}),
    }));
    ctx.io.out(JSON.stringify(rows, null, 2));
  } else {
    if (blocks.some(warned)) ctx.io.out(WARNING);
    for (const b of blocks) ctx.io.out(tsvLine(row(b)));
  }
  return true;
}

const QUERIES = new Map<string, Command>(
  Object.entries<Command>({
    find: (ctx) => search(ctx, FIND),
    grep: (ctx) => search(ctx, GREP),
    blocks: blocksCommand,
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
        'SELECT errata, target, "primary", fuzzy, row FROM errata WHERE errata = ?1 OR target = ?1 ORDER BY rowid',
        id,
      ).map((r) => ({
        errata: str(r["errata"]),
        target: str(r["target"]),
        ...linkInfo(r),
      }));
      if (rows.length === 0) return fail(ctx, `no errata links for "${id}"`);
      emit(ctx, rows, (r) =>
        ctx.io.out(
          `${str(r["errata"])} -> ${str(r["target"])} ${linkMarks(r)}`,
        ),
      );
      return true;
    },
  }),
);

export async function main(argv: string[], io: Io): Promise<number> {
  const [command = "", ...rest] = argv;
  const query = QUERIES.get(command);
  if (query === undefined) {
    for (const l of USAGE) io.out(l);
    return 1;
  }
  const flags = parseFlags(rest);
  const misplaced = [...flags.used].find(
    (o) => !OPTION_COMMANDS.get(o)?.includes(command),
  );
  const error =
    misplaced === undefined
      ? flags.error
      : `${command} does not take ${misplaced}`;
  if (error !== undefined) {
    io.out(error);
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
    return query({ db, root, io, flags, books: new Map(), warned: false })
      ? 0
      : 1;
  } finally {
    db.close();
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2), {
    out: (s) => process.stdout.write(`${s}\n`),
  });
}
