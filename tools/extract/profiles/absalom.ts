// SPDX-License-Identifier: Apache-2.0
import { dropGeometry, unionBbox } from "../geometry.ts";
import { parseEntryHeading } from "../entries.ts";
import { joinItems } from "../join.ts";
import type {
  OutlineNode,
  ProfileSettings,
  RawDoc,
  RawPage,
  TextItem,
  Unit,
} from "../types.ts";

const PUA_BASE = 0xf0000;
const PUA_FIRST = 0xf0020;
const PUA_LAST = 0xf007e;
const LINE_TOLERANCE = 2;
const HEADING_RATIO = 1.25;
const PARAGRAPH_GAP = 1.5;
/** An entry heading ("NAME TYPE n") is set a little over body size, below HEADING_RATIO. */
const ENTRY_RATIO = 1.1;
/** A trait line under an entry heading is set in small capitals. */
const TRAIT_RATIO = 0.85;

/** U+F0020-U+F007E → ASCII; every other character is kept. */
function puaToAscii(text: string): string {
  let out = "";
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    out +=
      cp >= PUA_FIRST && cp <= PUA_LAST
        ? String.fromCharCode(cp - PUA_BASE)
        : ch;
  }
  return out;
}

interface Line {
  items: TextItem[];
  y: number;
  size: number;
  heading: number;
  /** "entry": an entry-heading line; "trait": the trait line under one; "minor": a line of a minor heading. */
  kind?: "entry" | "trait" | "minor";
  /** A minor heading's tier, and the ordinal of the heading its line belongs to (its wrapped lines share it). */
  minor?: { tier: "section" | "sub"; id: number };
  /** The line lies in an ancestry stat box. */
  box?: boolean;
}

const visibleLength = (i: TextItem): number => i.str.trim().length;

/** Most common item size on the page, weighted by character count. */
function bodySize(items: TextItem[]): number {
  const weight = new Map<number, number>();
  for (const i of items) {
    const key = Math.round(i.size * 2) / 2;
    weight.set(key, (weight.get(key) ?? 0) + visibleLength(i));
  }
  let best = 0;
  let bestWeight = 0;
  for (const [size, w] of weight) {
    if (w > bestWeight || (w === bestWeight && size > best)) {
      best = size;
      bestWeight = w;
    }
  }
  return best;
}

const DROP_CAP_SIZE = 1.8;
const DROP_CAP_TEXT_SIZE = 0.6;
const DROP_CAP_REACH = 24;

/**
 * A drop cap is a one-letter item much larger than the text beside it, set with its baseline on the second line
 * it spans. It moves to the y of the topmost text line it sits beside (a line starting within DROP_CAP_REACH
 * of its right edge and within its height), so the paragraph reads from its first line. Headings are not caps:
 * their neighbours are as large as they are.
 */
function seatDropCaps(items: TextItem[], body: number): TextItem[] {
  return items.map((cap) => {
    if (visibleLength(cap) !== 1 || cap.size < DROP_CAP_SIZE * body) return cap;
    const beside = items.filter(
      (o) =>
        o !== cap &&
        isText(o) &&
        o.size <= DROP_CAP_TEXT_SIZE * cap.size &&
        o.x >= cap.x + cap.w - 2 &&
        o.x <= cap.x + cap.w + DROP_CAP_REACH &&
        o.y > cap.y + LINE_TOLERANCE &&
        o.y <= cap.y + cap.h,
    );
    const top = Math.max(...beside.map((o) => o.y));
    return beside.length > 0 ? { ...cap, y: top } : cap;
  });
}

/** A run of items on one y-line inside one column (`col`) or, with `col` -1, across a gutter. */
type Segment = Line & { x0: number; x1: number; col: number };

/** A gutter: `mid` splits cells, `end` is where the next column's text can begin. */
interface Gutter {
  mid: number;
  end: number;
}

const MIN_GUTTER_ROWS = 3;
const GUTTER_ROW_SHARE = 0.6;
const GUTTER_MIN_WIDTH = 0.5;
/** A column is at least this many body sizes wide: of two gaps closer than that, the one free in the larger share of lines is the gutter and the other is a gap inside text. */
const MIN_COLUMN_WIDTH = 8;
/** An item across a gutter, no wider than this many body sizes, flanked by text in its y-line and set in a different size from it, is a label. */
const LABEL_MAX_WIDTH = 6;
/** A label is set at least this many points larger or smaller than the text on both sides of it. */
const LABEL_SIZE_STEP = 0.5;
/** The `col` of a label: it is read after the columns. */
const LABEL = -2;

const isText = (i: TextItem): boolean => i.str.trim() !== "";

