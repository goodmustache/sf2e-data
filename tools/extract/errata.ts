// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { readBlocksFile } from "./blocks.ts";
import { HEADER_COMMENT } from "./config.ts";
import { classFeature } from "./entries.ts";
import { writeAtomic } from "./manifest.ts";
import { printedToPdf } from "./pages.ts";
import type {
  Block,
  BookEntry,
  ErrataLink,
  ErrataLinkEntry,
  ErrataLinkTarget,
  Manifest,
  PageMap,
} from "./types.ts";

type Targets = Map<
  string,
  { entry: BookEntry; blocks: Block[]; pageMap: PageMap }
>;
interface Candidate {
  block: Block;
  name: string;
  /** The first cell, as printed, of the table row that carries the name. */ row?: string;
}
interface Hit {
  c: Candidate;
  at: number;
}

export const DEFAULT_ERRATA_LINKS = join(
  import.meta.dirname,
  "errata-links.yaml",
);

/** Every "(page N)" or "page N-M" of an errata item, in order: printed page ranges [EXTRACT-023]. */
export function pageRefs(text: string): { from: number; to: number }[] {
  return [...text.matchAll(/\(page (\d+)\)|pages? (\d+)(?:[–-](\d+))?/g)].map(
    (m) => {
      const from = Number(m[1] ?? m[2]);
      return { from, to: m[3] === undefined ? from : Number(m[3]) };
    },
  );
}

function normalise(s: string): string {
  return s
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

function letters(s: string): number {
  return s.replace(/[^\p{L}]/gu, "").length;
}

function words(s: string): { word: string; at: number }[] {
  return [...s.matchAll(/[\p{L}\p{N}']+/gu)].map((m) => ({
    word: m[0],
    at: m.index,
  }));
}

function withinOneEdit(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  if (a.length === b.length)
    return (
      a.slice(i + 1) === b.slice(i + 1) ||
      (a[i] === b[i + 1] &&
        a[i + 1] === b[i] &&
        a.slice(i + 2) === b.slice(i + 2))
    );
  const [long, short] = a.length > b.length ? [a, b] : [b, a];
  return long.slice(i + 1) === short.slice(i);
}

function isWordChar(c: string | undefined): boolean {
  return c !== undefined && /[\p{L}\p{N}]/u.test(c);
}

/** The part of a text where a name stands. */
type Spot = { at: number; end: number };

/** Where `name` stands in `text` as whole words. */
function exactSpots(text: string, name: string): Spot[] {
  const out: Spot[] = [];
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
    const end = at + name.length;
    if (!isWordChar(text[at - 1]) && !isWordChar(text[end]))
      out.push({ at, end });
  }
  return out;
}

/** Where the words of `name` stand in a row in `text`, each with at most one edit; nowhere for a name of under 6 letters. */
function fuzzySpots(text: string, name: string): Spot[] {
  if (letters(name) < 6) return [];
  const nameWords = words(name);
  const itemWords = words(text);
  return itemWords.flatMap(({ at }, i) => {
    const run = itemWords.slice(i, i + nameWords.length);
    const last = run.at(-1);
    return last !== undefined &&
      run.length === nameWords.length &&
      nameWords.every((n, j) => withinOneEdit(run[j]?.word ?? "", n.word))
      ? [{ at, end: last.at + last.word.length }]
      : [];
  });
}

/** The candidates that `spotsOf` finds in `text`, each at the first place where its name is not part of a longer matched name [EXTRACT-023]. */
function hitsIn(
  text: string,
  cands: Candidate[],
  spotsOf: (text: string, name: string) => Spot[],
): Hit[] {
  const named = cands.map((c) => ({ c, spots: spotsOf(text, c.name) }));
  const all = named.flatMap((n) => n.spots);
  const inLonger = ({ at, end }: Spot): boolean =>
    all.some((s) => s.at <= at && end <= s.end && s.end - s.at > end - at);
  return named.flatMap(({ c, spots }) => {
    const spot = spots.find((s) => !inLonger(s));
    return spot === undefined ? [] : [{ c, at: spot.at }];
  });
}

const exactHits = (text: string, cands: Candidate[]): Hit[] =>
  hitsIn(text, cands, exactSpots);

const fuzzyHits = (text: string, cands: Candidate[]): Hit[] =>
  hitsIn(text, cands, fuzzySpots);

const LEVEL_HEADING = /^\d+(?:st|nd|rd|th)[ -]level$/;

/** The name an item can call a heading by; a level heading ("17th Level") has none. */
function candidateName(b: Block): string | undefined {
  const last = b.headings[b.headings.length - 1];
  if (last === undefined) return undefined;
  const name = normalise(classFeature(last)?.name ?? last);
  return LEVEL_HEADING.test(name) ? undefined : name;
}

