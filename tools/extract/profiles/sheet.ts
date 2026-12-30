// SPDX-License-Identifier: Apache-2.0
import { join } from "node:path";
import { dropGeometry } from "../geometry.ts";
import { isGlyph } from "../glyphs.ts";
import { renderPage } from "../images.ts";
import { normalizeOutline, type Outlined } from "../outline.ts";
import { joinItems } from "../join.ts";
import type {
  Bbox,
  BookEntry,
  ProfileSettings,
  RawDoc,
  RawPage,
  RunFn,
  TextItem,
  Unit,
} from "../types.ts";

const AREA_FACTOR = 1.5;

function markedPages(nodes: Outlined[], into: Set<number>): void {
  for (const n of nodes) {
    if ((n.mark === "map" || n.mark === "chart") && n.pdfPage !== undefined)
      into.add(n.pdfPage);
    markedPages(n.children, into);
  }
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[mid] ?? 0)
    : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

/** The page area from which a page is larger than core size [EXTRACT-019]. */
const oversize = (doc: RawDoc): number =>
  AREA_FACTOR * median(doc.pages.map((p) => p.width * p.height));

/** Pages shown as images: every page of a `sheet`/`map` book, else listed pages, outline Map:/Chart: marks and oversize pages [EXTRACT-019]. */
export function imagePages(doc: RawDoc, entry: BookEntry): RawPage[] {
  if (entry.profile === "sheet" || entry.profile === "map") return doc.pages;
  const chosen = new Set<number>([
    ...(entry.mapPages ?? []),
    ...(entry.sheetPages ?? []),
  ]);
  markedPages(normalizeOutline(doc.outline), chosen);
  const large = oversize(doc);
  for (const p of doc.pages)
    if (p.width * p.height >= large) chosen.add(p.pdfPage);
  return doc.pages.filter((p) => chosen.has(p.pdfPage));
}

/** The image pages of a tagged book that are also read as text: core-size map pages with tagged text in the page's body [EXTRACT-019]. */
export function textMapPages(
  doc: RawDoc,
  entry: BookEntry,
  settings: ProfileSettings,
): Set<number> {
  if (entry.profile !== "tagged") return new Set();
  const large = oversize(doc);
  return new Set(
    imagePages(doc, entry)
      .filter(
        (p) =>
          entry.sheetPages?.includes(p.pdfPage) !== true &&
          p.width * p.height < large &&
          p.struct !== undefined &&
          dropGeometry(p, settings, { map: false }).kept.some(
            (i) => i.mcid !== undefined && i.str.trim() !== "",
          ),
      )
      .map((p) => p.pdfPage),
  );
}

/** A string of at least 4 characters with a letter that is two equal halves ("LampLamp") collapses to one half. */
function collapse(str: string): string {
  const s = str.trim();
  if (s.length >= 4 && s.length % 2 === 0 && /\p{L}/u.test(s)) {
    const half = s.length / 2;
    if (s.slice(0, half) === s.slice(half)) return s.slice(0, half);
  }
  return s;
}

const LINE_TOLERANCE = 2;
const GAP_FACTOR = 1.5;
const SPACE_FACTOR = 0.15;

/** Items on one baseline, split into runs where the x gap exceeds 1.5 times the font size. */
function runs(items: TextItem[]): TextItem[][] {
  const lines: TextItem[][] = [];
  for (const it of [...items].sort((a, b) => b.y - a.y)) {
    const line = lines.find(
      (l) => Math.abs((l[0] as TextItem).y - it.y) <= LINE_TOLERANCE,
    );
    if (line) line.push(it);
    else lines.push([it]);
  }
  const out: TextItem[][] = [];
  for (const line of lines) {
    line.sort((a, b) => a.x - b.x);
    let cur: TextItem[] = [];
    for (const it of line) {
      const prev = cur[cur.length - 1];
      if (prev && it.x - (prev.x + prev.w) > GAP_FACTOR * it.size) {
        out.push(cur);
        cur = [];
      }
      cur.push(it);
    }
    if (cur.length > 0) out.push(cur);
  }
  return out;
}