/** Items grouped into y-lines (2 pt), top to bottom, each sorted by x. */
function rowsOf(items: TextItem[]): TextItem[][] {
  const rows: { y: number; items: TextItem[] }[] = [];
  for (const i of [...items].sort((a, b) => b.y - a.y)) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(row.y - i.y) <= LINE_TOLERANCE) row.items.push(i);
    else rows.push({ y: i.y, items: [i] });
  }
  return rows.map((r) => r.items.sort((a, b) => a.x - b.x));
}

/**
 * Where the right column begins inside a free run: the leftmost x at which at least MIN_GUTTER_ROWS lines that
 * have text left of the run start an item. Text that wraps an illustration pushes most lines right, so the run
 * runs on past the column's real edge; a one-off wide line starting inside the run does not move it.
 */
function rightEdge(
  lines: TextItem[][],
  runStart: number,
  runEnd: number,
): number {
  const starts = new Map<number, number>();
  for (const r of lines) {
    if (!r.some((i) => i.x + i.w <= runStart)) continue;
    const first = r.find((i) => i.x >= runStart);
    if (first && first.x < runEnd)
      starts.set(
        Math.round(first.x),
        (starts.get(Math.round(first.x)) ?? 0) + 1,
      );
  }
  const hits = [...starts]
    .filter(([, n]) => n >= MIN_GUTTER_ROWS)
    .map(([x]) => x);
  return hits.length > 0 ? Math.min(...hits) : runEnd;
}

/**
 * Gutters by a whitespace profile of the body-size lines: an x is free in a line that has text on both
 * sides when no item covers it; a run of x (1 pt steps) free in at least 60% of such lines, and at least
 * 3 of them, is a gutter if it is 0.5 x body size wide. Returns each gutter's midpoint (cells split there) and
 * end; an item crosses a gutter when it starts before the midpoint and ends past the end.
 */
function guttersOf(rows: TextItem[][], body: number, width: number): Gutter[] {
  const lines = rows
    .map((r) => r.filter((i) => isText(i) && i.size < HEADING_RATIO * body))
    .filter((r) => r.length > 0);
  const runs: (Gutter & { share: number })[] = [];
  let runStart = -1;
  let share = 0;
  for (let x = 0; x <= Math.ceil(width); x++) {
    let both = 0;
    let free = 0;
    for (const r of lines) {
      const first = r[0] as TextItem;
      if (first.x >= x || !r.some((i) => i.x + i.w > x)) continue;
      both++;
      if (!r.some((i) => i.x <= x && i.x + i.w > x)) free++;
    }
    const ok = both >= MIN_GUTTER_ROWS && free >= GUTTER_ROW_SHARE * both;
    if (ok && runStart < 0) {
      runStart = x;
      share = 0;
    }
    if (ok) share = Math.max(share, free / both);
    if (!ok && runStart >= 0) {
      if (x - runStart >= GUTTER_MIN_WIDTH * body) {
        const end = rightEdge(lines, runStart, x);
        runs.push({ mid: (runStart + end) / 2, end, share });
      }
      runStart = -1;
    }
  }
  const kept: (Gutter & { share: number })[] = [];
  for (const g of [...runs].sort((a, b) => b.share - a.share)) {
    if (
      kept.every(
        (k) =>
          (g.mid > k.mid ? g.mid - k.end : k.mid - g.end) >=
          MIN_COLUMN_WIDTH * body,
      )
    )
      kept.push(g);
  }
  return kept
    .sort((a, b) => a.mid - b.mid)
    .map(({ mid, end }) => ({ mid, end }));
}

/** Of a heading's pieces, those on either side of a gutter, uncovered less than this many sizes apart, are one line. */
const HEADING_ABUT = 0.3;

/**
 * A heading set across a gutter: the last text item before the gutter's midpoint and the first after it share a
 * heading size and font, and less than 0.3 x size between them is covered by no item (space items cover).
 */
function headingAcross(
  row: TextItem[],
  g: Gutter,
  body: number,
): TextItem | undefined {
  const before = row.filter((i) => i.x < g.mid - 1);
  const a = before.filter(isText).at(-1);
  const b = row.find((i) => isText(i) && i.x >= g.mid - 1);
  if (
    !a ||
    !b ||
    a.size < HEADING_RATIO * body ||
    Math.abs(a.size - b.size) >= LABEL_SIZE_STEP ||
    a.font !== b.font
  )
    return undefined;
  const covered = Math.max(...before.map((i) => i.x + i.w));
  return b.x - covered < HEADING_ABUT * a.size ? a : undefined;
}

/** Of a heading joined across a gutter, the first text item past the gutter in another size or font: the next column's text starts there. */
const offHeading = (i: TextItem, heading: TextItem, g: Gutter): boolean =>
  isText(i) &&
  i.x >= g.end - 1 &&
  (Math.abs(i.size - heading.size) >= LABEL_SIZE_STEP ||
    i.font !== heading.font);

