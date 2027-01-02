#!/usr/bin/env bun
// SPDX-License-Identifier: Apache-2.0
// Checks that the verbatim text of the data is the text of its book (DATA-044, DATA-047, DATA-049, DATA-051, DATA-054, DATA-055).
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { errorForLog, escapeForLog } from "../../scripts/cli.mjs";
import { sortedOverrides } from "../assemble.ts";
import { type CorpusEntry, entriesOf, readBook } from "../corpus-text.ts";
import { coverageOf } from "../coverage.ts";
import { loadConfig } from "../extract/config.ts";
import { defaultOut, guardOut } from "../extract/outdir.ts";
import { run as spawn } from "../extract/spawn.ts";
import type { RunFn } from "../extract/types.ts";
import { type Json, loadRoot, type LoadedSource, rel } from "../load.ts";
import { orderReleases } from "../order.ts";
import { foldReleases } from "../state.ts";
import {
  checkEntity,
  type Entity,
  type EntityReport,
  hasActs,
  keyOf,
  type Mismatch,
} from "./compare.ts";
import { checkPatched } from "./patch.ts";
import { entityOf } from "./stored.ts";

const USAGE = `usage: bun run text:check [<sourceId>] [--id <entity id>…]
Writes the details, which are book text, to raw/text-check/.`;

type BookName = { id: string; title: string };

interface Io {
  out: (text: string) => void;
  /** The data, by default `sources`. */
  root?: string;
  /** The corpus, by default that of the main checkout. */
  corpus?: string;
  cwd?: string;
  books?: readonly BookName[];
  /** The reviewed list, by default the one beside this file. */
  reviewed?: string;
  run?: RunFn;
}

interface Args {
  source?: string;
  ids: string[];
}

function argsOf(argv: string[]): Args | undefined {
  const sources: string[] = [];
  const ids: string[] = [];
  let into = sources;
  for (const [i, arg] of argv.entries()) {
    if (arg === "--id") {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("-")) return undefined;
      into = ids;
    } else if (arg.startsWith("-")) return undefined;
    else into.push(arg);
  }
  return sources.length > 1
    ? undefined
    : { ...(sources[0] === undefined ? {} : { source: sources[0] }), ids };
}

/**
 * The id of the book that holds an entity's text: the one of `source.reprints` that `printedIn` names, else the
 * source's own. A book is found by its id or, without case, by its title.
 */
export function bookOf(
  source: Json,
  printedIn: unknown,
  books: readonly BookName[],
): string {
  const reprints = (source.reprints ?? []) as Json[];
  const named = printedIn ? reprints.find((r) => r.id === printedIn) : source;
  const title = String(named?.title).toLowerCase();
  const book =
    books.find((b) => b.id === named?.id) ??
    books.find((b) => b.title.toLowerCase() === title);
  if (!book)
    throw new Error(
      `no book in tools/extract/books.yaml for ${escapeForLog(String(printedIn || source.id))}`,
    );
  return book.id;
}

/** A block that isn't tied to its entity, or that the corpus reads otherwise than the page, and that a person found right. */
interface Reviewed {
  id: string;
  key: string;
}

/** The reviewed list. Throws when it has another form. */
function reviewedIn(file: string): Reviewed[] {
  const fail = (): never => {
    throw new Error(
      `${escapeForLog(rel(file))} isn't a list of \`id\`, \`page\`, \`sha256\` and \`reason\``,
    );
  };
  const list = parse(readFileSync(file, "utf8")) as unknown;
  if (!Array.isArray(list)) return fail();
  return list.map((item: Partial<Json> | null) => {
    const { id, page, sha256, reason, ...others } = item ?? {};
    return typeof id === "string" &&
      /^[a-z0-9.-]+$/.test(id) &&
      Number.isInteger(page) &&
      typeof sha256 === "string" &&
      /^[0-9a-f]{64}$/.test(sha256) &&
      typeof reason === "string" &&
      reason.trim() !== "" &&
      Object.keys(others).length === 0
      ? { id, key: keyOf(String(page), sha256) }
      : fail();
  });
}

/** An entity as one release writes it. */
interface Version {
  id: string;
  source: string;
  report: () => EntityReport;
}

