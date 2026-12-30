// SPDX-License-Identifier: Apache-2.0
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { parse } from "yaml";
import {
  headingLevelMatches,
  headingPrefixMatches,
  isEntryPath,
} from "./book.ts";
import { blocksDiffer } from "./profiles/excerpt.ts";
import { DEFAULT_BOOKS_YAML, loadConfig } from "./config.ts";
import { readManifest } from "./manifest.ts";
import { defaultOut, mainRoot } from "./outdir.ts";
import { run } from "./spawn.ts";
import type {
  Block,
  BlockKind,
  BooksConfig,
  Class,
  ExcerptEntry,
  ErrataLink,
  Glyph,
} from "./types.ts";
import { entryName } from "./write/markdown.ts";
import { aliasesOf } from "./write/sqlite.ts";

/**
 * Committed expectations hold ids, heading paths, pages, kinds, classes, glyph tokens, the names of table rows and `textSha` prefixes only.
 * `book` is a book id (the corpus folder); a block is named by `id` or by `find`, an entry name looked up in that book.
 * Every present field must match one block: `textSha` as a prefix, `variants` as the number of variant lines, `erratum` as an errata id linked to the block's entry
 * (with `row`, to that row of the block, a table),
 * `pageEnd` as the last page of a block joined across pages, `ocr: true` as a block read by OCR, `image: true` as a page image `img/p<pdfPage>.png` in the book's folder.
 */
export interface Expectation {
  name: string;
  book: string;
  find?: string;
  id?: string;
  headings?: string[];
  page?: string;
  pdfPage?: number;
  pageEnd?: number;
  kind?: BlockKind;
  class?: Class;
  actions?: Glyph[];
  textSha?: string;
  variants?: number;
  erratum?: string;
  row?: string;
  ocr?: true;
  image?: true;
}
/** Phrase checks live only in `<repo>/raw/verify/text.yaml` (`text:` list), never in a committed file. */
export interface TextExpectation {
  name: string;
  id: string;
  contains: string[];
}

const KINDS: readonly string[] = [
  "heading",
  "rules",
  "trait-line",
  "outcome",
  "stat-block",
  "table",
  "sidebar",
  "flavor",
  "list",
  "errata-item",
  "faq-item",
  "form",
  "map-label",
  "boilerplate",
  "caption",
];
const CLASSES: readonly string[] = ["orc", "reserved", "mixed", "unknown"];
const GLYPHS: readonly string[] = [
  "one-action",
  "two-actions",
  "three-actions",
  "reaction",
  "free-action",
];
const KEYS: readonly string[] = [
  "name",
  "book",
  "find",
  "id",
  "headings",
  "page",
  "pdfPage",
  "pageEnd",
  "kind",
  "class",
  "actions",
  "textSha",
  "variants",
  "erratum",
  "row",
  "ocr",
  "image",
];
const MAX_STRING = 120;
/** Strings that may hold a sentence stop: heading strings and entry names are copied from the book. */
const FREE_KEYS: readonly string[] = ["headings", "find"];

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function checkString(
  where: string,
  v: unknown,
  free: boolean,
  problems: string[],
): void {
  if (typeof v !== "string" || v === "") {
    problems.push(`${where}: expected a non-empty string`);
    return;
  }
  if (v.length > MAX_STRING)
    problems.push(`${where}: longer than ${MAX_STRING} characters`);
  if (!free && /[.;!?](\s|$)/.test(v))
    problems.push(`${where}: sentence punctuation`);
}

