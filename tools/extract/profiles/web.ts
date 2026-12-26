// SPDX-License-Identifier: Apache-2.0
import { dropGeometry } from "../geometry.ts";
import { joinPage, kidsInOrder } from "../join.ts";
import type {
  Bbox,
  BookEntry,
  ProfileSettings,
  RawDoc,
  RawPage,
  StructNode,
  Unit,
} from "../types.ts";

function mcidsOf(node: StructNode, into: number[]): number[] {
  for (const k of kidsInOrder(node)) {
    if ("mcid" in k) into.push(k.mcid);
    else mcidsOf(k.child, into);
  }
  return into;
}

function labelMcids(node: StructNode, into: Set<number>): Set<number> {
  if (node.role === "Lbl") for (const m of mcidsOf(node, [])) into.add(m);
  else for (const c of node.children) labelMcids(c, into);
  return into;
}

/** Errata lists: every `LI` with a `Lbl` becomes one leaf `LI` holding the MCIDs of everything but the label. */
function flattenItems(node: StructNode): StructNode {
  if (node.role === "LI" && node.children.some((c) => c.role === "Lbl")) {
    const mcids: number[] = [];
    for (const k of kidsInOrder(node)) {
      if ("mcid" in k) mcids.push(k.mcid);
      else if (k.child.role !== "Lbl") mcidsOf(k.child, mcids);
    }
    return { role: "LI", mcids, children: [] };
  }
  return { ...node, children: node.children.map(flattenItems) };
}

function unionBox(a: Bbox, b: Bbox): Bbox {
  return [
    Math.min(a[0], b[0]),
    Math.min(a[1], b[1]),
    Math.max(a[2], b[2]),
    Math.max(a[3], b[3]),
  ];
}

function pageUnits(
  page: RawPage,
  kind: BookEntry["kind"],
  settings: ProfileSettings,
): Unit[] {
  let kept = dropGeometry(page, settings, { map: false }).kept;
  if (kind === "errata" && page.struct) {
    const labels = labelMcids(page.struct, new Set());
    kept = kept.filter((i) => i.mcid === undefined || !labels.has(i.mcid));
  }
  const source =
    kind === "errata" && page.struct
      ? { ...page, struct: flattenItems(page.struct) }
      : page;
  const units = joinPage(source, kept, settings);
  return kind === "errata"
    ? units.map((u) => (u.role === "LI" ? { ...u, role: "ErrataItem" } : u))
    : units;
}

const isHeading = (u: Unit): boolean => /^H\d$/.test(u.role);

/** Turns each question paragraph into a heading with the role one level below the nearest heading's above (`H3` when there is none) and groups every unit after it, across pages, into one `FaqItem`; a heading or the next question closes it. */
function groupFaq(units: Unit[], questionFont: string | undefined): Unit[] {
  if (questionFont === undefined) return units;
  const out: Unit[] = [];
  let role = "H3";
  let answering = false;
  let open: Unit | undefined;
  let tables: Unit[] = [];
  const close = (): void => {
    out.push(...tables);
    tables = [];
    open = undefined;
    answering = false;
  };
  for (const u of units) {
    if (answering && u.role === "Table") tables.push(u);
    else if (u.role === "P" && u.font === questionFont) {
      close();
      answering = true;
      out.push({ ...u, role });
    } else if (answering && !isHeading(u)) {
      if (!open) {
        open = { ...u, role: "FaqItem", structPath: [...u.structPath] };
        out.push(open);
        continue;
      }
      if (u.text !== "") open.text += `\n${u.text}`;
      open.bbox = unionBox(open.bbox, u.bbox);
      if (u.pdfPage > open.pdfPage)
        open.pageEnd = Math.max(open.pageEnd ?? 0, u.pageEnd ?? u.pdfPage);
      if (u.needsReview)
        open.needsReview = [
          ...new Set([...(open.needsReview ?? []), ...u.needsReview]),
        ];
      if (u.noMcid) open.noMcid = true;
    } else {
      close();
      if (isHeading(u)) role = `H${Number(u.role.slice(1)) + 1}`;
      out.push(u);
    }
  }
  close();
  return out;
}

/**
 * Web pages [EXTRACT-018]: struct headings (H1/H2) stay headings. Errata books: each `LI` with a `Lbl`
 * and `LBody`/`P` is one `ErrataItem` unit (the label is dropped). FAQ books: a `P` in the question font
 * (`settings.styledHeadingFonts[0]`) becomes a heading with the role below the nearest one's, and every following unit goes into one `FaqItem`, one per line,
 * until the next question or a heading (`H1`-`H6`); a question without an answer has no item; a `Table` is kept as its own unit right after the item; without a question font nothing is grouped.
 */
export function webUnits(
  doc: RawDoc,
  entry: BookEntry,
  settings: ProfileSettings,
): Unit[] {
  const units = doc.pages.flatMap((p) => pageUnits(p, entry.kind, settings));
  return entry.kind === "faq"
    ? groupFaq(units, settings.styledHeadingFonts?.[0])
    : units;
}