/** Whether a source is an errata or a FAQ, whose document says what it changes. */
const isErrata = ({ data }: LoadedSource): boolean =>
  data.kind === "SOURCE_KIND_ERRATA" || data.kind === "SOURCE_KIND_FAQ";

/** What tells an entity's blocks apart from those of another version. The acts of one field count as one block. */
const keysOf = ({ blocks }: Entity): string[] =>
  blocks.map((block) => {
    const same = hasActs(block)
      ? blocks.filter((b) => b.field === block.field)
      : [block];
    return JSON.stringify(
      same.map(({ field, spell, markdown, page }) => [
        field,
        spell,
        markdown,
        page,
      ]),
    );
  });

/** Each version of an entity in the data, in release order. Throws when a file has errors, naming only its path. */
function versionsOf(
  root: string,
  books: readonly BookName[],
  entries: (book: string) => CorpusEntry[],
  reviewed: Reviewed[],
): { sources: string[]; versions: Version[] } {
  const loaded = loadRoot(root);
  // It throws on a file that doesn't load or fit the schema.
  coverageOf(loaded);
  const { order } = orderReleases(loaded.sources);
  const { errors, patches } = foldReleases(order);
  // Only the paths: the messages can copy text of a block.
  if (errors.length > 0)
    throw new Error(
      [
        "cannot apply the releases, because these files have errors:",
        ...new Set(errors.map((e) => `  ${escapeForLog(rel(e.path))}`)),
        `\`bun tools/validate.ts ${escapeForLog(rel(root))}\` shows the reasons.`,
      ].join("\n"),
    );
  const typeOf = (id: string): string => id.split(".")[0]!;
  const named = Map.groupBy(
    order.flatMap(({ release }) => release.entities.map(({ data }) => data)),
    ({ id }) => typeOf(String(id)),
  );
  /** An entity with what tells its text from another's. */
  const known = (entity: Entity): Entity => ({
    ...entity,
    peers:
      named
        .get(typeOf(entity.id))
        ?.map(({ id, name }) => ({ id: String(id), name: String(name) })) ?? [],
    reviewed: new Set(
      reviewed.filter(({ id }) => id === entity.id).map(({ key }) => key),
    ),
  });
  const patchAt = new Map(patches.map((p) => [p.path, p]));
  const defined = new Map<
    string,
    { name: string; book: () => string; errata: string[] }
  >();
  const versions: Version[] = [];
  for (const { source, release } of order) {
    for (const { data } of release.entities) {
      const id = String(data.id);
      const name = String(data.name);
      const { printedIn } = (data.provenance ?? {}) as Json;
      const book = () => bookOf(source.data, printedIn, books);
      defined.set(id, { name, book, errata: [] });
      versions.push({
        id,
        source: source.folder,
        report: () => {
          const entity = known(entityOf(data));
          return checkEntity(
            entity,
            entity.blocks.length > 0 ? entries(book()) : [],
          );
        },
      });
    }
    for (const { path, data } of sortedOverrides(release)) {
      const id = String(data.targetId);
      const patch = patchAt.get(path);
      const target = defined.get(id)!;
      const entity = patch?.after ?? (data.entity as Json | undefined);
      if (!entity) continue;
      if (isErrata(source)) target.errata.push(source.folder);
      const errata = [...new Set(target.errata)];
      versions.push({
        id,
        source: source.folder,
        report: () => {
          const { name } = target;
          const now = known({ ...entityOf(entity), id, name });
          const before = new Set(patch && keysOf(entityOf(patch.before)));
          const keys = keysOf(now);
          const own = now.blocks.filter((_, i) => !before.has(keys[i]!));
          if (own.length === 0)
            return checkEntity({ id, name, blocks: [] }, []);
          const documents = errata.flatMap((folder) => {
            const { data: by } = loaded.sources.find(
              (s) => s.folder === folder,
            )!;
            return entries(bookOf(by, undefined, books));
          });
          // All blocks are compared, so that a sentence in one that stays counts as stored.
          const report = checkPatched(now, entries(target.book()), documents);
          const paths = new Set(own.map((b) => b.path));
          const isOwn = ({ path: at }: { path: string }) => paths.has(at);
          return {
            ...report,
            blocks: own.length,
            mismatches: report.mismatches.filter(isOwn),
            borrowed: report.borrowed.filter(isOwn),
            elsewhere: report.elsewhere.filter(isOwn),
            confirmed: report.confirmed.filter(isOwn),
            moved: report.moved.filter(isOwn),
            changed: report.changed.filter(isOwn),
          };
        },
      });
    }
  }
  return { sources: loaded.sources.map((s) => s.folder), versions };
}