/** Problems with a parsed `verify.yaml` document, one line each; empty when it is valid. */
export function validateExpectations(doc: unknown): string[] {
  const problems: string[] = [];
  if (!isRecord(doc))
    return ["document: expected a mapping with an `expectations` list"];
  for (const key of Object.keys(doc))
    if (key !== "expectations") problems.push(`document: unknown key ${key}`);
  const list = doc["expectations"];
  if (!Array.isArray(list))
    return [...problems, "expectations: expected a list"];
  const names = new Set<string>();
  list.forEach((item: unknown, i) => {
    const at = `expectations[${i}]`;
    if (!isRecord(item)) {
      problems.push(`${at}: expected a mapping`);
      return;
    }
    for (const [key, v] of Object.entries(item)) {
      const where = `${at}.${key}`;
      if (!KEYS.includes(key)) problems.push(`${where}: key not allowed`);
      else if (key === "headings") {
        if (!Array.isArray(v) || v.length === 0)
          problems.push(`${where}: expected a list of strings`);
        else
          v.forEach((h: unknown, j) =>
            checkString(`${where}[${j}]`, h, true, problems),
          );
      } else if (key === "actions") {
        if (
          !Array.isArray(v) ||
          v.some((a) => typeof a !== "string" || !GLYPHS.includes(a))
        )
          problems.push(`${where}: expected glyph tokens`);
      } else if (key === "pdfPage" || key === "pageEnd") {
        if (typeof v !== "number" || !Number.isInteger(v) || v < 1)
          problems.push(`${where}: expected a page number`);
      } else if (key === "variants") {
        if (typeof v !== "number" || !Number.isInteger(v) || v < 1)
          problems.push(`${where}: expected a variant count`);
      } else if (key === "ocr" || key === "image") {
        if (v !== true) problems.push(`${where}: expected true`);
      } else if (key === "kind") {
        if (typeof v !== "string" || !KINDS.includes(v))
          problems.push(`${where}: unknown block kind`);
      } else if (key === "class") {
        if (typeof v !== "string" || !CLASSES.includes(v))
          problems.push(`${where}: unknown class`);
      } else if (key === "textSha") {
        if (typeof v !== "string" || !/^[0-9a-f]{4,64}$/.test(v))
          problems.push(`${where}: expected a hex prefix`);
      } else if (key === "page" && typeof v === "number") {
        problems.push(`${where}: expected a quoted printed page string`);
      } else checkString(where, v, FREE_KEYS.includes(key), problems);
    }
    const name = item["name"];
    if (typeof name === "string") {
      if (names.has(name)) problems.push(`${at}.name: duplicate name ${name}`);
      names.add(name);
    }
    for (const required of ["name", "book"])
      if (!(required in item)) problems.push(`${at}: ${required} is required`);
    if (!("id" in item) && !("find" in item))
      problems.push(`${at}: one of id or find is required`);
    if ("row" in item && !("erratum" in item))
      problems.push(`${at}: row needs erratum`);
  });
  return problems;
}

/** The expectations of a `verify.yaml`; throws with every schema problem. */
export function loadExpectations(path: string): Expectation[] {
  const doc: unknown = parse(readFileSync(path, "utf8"));
  const problems = validateExpectations(doc);
  if (problems.length > 0) throw new Error(`${path}:\n${problems.join("\n")}`);
  return (doc as { expectations: Expectation[] }).expectations;
}

/** Text expectations from `<repo>/raw/verify/text.yaml`; none when the file is absent. */
export function loadTextExpectations(repo: string): TextExpectation[] {
  const path = join(repo, "raw", "verify", "text.yaml");
  if (!existsSync(path)) return [];
  const doc: unknown = parse(readFileSync(path, "utf8"));
  const list = isRecord(doc) ? doc["text"] : undefined;
  const ok =
    Array.isArray(list) &&
    list.every(
      (t: unknown) =>
        isRecord(t) &&
        typeof t["name"] === "string" &&
        typeof t["id"] === "string" &&
        Array.isArray(t["contains"]) &&
        t["contains"].length > 0 &&
        t["contains"].every(
          (c: unknown) => typeof c === "string" && c.trim() !== "",
        ),
    );
  if (!ok)
    throw new Error(
      `${path}: expected a \`text\` list of { name, id, contains[] }`,
    );
  return list as TextExpectation[];
}

function readLines<T>(path: string): T[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as T);
}

const same = <T>(a: readonly T[], b: readonly T[]): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);
const fold = (s: string): string => s.toLowerCase();

class Corpus {
  private readonly books = new Map<string, Block[]>();
  private links: ErrataLink[] | undefined;
  readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
  }

  blocks(book: string): Block[] | undefined {
    const cached = this.books.get(book);
    if (cached !== undefined) return cached;
    const path = join(this.dir, book, "blocks.jsonl");
    if (!existsSync(path)) return undefined;
    const blocks = readLines<Block>(path);
    this.books.set(book, blocks);
    return blocks;
  }

  errata(): ErrataLink[] {
    this.links ??= readLines<ErrataLink>(join(this.dir, "errata.jsonl"));
    return this.links;
  }
}