const onPages = (b: Block, pages: Set<number>): boolean => {
  for (let p = b.pdfPage; p <= (b.pageEnd ?? b.pdfPage); p += 1)
    if (pages.has(p)) return true;
  return false;
};

/** One candidate for each entry with a block on `pages`: its heading, or its first block when it has none. */
function headingCandidates(blocks: Block[], pages: Set<number>): Candidate[] {
  const entries = new Map<string, { block: Block; named: boolean }>();
  for (const b of blocks) {
    const e = entries.get(b.entry);
    const here = onPages(b, pages);
    if (e === undefined) entries.set(b.entry, { block: b, named: here });
    else {
      if (b.kind === "heading" && e.block.kind !== "heading") e.block = b;
      e.named ||= here;
    }
  }
  return [...entries.values()].flatMap(({ block, named }) => {
    const name = named ? candidateName(block) : undefined;
    return name === undefined || letters(name) === 0 ? [] : [{ block, name }];
  });
}

/** The first block of each TYPE entry of a book, whose name has at least 4 letters. */
function entryCandidates(blocks: Block[]): Candidate[] {
  const seen = new Set<string>();
  const out: Candidate[] = [];
  for (const block of blocks) {
    if (block.entryType === undefined || seen.has(block.entry)) continue;
    seen.add(block.entry);
    const name = candidateName(block);
    if (name !== undefined && letters(name) >= 4) out.push({ block, name });
  }
  return out;
}