/** Labels: items grouped into runs, joined, doubled strings collapsed, repeats at one position dropped. */
function labels(
  page: RawPage,
  settings: ProfileSettings,
): { text: string; first: TextItem; bbox: Bbox }[] {
  const seenItem = new Set<string>();
  const items = page.items.filter((it) => {
    const key = `${it.str}\u0000${Math.round(it.x)}\u0000${Math.round(it.y)}`;
    if (seenItem.has(key)) return false;
    seenItem.add(key);
    return true;
  });
  const seen = new Set<string>();
  const out: { text: string; first: TextItem; bbox: Bbox }[] = [];
  for (const run of runs(items)) {
    const spaced: TextItem[] = [];
    let prev: TextItem | undefined;
    for (const it of run) {
      if (prev !== undefined) {
        if (it.x < prev.x + prev.w && it.str === prev.str) continue;
        if (it.x - (prev.x + prev.w) > SPACE_FACTOR * it.size)
          spaced.push({ ...it, str: " ", w: 0 });
      }
      spaced.push(it);
      prev = it;
    }
    const text = collapse(joinItems(spaced, settings));
    const first = run[0] as TextItem;
    const key = `${text}\u0000${Math.round(first.x)}\u0000${Math.round(first.y)}`;
    if (text === "" || seen.has(key)) continue;
    seen.add(key);
    out.push({
      text,
      first,
      bbox: [
        Math.min(...run.map((i) => i.x)),
        Math.min(...run.map((i) => i.y)),
        Math.max(...run.map((i) => i.x + i.w)),
        Math.max(...run.map((i) => i.y + i.h)),
      ],
    });
  }
  return out;
}

/**
 * Page images and de-duplicated labels for map and sheet pages; a page read as text gives its image only. A page
 * whose image cannot be rendered keeps its labels flagged `image-unavailable`, or is listed in `noImage` when it
 * is read as text [EXTRACT-019] [EXTRACT-026].
 */
export async function sheetUnits(
  doc: RawDoc,
  entry: BookEntry,
  ctx: {
    pdfPath: string;
    imgDir: string;
    tessdata: string;
    run: RunFn;
    settings: ProfileSettings;
  },
): Promise<{ units: Unit[]; images: string[]; noImage: Set<number> }> {
  const units: Unit[] = [];
  const images: string[] = [];
  const noImage = new Set<number>();
  const asText = textMapPages(doc, entry, ctx.settings);
  for (const page of imagePages(doc, entry)) {
    const png = join(ctx.imgDir, `p${page.pdfPage}.png`);
    const rendered = await renderPage(ctx.pdfPath, page.pdfPage, png, ctx.run);
    if (rendered) images.push(png);
    if (asText.has(page.pdfPage)) {
      if (!rendered) noImage.add(page.pdfPage);
      continue;
    }
    const pageUnits: Unit[] = labels(page, ctx.settings).map((l) => ({
      pdfPage: page.pdfPage,
      role: "MapLabel",
      structPath: [],
      text: l.text,
      font: l.first.font,
      size: l.first.size,
      bbox: l.bbox,
    }));
    if (!rendered) {
      if (pageUnits.length === 0)
        pageUnits.push({
          pdfPage: page.pdfPage,
          role: "MapLabel",
          structPath: [],
          text: "",
          font: "",
          size: 0,
          bbox: [0, 0, page.width, page.height],
        });
      for (const u of pageUnits) u.needsReview = ["image-unavailable"];
    }
    units.push(...pageUnits);
  }
  return { units, images, noImage };
}

function hasIconRun(text: string): boolean {
  const tokens = [...text.matchAll(/\[([a-z-]+)\](\s*)/g)];
  let prevEnd = -1;
  let prevGlyph = false;
  for (const m of tokens) {
    const glyph = isGlyph(m[1] ?? "");
    if (glyph && prevGlyph && m.index === prevEnd) return true;
    prevGlyph = glyph;
    prevEnd = m.index + m[0].length;
  }
  return false;
}

/** Flags a unit whose text has two adjacent glyph tokens `icon-run`, in every profile [EXTRACT-009]. */
export function iconRunFlag(units: Unit[]): Unit[] {
  return units.map((u) =>
    hasIconRun(u.text)
      ? { ...u, needsReview: [...(u.needsReview ?? []), "icon-run"] }
      : u,
  );
}