type Checked = EntityReport & { source: string };

/** Book text on one line. */
const line = (text: string): string =>
  text.replace(/[\p{Cc}\u2028\u2029]/gu, " ");

const pageOf = (page: string): string =>
  page === "" ? "no page" : `page ${page}`;

const describeMismatch = ({
  path,
  page,
  reason,
  texts,
  entry,
  hash,
}: Mismatch): string[] => [
  `  MISMATCH ${path} (${pageOf(page)}): ${reason}${entry === undefined ? "" : ` (${entry})`}`,
  ...(hash === undefined ? [] : [`    sha256: ${hash}`]),
  ...texts.map((t) => `    ${line(t)}`),
];

/** The details of one entity, which are book text. */
const describe = (r: Checked): string[] => [
  `${r.id} (${r.source})`,
  ...r.mismatches.flatMap(describeMismatch),
  ...r.borrowed.map((b) => `  from another entry ${b.path}: ${b.entry}`),
  ...r.elsewhere.map(
    (e) =>
      `  text under another heading ${e.path} (${pageOf(e.page)}): ${line(e.headings.join(" › "))} (${e.entry})`,
  ),
  ...r.confirmed.map(
    (c) => `  confirmed on the page ${c.path} (${pageOf(c.page)})`,
  ),
  ...r.moved.map(
    (m) => `  moved sentence, check by hand ${m.path}: ${m.entry}`,
  ),
  ...r.changed.flatMap((c) => [
    `  changed ${c.path}`,
    `    from: ${line(c.from)}`,
    `    to: ${line(c.to)}`,
    `    adds: ${line(c.adds.join(" "))}`,
    `    drops: ${line(c.drops.join(" "))}`,
    ...(c.lost.length > 0
      ? [`    dropped but in no errata item: ${line(c.lost.join(" "))}`]
      : []),
    ...(c.unquoted ? ["    in no errata item as a whole"] : []),
    ...(c.beside ? [`    kept beside: ${line(c.beside)}`] : []),
  ]),
  ...r.notStored.map(
    (n) => `  not stored (${n.entry}, ${pageOf(n.page)}): ${line(n.text)}`,
  ),
  ...r.unused.map((u) => `  no block uses ${u.entry} (${pageOf(u.page)})`),
];

const count = (n: number, one: string, many = `${one}s`): string =>
  `${n} ${n === 1 ? one : many}`;

/** Counts and ids only, so a pull request may quote it. */
function summaryOf(reports: Checked[], stale: string[]): string[] {
  const sum = (of: (r: Checked) => number): number =>
    reports.reduce((n, r) => n + of(r), 0);
  const listed = (label: string, of: (r: Checked) => number): string[] => {
    const with_ = reports.filter((r) => of(r) > 0);
    return with_.length === 0
      ? []
      : [`  ${label}: ${with_.map((r) => `${r.id} ${of(r)}`).join(", ")}`];
  };
  /** The blocks with the entry that holds each, for a person to judge. */
  const lent = (
    label: string,
    of: (r: Checked) => { path: string; entry: string }[],
  ): string[] => {
    const blocks = reports.flatMap((r) =>
      of(r).map(({ path, entry }) => `${r.id} ${path} (${entry})`),
    );
    return blocks.length === 0 ? [] : [`  ${label}: ${blocks.join(", ")}`];
  };
  const held = Map.groupBy(
    reports.flatMap((r) => r.held),
    (label) => label,
  );
  const labels = [...held]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([label, all]) => `${label} ${all.length}`);
  return [
    `summary: ${count(new Set(reports.map((r) => r.id)).size, "entity", "entities")}, ${count(
      sum((r) => r.blocks),
      "verbatim block",
    )}, ${count(
      sum((r) => r.mismatches.length),
      "mismatch",
      "mismatches",
    )}`,
    ...listed("mismatches", (r) => r.mismatches.length),
    ...(stale.length > 0
      ? [`  stale in the reviewed list: ${stale.join(", ")}`]
      : []),
    ...listed("changed", (r) => r.changed.length),
    ...listed(
      "changed sentences that drop a word that no errata item has",
      (r) => r.changed.filter((c) => c.lost.length > 0).length,
    ),
    ...listed(
      "changed sentences that no errata item has whole",
      (r) => r.changed.filter((c) => c.unquoted).length,
    ),
    ...listed(
      "new sentences beside the old one that they are like",
      (r) => r.changed.filter((c) => c.beside).length,
    ),
    ...listed("candidates of which none is the owner's", (r) => r.untied),
    ...lent("from another entry", (r) => r.borrowed),
    ...lent("text under another heading", (r) => r.elsewhere),
    ...listed("confirmed on the page", (r) => r.confirmed.length),
    ...lent("moved sentence, check by hand", (r) => r.moved),
    ...(labels.length > 0
      ? [`  lines that a field holds: ${labels.join(", ")}`]
      : []),
    `  ${count(
      sum((r) => r.notStored.length),
      "sentence",
    )} not stored, ${count(
      sum((r) => r.unused.length),
      "entry",
      "entries",
    )} that no block uses`,
  ];
}