/**
 * Each y-line cut at the gutters no item crosses, nor a heading abuts across; a line with an item across a gutter stays one
 * full-width segment. Past a heading joined across a gutter, text in another size or font is the next column's own segment.
 */
function segmentsOf(
  rows: TextItem[][],
  gutters: Gutter[],
  body: number,
): Segment[] {
  const out: Segment[] = [];
  for (const row of rows) {
    const cellOf = (i: TextItem): number =>
      gutters.filter((g) => i.x >= g.mid - 1).length;
    const joined = new Set<number>();
    const crosses = (i: TextItem, g: Gutter): boolean =>
      isText(i) && i.x < g.mid - 1 && i.x + i.w > g.end;
    const labels = row.filter((i) => {
      if (
        !gutters.some((g) => crosses(i, g)) ||
        i.w > LABEL_MAX_WIDTH * body ||
        i.size >= HEADING_RATIO * body
      )
        return false;
      const before = row.filter((o) => isText(o) && o.x + o.w <= i.x).at(-1);
      const after = row.find((o) => isText(o) && o.x >= i.x + i.w);
      return (
        before !== undefined &&
        after !== undefined &&
        [before, after].every(
          (o) => Math.abs(o.size - i.size) >= LABEL_SIZE_STEP,
        )
      );
    });
    const split = new Set<number>();
    const own = new Set<number>();
    for (const [k, g] of gutters.entries()) {
      if (row.some((i) => !labels.includes(i) && crosses(i, g))) {
        joined.add(k);
        continue;
      }
      const heading = headingAcross(row, g, body);
      if (!heading) continue;
      joined.add(k);
      const cut = row.findIndex(
        (i) => cellOf(i) === k + 1 && offHeading(i, heading, g),
      );
      if (cut < 0) continue;
      split.add(cut);
      if (!joined.has(k - 1)) own.add(k);
    }
    for (const i of labels) {
      out.push({
        items: [i],
        y: i.y,
        size: i.size,
        heading: 0,
        x0: i.x,
        x1: i.x + i.w,
        col: LABEL,
      });
    }
    const groups = new Map<number, TextItem[]>();
    let from = -1;
    for (const [n, i] of row.entries()) {
      if (labels.includes(i)) continue;
      let cell = cellOf(i);
      if (split.has(n)) from = cell;
      if (from >= 0 && cell === from) {
        own.add(cell);
      } else {
        while (cell > 0 && joined.has(cell - 1)) cell--;
      }
      groups.set(cell, [...(groups.get(cell) ?? []), i]);
    }
    for (const [cell, items] of [...groups].sort((a, b) => a[0] - b[0])) {
      const vis = items.filter(isText);
      const ext = vis.length > 0 ? vis : items;
      const wide =
        !own.has(cell) &&
        (joined.has(cell) || (cell > 0 && joined.has(cell - 1)));
      out.push({
        items,
        y: (items[0] as TextItem).y,
        size: bodySize(items) || (items[0]?.size ?? 0),
        heading: 0,
        x0: Math.min(...ext.map((i) => i.x)),
        x1: Math.max(...ext.map((i) => i.x + i.w)),
        col: wide ? -1 : cell,
      });
    }
  }
  return out;
}

const isShort = (i: TextItem): boolean =>
  i.str.trim().length >= 1 && i.str.trim().length <= 2;

const median = (xs: number[]): number => {
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
};

/**
 * Space threshold before each item of a line: 0.15 x size, but inside a run of short (1-2 character) items,
 * letter-spaced text, at least twice the run's median gap.
 */
function gapLimits(items: TextItem[]): number[] {
  const limits = items.map((i) => 0.15 * i.size);
  let k = 0;
  while (k < items.length) {
    if (!isShort(items[k] as TextItem)) {
      k++;
      continue;
    }
    let end = k;
    while (end + 1 < items.length && isShort(items[end + 1] as TextItem)) end++;
    if (end - k >= 2) {
      const gaps: number[] = [];
      for (let m = k + 1; m <= end; m++) {
        const prev = items[m - 1] as TextItem;
        gaps.push((items[m] as TextItem).x - (prev.x + prev.w));
      }
      const tracking = median(gaps);
      for (let m = k + 1; m <= end; m++)
        limits[m] = Math.max(limits[m] ?? 0, 2 * tracking);
    }
    k = end + 1;
  }
  return limits;
}

const TRACKED_GAP = 0.3;
const isTrackedPiece = (i: TextItem): boolean =>
  /^[\p{L}\p{N}]( [\p{L}\p{N}])*$/u.test(i.str);

