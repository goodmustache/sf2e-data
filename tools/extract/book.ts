// SPDX-License-Identifier: Apache-2.0
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { assemble } from "./assemble.ts";
import { classify } from "./classify.ts";
import { assignEntries } from "./entries.ts";
import { dropGeometry } from "./geometry.ts";
import { joinPage, mergeDropCaps } from "./join.ts";
import { correctOutline } from "./outline.ts";
import { applyOverrides } from "./overrides.ts";
import { pageMap as buildPageMap } from "./pages.ts";
import { readPdf } from "./pdf/reader.ts";
import { buildPaths } from "./paths.ts";
import {
  chroniclePages,
  chronicleUnits,
  ocrPages,
} from "./profiles/scenario.ts";
import {
  blocksDiffer,
  excerptPages,
  excerptUnits,
} from "./profiles/excerpt.ts";
import {
  iconRunFlag,
  imagePages,
  sheetUnits,
  textMapPages,
} from "./profiles/sheet.ts";
import { webUnits } from "./profiles/web.ts";
import { mergeTables, pageTables, spliceTables } from "./tables.ts";
import type {
  BuildContext,
  ExcerptEntry,
  ExtractBook,
  PageMap,
  Placed,
  RawDoc,
  Unit,
} from "./types.ts";

/** PNG files written under the book's image folder, as `img/<name>` paths sorted by page number. */
function listImages(imgDir: string): string[] {
  try {
    const page = (f: string): number => Number(/\d+/.exec(f)?.[0] ?? 0);
    return readdirSync(imgDir)
      .filter((f) => f.endsWith(".png"))
      .sort((a, b) => page(a) - page(b) || a.localeCompare(b))
      .map((f) => join("img", f));
  } catch {
    return [];
  }
}

const byPage = (units: Unit[]): Unit[] =>
  units
    .map((u, i) => ({ u, i }))
    .sort((a, b) => a.u.pdfPage - b.u.pdfPage || a.i - b.i)
    .map((x) => x.u);

/** Rules 1-6 over every page of a tagged, excerpt or scenario book, minus the pages that come from labels or OCR. */
function taggedUnits(
  doc: RawDoc,
  ctx: BuildContext,
  skip: Set<number>,
  footers: (string | undefined)[],
  labelSet: Set<number>,
): Unit[] {
  const flow: Unit[] = [];
  for (const page of doc.pages) {
    const { kept, footer } = dropGeometry(page, ctx.settings, {
      map: labelSet.has(page.pdfPage),
    });
    footers[page.pdfPage - 1] = footer;
    if (skip.has(page.pdfPage)) continue;
    flow.push(
      ...spliceTables(
        joinPage(page, kept, ctx.settings, {
          joinLoose: ctx.entry.profile !== "scenario",
        }),
        pageTables(page, kept, ctx.settings),
      ),
    );
  }
  return mergeTables(mergeDropCaps(flow));
}

/** The page map without the printed numbers of pages outside `listed` [EXTRACT-045]. */
const pagesOf = (map: PageMap, listed: number[] | undefined): PageMap =>
  listed === undefined
    ? map
    : {
        ...map,
        printed: map.printed.map((p, i) => (listed.includes(i + 1) ? p : null)),
      };

const normHeading = (h: string): string =>
  h.replace(/\s+/g, " ").trim().toLowerCase();

/** Whether `prefix` (a reserved heading path) is a case- and whitespace-insensitive prefix of a block's heading path. */
export function headingPrefixMatches(
  prefix: readonly string[],
  headings: readonly string[],
): boolean {
  const want = prefix.map(normHeading);
  const path = headings.map(normHeading);
  return want.length <= path.length && want.every((w, i) => w === path[i]);
}

/** Whether `level` is one heading level of the path, compared as `reservedHeadings` are classified (EXTRACT-020). */
export function headingLevelMatches(
  level: string,
  headings: readonly string[],
): boolean {
  const want = normHeading(level);
  return headings.some((h) => normHeading(h) === want);
}

/** Whether `headings` is the whole path of a listed entry, neither above nor below it. */
export function isEntryPath(
  listed: ExcerptEntry,
  headings: readonly string[],
): boolean {
  const path = [...listed.under, listed.heading];
  return (
    path.length === headings.length && headingPrefixMatches(path, headings)
  );
}

