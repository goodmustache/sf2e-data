// SPDX-License-Identifier: Apache-2.0
import type { ProfileSettings, RawPage, TextItem } from "./types.ts";

/** A footer item longer than this is prose (a legal line with a year), not a running footer with a page number. */
const FOOTER_TEXT_MAX = 12;

/** Rule 4 [EXTRACT-013]: drops artifacts and the side-tab, header, chapter-tab and footer bands (page fractions); the footer number is read first. */
export function dropGeometry(page: RawPage, settings: ProfileSettings, opts: { map: boolean }): { kept: TextItem[]; footer?: string } {
  const { sideTabX, headerY, chapterTabY, footerY } = settings.bands;
  const live = page.items.filter((i) => !i.artifact);
  const inFooter = (i: TextItem): boolean => i.y < footerY * page.height;
  const band = live
    .filter((i) => inFooter(i) && (settings.footerFont === undefined || i.font === settings.footerFont))
    .sort((p, q) => (Math.abs(p.y - q.y) <= 2 ? p.x - q.x : q.y - p.y));
  const whole = band.find((i) => /^\d+$/.test(i.str.trim()));
  const footer = whole ? whole.str.trim() : band.flatMap((i) => (i.str.trim().length <= FOOTER_TEXT_MAX ? i.str.match(/\d+/g) ?? [] : [])).at(-1);
  if (opts.map) return { kept: live, footer };
  const kept = live.filter(
    (i) => !(i.x > sideTabX * page.width || i.y > headerY * page.height || i.y > chapterTabY * page.height || inFooter(i)),
  );
  return { kept, footer };
}