/**
 * pdfjs splits letter-spaced text into items like "U N", "C O" (its own space between the letters) that
 * touch or overlap, with each word break a separate " " item. In a run of two or more such items (single letters
 * or digits, so dot leaders are left alone), each
 * starting within 0.3 x size of the previous one's end, the inner spaces are dropped; the " " items stay.
 */
function untrack(items: TextItem[]): TextItem[] {
  const out = [...items];
  let k = 0;
  while (k < items.length) {
    let end = k;
    while (
      isTrackedPiece(items[end] as TextItem) &&
      end + 1 < items.length &&
      isTrackedPiece(items[end + 1] as TextItem) &&
      (items[end + 1] as TextItem).x -
        ((items[end] as TextItem).x + (items[end] as TextItem).w) <=
        TRACKED_GAP * (items[end] as TextItem).size
    ) {
      end++;
    }
    if (end > k) {
      for (let m = k; m <= end; m++) {
        const i = items[m] as TextItem;
        out[m] = { ...i, str: i.str.replace(/ /g, "") };
      }
    }
    k = end + 1;
  }
  return out;
}

/** A display line whose median item is this many characters or fewer is letter-spaced. */
const TRACKED_PIECE = 3;
/** A display line whose visible items advance this many sizes or more per character is letter-spaced (plain capitals advance under 1). */
const TRACKED_ADVANCE = 1.1;
const LETTER_SPACED = /^\p{L}( \p{L}){5,}$/u;

const visible = (i: TextItem | undefined): i is TextItem =>
  i !== undefined && i.str.trim() !== "";

/** How far the visible items advance per character, in sizes. */
function advance(items: TextItem[]): number {
  const shown = items.filter(visible);
  const chars = shown.reduce((n, i) => n + i.str.length, 0);
  return shown.reduce((n, i) => n + i.w / i.size, 0) / Math.max(1, chars);
}

/** A display line letter-spaced wide: its items mostly one to three characters, or advancing 1.1 x size or more per character. */
function isTrackedDisplay(items: TextItem[]): boolean {
  return (
    median(items.filter(visible).map((i) => i.str.trim().length)) <=
      TRACKED_PIECE || advance(items) >= TRACKED_ADVANCE
  );
}

/**
 * Display (heading) lines are tracked wide, and pdfjs puts a `" "` item between every letter or letter group:
 * in a line whose items are mostly one to three characters, or whose visible items advance 1.1 x size or more per
 * character, one whose visible neighbours sit within 0.3 x size of
 * each other is not a word break and goes (a line of whole words keeps every space item), and a single
 * item of six or more letters with an inner space each ("L A N T E R N") is one word.
 */
function untrackDisplay(items: TextItem[]): TextItem[] {
  const tracked = isTrackedDisplay(items);
  const out: TextItem[] = [];
  for (const [k, i] of items.entries()) {
    if (tracked && i.str.length > 0 && i.str.trim() === "") {
      const prev = items.slice(0, k).reverse().find(visible);
      const next = items.slice(k + 1).find(visible);
      if (prev && next && next.x - (prev.x + prev.w) < TRACKED_GAP * next.size)
        continue;
    }
    out.push(
      LETTER_SPACED.test(i.str) ? { ...i, str: i.str.replace(/ /g, "") } : i,
    );
  }
  return out;
}

/**
 * One line's items with a synthetic space at a word gap (see `gapLimits`; in a tracked display line, 0.3 x size or more),
 * and `hasEOL` only on the last.
 */
function lineItems(line: Line, last: boolean): TextItem[] {
  const out: TextItem[] = [];
  const asHeading = line.heading > 0 || line.kind === "minor";
  const display = asHeading && isTrackedDisplay(line.items);
  const items = untrack(asHeading ? untrackDisplay(line.items) : line.items);
  const limits = gapLimits(items).map((g, k) =>
    display ? Math.max(g, TRACKED_GAP * (items[k] as TextItem).size) : g,
  );
  for (const [k, i] of items.entries()) {
    const prev = out[out.length - 1];
    if (
      prev &&
      !prev.str.endsWith(" ") &&
      !i.str.startsWith(" ") &&
      i.x - (prev.x + prev.w) >= (limits[k] ?? 0)
    ) {
      out.push({ ...i, str: " ", w: 0, hasEOL: false });
    }
    out.push({ ...i, hasEOL: false });
  }
  const tail = out[out.length - 1];
  if (tail && !last) tail.hasEOL = true;
  return out;
}

/** Uppercase words only: a trait line. */
const isTraitText = (text: string): boolean =>
  /^[\p{Lu}\d][\p{Lu}\d'’-]*(?: [\p{Lu}\d][\p{Lu}\d'’-]*)*$/u.test(text);