function diffs(c: Corpus, e: Expectation, b: Block): string[] {
  const out: string[] = [];
  if (e.headings !== undefined && !same(e.headings, b.headings))
    out.push(
      `headings expected ${JSON.stringify(e.headings)}, got ${JSON.stringify(b.headings)}`,
    );
  if (e.page !== undefined && e.page !== b.page)
    out.push(
      `page expected ${JSON.stringify(e.page)}, got ${JSON.stringify(b.page)}`,
    );
  if (e.pdfPage !== undefined && e.pdfPage !== b.pdfPage)
    out.push(`pdfPage expected ${e.pdfPage}, got ${b.pdfPage}`);
  if (e.pageEnd !== undefined && e.pageEnd !== b.pageEnd)
    out.push(`pageEnd expected ${e.pageEnd}, got ${b.pageEnd ?? "none"}`);
  if (e.kind !== undefined && e.kind !== b.kind)
    out.push(`kind expected ${e.kind}, got ${b.kind}`);
  if (e.class !== undefined && e.class !== b.class)
    out.push(`class expected ${e.class}, got ${b.class}`);
  if (e.actions !== undefined && !same(e.actions, b.actions ?? []))
    out.push(
      `actions expected ${JSON.stringify(e.actions)}, got ${JSON.stringify(b.actions ?? [])}`,
    );
  if (e.textSha !== undefined && !b.textSha.startsWith(e.textSha))
    out.push(
      `textSha expected prefix ${e.textSha}, got ${b.textSha.slice(0, e.textSha.length)}`,
    );
  if (e.variants !== undefined && e.variants !== (b.variants?.length ?? 0))
    out.push(`variants expected ${e.variants}, got ${b.variants?.length ?? 0}`);
  if (e.ocr === true && b.ocr !== true) out.push("ocr expected true");
  if (
    e.image === true &&
    !existsSync(join(c.dir, e.book, "img", `p${b.pdfPage}.png`))
  )
    out.push(`no page image for pdfPage ${b.pdfPage}`);
  if (e.erratum !== undefined) {
    const linked = c
      .errata()
      .some(
        (l) =>
          l.errata === e.erratum &&
          (l.target === b.id || l.target === b.entry) &&
          (e.row === undefined || l.row === e.row),
      );
    if (!linked)
      out.push(
        `erratum ${e.erratum} is not linked${e.row === undefined ? "" : ` to row ${JSON.stringify(e.row)}`}`,
      );
  }
  return out;
}

function check(c: Corpus, e: Expectation): string | undefined {
  const blocks = c.blocks(e.book);
  if (blocks === undefined) return `${e.name}: book ${e.book} is not built`;
  let candidates: Block[];
  let named: string;
  if (e.id !== undefined) {
    candidates = blocks.filter((b) => b.id === e.id);
    named = `id ${e.id}`;
  } else {
    const wanted = fold(e.find ?? "");
    candidates = blocks.filter((b) => {
      const n = entryName(b);
      return fold(n) === wanted || aliasesOf(n).some((a) => fold(a) === wanted);
    });
    named = `entry ${JSON.stringify(e.find)} in ${e.book}`;
  }
  if (candidates.length === 0) return `${e.name}: no block for ${named}`;
  let best: string[] | undefined;
  for (const b of candidates) {
    const d = diffs(c, e, b);
    if (d.length === 0) return undefined;
    if (best === undefined || d.length < best.length) best = d;
  }
  return `${e.name}: ${(best ?? []).join("; ")}`;
}

function checkText(c: Corpus, t: TextExpectation): string | undefined {
  const book = t.id.split("/")[0] ?? "";
  const block = c.blocks(book)?.find((b) => b.id === t.id);
  if (block === undefined) return `${t.name}: no block for id ${t.id}`;
  const text = (
    block.cells === undefined
      ? (block.text ?? "")
      : block.cells.map((r) => r.join(" ")).join(" ")
  )
    .split(/\s+/)
    .join(" ")
    .toLowerCase();
  const missing = t.contains.flatMap((p, i) =>
    text.includes(p.split(/\s+/).join(" ").toLowerCase()) ? [] : [i + 1],
  );
  return missing.length === 0
    ? undefined
    : `${t.name}: block ${t.id} lacks phrase ${missing.map((i) => `#${i}`).join(", ")}`;
}

/**
 * With `config`, every `reserved` and `notReserved` prefix of a built book must match a block of that book, and every `reservedHeadings` level a block of some built book
 * (EXTRACT-028); the built books are the corpus manifest's sources that have a `blocks.jsonl`. Failures are `reserved:<bookId>:<prefix>`, `notReserved:<bookId>:<prefix>` and `reservedHeadings:<level>`.
 */
