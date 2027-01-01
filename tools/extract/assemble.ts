// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { slug } from "./config.ts";
import { STAT_BLOCK_TYPES } from "./entries.ts";
import { eolSeparator, isBold } from "./join.ts";
import { STAGE } from "./stages.ts";
import type {
  Block,
  BlockKind,
  BookEntry,
  EntryUnit,
  Glyph,
  PageMap,
} from "./types.ts";

const WEB_KINDS: ReadonlySet<string> = new Set(["errata", "faq", "blog"]);
const VARIANT_TYPES: ReadonlySet<string> = new Set([
  "ITEM",
  "UPGRADE",
  "AUGMENTATION",
  "CRYSTAL",
]);
const MAX_REF_RANGE = 50;

const sha256 = (s: string): string =>
  createHash("sha256").update(s).digest("hex");

/** One heading level (an entry or a section) and the fields its blocks share. */
interface Occurrence {
  id: string;
  type?: string;
  level?: string;
  actions?: Glyph[];
  traits: string[];
  variants: string[];
}

const SENTENCE_END = /[.!?:]["'”’)\]]*$/;
const MIN_BROKEN_WORDS = 7;
/** A name or number set on art ("Glow Moth", "7"): at most three words, starting with a capital or digit, with no closing punctuation. */
const SHORT_LABEL = /^[\p{Lu}\d]\S*(?:\s+\S+){0,2}$/u;
const isShortLabel = (text: string): boolean =>
  SHORT_LABEL.test(text.trim()) && !/[.!?:;,]$/.test(text.trim());
const CLAUSE_END =
  /(?:^|[\s(])(?:a|an|the|and|or|nor|but|of|to|in|on|at|by|for|with|from|into|onto|your|their|its|his|her|as|than|that|which|who|against|per|is|are|be|any|each|this|these|those|if|when|while)$|[,;]$|['’]s$/i;

/**
 * Whether `next`, the first body block of its path on the page after `prev`, continues the sentence `prev` leaves
 * unfinished at the page break [EXTRACT-009]. `prev` is a paragraph (7+ words; captions and index lines are shorter)
 * with no terminal `.`, `!`, `?` or `:` (closing quotes and brackets after one count as terminal). `next` starts with
 * a lowercase letter or a number (opening brackets and quotes skipped), or with a capital when `prev` ends on a comma,
 * semicolon, possessive or function word and `next` is a sentence (has a terminal mark) rather than an all-caps title.
 */
function continuesAcrossPage(prev: string, next: string): boolean {
  const p = prev.trimEnd();
  if (SENTENCE_END.test(p) || p.split(/\s+/).length < MIN_BROKEN_WORDS)
    return false;
  const n = next.trimStart().replace(/^[([“"‘']+/, "");
  if (/^\p{Ll}/u.test(n) || /^\d[\d,]*(?!\p{Lu})/u.test(n)) return true;
  return (
    /^\p{Lu}/u.test(n) &&
    CLAUSE_END.test(p) &&
    !/^\p{Lu}{4,}\b/u.test(n) &&
    /[.!?]/.test(n)
  );
}

const isStatLine = (u: EntryUnit): boolean =>
  u.entry !== undefined &&
  u.prose !== true &&
  STAT_BLOCK_TYPES.has(u.entry.type);

/** Whether `u` sits beside the text: an art caption, a short label set on art, or the text of a pictured page [EXTRACT-009]. */
const isBesideText = (u: EntryUnit, kind: BlockKind): boolean =>
  kind === "caption" ||
  u.role === "Caption" ||
  u.role === "Figure" ||
  ((kind === "rules" || kind === "sidebar") && isShortLabel(u.text));

/** Whether `u` is at the top of a column to the right of `prev`, a unit of the same page (`bbox` is measured from the page's foot). */
const startsNextColumn = (prev: EntryUnit, u: EntryUnit): boolean =>
  u.bbox[0] >= prev.bbox[2] && u.bbox[3] > prev.bbox[1];

/** Pages that hold text but none in the main flow. A page with no text is not one: an excerpt leaves out pages that hold text. */
function pagesWithoutMainText(units: EntryUnit[]): ReadonlySet<number> {
  const pages = new Set(units.map((u) => u.pdfPage));
  const heads = new Set<EntryUnit["entry"]>();
  for (const u of units) {
    const isHeading =
      u.heading !== undefined || (u.entry !== undefined && !heads.has(u.entry));
    heads.add(u.entry);
    if (
      u.sidebar === undefined &&
      (isHeading || !isBesideText(u, kindOf(u, false, isStatLine(u))))
    )
      for (let p = u.pdfPage; p <= (u.pageEnd ?? u.pdfPage); p++)
        pages.delete(p);
  }
  return pages;
}

/** Whether there are pages between `from` and `to`, every one of them in `pages`. */
function onlySkippable(
  pages: ReadonlySet<number>,
  from: number,
  to: number,
): boolean {
  for (let p = from + 1; p < to; p++) if (!pages.has(p)) return false;
  return to > from + 1;
}

function kindOf(
  u: EntryUnit,
  isHeading: boolean,
  statBlock: boolean,
): BlockKind {
  if (isHeading) return "heading";
  // A Chronicle Sheet unit is a form and a map label a map label, whatever their text, cells or sidebar.
  if (u.role === "Form") return "form";
  if (u.role === "MapLabel") return "map-label";
  // An art caption, number label or diagram key sits beside the text, whatever box it is printed in; a table's own caption is not one.
  if (u.caption === true) return "caption";
  if (u.role === "TraitLine") return "trait-line";
  if (u.role === "Table" || u.cells !== undefined) return "table";
  if (u.role === "LI") return "list";
  // A boxed stat block is a stat block; the box's other text, and prose beside the stat lines, is sidebar text.
  if (u.sidebar !== undefined && !statBlock) return "sidebar";
  if (/^(?:Critical Success|Critical Failure|Success|Failure) /.test(u.text))
    return "outcome";
  if (statBlock) return "stat-block";
  switch (u.role) {
    case "ErrataItem":
      return "errata-item";
    case "FaqItem":
      return "faq-item";
    case "Boilerplate":
      return "boilerplate";
    case "Flavor":
      return "flavor";
    default:
      return "rules";
  }
}

/**
 * Turns placed units into blocks with ids, kinds, entry metadata and refs [EXTRACT-007]. `class`, `conf` and
 * `basis` are filled by `classify`.
 */
export function assemble(
  units: EntryUnit[],
  entry: BookEntry,
  pageMap: PageMap,
): Block[] {
  const printed = (pdfPage: number): string | null =>
    pageMap.printed[pdfPage - 1] ?? null;
  const web = WEB_KINDS.has(entry.kind);

  const latest = new Map<string, Occurrence>();
  const clashes = new Map<string, number>();
  const seenHeads = new Set<object>();
  // The last entry opened, and the last opened outside a sidebar box, and the entries a heading opened: a stat block heading
  // may merge into one of them.
  let lastOpened: { key: string; path: string[]; occ: Occurrence } | undefined;
  let lastMain: typeof lastOpened;
  const headed = new Set<Occurrence>();
  // A block with no heading path is front matter before the book's first pathed block and back matter after it.
  let pathed = false;
  const keyOf = (path: string[]): string =>
    path.length === 0 && pathed ? "back matter" : JSON.stringify(path);
  const open = (
    path: string[],
    pdfPage: number,
    fromOutline: boolean,
    byHeading = false,
    inBox = false,
  ): Occurrence => {
    const levels = (
      path.length === 0 ? [pathed ? "back matter" : "front matter"] : path
    ).map((l) => slug(l) || "untitled");
    let id = `${entry.id}/${levels.join("/")}`;
    if (!fromOutline) {
      const label = (printed(pdfPage) ?? "")
        .toLowerCase()
        .replace(/[^a-z0-9.]+/g, "-")
        .replace(/^-+|-+$/g, "");
      id += label === "" ? `@pdf${pdfPage}` : `@p${label}`;
    }
    const n = (clashes.get(id) ?? 0) + 1;
    clashes.set(id, n);
    if (n > 1) id += `-${n}`;
    const occ: Occurrence = { id, traits: [], variants: [] };
    const key = keyOf(path);
    latest.set(key, occ);
    lastOpened = { key, path, occ };
    if (!inBox) lastMain = lastOpened;
    if (byHeading) headed.add(occ);
    return occ;
  };

  interface Pending {
    unit: EntryUnit;
    occ: Occurrence;
    kind: BlockKind;
    /** The unit joined to the block last, where its text breaks off. */
    tail?: EntryUnit;
  }
  const pending: Pending[] = [];
  const lastBody = new Map<Occurrence, Pending>();
  const bodyPages = new Set<string>();
  const skippable = pagesWithoutMainText(units);
  /** The last page main-flow text was read on and whether that text ended a sentence, and the last block read in a box by page; text beside the flow counts for neither. */
  let mainFlow: { page: number; finished: boolean } | undefined;
  const lastBoxed = new Map<number, Pending>();
  /** Adds the rest of a broken paragraph to its block, which keeps its first page, `pdfPage` and `bbox`, and gets `pageEnd`. */
  const extend = (prev: Pending, u: EntryUnit): void => {
    const review = [
      ...new Set([...(prev.unit.needsReview ?? []), ...(u.needsReview ?? [])]),
    ];
    const pageEnd = u.pageEnd ?? u.pdfPage;
    prev.unit = {
      ...prev.unit,
      text: `${prev.unit.text}${eolSeparator(prev.unit.text)}${u.text}`,
      ...(pageEnd > prev.unit.pdfPage ? { pageEnd } : {}),
      ...(review.length > 0 ? { needsReview: review } : {}),
      ...(u.ocr === true ? { ocr: true } : {}),
    };
    prev.tail = u;
  };
  /**
   * A paragraph broken at a page break is one block [EXTRACT-009]: a rules, sidebar or outcome block that is the last
   * body block of its path joins the first body block of that path on the next page (a rules continuation for an
   * outcome, a rules or stat-block one for a rules block, otherwise the same kind) when the sentence continues; art
   * captions between them are skipped, and for a sentence so are pages with no main-flow text. A block that opens in
   * bold starts something new (a stat line, a glossary term), so it never joins, and any other stat-block block
   * continues the stat line before it. A box's sentence also goes on at the top of the next column of its page
   * [EXTRACT-048].
   */
  const joinBroken = (
    u: EntryUnit,
    occ: Occurrence,
    kind: BlockKind,
  ): boolean => {
    const firstOnPage = !bodyPages.has(`${occ.id}@${u.pdfPage}`);
    bodyPages.add(`${occ.id}@${u.pdfPage}`);
    const prev = lastBody.get(occ);
    if (
      prev === undefined ||
      u.text === "" ||
      prev.unit.cells !== undefined ||
      u.cells !== undefined
    )
      return false;
    const statLine = prev.kind === "stat-block";
    const sameParagraph =
      prev.kind === "rules"
        ? kind === "rules" || kind === "stat-block"
        : prev.kind === "outcome"
          ? kind === "rules"
          : (prev.kind === "sidebar" || statLine) && kind === prev.kind;
    const end = prev.unit.pageEnd ?? prev.unit.pdfPage;
    const follows = firstOnPage
      ? u.pdfPage === end + 1 ||
        (!statLine && onlySkippable(skippable, end, u.pdfPage))
      : kind === "sidebar" && startsNextColumn(prev.tail ?? prev.unit, u);
    if (
      !sameParagraph ||
      isBold(u.font) ||
      !follows ||
      !(statLine || continuesAcrossPage(prev.unit.text, u.text))
    )
      return false;
    extend(prev, u);
    return true;
  };
  /**
   * A box unfinished at the page's end goes on in the first main-flow text of the next page [EXTRACT-048], unless the
   * main flow before it is itself unfinished (a heading and a table end no sentence), since the text may be its own.
   */
  const joinBox = (u: EntryUnit, kind: BlockKind): boolean => {
    const box = lastBoxed.get(u.pdfPage - 1);
    if (
      box?.kind !== "sidebar" ||
      kind !== "rules" ||
      isBold(u.font) ||
      mainFlow?.finished !== true ||
      mainFlow.page >= u.pdfPage ||
      (box.unit.pageEnd ?? box.unit.pdfPage) >= u.pdfPage ||
      !continuesAcrossPage(box.unit.text, u.text)
    )
      return false;
    extend(box, u);
    return true;
  };
  for (const u of units) {
    if (u.entryPath.length > 0) pathed = true;
    let occ: Occurrence | undefined;
    let isHeading = false;
    if (u.heading !== undefined) {
      isHeading = true;
      occ = open(
        u.entryPath,
        u.pdfPage,
        u.heading.source === "outline",
        true,
        u.sidebar !== undefined,
      );
      if (u.level !== undefined) occ.level = u.level;
      if (u.actions !== undefined) occ.actions = u.actions;
    } else if (u.entry !== undefined && !seenHeads.has(u.entry)) {
      isHeading = true;
      seenHeads.add(u.entry);
      const key = keyOf(u.entryPath);
      // A stat block merges into the entry its path's heading opened when the last entry opened is that entry or, in the main
      // flow, lies under that path (a subsection); main-flow stat blocks skip entries opened in sidebar boxes, since a box can
      // sit between an intro and its stat block (EXTRACT-007, EXTRACT-034).
      const boxed = u.sidebar !== undefined;
      const last = boxed ? lastOpened : lastMain;
      const under =
        last !== undefined &&
        u.entryPath.length > 0 &&
        last.path.length > u.entryPath.length &&
        u.entryPath.every((l, i) => last.path[i] === l);
      const own =
        last?.key === key
          ? last.occ
          : under && !boxed
            ? latest.get(key)
            : undefined;
      const merged =
        own !== undefined &&
        headed.has(own) &&
        STAT_BLOCK_TYPES.has(u.entry.type);
      occ = merged ? own : open(u.entryPath, u.pdfPage, false, false, boxed);
      occ.type = u.entry.type;
      if (u.entry.level !== undefined) occ.level = u.entry.level;
      if (u.entry.actions !== undefined) occ.actions = u.entry.actions;
    }
    occ ??=
      latest.get(keyOf(u.entryPath)) ??
      open(u.entryPath, u.pdfPage, false, false, u.sidebar !== undefined);
    const kind = kindOf(u, isHeading, isStatLine(u));
    if (kind === "trait-line") {
      const cells = (u.cells ?? [])
        .flat()
        .map((c) => c.trim())
        .filter((c) => c !== "");
      occ.traits.push(
        ...(cells.length > 0
          ? cells
          : u.text.split(/\s+/).filter((t) => t !== "")),
      );
    }
    if (!isHeading && occ.type !== undefined && VARIANT_TYPES.has(occ.type)) {
      for (const line of u.text.split("\n")) {
        const t = line.trim();
        if (
          /^(?:TYPE|GRADE)\b|^Type [^;]+; Level \S|^[A-Z][a-z]+ (?:item|grade) \d+/.test(
            t,
          )
        )
          occ.variants.push(t);
      }
    }
    // What sits beside the text neither ends nor starts a paragraph broken at a page break.
    if (isHeading || isBesideText(u, kind)) {
      pending.push({ unit: u, occ, kind });
      if (isHeading) {
        if (u.sidebar === undefined)
          mainFlow = { page: u.pdfPage, finished: false };
        else lastBoxed.delete(u.pdfPage);
      }
      continue;
    }
    let p = lastBody.get(occ);
    if (!joinBroken(u, occ, kind)) {
      if (joinBox(u, kind)) continue;
      p = { unit: u, occ, kind };
      pending.push(p);
      lastBody.set(occ, p);
    }
    if (u.sidebar === undefined)
      mainFlow = {
        page: u.pageEnd ?? u.pdfPage,
        finished: u.cells === undefined && SENTENCE_END.test(u.text.trimEnd()),
      };
    else if (p !== undefined) lastBoxed.set(u.pdfPage, p);
  }

  const ordinals = new Map<string, number>();
  const blocks: Block[] = pending.map(({ unit: u, occ, kind }) => {
    const key = `${occ.id}#${kind}`;
    const n = (ordinals.get(key) ?? 0) + 1;
    ordinals.set(key, n);
    const review = [
      ...(u.needsReview ?? []),
      ...(kind === "heading" ? (u.entry?.needsReview ?? []) : []),
    ];
    const block: Block = {
      id: `${key}-${n}`,
      book: entry.title,
      headings: [...u.entryPath],
      entry: occ.id,
      kind,
      page: printed(u.pdfPage),
      pdfPage: u.pdfPage,
      bbox: u.bbox,
      class: "unknown",
      conf: 0,
      basis: "",
      textSha: sha256(
        u.cells !== undefined && kind !== "trait-line"
          ? JSON.stringify(u.cells)
          : u.text,
      ),
      stage: STAGE,
    };
    if (occ.type !== undefined) block.entryType = occ.type;
    if (occ.level !== undefined) block.level = occ.level;
    if (occ.actions !== undefined) block.actions = occ.actions;
    if (occ.traits.length > 0) block.traits = occ.traits;
    if (occ.variants.length > 0) block.variants = occ.variants;
    if (u.pageEnd !== undefined) block.pageEnd = u.pageEnd;
    if (u.cells !== undefined && kind !== "trait-line") block.cells = u.cells;
    else block.text = u.text;
    if (u.ocr === true) block.ocr = true;
    if (review.length > 0) block.needsReview = review;
    return block;
  });

  if (!web) {
    const onPage = new Map<string, string[]>();
    for (const b of blocks) {
      if (b.kind !== "heading" || b.page === null) continue;
      const list = onPage.get(b.page) ?? [];
      if (!list.includes(b.entry)) list.push(b.entry);
      onPage.set(b.page, list);
    }
    for (const b of blocks) {
      if (b.text === undefined) continue;
      const refs: string[] = [];
      for (const m of b.text.matchAll(
        /\bpages?\s+(\d+)(?:\s*[–−-]\s*(\d+))?/gi,
      )) {
        const from = Number(m[1]);
        const to =
          m[2] === undefined
            ? from
            : Math.min(Number(m[2]), from + MAX_REF_RANGE);
        for (let p = from; p <= to; p++)
          for (const id of onPage.get(String(p)) ?? [])
            if (!refs.includes(id)) refs.push(id);
      }
      if (refs.length > 0) b.refs = refs;
    }
  }
  return blocks;
}