const lineText = (line: Line, settings: ProfileSettings): string =>
  joinItems(lineItems(line, true), settings);

/** The font of most body-size characters on a page. */
function bodyFont(items: TextItem[], body: number): string {
  const chars = new Map<string, number>();
  for (const i of items) {
    if (Math.abs(i.size - body) < LABEL_SIZE_STEP)
      chars.set(i.font, (chars.get(i.font) ?? 0) + i.str.trim().length);
  }
  return [...chars].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
}

/** A minor heading is set no more than this many points below the body size. */
const MINOR_BELOW = 0.5;
/** A minor heading has at least this many letters. */
const MINOR_LETTERS = 4;
/** Lines of one minor heading lie within this many sizes of each other. */
const MINOR_JOIN = 2;
/** Body text follows a minor heading within this many sizes. */
const MINOR_BODY_REACH = 2.5;
/** A line at ENTRY_RATIO x body or more follows a minor heading within this many sizes. */
const MINOR_HEADING_REACH = 4;
/** The line after a minor heading starts within this many sizes of the heading's left edge; a label on art does not. */
const MINOR_ALIGN = 2;
/**
 * A minor heading whose items advance this many sizes or more per character is letter-spaced (a section): plain
 * sub-headings measure up to about 1.15 and tracked ones from about 1.45.
 */
const MINOR_TRACKED = 1.3;

/**
 * The body size unrounded: of the visible items in the body size's half-point step, the most common size to a hundredth
 * of a point by character count. A minor heading's bounds sit too close to the body size for the rounded step.
 */
function exactBody(items: TextItem[], body: number): number {
  const weight = new Map<number, number>();
  for (const i of items) {
    if (Math.round(i.size * 2) / 2 !== body) continue;
    const key = Math.round(i.size * 100) / 100;
    weight.set(key, (weight.get(key) ?? 0) + visibleLength(i));
  }
  return [...weight].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0] ?? body;
}

const leadOf = (line: Line): TextItem | undefined => line.items.find(isText);

/**
 * Minor headings: short all-capital lines in a heading font set at about body size. A line not otherwise a heading,
 * entry or label, in one font other than the page's body font, sized from 0.5 pt under the body size (unrounded) to under
 * 1.1 x body, with four or more letters and no lowercase letter, is a minor-heading line. Such lines in one font
 * within 2 x size of each other in their column are one heading; it stands only when the next line of its column
 * is body text within 2.5 x size or a line of 1.1 x body or more within 4 x size, starting within 2 x size of the
 * heading's left edge (a label set on art has text beside it, not under it). Its tier is `section` when its
 * letters are tracked (1.3 x size or more per character), else `sub`.
 */
function markMinor(
  segments: Segment[],
  body: number,
  font: string,
  settings: ProfileSettings,
): void {
  const candidate = (line: Segment): boolean => {
    const shown = line.items.filter(isText);
    const lead = shown[0];
    if (
      line.heading > 0 ||
      line.kind !== undefined ||
      line.col === LABEL ||
      lead === undefined
    )
      return false;
    if (lead.size < body - MINOR_BELOW || lead.size >= ENTRY_RATIO * body)
      return false;
    if (shown.some((i) => i.font !== lead.font) || lead.font === font)
      return false;
    const text = lineText(line, settings);
    return (
      (text.match(/\p{L}/gu)?.length ?? 0) >= MINOR_LETTERS &&
      !/\p{Ll}/u.test(text)
    );
  };
  const columns = new Map<number, Segment[]>();
  for (const s of segments)
    columns.set(s.col, [...(columns.get(s.col) ?? []), s]);
  let id = 0;
  for (const lines of columns.values()) {
    let k = 0;
    while (k < lines.length) {
      const first = lines[k] as Segment;
      if (!candidate(first)) {
        k++;
        continue;
      }
      const lead = leadOf(first) as TextItem;
      let end = k;
      while (end + 1 < lines.length) {
        const prev = lines[end] as Segment;
        const next = lines[end + 1] as Segment;
        if (
          !candidate(next) ||
          leadOf(next)?.font !== lead.font ||
          prev.y - next.y > MINOR_JOIN * lead.size
        )
          break;
        end++;
      }
      const last = lines[end] as Segment;
      const after = lines[end + 1];
      const gap = after === undefined ? Infinity : last.y - after.y;
      const afterLead = after === undefined ? undefined : leadOf(after);
      const bodyNext =
        after !== undefined &&
        after.heading === 0 &&
        after.kind === undefined &&
        afterLead?.font === font &&
        gap <= MINOR_BODY_REACH * lead.size;
      const largeNext =
        afterLead !== undefined &&
        afterLead.size >= ENTRY_RATIO * body &&
        gap <= MINOR_HEADING_REACH * lead.size;
      const aligned =
        after !== undefined &&
        Math.abs(after.x0 - first.x0) <= MINOR_ALIGN * lead.size;
      if (aligned && (bodyNext || largeNext)) {
        const group = lines.slice(k, end + 1);
        const tier =
          advance(group.flatMap((l) => l.items)) >= MINOR_TRACKED
            ? "section"
            : "sub";
        id++;
        for (const l of group) {
          l.kind = "minor";
          l.minor = { tier, id };
        }
      }
      k = end + 1;
    }
  }
}

