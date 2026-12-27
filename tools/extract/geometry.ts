// SPDX-License-Identifier: Apache-2.0
import type {
  Bbox,
  ProfileSettings,
  RawPage,
  StructNode,
  TextItem,
} from "./types.ts";

/** A footer item longer than this is prose (a legal line with a year), not a running footer with a page number. */
const FOOTER_TEXT_MAX = 12;

/** [EXTRACT-013] Every MCID below a `TD` or `TH`, nested nodes included. */
export function cellMcids(struct: StructNode | undefined): ReadonlySet<number> {
  const out = new Set<number>();
  const walk = (n: StructNode, inCell: boolean): void => {
    const cell = inCell || n.role === "TD" || n.role === "TH";
    if (cell) for (const m of n.mcids) out.add(m);
    for (const c of n.children) walk(c, cell);
  };
  if (struct) walk(struct, false);
  return out;
}

/** The furthest apart, in points on either axis, that two printings of a string are one overprinted line. */
const OVERPRINT_SLACK = 0.5;

/** The items without those that print the last non-blank string before them again, in the same face, on the same spot. */
export function dropOverprints(items: TextItem[]): TextItem[] {
  let prev: TextItem | undefined;
  return items.filter((i) => {
    if (i.str.trim() === "") return true;
    const again =
      prev !== undefined &&
      i.str === prev.str &&
      i.font === prev.font &&
      i.size === prev.size &&
      Math.abs(i.x - prev.x) <= OVERPRINT_SLACK &&
      Math.abs(i.y - prev.y) <= OVERPRINT_SLACK;
    prev = i;
    return !again;
  });
}

/** Rule 4 [EXTRACT-013]: drops artifacts and the side-tab, header, chapter-tab and footer bands (page fractions), except a table cell's text in the footer band; the footer number is read first. */
export function dropGeometry(
  page: RawPage,
  settings: ProfileSettings,
  opts: { map: boolean },
): { kept: TextItem[]; footer?: string } {
  const { sideTabX, headerY, chapterTabY, footerY } = settings.bands;
  const live = dropOverprints(page.items.filter((i) => !i.artifact));
  const inFooter = (i: TextItem): boolean => i.y < footerY * page.height;
  const band = live
    .filter(
      (i) =>
        inFooter(i) &&
        (settings.footerFont === undefined || i.font === settings.footerFont),
    )
    .sort((p, q) => (Math.abs(p.y - q.y) <= 2 ? p.x - q.x : q.y - p.y));
  const whole = band.find((i) => /^\d+$/.test(i.str.trim()));
  const footer = whole
    ? whole.str.trim()
    : band
        .flatMap((i) =>
          i.str.trim().length <= FOOTER_TEXT_MAX
            ? (i.str.match(/\d+/g) ?? [])
            : [],
        )
        .at(-1);
  if (opts.map) return { kept: live, footer };
  const cells = cellMcids(page.struct);
  const inCell = (i: TextItem): boolean =>
    i.mcid !== undefined && cells.has(i.mcid);
  const kept = live.filter(
    (i) =>
      !(
        i.x > sideTabX * page.width ||
        i.y > headerY * page.height ||
        i.y > chapterTabY * page.height ||
        (inFooter(i) && !inCell(i))
      ),
  );
  return { kept, footer };
}

/** The smallest box covering every item's extent; `[0, 0, 0, 0]` for no items. */
export function unionBbox(items: readonly TextItem[]): Bbox {
  if (items.length === 0) return [0, 0, 0, 0];
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const i of items) {
    x0 = Math.min(x0, i.x);
    y0 = Math.min(y0, i.y);
    x1 = Math.max(x1, i.x + i.w);
    y1 = Math.max(y1, i.y + i.h);
  }
  return [x0, y0, x1, y1];
}
