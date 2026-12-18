// SPDX-License-Identifier: Apache-2.0
import { join } from "node:path";
import { renderPage } from "../images.ts";
import { ocrPage } from "../ocr.ts";
import type {
  BookEntry,
  OutlineNode,
  Placed,
  RawDoc,
  RawPage,
  RunFn,
  Unit,
} from "../types.ts";

/** A page's printed text, lower-cased with all whitespace removed; artifacts are not printed text. */
function squeezed(page: RawPage): string {
  return page.items
    .filter((i) => i.artifact !== true)
    .map((i) => i.str)
    .join("")
    .replace(/\s+/g, "")
    .toLowerCase();
}

/** The Chronicle Sheet pages of a Society scenario: pages whose text says "Chronicle Code", ignoring case and whitespace [EXTRACT-017]. */
export function chroniclePages(doc: RawDoc): Set<number> {
  return new Set(
    doc.pages
      .filter((p) => squeezed(p).includes("chroniclecode"))
      .map((p) => p.pdfPage),
  );
}

/** The start pages of the outline's "Chronicle Sheet" nodes, at any depth. */
function chronicleNodePages(nodes: OutlineNode[]): number[] {
  return nodes.flatMap((n) => [
    ...(n.title.replace(/\s+/g, "").toLowerCase() === "chroniclesheet" &&
    n.pdfPage !== undefined
      ? [n.pdfPage]
      : []),
    ...chronicleNodePages(n.children),
  ]);
}

/**
 * Units of a scenario's Chronicle Sheet pages: each is a `Form` unit (a table flattens to rows of cells) whose single
 * path level is the scenario outline's "Chronicle Sheet" node on that page, since the page is a form with no printed
 * title; a page with no such node is at the book's top level [EXTRACT-017].
 */
export function chronicleUnits(units: Unit[], doc: RawDoc): Placed[] {
  const titled = new Set(chronicleNodePages(doc.outline));
  return units.map((u) => {
    const out: Placed = {
      ...u,
      role: "Form",
      text:
        u.cells === undefined
          ? u.text
          : u.cells.map((r) => r.join(" ")).join("\n"),
      headings: titled.has(u.pdfPage) ? ["Chronicle Sheet"] : [],
    };
    delete out.cells;
    delete out.headerRows;
    delete out.bannerRows;
    return out;
  });
}

function paragraphs(text: string): string[] {
  return text
    .split(/\n\s*\n/)
    .map((p) =>
      p
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l !== "")
        .join(" "),
    )
    .filter((p) => p !== "");
}

/**
 * OCR for pages with no text items and pages in `entry.ocrPages`: one unit per paragraph with `ocr: true`. When
 * rendering or OCR fails the page gets one empty unit flagged `ocr-unavailable` [EXTRACT-031] [EXTRACT-026].
 */
export async function ocrPages(
  doc: RawDoc,
  entry: BookEntry,
  ctx: { pdfPath: string; imgDir: string; tessdata: string; run: RunFn },
): Promise<Unit[]> {
  const listed = new Set(entry.ocrPages ?? []);
  const out: Unit[] = [];
  for (const page of doc.pages) {
    if (page.items.length > 0 && !listed.has(page.pdfPage)) continue;
    const bbox = [0, 0, page.width, page.height] as const;
    const base = {
      pdfPage: page.pdfPage,
      role: "P",
      structPath: [],
      font: "ocr",
      size: 0,
      bbox,
    };
    const png = join(ctx.imgDir, `p${page.pdfPage}.png`);
    const text = (await renderPage(ctx.pdfPath, page.pdfPage, png, ctx.run))
      ? await ocrPage(png, ctx.tessdata, ctx.run)
      : undefined;
    if (text === undefined) {
      out.push({ ...base, text: "", needsReview: ["ocr-unavailable"] });
      continue;
    }
    const paras = paragraphs(text);
    if (paras.length === 0)
      out.push({ ...base, text: "", needsReview: ["ocr-empty"] });
    for (const p of paras) out.push({ ...base, text: p, ocr: true });
  }
  return out;
}