/** The line that opens an ancestry stat box: its size line. */
const STAT_BOX_START = /^SIZE:\s/;
/** A body-font line this many body sizes left of a stat box's leftmost line is the main flow again. */
const STAT_BOX_OUTDENT = 0.5;

/**
 * An ancestry stat box (size, Hit Points, speed, attribute boosts, languages, traits, senses) is set inside a column beside
 * the ancestry's sections. It opens at a line beginning `SIZE:` and runs down its column until a line in the page's body font
 * starts more than 0.5 x body left of the box's leftmost line so far, where the section text beside it resumes.
 */
function markStatBox(
  segments: Segment[],
  body: number,
  font: string,
  settings: ProfileSettings,
): void {
  const columns = new Map<number, Segment[]>();
  for (const s of segments)
    columns.set(s.col, [...(columns.get(s.col) ?? []), s]);
  for (const lines of columns.values()) {
    let left: number | undefined;
    for (const line of lines) {
      if (left === undefined) {
        if (!STAT_BOX_START.test(lineText(line, settings))) continue;
        left = line.x0;
      } else if (
        leadOf(line)?.font === font &&
        line.x0 < left - STAT_BOX_OUTDENT * body
      ) {
        left = undefined;
        continue;
      }
      left = Math.min(left, line.x0);
      line.box = true;
    }
  }
}

function pageUnits(
  page: RawPage,
  settings: ProfileSettings,
  types: string[],
): Unit[] {
  const kept = dropGeometry(page, settings, { map: false }).kept.map((i) => ({
    ...i,
    str: puaToAscii(i.str),
  }));
  const body = bodySize(kept);
  if (body === 0) return [];
  const rows = rowsOf(seatDropCaps(kept, body));
  const gutters = guttersOf(rows, body, page.width);
  const segments = segmentsOf(rows, gutters, body);
  const isHeading = (l: Line): boolean =>
    l.size >= HEADING_RATIO * body && l.items.some((i) => /\p{L}/u.test(i.str));
  const headingSizes = [
    ...new Set(
      segments.filter(isHeading).map((l) => Math.round(l.size * 2) / 2),
    ),
  ].sort((a, b) => b - a);
  for (const line of segments) {
    line.heading = isHeading(line)
      ? headingSizes.indexOf(Math.round(line.size * 2) / 2) + 1
      : 0;
    if (
      line.heading === 0 &&
      line.size >= ENTRY_RATIO * body &&
      parseEntryHeading(lineText(line, settings), types) !== undefined
    ) {
      line.kind = "entry";
    }
  }
  const font = bodyFont(kept, body);
  markMinor(segments, exactBody(kept, body), font, settings);
  markStatBox(segments, body, font, settings);
  const units: Unit[] = [];
  const emit = (group: Line[]): void => {
    const items = group.flatMap((l, k) => lineItems(l, k === group.length - 1));
    const text = joinItems(items, settings).replace(
      /\b(\d{3,4}) ag\b/gi,
      "$1 AG",
    );
    const lead = (group[0] as Line).size;
    const first =
      items.find((i) => isText(i) && Math.abs(i.size - lead) < 1) ??
      items.find(isText) ??
      items[0];
    const kind = (group[0] as Line).kind;
    const minor = (group[0] as Line).minor?.tier;
    const level =
      kind === "entry" || kind === "minor" ? 3 : (group[0] as Line).heading;
    if (text === "") return;
    const peak = Math.max(...items.filter(isText).map((i) => i.size));
    units.push({
      pdfPage: page.pdfPage,
      role: kind === "trait" ? "TraitLine" : level > 0 ? `H${level}` : "P",
      structPath: [],
      text,
      font: first?.font ?? "",
      size: first?.size ?? 0,
      bbox: unionBbox(items),
      ...(level > 0 ? { needsReview: ["absalom-heading"] } : {}),
      ...(minor === undefined ? {} : { minor }),
      ...((group[0] as Line).box === true ? { statBox: true } : {}),
      ...(level > 0 && first !== undefined && peak > first.size
        ? { peakSize: peak }
        : {}),
    });
  };
  let stat = false;
  const paragraphs = (lines: Segment[]): void => {
    let group: Segment[] = [];
    for (const line of lines) {
      const prev = group[group.length - 1];
      if (
        prev?.kind === "entry" &&
        line.heading === 0 &&
        line.size <= TRAIT_RATIO * body &&
        isTraitText(lineText(line, settings))
      ) {
        line.kind = "trait";
      }
      if (line.heading > 0 || line.kind === "entry" || line.kind === "minor")
        stat = false;
      const labelled = (l: Segment): boolean =>
        l.items.find(isText)?.font !== font;
      const statLine =
        stat &&
        group[0] !== undefined &&
        line.x0 <= group[0].x0 + 1 &&
        (labelled(line) || labelled(group[0]));
      // The lines of one minor heading stay one unit whatever their gap or stat context.
      const sameMinor =
        line.minor !== undefined && prev?.minor?.id === line.minor.id;
      const apart =
        prev !== undefined &&
        (prev.heading !== line.heading ||
          prev.kind !== line.kind ||
          prev.box !== line.box ||
          prev.y - line.y > PARAGRAPH_GAP * prev.size);
      if (
        prev &&
        !sameMinor &&
        (statLine || apart || prev.minor?.id !== line.minor?.id)
      ) {
        emit(group);
        group = [];
      }
      group.push(line);
      if (line.kind === "trait") stat = true;
    }
    if (group.length > 0) emit(group);
  };
  let perColumn: Segment[][] = [];
  let wide: Segment[] = [];
  const flushColumns = (): void => {
    for (const lines of perColumn) paragraphs(lines ?? []);
    perColumn = [];
  };
  const labels: Segment[] = [];
  for (const seg of segments) {
    const k = seg.col;
    if (k === LABEL) {
      labels.push(seg);
    } else if (k < 0) {
      flushColumns();
      wide.push(seg);
    } else {
      paragraphs(wide);
      wide = [];
      perColumn[k] = [...(perColumn[k] ?? []), seg];
    }
  }
  flushColumns();
  paragraphs(wide);
  paragraphs(labels);
  return units;
}