/** Row names are printed with or without a hyphen or a possessive: "assassin's rifle", "Assassin rifle". */
const rowName = (s: string): string =>
  normalise(normalise(s).replace(/'s\b/g, "").replace(/-/g, " "));

/** The distinct first cells of a table's rows, without its title rows (one filled cell in a wider table) and its header row, also where they are printed again. */
function rowNames(cells: string[][]): string[] {
  const wide = cells.filter((r) => r.filter((c) => c.trim()).length > 1);
  const [header, ...rows] = wide.length > 0 ? wide : cells;
  const names = new Set(rows.map((r) => r[0] ?? ""));
  names.delete(header?.[0] ?? "");
  return [...names];
}

function rowCandidates(blocks: Block[]): Candidate[] {
  return blocks.flatMap((block) =>
    rowNames(block.cells ?? [])
      .map((row) => ({ block, name: rowName(row), row }))
      .filter((c) => letters(c.name) >= 4),
  );
}

/** The paragraphs that open with a name and a colon ("Boost: ..."). */
function leadInCandidates(blocks: Block[]): Candidate[] {
  return blocks.flatMap((block) => {
    const name = /^([^:.\n]{1,60}):\s/.exec(block.text ?? "")?.[1];
    return name === undefined || letters(name) < 4
      ? []
      : [{ block, name: normalise(name) }];
  });
}

/**
 * The errata rules of [EXTRACT-023], in order: each is tried only when those before it matched nothing.
 *
 * An exact match of any name on the page therefore stops the fuzzy pass. An item that misspells its target and also
 * names another entry of that page as printed (the target's parent, a neighbour) links only to that other entry, with
 * no `fuzzy` flag. Such an item needs a hand-kept link.
 */
function errataHits(
  itemText: string,
  books: { blocks: Block[]; pageMap: PageMap }[],
): { hits: Hit[]; fuzzy: boolean } {
  const text = normalise(itemText);
  const perRef = pageRefs(itemText).map(({ from, to }) =>
    books.map(({ blocks, pageMap }) => {
      const pages = new Set<number>();
      for (let p = from; p <= to; p += 1)
        for (const n of printedToPdf(pageMap, String(p))) pages.add(n);
      return { blocks, pages };
    }),
  );
  for (const ref of perRef) {
    const cands = ref.flatMap((b) => headingCandidates(b.blocks, b.pages));
    const exact = exactHits(text, cands);
    if (exact.length > 0) return { hits: exact, fuzzy: false };
    const fuzzy = fuzzyHits(text, cands);
    if (fuzzy.length > 0) return { hits: fuzzy, fuzzy: true };
  }
  const read = new Set(
    perRef.flat().flatMap((b) => b.blocks.filter((x) => onPages(x, b.pages))),
  );
  const rows = exactHits(rowName(itemText), rowCandidates([...read]));
  return {
    hits: rows.length > 0 ? rows : exactHits(text, leadInCandidates([...read])),
    fuzzy: false,
  };
}

/** Whether entry `inner` lies inside entry `outer`. */
const isInside = (inner: string, outer: string): boolean =>
  inner.startsWith(`${outer}/`);

/** `hits` in the order of the text, the longer name first at the same place, without an entry named after one that lies inside it: it only says where that one stands [EXTRACT-023]. */
function inOrder(hits: Hit[]): Hit[] {
  const sorted = hits.toSorted(
    (a, b) => a.at - b.at || b.c.name.length - a.c.name.length,
  );
  return sorted.filter(
    (h, i) =>
      !sorted
        .slice(0, i)
        .some((p) => isInside(p.c.block.entry, h.c.block.entry)),
  );
}

/**
 * Links each item to the blocks it names [EXTRACT-023]. Errata items look on their referenced printed pages (through
 * each `errataFor` book's page map); FAQ items, read with the question that heads them, and every item when `byName`
 * is set (an unregistered source), look across the whole books and match exactly.
 */
export function linkItems(
  items: Block[],
  targets: Targets,
  errataFor: string[],
  byName = false,
): { links: ErrataLink[]; unlinked: string[] } {
  const links: ErrataLink[] = [];
  const unlinked: string[] = [];
  const books = errataFor.flatMap((id) => targets.get(id) ?? []);
  const named = books.flatMap((b) => entryCandidates(b.blocks));
  for (const it of items) {
    const question = it.kind === "faq-item" ? (it.headings.at(-1) ?? "") : "";
    const { hits, fuzzy } =
      byName || it.kind === "faq-item"
        ? {
            hits: exactHits(normalise(`${question} ${it.text ?? ""}`), named),
            fuzzy: false,
          }
        : errataHits(it.text ?? "", books);
    if (hits.length === 0) {
      unlinked.push(it.id);
      continue;
    }
    inOrder(hits).forEach(({ c }, i) =>
      links.push({
        errata: it.id,
        target: c.block.id,
        primary: i === 0,
        fuzzy,
        ...(c.row === undefined ? {} : { row: c.row }),
      }),
    );
  }
  return { links, unlinked };
}

const BLOCK_ID = /^[a-z0-9][a-z0-9/@.-]*#[a-z0-9-]+$/;
const SHA_PREFIX = /^[0-9a-f]{4,64}$/;

/** Reads the hand-kept links; throws on a file that does not have the shape of [EXTRACT-023]. */
export function readErrataLinks(
  file: string = DEFAULT_ERRATA_LINKS,
): ErrataLinkEntry[] {
  const text = readFileSync(file, "utf8");
  if (text.split(/\r?\n/)[0] !== HEADER_COMMENT)
    throw new Error(`${file}: the first line must be the header comment`);
  const doc: unknown = parse(text);
  if (doc === null) return [];
  if (!Array.isArray(doc)) throw new Error(`${file}: expected a list of items`);
  const fail = (i: number, message: string): never => {
    throw new Error(`${file}: item ${i + 1}: ${message}`);
  };
  const mapping = (v: unknown, i: number, keys: string[]) => {
    if (typeof v !== "object" || v === null || Array.isArray(v))
      return fail(i, "expected a mapping");
    for (const k of Object.keys(v))
      if (!keys.includes(k))
        fail(i, `${k} is not allowed (one of ${keys.join(", ")})`);
    return v as Record<string, unknown>;
  };
  const string = (v: unknown, i: number, name: string, shape: RegExp) =>
    typeof v === "string" && shape.test(v)
      ? v
      : fail(i, `${name} must match ${shape.source}`);
  const seen = new Set<string>();
  return doc.map((raw: unknown, i): ErrataLinkEntry => {
    const o = mapping(raw, i, ["item", "textSha", "targets"]);
    const item = string(o["item"], i, "item", BLOCK_ID);
    if (seen.has(item)) fail(i, `${item} is listed twice`);
    seen.add(item);
    const list = o["targets"];
    if (!Array.isArray(list) || list.length === 0)
      return fail(i, "targets must be a list of at least one target");
    return {
      item,
      textSha: string(o["textSha"], i, "textSha", SHA_PREFIX),
      targets: list.map((t: unknown): ErrataLinkTarget => {
        const to = mapping(t, i, ["target", "row", "textSha"]);
        const target = string(to["target"], i, "target", BLOCK_ID);
        if (to["textSha"] === undefined && !/#heading-\d+$/.test(target))
          fail(i, `${target} needs a textSha: its number can change`);
        return {
          target,
          ...(to["row"] === undefined
            ? {}
            : { row: string(to["row"], i, "row", /\S/) }),
          ...(to["textSha"] === undefined
            ? {}
            : { textSha: string(to["textSha"], i, "textSha", SHA_PREFIX) }),
        };
      }),
    };
  });
}

function readBlocks(out: string, id: string): Block[] {
  return readBlocksFile(join(out, id, "blocks.jsonl"));
}

/** The source id that a block id begins with. */
const sourceOf = (id: string): string => id.split(/[/#]/, 1)[0] ?? id;

/** Puts the hand-kept links in place of the computed ones, and names the stale entries: those with something missing from a source in `built` [EXTRACT-023]. */
function applyKept(
  computed: { links: ErrataLink[]; unlinked: string[] },
  kept: ErrataLinkEntry[],
  items: Block[],
  targets: Targets,
  built: Set<string>,
): { links: ErrataLink[]; unlinked: string[]; stale: string[] } {
  const itemById = new Map(items.map((b) => [b.id, b]));
  const blockById = new Map(
    [...targets.values()].flatMap((t) => t.blocks.map((b) => [b.id, b])),
  );
  /** The ids of the entry's item and targets that are not in the corpus as the entry gives them. */
  const missing = (k: ErrataLinkEntry): string[] => [
    ...(itemById.get(k.item)?.textSha.startsWith(k.textSha) === true
      ? []
      : [k.item]),
    ...k.targets
      .filter(({ target, row, textSha = "" }) => {
        const b = blockById.get(target);
        return (
          b?.textSha.startsWith(textSha) !== true ||
          (row !== undefined && b.cells?.some((r) => r[0] === row) !== true)
        );
      })
      .map((t) => t.target),
  ];
  const checked = kept.map((k) => ({ k, missing: missing(k) }));
  const byItem = new Map(
    checked
      .filter((c) => c.missing.length === 0)
      .map(({ k }) => [k.item, k.targets]),
  );
  const linksOf = Map.groupBy(computed.links, (l) => l.errata);
  const links = items.flatMap(
    (it) =>
      byItem.get(it.id)?.map((t, i) => ({
        errata: it.id,
        target: t.target,
        primary: i === 0,
        fuzzy: false,
        ...(t.row === undefined ? {} : { row: t.row }),
      })) ??
      linksOf.get(it.id) ??
      [],
  );
  const linked = new Set(links.map((l) => l.errata));
  return {
    links,
    unlinked: items.map((b) => b.id).filter((id) => !linked.has(id)),
    stale: checked
      .filter((c) => c.missing.some((id) => built.has(sourceOf(id))))
      .map(({ k }) => `${k.item} ${k.textSha}`),
  };
}

/** Reads every book's `blocks.jsonl`, links each errata, FAQ and blog source to its `errataFor` books, applies the hand-kept links, writes `errata.jsonl` [EXTRACT-023]. */
export async function linkErrata(
  out: string,
  manifest: Manifest,
  kept: ErrataLinkEntry[] = readErrataLinks(),
): Promise<{ unlinked: string[]; stale: string[] }> {
  const targets: Targets = new Map();
  const itemSources = manifest.sources.filter(
    (s) => s.kind === "errata" || s.kind === "faq" || s.kind === "blog",
  );
  const isItemSource = new Set(itemSources.map((s) => s.id));
  for (const s of manifest.sources) {
    if (isItemSource.has(s.id)) continue;
    targets.set(s.id, {
      entry: {
        sha256: s.sha256,
        id: s.id,
        title: s.title,
        kind: s.kind,
        profile: s.profile,
      },
      blocks: readBlocks(out, s.id),
      pageMap: s.pageMap,
    });
  }
  const computed = {
    links: [] as ErrataLink[],
    unlinked: [] as string[],
  };
  const allItems: Block[] = [];
  for (const s of itemSources) {
    const all = readBlocks(out, s.id);
    const items =
      s.kind === "blog"
        ? all.filter(
            (b) =>
              b.kind !== "heading" &&
              b.kind !== "boilerplate" &&
              b.kind !== "caption",
          )
        : all.filter((b) => b.kind === "errata-item" || b.kind === "faq-item");
    const r = linkItems(
      items,
      targets,
      s.errataFor ?? [],
      s.kind !== "errata" || s.unregistered === true,
    );
    allItems.push(...items);
    computed.links.push(...r.links);
    computed.unlinked.push(...r.unlinked);
  }
  const { links, unlinked, stale } = applyKept(
    computed,
    kept,
    allItems,
    targets,
    new Set(manifest.sources.map((s) => s.id)),
  );
  writeAtomic(
    join(out, "errata.jsonl"),
    links.map((l) => `${JSON.stringify(l)}\n`).join(""),
  );
  return { unlinked, stale };
}
