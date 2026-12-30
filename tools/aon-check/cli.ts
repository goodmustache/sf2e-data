// SPDX-License-Identifier: Apache-2.0
// `bun run aon-check` (AON-001).
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { errorForLog } from "../../scripts/cli.mjs";
import { readBlocksFile } from "../extract/blocks.ts";
import { guardOut, mainRoot } from "../extract/outdir.ts";
import { run } from "../extract/spawn.ts";
import { loadReservedTerms, type ReservedTerm } from "../reserved.ts";
import type { Store } from "./cache.ts";
import { type Check, checkPairs } from "./check.ts";
import { fetchPages, type Mode, type Net } from "./fetch.ts";
import {
  errataFor,
  escapeC1,
  escapeLine,
  loadItem,
  NotInCorpus,
  refContext,
} from "./item.ts";
import { parseList, parsePageUrl } from "./pairs.ts";
import {
  details,
  staleBlocks,
  summary,
  writeDifferences,
  writeResults,
} from "./report.ts";
import type {
  BlockResult,
  ItemResult,
  PageResult,
  PageUrl,
  Pair,
} from "./types.ts";

const USAGE = `usage: aon-check --list <file> [--refresh | --offline] [--show]
       aon-check <corpus id> <url> [<url>...] [--refresh | --offline] [--show]`;

interface Args {
  target: { list: string } | { id: string; urls: string[] };
  mode: Mode;
  show: boolean;
}

function parseArgs(argv: string[]): Args {
  const refuse = (reason: string): never => {
    throw new Error(`${reason}\n${USAGE}`);
  };
  const flags = new Set<string>();
  const positional: string[] = [];
  let list: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--list") {
      const value = argv[++i];
      if (list !== undefined) refuse("--list is given twice");
      if (!value || value.startsWith("--")) refuse("--list needs a file");
      list = value;
    } else if (["--refresh", "--offline", "--show"].includes(arg))
      flags.add(arg);
    else if (arg.startsWith("-")) refuse(`unknown option ${escapeLine(arg)}`);
    else positional.push(arg);
  }
  if (flags.has("--refresh") && flags.has("--offline"))
    refuse("--refresh and --offline exclude each other");
  const mode = flags.has("--refresh")
    ? "refresh"
    : flags.has("--offline")
      ? "offline"
      : "cache";
  const show = flags.has("--show");
  if (list !== undefined) {
    if (positional.length > 0) refuse("--list takes no corpus id or address");
    return { target: { list }, mode, show };
  }
  const [id, ...urls] = positional;
  if (id === undefined || urls.length === 0)
    return refuse("a list, or a corpus id with an address, is needed");
  return { target: { id, urls }, mode, show };
}

/** Whether our own code wrote the error's message; a parser's or the system's can quote the file it read. */
const isOurs = (e: unknown): e is Error =>
  e instanceof NotInCorpus ||
  (e instanceof Error &&
    e.constructor === Error &&
    (e as NodeJS.ErrnoException).code === undefined);

/**
 * Runs `f`, which reads or writes `file`. An error of our own passes; any other is replaced by one that
 * names the file and quotes nothing.
 */
function using<T>(
  doing: "read" | "write",
  file: string | (() => string),
  f: () => T,
): T {
  try {
    return f();
  } catch (e) {
    if (isOurs(e)) throw e;
    const code = (e as NodeJS.ErrnoException | undefined)?.code;
    const name = typeof file === "string" ? file : file();
    const why = /^E[A-Z0-9]+$/.test(String(code)) ? ` (${code})` : "";
    throw new Error(`cannot ${doing} ${escapeLine(name)}${why}`, {
      cause: e,
    });
  }
}

const blocksFile = (book: string): string => `raw/corpus/${book}/blocks.jsonl`;

/** The file that keeps the corpus from being read: the first book with a line that is no block, else the whole folder. */
function damagedFile(corpus: string): string {
  const isDamaged = (book: string): boolean => {
    try {
      return readBlocksFile(join(corpus, book, "blocks.jsonl")).some(
        (b) => typeof b.id !== "string" || typeof b.entry !== "string",
      );
    } catch {
      return true;
    }
  };
  const books = existsSync(corpus) ? readdirSync(corpus).sort() : [];
  const book = books.find(isDamaged);
  return book === undefined ? "raw/corpus" : blocksFile(book);
}