/**
 * Untagged Absalom Station text [EXTRACT-016]: private-use ASCII (U+F0020-U+F007E) is mapped back, lines
 * group by y (2 pt); columns are found by a whitespace profile of the body-size lines (a gutter is an x
 * free in 60% of the lines that have text on both sides) and a line with an item across a gutter stays
 * full-width in y order. Paragraphs break at a gap over 1.5 line heights. A line at 1.25 x the page's body size (the mode of item sizes by character count) or
 * more that has a letter is a heading; levels follow size rank on the page, all `needsReview: ["absalom-heading"]`.
 * A smaller line at 1.1 x body or more that parses as an entry heading (`types`) is an H3 heading of its own, and
 * an uppercase line at 0.85 x body or less right under it is a `TraitLine`. A short all-capital line in a heading font at
 * about body size with body text under it is an H3 minor heading (see `markMinor`). Below a trait line, a line at or left of its unit's
 * first line starts a new unit when it or that first line begins in a font other than the page's body font.
 * Letter-spaced text that pdfjs reads as "U N", "C O" is joined back into words. "AG" in dates is upper-cased.
 */
export function absalomUnits(
  doc: RawDoc,
  settings: ProfileSettings,
  types: string[] = [],
): Unit[] {
  return doc.pages.flatMap((p) => pageUnits(p, settings, types));
}

/** A contents line ends in a dot leader and a printed page number. */
const LEADER = /\s*(?:\.\s*){3,}(\d+)\s*$/;
/** A contents page has at least this many leader lines. */
const CONTENTS_LINES = 3;
/** A gap this many times the size splits a row into separate runs (another column). */
const RUN_GAP = 2;
/** A group title is set at least this share of the entry size (credits beside it are smaller). */
const GROUP_RATIO = 0.85;
/** A run starting left of this share of the page width is in the left column (the right column starts just short of the middle). */
const LEFT_COLUMN = 0.45;

interface Run {
  text: string;
  size: number;
  y: number;
  col: number;
}

/**
 * The page's rows split into runs of text, in column then reading order: a run ends at a gap over twice the size or
 * after a leader's page number. A space item is a word gap.
 */