/** The file for the details: one for each source, and another for each set of ids. */
function fileOf({ source = "all", ids }: Args): string {
  const [first, ...more] = [...new Set(ids)].sort();
  if (first === undefined) return `${source}.txt`;
  if (more.length === 0) return `${source}-${first}.txt`;
  const hash = createHash("sha256").update([first, ...more].join(" "));
  return `${source}-${first}-and-${more.length}-more-${hash.digest("hex").slice(0, 8)}.txt`;
}

export async function main(argv: string[], io: Io): Promise<number> {
  const { out, root = "sources", cwd = process.cwd(), run = spawn } = io;
  const args = argsOf(argv);
  if (!args) {
    out(USAGE);
    return 2;
  }
  try {
    if (!existsSync(root) || !statSync(root).isDirectory())
      throw new Error(`${escapeForLog(rel(root))} is not a directory`);
    const corpus = io.corpus ?? (await defaultOut(cwd, run));
    if (!existsSync(corpus))
      throw new Error(
        `the corpus isn't built: ${escapeForLog(corpus)} is missing`,
      );
    const read = new Map<string, CorpusEntry[]>();
    const entries = (book: string): CorpusEntry[] => {
      const known = read.get(book) ?? entriesOf(readBook(corpus, book));
      read.set(book, known);
      return known;
    };
    const reviewed = reviewedIn(
      io.reviewed ?? join(import.meta.dirname, "reviewed.yaml"),
    );
    const { sources, versions } = versionsOf(
      root,
      io.books ?? loadConfig().books,
      entries,
      reviewed,
    );
    if (args.source !== undefined && !sources.includes(args.source))
      throw new Error(`no source ${escapeForLog(args.source)}`);
    const ofSource = versions.filter(
      (v) => args.source === undefined || v.source === args.source,
    );
    const unknown = args.ids.filter((id) => !ofSource.some((v) => v.id === id));
    if (unknown.length > 0)
      throw new Error(`no entity ${unknown.map(escapeForLog).join(", ")}`);
    const compared = ofSource.filter(
      (v) => args.ids.length === 0 || args.ids.includes(v.id),
    );
    const reports = compared
      .map((v) => ({ ...v.report(), source: v.source }))
      .filter((r) => r.blocks > 0);
    const stale = reviewed
      .filter(
        ({ id, key }) =>
          versions.every((v) => v.id !== id || compared.includes(v)) &&
          !reports.some((r) => r.id === id && r.reviewed.includes(key)),
      )
      .map(({ id }) => id);
    const text = [
      ...reports.flatMap(describe),
      ...summaryOf(reports, stale),
    ].join("\n");
    const folder = await guardOut(join(cwd, "raw", "text-check"), run);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, fileOf(args)), `${text}\n`);
    out(text);
    return stale.length > 0 || reports.some((r) => r.mismatches.length > 0)
      ? 1
      : 0;
  } catch (e) {
    out(`text:check: ${errorForLog(e)}`);
    return 2;
  }
}

if (import.meta.main)
  process.exitCode = await main(process.argv.slice(2), {
    out: (text) => process.stdout.write(`${text}\n`),
  });