/** The text of a list, which holds names from the books and so must be in `raw/aon/lists/`. */
function readList(path: string, store: Store): string {
  const lists = join(store.root, "lists");
  let real: string;
  try {
    real = realpathSync(path);
  } catch (e) {
    throw new Error(
      `cannot read the list ${escapeLine(path)}: ${errorForLog(e)}`,
      { cause: e },
    );
  }
  if (!real.startsWith(lists + sep))
    throw new Error(
      `the list ${escapeLine(path)} is not in ${escapeLine(lists)}`,
    );
  return using("read", path, () => readFileSync(real, "utf8"));
}

/** The pairs of a list; the message for one that isn't YAML leaves out the parser's, which can quote the list. */
function readPairs(path: string, store: Store, corpus: string): Pair[] {
  const text = readList(path, store);
  const known = corpusIds(corpus);
  let unreadable: unknown;
  try {
    return parseList(text, (id) => {
      try {
        return known(id);
      } catch (e) {
        unreadable = e;
        throw e;
      }
    });
  } catch (e) {
    if (e === unreadable || !(e instanceof Error) || e.cause === undefined)
      throw e;
    throw new Error(`the list ${escapeLine(path)} is not valid YAML`, {
      cause: e,
    });
  }
}

/** Says whether an id is an entry or a block of the corpus; reads each book once. */
function corpusIds(corpus: string): (id: string) => boolean {
  const books = new Map<string, Set<string>>();
  return (id) => {
    const book = /^([a-z0-9][a-z0-9.-]*)\//.exec(id)?.[1];
    if (book === undefined) return false;
    let ids = books.get(book);
    if (!ids) {
      ids = using("read", blocksFile(book), () => {
        const blocks = readBlocksFile(join(corpus, book, "blocks.jsonl"));
        return new Set(blocks.flatMap((b) => [b.id, b.entry]));
      });
      books.set(book, ids);
    }
    return ids.has(id);
  };
}

/** The entries to check, each with its blocks and errata from the corpus; throws one message that names every bad one. */
function readChecks(
  target: Args["target"],
  cwd: string,
  store: Store,
  corpus: string,
): Check[] {
  const errors = new Set<string>();
  const attempt = <T>(f: () => T): T[] => {
    try {
      return [f()];
    } catch (e) {
      errors.add(isOurs(e) ? e.message : errorForLog(e));
      return [];
    }
  };
  const pairs: Pair[] =
    "list" in target
      ? readPairs(resolve(cwd, target.list), store, corpus)
      : [
          {
            id: target.id,
            urls: target.urls.flatMap((u): PageUrl[] =>
              attempt(() => parsePageUrl(u)),
            ),
          },
        ];
  const items = pairs.flatMap((pair) =>
    attempt(() => ({
      pair,
      item: using(
        "read",
        () => damagedFile(corpus),
        () => loadItem(corpus, pair.id),
      ),
    })),
  );
  if (errors.size > 0) throw new Error([...errors].join("\n"));
  return using("read", "raw/corpus/errata.jsonl", () =>
    items.map((i) => ({ ...i, errata: errataFor(corpus, i.item) })),
  );
}

const RESERVED = "reserved-terms.yaml";

function readTerms(): ReservedTerm[] {
  const { terms, issues } = using("read", RESERVED, () =>
    loadReservedTerms(join(import.meta.dirname, "..", "..", "sources")),
  );
  // The issues quote the list's terms.
  if (issues.length > 0)
    throw new Error(`${RESERVED} has faults; "bun run validate" lists them`);
  return terms;
}

const staleOf = (
  store: Store,
  corpus: string,
  book: string,
  fresh?: ReadonlySet<string>,
): string[] =>
  using("read", `raw/aon/results/${book}.jsonl`, () =>
    staleBlocks(store, corpus, book, fresh),
  );

const isTexts = (value: unknown): boolean =>
  Array.isArray(value) && value.every((v) => typeof v === "string");