function runsOf(page: RawPage, settings: ProfileSettings): Run[] {
  const kept = dropGeometry(page, settings, { map: false })
    .kept.map((i) => ({ ...i, str: puaToAscii(i.str) }))
    .filter((i) => i.str !== "");
  const runs: Run[] = [];
  for (const row of rowsOf(kept)) {
    const items = [...row].sort((a, b) => a.x - b.x);
    let text = "";
    let start: TextItem | undefined;
    let prev: TextItem | undefined;
    const flush = (): void => {
      if (start)
        runs.push({
          text: text.replace(/\s+/g, " ").trim(),
          size: start.size,
          y: start.y,
          col: start.x < LEFT_COLUMN * page.width ? 0 : 1,
        });
      text = "";
    };
    for (const i of items) {
      if (i.str.trim() === "") {
        if (start) text += " ";
        continue;
      }
      const gap = prev ? i.x - (prev.x + prev.w) : 0;
      if (
        prev &&
        (gap > RUN_GAP * i.size || (LEADER.test(text) && !/^\d/.test(i.str)))
      ) {
        flush();
        start = undefined;
      }
      if (start === undefined) start = i;
      else if (
        gap >= 0.2 * i.size &&
        !text.endsWith(" ") &&
        !i.str.startsWith(" ")
      )
        text += " ";
      text += i.str;
      prev = i;
    }
    flush();
  }
  return runs.sort((a, b) => a.col - b.col || b.y - a.y);
}

const sameKey = (a: string, b: string): boolean =>
  a.replace(/\s+/g, "").toLowerCase() === b.replace(/\s+/g, "").toLowerCase();

/**
 * The outline of an untagged book with no PDF outline, read from its contents pages [EXTRACT-038]: a page with three or more
 * dot-leader lines ("Title . . . 14") is a contents page. A leader line is an entry at the PDF page whose printed label is its
 * number; an uppercase line at 0.85 x the entry size or more without a leader is a group title (consecutive such lines join),
 * holding the entries after it. An uppercase leader line is a group with its own page, or ends the title lines above it. A group without one sits at the
 * last heading unit printed with its title on or before its first entry's page, else at that page. A Contents node at the first
 * contents page comes first, so the contents pages are skipped up to the first group's page.
 */
export function absalomOutline(
  doc: RawDoc,
  units: Unit[],
  settings: ProfileSettings,
  printed: (string | null)[],
): OutlineNode[] {
  const pdfOf = (label: string): number | undefined => {
    const k = printed.indexOf(label);
    return k < 0 ? undefined : k + 1;
  };
  const groups: {
    node: OutlineNode;
    open: boolean;
    lastY: number;
    col: number;
  }[] = [];
  const top: OutlineNode[] = [];
  let current: (typeof groups)[number] | undefined;
  let contentsAt: number | undefined;
  const continues = (group: (typeof groups)[number], r: Run): boolean =>
    group.col === r.col && group.lastY - r.y <= PARAGRAPH_GAP * r.size;
  for (const page of doc.pages) {
    const runs = runsOf(page, settings);
    const leaders = runs.filter((r) => LEADER.test(r.text));
    if (leaders.length < CONTENTS_LINES) continue;
    contentsAt ??= page.pdfPage;
    const entrySize = median(leaders.map((r) => r.size));
    for (const r of runs) {
      const m = LEADER.exec(r.text);
      const upper = /\p{L}/u.test(r.text) && r.text === r.text.toUpperCase();
      if (m?.[1] !== undefined) {
        const title = r.text.slice(0, m.index).trim();
        const pdfPage = pdfOf(m[1]);
        const node: OutlineNode = {
          title,
          ...(pdfPage === undefined ? {} : { pdfPage }),
          children: [],
        };
        if (upper && current?.open && continues(current, r)) {
          current.node.title = `${current.node.title} ${title}`;
          if (pdfPage !== undefined) current.node.pdfPage = pdfPage;
          current.open = false;
        } else if (upper) {
          current = { node, open: false, lastY: r.y, col: r.col };
          groups.push(current);
          top.push(node);
        } else if (current) {
          current.open = false;
          current.node.children.push(node);
        } else {
          top.push(node);
        }
      } else if (upper && r.size >= GROUP_RATIO * entrySize) {
        if (current?.open && continues(current, r)) {
          current.node.title = `${current.node.title} ${r.text}`;
          current.lastY = r.y;
          continue;
        }
        current = {
          node: { title: r.text, children: [] },
          open: true,
          lastY: r.y,
          col: r.col,
        };
        groups.push(current);
        top.push(current.node);
      }
    }
  }
  for (const { node } of groups) {
    if (node.pdfPage !== undefined) continue;
    const first = node.children.find((c) => c.pdfPage !== undefined)?.pdfPage;
    if (first === undefined) continue;
    const printedAt = units
      .filter(
        (u) =>
          /^H\d$/.test(u.role) &&
          u.pdfPage <= first &&
          sameKey(u.text, node.title),
      )
      .at(-1)?.pdfPage;
    node.pdfPage = printedAt ?? first;
  }
  const nodes = top.filter(
    (n) => n.pdfPage !== undefined || n.children.length > 0,
  );
  return contentsAt === undefined
    ? nodes
    : [{ title: "Contents", pdfPage: contentsAt, children: [] }, ...nodes];
}