function checkReserved(c: Corpus, config: BooksConfig): string[] {
  const path = join(c.dir, "manifest.json");
  const manifest = existsSync(path)
    ? readManifest(readFileSync(path, "utf8"))
    : undefined;
  const built = (manifest?.sources ?? []).flatMap((s) => {
    const blocks = c.blocks(s.id);
    return blocks === undefined ? [] : [{ id: s.id, blocks }];
  });
  const failures: string[] = [];
  for (const b of built) {
    const book = config.books.find((e) => e.id === b.id);
    for (const key of ["reserved", "notReserved"] as const) {
      for (const prefix of book?.[key] ?? []) {
        if (!b.blocks.some((x) => headingPrefixMatches(prefix, x.headings)))
          failures.push(`${key}:${b.id}:${prefix.join(" / ")}`);
      }
    }
  }
  for (const level of config.reservedHeadings) {
    if (
      !built.some((b) =>
        b.blocks.some((x) => headingLevelMatches(level, x.headings)),
      )
    )
      failures.push(`reservedHeadings:${level}`);
  }
  return failures;
}

/**
 * With `config`, a built book that has `entries` holds a heading block of each, exactly the blocks its list pins, and no block outside them
 * [EXTRACT-047]. Failures are `entries:<bookId>:<entry id> is not listed`, `entries:<bookId>:<heading> is missing` and
 * `entries:<bookId>:<heading> differs from its listed blocks`.
 */
function checkEntries(c: Corpus, config: BooksConfig): string[] {
  const failures = new Set<string>();
  for (const book of config.books) {
    const blocks = book.entries && c.blocks(book.id);
    if (book.entries === undefined || blocks === undefined) continue;
    const own = new Map<ExcerptEntry, Block[]>();
    for (const b of blocks) {
      const listed = book.entries.find(
        (e) =>
          isEntryPath(e, b.headings) &&
          e.type === b.entryType &&
          e.level === b.level &&
          e.pdfPages.includes(b.pdfPage) &&
          e.pdfPages.includes(b.pageEnd ?? b.pdfPage),
      );
      if (listed === undefined)
        failures.add(`entries:${book.id}:${b.entry} is not listed`);
      else own.set(listed, [...(own.get(listed) ?? []), b]);
    }
    for (const e of book.entries) {
      const held = own.get(e) ?? [];
      if (!held.some((b) => b.kind === "heading"))
        failures.add(`entries:${book.id}:${e.heading} is missing`);
      else if (blocksDiffer(held, e) !== undefined)
        failures.add(
          `entries:${book.id}:${e.heading} differs from its listed blocks`,
        );
    }
  }
  return [...failures];
}

/** Checks the built corpus at `corpus` against expectations; failures are `<name>: <what differed>` lines without corpus text. */
export function verify(
  corpus: string,
  expectations: Expectation[],
  text: TextExpectation[] = [],
  config?: BooksConfig,
): { passed: number; failures: string[] } {
  const c = new Corpus(corpus);
  const fromConfig =
    config === undefined
      ? []
      : [...checkReserved(c, config), ...checkEntries(c, config)];
  const failures = [
    ...expectations.map((e) => check(c, e)),
    ...text.map((t) => checkText(c, t)),
    ...fromConfig,
  ].filter((f): f is string => f !== undefined);
  return {
    passed:
      expectations.length +
      text.length -
      failures.filter((f) => !fromConfig.includes(f)).length,
    failures,
  };
}

const USAGE = "usage: bun run extract:verify [--corpus <dir>] [--books <file>]";
const DEFAULT_FILE = join(import.meta.dirname, "verify.yaml");

/** The bin: exit status 1 when any expectation fails. `repo` and `file` exist for tests. */
export async function main(
  argv: string[],
  io: { out: (s: string) => void } = { out: (s) => console.log(s) },
): Promise<0 | 1> {
  const { values } = parseArgs({
    args: argv,
    options: {
      corpus: { type: "string" },
      repo: { type: "string" },
      file: { type: "string" },
      books: { type: "string" },
      help: { type: "boolean", default: false },
    },
    strict: true,
  });
  if (values.help) {
    io.out(USAGE);
    return 0;
  }
  const here = resolve(import.meta.dirname, "..", "..");
  const repo =
    values.repo === undefined
      ? await mainRoot(here, run)
      : resolve(values.repo);
  const corpus =
    values.corpus === undefined
      ? await defaultOut(
          values.repo === undefined ? here : resolve(values.repo),
          run,
        )
      : resolve(values.corpus);
  const { passed, failures } = verify(
    corpus,
    loadExpectations(
      values.file === undefined ? DEFAULT_FILE : resolve(values.file),
    ),
    loadTextExpectations(repo),
    loadConfig(
      values.books === undefined ? DEFAULT_BOOKS_YAML : resolve(values.books),
    ),
  );
  for (const f of failures) io.out(f);
  io.out(`verify: ${passed} passed, ${failures.length} failed`);
  return failures.length === 0 ? 0 : 1;
}

if (import.meta.main) {
  try {
    process.exit(await main(process.argv.slice(2)));
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    console.error(USAGE);
    process.exit(1);
  }
}
