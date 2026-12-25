// SPDX-License-Identifier: Apache-2.0
import { join } from "node:path";
import { readBlocksFile } from "./blocks.ts";
import { classFeature } from "./entries.ts";
import { writeAtomic } from "./manifest.ts";
import { printedToPdf } from "./pages.ts";
import type {
  Block,
  BookEntry,
  ErrataLink,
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
}

/** The first "(page N)" or "page N-M" of an errata item: a printed page range [EXTRACT-023]. */
export function firstPageRef(
  text: string,
): { from: number; to: number } | undefined {
  const m = /\(page (\d+)\)|pages? (\d+)(?:[–-](\d+))?/.exec(text);
  if (m === null) return undefined;
  if (m[1] !== undefined) return { from: Number(m[1]), to: Number(m[1]) };
  const from = Number(m[2]);
  return { from, to: m[3] === undefined ? from : Number(m[3]) };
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

function exactAt(text: string, name: string): number | undefined {
  for (
    let from = text.indexOf(name);
    from >= 0;
    from = text.indexOf(name, from + 1)
  ) {
    if (!isWordChar(text[from - 1]) && !isWordChar(text[from + name.length]))
      return from;
  }
  return undefined;
}

function fuzzyAt(text: string, name: string): number | undefined {
  const itemWords = words(text);
  const nameWords = words(name);
  if (nameWords.length === 0) return undefined;
  for (let i = 0; i + nameWords.length <= itemWords.length; i += 1) {
    if (
      nameWords.every((nw, j) =>
        withinOneEdit(itemWords[i + j]?.word ?? "", nw.word),
      )
    )
      return itemWords[i]?.at;
  }
  return undefined;
}

function candidateName(b: Block): string | undefined {
  const last = b.headings[b.headings.length - 1];
  if (last === undefined) return undefined;
  return normalise(classFeature(last)?.name ?? last);
}

/** Heading-bearing blocks: `heading` blocks and the first block of each entry. */
function headingBearing(blocks: Block[]): Block[] {
  const seen = new Set<string>();
  const out: Block[] = [];
  for (const b of blocks) {
    const first = !seen.has(b.entry);
    seen.add(b.entry);
    if (first || b.kind === "heading") out.push(b);
  }
  return out;
}

function candidates(
  blocks: Block[],
  pages: Set<number> | undefined,
  minLetters: number,
  entriesOnly = false,
): Candidate[] {
  const out: Candidate[] = [];
  const entries = new Set<string>();
  for (const block of headingBearing(blocks)) {
    if (pages !== undefined && !pages.has(block.pdfPage)) continue;
    if (entriesOnly && block.entryType === undefined) continue;
    const name = candidateName(block);
    if (
      name === undefined ||
      letters(name) < minLetters ||
      entries.has(block.entry)
    )
      continue;
    entries.add(block.entry);
    out.push({ block, name });
  }
  return out;
}

/**
 * Links each item to the heading-bearing blocks it names [EXTRACT-023]. Errata items look only at the printed page
 * range of their first page reference (through each `errataFor` book's page map) and may fuzzy-match; FAQ items,
 * read with the question that heads them, and every item when `byName` is set (an unregistered source), look across the whole books and match exactly.
 */
export function linkItems(
  items: Block[],
  targets: Targets,
  errataFor: string[],
  byName = false,
): { links: ErrataLink[]; unlinked: string[] } {
  const links: ErrataLink[] = [];
  const unlinked: string[] = [];
  for (const it of items) {
    const question = it.kind === "faq-item" ? (it.headings.at(-1) ?? "") : "";
    const text = normalise(`${question} ${it.text ?? ""}`);
    const nameOnly = byName || it.kind === "faq-item";
    const cands: Candidate[] = [];
    for (const bookId of errataFor) {
      const t = targets.get(bookId);
      if (t === undefined) continue;
      if (nameOnly) {
        cands.push(...candidates(t.blocks, undefined, 4, true));
        continue;
      }
      const ref = firstPageRef(it.text ?? "");
      if (ref === undefined) continue;
      const pages = new Set<number>();
      for (let p = ref.from; p <= ref.to; p += 1)
        for (const n of printedToPdf(t.pageMap, String(p))) pages.add(n);
      cands.push(...candidates(t.blocks, pages, 1));
    }
    let hits = cands.flatMap((c) => {
      const at = exactAt(text, c.name);
      return at === undefined ? [] : [{ c, at }];
    });
    let fuzzy = false;
    if (hits.length === 0 && !nameOnly) {
      hits = cands.flatMap((c) => {
        const at = letters(c.name) >= 6 ? fuzzyAt(text, c.name) : undefined;
        return at === undefined ? [] : [{ c, at }];
      });
      fuzzy = hits.length > 0;
    }
    if (hits.length === 0) {
      unlinked.push(it.id);
      continue;
    }
    hits.sort((a, b) => a.at - b.at);
    hits.forEach((h, i) =>
      links.push({
        errata: it.id,
        target: h.c.block.id,
        primary: i === 0,
        fuzzy,
      }),
    );
  }
  return { links, unlinked };
}

function readBlocks(out: string, id: string): Block[] {
  return readBlocksFile(join(out, id, "blocks.jsonl"));
}

/** Reads every book's `blocks.jsonl`, links each errata, FAQ and blog source to its `errataFor` books, writes `errata.jsonl` [EXTRACT-023]. */
export async function linkErrata(
  out: string,
  manifest: Manifest,
): Promise<{ unlinked: string[] }> {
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
  const links: ErrataLink[] = [];
  const unlinked: string[] = [];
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
    links.push(...r.links);
    unlinked.push(...r.unlinked);
  }
  writeAtomic(
    join(out, "errata.jsonl"),
    links.map((l) => `${JSON.stringify(l)}\n`).join(""),
  );
  return { unlinked };
}