/** Whether a stored line has the parts that a report reads; one without blocks is only stale. */
function isStored(value: unknown): boolean {
  const { id, confirmed, results, notes, clarifications } = (value ??
    {}) as Partial<ItemResult>;
  return (
    typeof id === "string" &&
    typeof confirmed === "boolean" &&
    Array.isArray(results) &&
    results.every(
      (r: Partial<BlockResult> | null) => typeof r?.result === "string",
    ) &&
    isTexts(notes) &&
    isTexts(clarifications)
  );
}

/**
 * Reads the stored results of every book, all of which `differences.md` needs, so a damaged file is found before a
 * request. Returns the books.
 */
function checkStored(store: Store, corpus: string): string[] {
  const dir = join(store.root, "results");
  if (!existsSync(dir)) return [];
  const books: string[] = [];
  for (const file of using("read", "raw/aon/results", () => readdirSync(dir)))
    if (file.endsWith(".jsonl")) {
      const name = `raw/aon/results/${file}`;
      const whole = using("read", name, () =>
        readFileSync(join(dir, file), "utf8")
          .split("\n")
          .filter((line) => line !== "")
          .every((line) => isStored(JSON.parse(line))),
      );
      if (!whole) throw new Error(`${escapeLine(name)} is damaged; delete it`);
      const book = file.slice(0, -".jsonl".length);
      staleOf(store, corpus, book);
      books.push(book);
    }
  return books;
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

const DEFAULT_NET: Net = {
  request: fetch,
  now: Date.now,
  sleep: (ms) =>
    new Promise((done) => {
      setTimeout(done, ms);
    }),
  pid: process.pid,
  alive: processAlive,
};

/**
 * Stores the results by book, then returns what is stale in those books and in `earlier`, the books that had stored
 * results before. The results just stored are fresh, never stale. An entry with a page that was neither requested nor
 * cached isn't stored, so its earlier results stay.
 */
function store(
  to: Store,
  corpus: string,
  checks: Check[],
  results: ItemResult[],
  pages: Map<string, PageResult>,
  earlier: string[],
): string[] {
  const books = new Map<string, ItemResult[]>();
  for (const [i, { pair, item }] of checks.entries()) {
    const items = books.get(item.book) ?? [];
    if (pair.urls.every((u) => pages.has(u.key))) items.push(results[i]!);
    books.set(item.book, items);
  }
  for (const [book, items] of books)
    if (items.length > 0)
      using("write", `raw/aon/results/${book}.jsonl`, () =>
        writeResults(to, book, items),
      );
  const fresh = new Set([...books.values()].flat().map((item) => item.id));
  const stale = [...new Set([...earlier, ...books.keys()])]
    .sort()
    .flatMap((b) => staleOf(to, corpus, b, fresh));
  using("write", "raw/aon/differences.md", () => writeDifferences(to));
  return stale;
}

export async function main(
  argv: string[],
  io: {
    out: (s: string) => void;
    err: (s: string) => void;
    cwd: string;
    net?: Partial<Net>;
  },
): Promise<0 | 1 | 2> {
  try {
    const { target, mode, show } = parseArgs(argv);
    const root = await mainRoot(io.cwd, run);
    const aon = { root: await guardOut(join(root, "raw", "aon"), run) };
    const corpus = join(root, "raw", "corpus");
    const checks = readChecks(target, io.cwd, aon, corpus);
    const terms = readTerms();
    const context = using(
      "read",
      () => damagedFile(corpus),
      () => refContext(corpus),
    );
    const earlier = checkStored(aon, corpus);

    const { pages, stopped } = await fetchPages(
      aon,
      checks.flatMap(({ pair }) => pair.urls),
      mode,
      { ...DEFAULT_NET, ...io.net },
    );
    const items = await checkPairs(checks, pages, { context, terms });
    const stale = store(aon, corpus, checks, items, pages, earlier);

    if (show)
      for (const s of ["Read, never paste", ...details(items)]) io.out(s);
    for (const s of summary(items, stale)) io.out(s);
    if (stopped !== undefined) {
      io.err(`the run stopped: ${escapeLine(stopped)}`);
      return 2;
    }
    return items.every((i) => i.confirmed) ? 0 : 1;
  } catch (e) {
    io.err(escapeC1(errorForLog(e)));
    return 2;
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2), {
    out: (s) => process.stdout.write(`${s}\n`),
    err: (s) => process.stderr.write(`${s}\n`),
    cwd: process.cwd(),
  });
}