/** One book from its PDF to classified, corrected blocks [EXTRACT-010]. */
export const extractBook: ExtractBook = async (ctx) => {
  const { entry, config, settings } = ctx;
  const listed =
    entry.entries === undefined ? undefined : excerptPages(entry.entries);
  const raw = await readPdf(
    ctx.pdfPath,
    listed === undefined ? undefined : { pages: listed },
  );
  const read = {
    ...raw,
    outline:
      listed === undefined
        ? correctOutline(raw.outline, entry.outline ?? [])
        : [],
  };
  const warnings: string[] = [];
  let doc = read;
  if (entry.profile === "scenario") {
    const kept = chroniclePages(read);
    if (kept.size === 0)
      warnings.push(
        `no Chronicle Sheet page (no "Chronicle Code" text) in ${entry.title}`,
      );
    doc = { ...read, pages: read.pages.filter((p) => kept.has(p.pdfPage)) };
  }
  const imgDir = join(ctx.bookDir, "img");
  const imageCtx = {
    pdfPath: ctx.pdfPath,
    imgDir,
    tessdata: ctx.tessdata,
    run: ctx.run,
    settings,
  };
  const footers: (string | undefined)[] = [];
  let units: Unit[];

  if (entry.profile === "excerpt") {
    units = taggedUnits(doc, ctx, new Set(), footers, new Set());
  } else if (entry.profile === "tagged" || entry.profile === "scenario") {
    const imageSet = new Set(imagePages(doc, entry).map((p) => p.pdfPage));
    const labelSet = imageSet.difference(textMapPages(doc, entry, settings));
    const ocrList = new Set(entry.ocrPages ?? []).difference(imageSet);
    units = taggedUnits(
      doc,
      ctx,
      new Set([...labelSet, ...ocrList]),
      footers,
      labelSet,
    );
    const extra: Unit[] = [];
    if (imageSet.size > 0) {
      const sheet = await sheetUnits(doc, entry, imageCtx);
      extra.push(...sheet.units);
      units = units.map((u) =>
        sheet.noImage.has(u.pdfPage)
          ? {
              ...u,
              needsReview: [...(u.needsReview ?? []), "image-unavailable"],
            }
          : u,
      );
    }
    if (ocrList.size > 0)
      extra.push(
        ...(await ocrPages(doc, entry, imageCtx)).filter(
          (u) => !imageSet.has(u.pdfPage),
        ),
      );
    units = byPage([...units, ...extra]);
  } else {
    for (const page of doc.pages)
      footers[page.pdfPage - 1] = dropGeometry(page, settings, {
        map: true,
      }).footer;
    if (entry.profile === "web") units = webUnits(doc, entry, settings);
    else units = (await sheetUnits(doc, entry, imageCtx)).units;
  }

  const pageMap = pagesOf(buildPageMap(doc, entry, footers), listed);
  let placed: Placed[] = [];
  if (entry.profile === "scenario") {
    placed = chronicleUnits(units, doc);
  } else if (entry.profile === "sheet" || entry.profile === "map") {
    placed = units.map((u) => ({
      ...u,
      headings: [pageMap.printed[u.pdfPage - 1] ?? `Page ${u.pdfPage}`],
    }));
  } else if (entry.profile !== "excerpt") {
    placed = buildPaths(units, doc.outline, config, entry);
  }
  const assigned =
    entry.profile === "excerpt"
      ? { units: excerptUnits(units, entry, config), unknownTypes: [] }
      : assignEntries(placed, config, entry);
  const flagged = iconRunFlag(assigned.units);
  const entryUnits = assigned.units.map((u, i) => {
    const review = flagged[i]?.needsReview;
    return review === undefined ? u : { ...u, needsReview: review };
  });

  const classified = assemble(entryUnits, entry, pageMap).map((b) => ({
    ...b,
    ...classify(b, {
      entry,
      config,
      inEntry:
        b.entryType !== undefined &&
        b.level !== undefined &&
        config.entryTypes.includes(b.entryType),
    }),
  }));
  const { blocks, stale } = applyOverrides(classified, ctx.overrides);

  for (const e of entry.entries ?? []) {
    const what = blocksDiffer(
      blocks.filter((b) => isEntryPath(e, b.headings)),
      e,
    );
    if (what !== undefined) throw new Error(`${e.heading}: ${what}`);
  }

  if (pageMap.mismatches.length > 0)
    warnings.push(
      `printed page differs from the footer on PDF pages ${pageMap.mismatches.join(", ")}`,
    );
  const heads = blocks.map((b) => b.headings);
  for (const key of ["reserved", "notReserved"] as const)
    for (const p of entry[key] ?? [])
      if (!heads.some((h) => headingPrefixMatches(p, h)))
        warnings.push(`${key} path "${p.join(" / ")}" matches no block`);
  return {
    blocks,
    pageMap,
    images: listImages(imgDir),
    report: {
      unknownTypes: assigned.unknownTypes,
      needsReview: blocks.filter((b) => (b.needsReview?.length ?? 0) > 0)
        .length,
      staleOverrides: stale,
      warnings,
    },
  };
};
