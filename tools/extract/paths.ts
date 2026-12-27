// SPDX-License-Identifier: Apache-2.0
import { titleCase } from "./case.ts";
import { settingsFor } from "./config.ts";
import {
  classFeature,
  parseEntryHeading,
  STAT_BLOCK_TYPES,
} from "./entries.ts";
import { glyphTokens } from "./glyphs.ts";
import {
  clean,
  DERIVED_ROLES,
  hasLetter,
  hasLowercase,
  headingText,
  isSentence,
  isStyledHeading,
  withoutGlyphs,
  LONE_TEXT,
  MAX_HEADING,
  sizeMode,
  structLevel,
  STYLED_RATIO,
} from "./headings.ts";
import { normalizeOutline, skipPages, type Outlined } from "./outline.ts";
import type {
  Bbox,
  BookEntry,
  BooksConfig,
  OutlineNode,
  Placed,
  Unit,
} from "./types.ts";

interface Flat {
  node: Outlined;
  depth: number;
  key: string;
  used: boolean;
  parent?: Flat;
}
/** A path level; `chapter` levels (a chapter, or an appendix with its own title page) are closed only by the next chapter. */
/**
 * A path level; `unit` is the printed heading it was made from, and `margin` the page and margin Sect it was printed in.
 * `content` is what the main flow placed directly under it so far: tables only, or other text; `before` is the path as it
 * was where its heading was read.
 */
interface Level {
  content?: "tables" | "text";
  before?: Level[];
  printedLevel?: boolean;
  minor?: "section" | "sub";
  positional?: boolean;
  peak?: number;
  font?: string;
  depth: number;
  title: string;
  node?: Flat;
  unit: Unit;
  chapter?: boolean;
  style?: string;
  size?: number;
  margin?: { page: number; sect: number };
}
interface Sidebar {
  title: string;
  sect: boolean;
  sectNo?: number;
  untitled?: boolean;
  /** Type size of the box's title; an untitled box has none. */
  size?: number;
  /** Horizontal extent of the box, from the Sect holding its title. */
  left: number;
  right: number;
  /** Vertical extent of the units seen in the box so far (PDF space, y up). */
  bottom: number;
  top: number;
  /** The subheading the box is under now: a level below the sidebar's title. */
  sub?: string;
  /** The box holds only its title so far, so its extent is not yet a measure of what lies beyond it. */
  bare?: boolean;
  /** The path the box sits under, when its outline node places it under a level other than the one open where it is read. */
  base?: string[];
  /** The box fills its page: its Sects end only at the page break. */
  page?: boolean;
}

/** How far a Sect's edge may lie outside the box's extent and still be inside the box (points). */
const BOX_SLACK = 2;
/** How far the centre of a continuing line may lie above or below the box's units so far, in sizes of that line. */
const BOX_RISE = 2;

/** A heading at least this many times the size of a box's title is never one of the box's subheadings. */
const BOX_TITLE_RATIO = 1.1;

/** A unit in a boxed sidebar at least this many times the body size, and short, is a subheading. */
const BOX_SUBHEADING_RATIO = 1.15;

/** Match key: case, spacing and parentheses ignored, so a printed level suffix "19TH" matches the outline's "(19th)"; "&" reads as "and", the word either may spell out. */
const key = (s: string): string =>
  s
    .replace(/&/g, "and")
    .replace(/[\s()]+/g, "")
    .toLowerCase();

/** Shortest key that a one-letter difference may still match: shorter names differ in too few letters to tell apart. */
const NEAR_MIN = 6;
/** Whether the keys are the same length and differ only in two adjacent letters swapped; keys under `NEAR_MIN` or with a digit never are. */
const swapped = (a: string, b: string): boolean => {
  if (a.length !== b.length || a.length < NEAR_MIN || /\d/.test(a))
    return false;
  let i = 0;
  while (a[i] === b[i]) i++;
  return (
    /^\p{L}{2}$/u.test(a.slice(i, i + 2)) &&
    a[i] === b[i + 1] &&
    a[i + 1] === b[i] &&
    a.slice(i + 2) === b.slice(i + 2)
  );
};

/**
 * Whether an outline key names a printed key: equal, or, for keys of `NEAR_MIN` characters or more, two adjacent letters swapped,
 * or one letter inserted, dropped or changed (never a digit or a mark, which tell numbered or garbled names apart), since the outline carries typos the printed headings do not (EXTRACT-010).
 */
const sameName = (outlineKey: string, printedKey: string): boolean => {
  if (outlineKey === printedKey) return true;
  if (swapped(outlineKey, printedKey)) return true;
  if (
    Math.min(outlineKey.length, printedKey.length) < NEAR_MIN ||
    Math.abs(outlineKey.length - printedKey.length) > 1
  )
    return false;
  let i = 0;
  while (i < outlineKey.length && outlineKey[i] === printedKey[i]) i++;
  const letter = (c: string | undefined): boolean =>
    c !== undefined && /\p{L}/u.test(c);
  const [a, b] = [outlineKey.slice(i + 1), printedKey.slice(i + 1)];
  if (outlineKey.length === printedKey.length)
    return a === b && letter(outlineKey[i]) && letter(printedKey[i]);
  return outlineKey.length > printedKey.length
    ? a === printedKey.slice(i) && letter(outlineKey[i])
    : outlineKey.slice(i) === b && letter(printedKey[i]);
};

function flatten(
  nodes: Outlined[],
  depth = 0,
  parent?: Flat,
  out: Flat[] = [],
): Flat[] {
  for (const node of nodes) {
    const f: Flat = { node, depth, key: key(node.title), used: false };
    if (parent) f.parent = parent;
    out.push(f);
    flatten(node.children, depth + 1, f, out);
  }
  return out;
}

/** A "Chapter N:" or "Appendix N:" label printed with a chapter title, before or after it, with or without a space. */
const CHAPTER_LABEL = /\s*(?:CHAPTER|APPENDIX)\s*\d+\s*:\s*/gi;

/** How many times a level's size a heading must be printed to close that level. */
const LARGER = 1.2;

/** Whether both are struct headings and the first has the higher tag (H1 over H2): printed larger too, at any ratio, it closes the other's level. */
const outranks = (a: Unit, b: Unit): boolean =>
  structLevel(a.role) > 0 && structLevel(a.role) < structLevel(b.role);

/** The longest a plain P may be to be promoted to a heading by its outline node. */
const MAX_TERM = 60;
/** How far up a minor heading closes: one closes the open minor headings of its own rank or lower. */
const MINOR_RANK = { section: 2, sub: 1 } as const;
/** A section minor heading closes an open regular level with no outline node of its own whose title (its largest item) is printed under this many times its size. */
const MINOR_SECTION_CLOSES = 1.5;

/** A paragraph that is only a printed level divider: "1st LEVEL", "20TH LEVEL". */
const LEVEL_LINE = /^(\d+)(st|nd|rd|th) level$/i;

/** A number set on art or as a callout: "3", "3 4 5", "10 feet", "15-foot cone". */
const NUMBER_LABEL =
  /^\d+(?:-\p{L}+)?(?:\s+\d+)*(?:\s+\p{L}[\p{L}'’-]*){0,3}$/u;

/** How many number labels mark a page's numbers as labels rather than stat values (one HP value beside its ancestry). */
const MIN_LABELS = 3;

/** The most words a name label on art holds. */
const MAX_LABEL_WORDS = 3;

/** A diagram key's numbered paragraph: "1. …", "2. …" in order. */
const KEY_ITEM = /^(\d+)\.\s/;

/** The typeface holding the most body-size text on a page. */
function bodyFace(pageUnits: Unit[], body: number): string {
  const weight = new Map<string, number>();
  for (const u of pageUnits)
    if (u.size === body && u.text.length > LONE_TEXT)
      weight.set(u.font, (weight.get(u.font) ?? 0) + u.text.length);
  return [...weight].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
}

/**
 * Gives the role P to running text in a heading tag (EXTRACT-010): a struct heading with a lowercase letter, not an entry heading,
 * that is a sentence or is set in the font and size of its page's body text. That type comes from the page's other units, so a
 * page of headings alone has none.
 */
function untagText(units: Unit[], config: BooksConfig): Unit[] {
  const texts = new Map<number, Unit[]>();
  for (const u of units)
    if (structLevel(u.role) === 0)
      texts.set(u.pdfPage, [...(texts.get(u.pdfPage) ?? []), u]);
  const inBodyType = (u: Unit): boolean => {
    const page = texts.get(u.pdfPage) ?? [];
    return u.size === sizeMode(page) && u.font === bodyFace(page, u.size);
  };
  return units.map((u) =>
    structLevel(u.role) > 0 &&
    hasLowercase(u.text) &&
    parseEntryHeading(u.text, config.entryTypes) === undefined &&
    (isSentence(u.text) || inBodyType(u))
      ? { ...u, role: "P" }
      : u,
  );
}

/** The widest a margin Sect may be, as a share of the main flow's width. */
const MARGIN_WIDTH = 0.6;

/** Top-level outline nodes that hold no chapter. */
const MATTER = new Set(["frontmatter", "backmatter"]);

/** The largest vertical gap, in sizes, between two lines of one wrapped title. */
const TITLE_GAP = 0.75;

/** The largest offset, in sizes, between the centres of two pieces of one title line. */
const SAME_LINE = 0.25;

/** The widest gap, in sizes, between a title line's end and a piece of it read later. */
const PIECE_GAP = 0.4;

/** How many pages before its outline page a chapter's title page may be printed. */
const TITLE_LEAD = 2;

/** A line that starts a "label: value" pair, such as a cover's credit lines. */
const LABEL_VALUE = /^[^:]+:\s*\S/;

/**
 * Joins consecutive heading units of one font, size and role that are stacked on a page with no text between them
 * into one unit: a title wrapped over several lines is one printed heading (EXTRACT-030). Only titles join: lines of
 * at least 1.4x the page's body size that contain letters, the next one not a "label: value" line.
 */
function joinWrappedTitles(
  units: Unit[],
  styledFonts: ReadonlySet<string>,
  bookMode: number,
  config: BooksConfig,
): Unit[] {
  const modes = new Map<number, number>();
  for (const u of units)
    if (!modes.has(u.pdfPage))
      modes.set(
        u.pdfPage,
        sizeMode(units.filter((p) => p.pdfPage === u.pdfPage)) ?? bookMode,
      );
  const heading = (u: Unit): boolean =>
    u.cells === undefined &&
    parseEntryHeading(u.text, config.entryTypes) === undefined &&
    u.text.trim() !== "" &&
    (structLevel(u.role) > 0 ||
      isStyledHeading(u, modes.get(u.pdfPage) ?? bookMode, styledFonts));
  const title = (u: Unit): boolean => {
    const body = modes.get(u.pdfPage) ?? bookMode;
    return (
      heading(u) &&
      body > 0 &&
      u.size >= STYLED_RATIO * body &&
      /\p{L}/u.test(u.text)
    );
  };
  const alike = (a: Unit, b: Unit): boolean =>
    a.pdfPage === b.pdfPage &&
    a.role === b.role &&
    a.font === b.font &&
    a.size === b.size &&
    a.sidebar === b.sidebar &&
    title(a) &&
    title(b) &&
    !LABEL_VALUE.test(b.text.trim());
  const union = (a: Unit["bbox"], b: Unit["bbox"]): Unit["bbox"] => [
    Math.min(a[0], b[0]),
    Math.min(a[1], b[1]),
    Math.max(a[2], b[2]),
    Math.max(a[3], b[3]),
  ];
  const out: Unit[] = [];
  /** The box of each joined title's last line, for a piece printed later on that line. */
  const lastLine = new Map<Unit, Unit["bbox"]>();
  const join = (at: number, u: Unit): void => {
    const prev = out[at] as Unit;
    const line = lastLine.get(prev) ?? prev.bbox;
    const [lx0, ly0, lx1, ly1] = line;
    const sameLine =
      Math.abs(ly0 + ly1 - u.bbox[1] - u.bbox[3]) / 2 < u.size * 0.5;
    const joined: Unit = {
      ...prev,
      text: `${prev.text.trim()} ${u.text.trim()}`,
      bbox: union(prev.bbox, u.bbox),
    };
    out[at] = joined;
    lastLine.set(
      joined,
      sameLine
        ? [
            Math.min(lx0, u.bbox[0]),
            Math.min(ly0, u.bbox[1]),
            Math.max(lx1, u.bbox[2]),
            Math.max(ly1, u.bbox[3]),
          ]
        : u.bbox,
    );
  };
  for (const u of units) {
    const prev = out.at(-1);
    if (prev && alike(prev, u)) {
      const [ax0, ay0, ax1, ay1] = prev.bbox;
      const [bx0, by0, bx1, by1] = u.bbox;
      const rise = Math.abs(ay0 + ay1 - by0 - by1) / 2;
      const gap = Math.max(ay0, by0) - Math.min(ay1, by1);
      const stacked =
        rise >= u.size * 0.5 &&
        gap >= -u.size * 0.5 &&
        gap <= u.size * TITLE_GAP &&
        Math.min(ax1, bx1) > Math.max(ax0, bx0);
      if (stacked) {
        join(out.length - 1, u);
        continue;
      }
    }
    // A piece of a title set on its last line, read after other text, continues it: centred on that line and starting just after its end.
    const at = out.findLastIndex((p) => p.pdfPage === u.pdfPage && title(p));
    const target = out[at];
    if (target && target !== prev && alike(target, u)) {
      const [, ly0, lx1, ly1] = lastLine.get(target) ?? target.bbox;
      const centred =
        Math.abs(ly0 + ly1 - u.bbox[1] - u.bbox[3]) / 2 <= u.size * SAME_LINE;
      const start = u.bbox[0] - lx1;
      if (
        centred &&
        start >= -u.size * 0.1 &&
        start <= u.size * PIECE_GAP &&
        u.bbox[2] > lx1
      ) {
        join(at, u);
        continue;
      }
    }
    out.push(u);
  }
  return out;
}

/** What the sidebar rules read from a unit's place in tag order: they keep reading it after a box has moved to its printed place. */
interface TagOrder {
  /** The unit opens a run of Sect units: the previous unit was outside any Sect, or in another numbered Sect. */
  runStart: boolean;
  /** A unit outside any Sect came before it on its page. */
  afterMain: boolean;
  /** Its numbered Sect is not the first one on its page. */
  laterSect: boolean;
}

/** The units in printed order, each unit's tag-order facts, the units of every box, and the first and last unit of each box that moved. */
interface Printed {
  units: Unit[];
  tag: Map<Unit, TagOrder>;
  box: Set<Unit>;
  starts: Set<Unit>;
  moved: Set<Unit>;
}

/**
 * Puts boxes where they are printed (EXTRACT-034). A box is a run of consecutive units of one page in one numbered Sect other
 * than the page's main Sect (the one with the most text); units outside any Sect or in the main Sect are the main flow.
 * Tagged PDFs often tag a box after the main text printed below or beside it, so the box moves earlier, never later: to
 * just before the first earlier main-flow unit of its page whose top lies below the box's top and that overlaps the box
 * horizontally (below it in its column) or lies wholly to its right (a later column).
 * A box never splits an entry or comes between two entries: a run of entries is an entry heading line and the body lines
 * and entry heading lines after it, up to a structural heading, a line larger than body text or a box. A place inside a
 * run, or inside an entry's intro (the body lines on its page that lead to the run's first heading), moves to the run's
 * end on the place's page, after any box already placed there. When that end is the page's last main-flow unit and the run's
 * last entry goes on over the page, the box goes before that entry's heading instead, so the entry stays whole. The
 * sidebar rules still read tag order, recorded before any move.
 */
function printedOrder(units: Unit[], entryTypes: string[]): Printed {
  const tag = new Map<Unit, TagOrder>();
  let page = -1;
  let seenMain = false;
  let prevInSect = false;
  let prevSect: number | undefined;
  let firstSect: number | undefined;
  for (const u of units) {
    if (u.pdfPage !== page) {
      page = u.pdfPage;
      seenMain = false;
      firstSect = undefined;
    }
    const inSect = u.structPath.includes("Sect");
    tag.set(u, {
      runStart:
        inSect &&
        (!prevInSect || (u.sect !== undefined && u.sect !== prevSect)),
      afterMain: seenMain,
      laterSect:
        u.sect !== undefined && firstSect !== undefined && u.sect !== firstSect,
    });
    if (!inSect) seenMain = true;
    prevInSect = inSect;
    prevSect = u.sect;
    firstSect ??= u.sect;
  }

  const mainSect = new Map<number, number>();
  const chars = new Map<number, Map<number, number>>();
  for (const u of units) {
    if (u.sect === undefined) continue;
    const per = chars.get(u.pdfPage) ?? new Map<number, number>();
    per.set(u.sect, (per.get(u.sect) ?? 0) + u.text.length);
    chars.set(u.pdfPage, per);
  }
  for (const [p, per] of chars) {
    const top = [...per].sort((a, b) => b[1] - a[1])[0];
    if (top) mainSect.set(p, top[0]);
  }
  const inBox = (u: Unit): boolean =>
    u.sect !== undefined && u.sect !== mainSect.get(u.pdfPage);
  const overlaps = (u: Bbox, left: number, right: number): boolean =>
    Math.min(u[2], right) > Math.max(u[0], left);

  const byPage = new Map<number, Unit[]>();
  for (const u of units)
    byPage.set(u.pdfPage, [...(byPage.get(u.pdfPage) ?? []), u]);
  const isEntryHead = (u: Unit): boolean =>
    parseEntryHeading(u.text, entryTypes) !== undefined;
  const onPage = (x: Unit | undefined, page: number): x is Unit =>
    x !== undefined && x.pdfPage === page;
  const bodySize = new Map<number, number>();
  for (const [p, us] of byPage) bodySize.set(p, sizeMode(us) ?? 0);
  /** A line an entry's run can hold: neither a heading nor larger than its page's body text (a level band is larger). */
  const body = (x: Unit): boolean =>
    !/^H\d/.test(x.role) &&
    !isEntryHead(x) &&
    x.size <= (bodySize.get(x.pdfPage) ?? 0);
  /** A line set larger than body text and short, never a heading or a derived role: what an art caption is printed as. */
  const captionSized = (x: Unit): boolean =>
    structLevel(x.role) === 0 &&
    !DERIVED_ROLES.has(x.role) &&
    x.size > (bodySize.get(x.pdfPage) ?? 0) &&
    x.text.trim() !== "" &&
    x.text.length <= MAX_HEADING &&
    !isEntryHead(x);
  /** Where a box whose place is before out[at] goes so that it splits no entry run: the end of the run, on the place's page. */
  const inRun = (x: Unit | undefined, page: number): x is Unit =>
    x !== undefined &&
    x.pdfPage === page &&
    !box.has(x) &&
    (body(x) || isEntryHead(x));
  const pastEntry = (at: number, run: Unit[], next: number): number => {
    const target = out[at] as Unit;
    const page = target.pdfPage;
    // Body lines (and boxes already placed) before the place lead back, on this page or an earlier one, to an entry
    // heading (the place is in or at the end of that entry's run) or to the line that ends the scan.
    let k = at - 1;
    while (k >= 0 && (box.has(out[k] as Unit) || body(out[k] as Unit))) k--;
    if (k < 0 || !isEntryHead(out[k] as Unit)) {
      // Otherwise the place is in an entry's intro when it is followed by body lines on this page that lead to an entry
      // heading, and either is preceded by such lines on this page or comes right after a structural heading.
      let f = at;
      while (
        onPage(out[f], page) &&
        !box.has(out[f] as Unit) &&
        body(out[f] as Unit)
      )
        f++;
      if (!onPage(out[f], page) || !isEntryHead(out[f] as Unit)) return at;
      const intro =
        f > at ||
        out.slice(k + 1, at).some((x) => x.pdfPage === page && !box.has(x)) ||
        (onPage(out[k], page) && /^H\d/.test((out[k] as Unit).role));
      if (!intro) return at;
    }
    let end = at;
    while (inRun(out[end], page)) end++;
    // Boxes already placed at the run's end came earlier in tag order and stay before this one.
    while (onPage(out[end], page) && box.has(out[end] as Unit)) end++;
    return beforeContinued(end, page, run, next);
  };
  /**
   * Where a box whose place is out[end], the end of its page's main flow so far, goes so that it does not split an entry
   * that runs onto the next page: before that entry's heading when the next main-flow unit is a body line of a later page.
   * A box of caption-sized lines only (an art caption) stays, since the join across the page break skips captions, unless
   * a box of other lines follows it on its page: then it is that box's title, tagged as a Sect of its own.
   */
  const beforeContinued = (
    end: number,
    page: number,
    run: Unit[],
    next: number,
  ): number => {
    if (onPage(out[end], page)) return end;
    const titled =
      onPage(units[next], page) &&
      inBox(units[next]) &&
      !units.slice(next, boxEnd(next)).every(captionSized);
    if (run.every(captionSized) && !titled) return end;
    let j = next;
    while (j < units.length && inBox(units[j] as Unit)) j = boxEnd(j);
    const after = units[j];
    if (after === undefined || after.pdfPage === page || !body(after))
      return end;
    let h = end - 1;
    while (
      onPage(out[h], page) &&
      (box.has(out[h] as Unit) || body(out[h] as Unit))
    )
      h--;
    return onPage(out[h], page) &&
      !box.has(out[h] as Unit) &&
      isEntryHead(out[h] as Unit)
      ? h
      : end;
  };

  /** The index after the box that starts at units[i]: one box per Sect; a table or trait line read inside it carries no Sect ordinal of its own and is part of it. */
  const boxEnd = (i: number): number => {
    const u = units[i] as Unit;
    let end = i + 1;
    while (end < units.length) {
      const x = units[end] as Unit;
      if (
        x.pdfPage !== u.pdfPage ||
        !(
          x.sect === u.sect ||
          (x.sect === undefined && x.structPath.includes("Sect"))
        )
      )
        break;
      end++;
    }
    return end;
  };
  const out: Unit[] = [];
  const box = new Set<Unit>();
  const starts = new Set<Unit>();
  const moved = new Set<Unit>();
  for (let i = 0; i < units.length;) {
    const u = units[i] as Unit;
    if (!inBox(u)) {
      out.push(u);
      i++;
      continue;
    }
    const end = boxEnd(i);
    const run = units.slice(i, end);
    i = end;
    for (const r of run) box.add(r);
    // The box's extent comes from its own Sect's units: a table's box can span the pages it was merged from.
    const own = run.filter((r) => r.sect !== undefined);
    const left = Math.min(...own.map((r) => r.bbox[0]));
    const right = Math.max(...own.map((r) => r.bbox[2]));
    const top = Math.max(...own.map((r) => r.bbox[3]));
    const at = out.findIndex(
      (m) =>
        m.pdfPage === u.pdfPage &&
        !box.has(m) &&
        m.bbox[3] < top &&
        (overlaps(m.bbox, left, right) || m.bbox[0] >= right),
    );
    const place =
      at < 0
        ? beforeContinued(out.length, u.pdfPage, run, end)
        : pastEntry(at, run, end);
    if (place === out.length) {
      out.push(...run);
      if (at < 0) continue;
    } else out.splice(place, 0, ...run);
    starts.add(run[0] as Unit);
    moved.add(run.at(-1) as Unit);
  }
  return { units: out, tag, box, starts, moved };
}

/**
 * Places every unit under its section path (EXTRACT-010). Outline nodes give depth, never wording: path
 * levels are the printed headings in title case. Units on Contents/Index pages are dropped.
 */
export function buildPaths(
  units: Unit[],
  outline: OutlineNode[],
  config: BooksConfig,
  entry: BookEntry,
): Placed[] {
  const settings = settingsFor(config, entry);
  const styledFonts = new Set(settings.styledHeadingFonts ?? []);
  const keepCaps = config.keepCaps;
  const flat = flatten(normalizeOutline(outline));
  const lastPage = units.reduce(
    (m, u) => Math.max(m, u.pageEnd ?? u.pdfPage),
    0,
  );
  const skip = skipPages(outline, lastPage);
  const prelim = units.filter((u) => !skip.has(u.pdfPage));
  const prelimMode = sizeMode(prelim) ?? 0;
  const kept = untagText(
    joinWrappedTitles(prelim, styledFonts, prelimMode, config),
    config,
  );

  const byPage = new Map<number, Unit[]>();
  for (const u of kept)
    byPage.set(u.pdfPage, [...(byPage.get(u.pdfPage) ?? []), u]);
  const bookMode = sizeMode(kept) ?? 0;

  /** The names of the stat blocks printed on each page, for art captions (EXTRACT-039). */
  const statNames = new Map<number, Set<string>>();
  for (const u of kept) {
    const head = parseEntryHeading(u.text, config.entryTypes);
    if (head && STAT_BLOCK_TYPES.has(head.type))
      statNames.set(
        u.pdfPage,
        (statNames.get(u.pdfPage) ?? new Set()).add(key(head.name)),
      );
  }
  /** Whether an outline node of the page has the name. */
  const nodeOn = (page: number, name: string): boolean =>
    flat.some((f) => f.node.pdfPage === page && sameName(f.key, name));
  /** A printed title's key, without its glyph tokens and chapter label. */
  const titleKey = (u: Unit): string =>
    key(withoutGlyphs(headingText(u.text)).replace(CHAPTER_LABEL, " "));
  /**
   * Whether a line that names no outline node of its page by itself joins with lines printed beside it, with no other text between them,
   * into the name of an outline node of its page or the next.
   */
  const isTitlePart = (u: Unit, body: number): boolean => {
    const page = byPage.get(u.pdfPage) ?? [];
    const at = page.indexOf(u);
    const beside = (x: Unit | undefined): boolean =>
      x !== undefined && isCandidate(x, body);
    for (let from = at; from === at || beside(page[from]); from--) {
      let joined = page.slice(from, at).map(titleKey).join("");
      for (let to = at; to === at || beside(page[to]); to++) {
        joined += titleKey(page[to] as Unit);
        if (
          to > from &&
          (nodeOn(u.pdfPage, joined) || nodeOn(u.pdfPage + 1, joined))
        )
          return true;
      }
    }
    return false;
  };
  /** Whether a trait line is printed directly under the line, overlapping it, at most the line's own size below: the line is an entry's title. */
  const overTraits = (u: Unit): boolean =>
    (byPage.get(u.pdfPage) ?? []).some(
      (t) =>
        t.role === "TraitLine" &&
        t.bbox[0] < u.bbox[2] &&
        t.bbox[2] > u.bbox[0] &&
        t.bbox[1] < u.bbox[1] &&
        u.bbox[1] - t.bbox[3] <= u.size,
    );
  /**
   * An art caption is a styled P, never a struct heading, that repeats the name of a stat block printed on its page or a facing one
   * (unless a trait line is directly under it or the next heading on its page is that stat block), or a line in a heading font that names no
   * outline node or title, alone in its Sect right before a larger such line that opens another Sect, or one in the run of such lines that ends its page
   * with no other text after it. A line of that run is a heading when it is the first on its page, counting struct headings and its own
   * entry heading, to name an outline node there, part of a title wrapped over the lines beside it, a chapter's title (`titleUnits`),
   * the only line of its page, the title of a group of rows in a table of its chapter, or the run's last line with its own entry as the
   * next entry heading.
   * No line of the current books needs these exceptions: they protect the headings of future books.
   */
  const isCaption = (u: Unit, i: number, body: number): boolean => {
    if (structLevel(u.role) > 0) return false;
    const k = key(withoutGlyphs(headingText(u.text)));
    const own = (x: Unit): boolean =>
      parseEntryHeading(x.text, config.entryTypes) !== undefined;
    const ownName = (x: Unit | undefined): boolean => {
      const head =
        x === undefined
          ? undefined
          : parseEntryHeading(x.text, config.entryTypes);
      return head !== undefined && key(head.name) === k;
    };
    const rest = kept.slice(i + 1);
    if (
      !overTraits(u) &&
      [-1, 0, 1].some((d) => statNames.get(u.pdfPage + d)?.has(k) === true)
    ) {
      const next = rest.find(
        (x) => x.pdfPage !== u.pdfPage || own(x) || isCandidate(x, body),
      );
      return !(next?.pdfPage === u.pdfPage && ownName(next));
    }
    const page = byPage.get(u.pdfPage) ?? [];
    const inRun = (x: Unit): boolean =>
      isCandidate(x, body) &&
      structLevel(x.role) === 0 &&
      styledFonts.has(x.font);
    const name = titleKey(u);
    // Alone in its Sect right before a larger line that opens another Sect, it labels the art above that title.
    const next = page[page.indexOf(u) + 1];
    if (
      next !== undefined &&
      inRun(u) &&
      inRun(next) &&
      next.size > u.size &&
      u.sect !== undefined &&
      next.sect !== undefined &&
      page.filter((x) => x.sect === u.sect).length === 1 &&
      page.find((x) => x.sect === next.sect) === next &&
      !nodeOn(u.pdfPage, name) &&
      !titleUnits.has(u) &&
      !isTitlePart(u, body)
    )
      return true;
    if (!page.slice(page.indexOf(u)).every(inRun)) return false;
    if (nodeOn(u.pdfPage, name))
      return (
        page.find(
          (x) => ownName(x) || (isCandidate(x, body) && titleKey(x) === name),
        ) !== u
      );
    if (page.length === 1 || titleUnits.has(u) || isTitlePart(u, body))
      return false;
    if (groupTitles.get(chapterAt(u.pdfPage))?.has(k) === true) return false;
    return !(u === page.at(-1) && ownName(rest.find(own)));
  };

  const isCandidate = (u: Unit, body: number): boolean =>
    u.cells === undefined &&
    parseEntryHeading(u.text, config.entryTypes) === undefined &&
    (structLevel(u.role) > 0 || isStyledHeading(u, body, styledFonts)) &&
    hasLetter(u.text);

  /**
   * Number labels: the numbers of a page that prints `MIN_LABELS` or more of them (callouts on art), never a table or a derived role.
   * A number in the page's body type, or the only text under the heading printed just before it (a stat value under "HP"), is text.
   */
  const labels = new Set<Unit>();
  for (const pageUnits of byPage.values()) {
    const pageBody = sizeMode(pageUnits) ?? bookMode;
    const pageFont = bodyFace(pageUnits, pageBody);
    const head = (x: Unit | undefined): boolean =>
      x === undefined || isCandidate(x, pageBody);
    const statValue = (k: number): boolean =>
      head(pageUnits[k - 1]) &&
      pageUnits[k - 1] !== undefined &&
      head(pageUnits[k + 1]);
    const found = pageUnits.filter(
      (u, k) =>
        u.cells === undefined &&
        !DERIVED_ROLES.has(u.role) &&
        NUMBER_LABEL.test(clean(u.text)) &&
        !(u.font === pageFont && u.size === pageBody) &&
        !statValue(k),
    );
    if (found.length < MIN_LABELS) continue;
    for (const u of found) labels.add(u);
    // A name set on the same art (a creature's name beside its token): a short line in a number label's font, alone in its Sect.
    const labelFonts = new Set(found.map((u) => u.font));
    const perSect = new Map<number, number>();
    for (const u of pageUnits)
      if (u.sect !== undefined)
        perSect.set(u.sect, (perSect.get(u.sect) ?? 0) + 1);
    for (const u of pageUnits) {
      const t = clean(u.text);
      if (
        u.sect === undefined ||
        perSect.get(u.sect) !== 1 ||
        !labelFonts.has(u.font) ||
        u.cells !== undefined ||
        DERIVED_ROLES.has(u.role) ||
        structLevel(u.role) > 0 ||
        isCandidate(u, pageBody)
      )
        continue;
      if (
        !hasLetter(t) ||
        t.split(/\s+/).length > MAX_LABEL_WORDS ||
        /[.!?:;,]$/.test(t) ||
        (u.font === pageFont && u.size === pageBody) ||
        parseEntryHeading(u.text, config.entryTypes) !== undefined
      )
        continue;
      labels.add(u);
    }
  }
  /**
   * Diagram key candidates: a numbered Sect of a page whose first unit, a non-structural title, is followed only by paragraphs
   * numbered 1., 2., 3. … in order (two or more). The title's units, mapped from the title.
   */
  const keyBoxes = new Map<Unit, Unit[]>();
  for (const pageUnits of byPage.values()) {
    const sects = new Map<number, Unit[]>();
    for (const u of pageUnits)
      if (u.sect !== undefined)
        sects.set(u.sect, [...(sects.get(u.sect) ?? []), u]);
    for (const [title, ...items] of sects.values()) {
      if (
        title === undefined ||
        structLevel(title.role) > 0 ||
        title.cells !== undefined ||
        !hasLetter(title.text) ||
        items.length < 2
      )
        continue;
      if (
        items.every(
          (x, k) =>
            x.cells === undefined &&
            Number(KEY_ITEM.exec(x.text)?.[1]) === k + 1,
        )
      )
        keyBoxes.set(title, [title, ...items]);
    }
  }

  /**
   * A plain P that is short, not sentence-like, set larger than the body text and exactly named by an unused outline node
   * on its page that is not a sidebar, a top-level node or inside front or back matter (a notice, not a term), nor shares its name with a sidebar node there: a term printed as a run-in title.
   */
  const isOutlineTerm = (u: Unit, body: number): boolean => {
    const text = clean(u.text);
    if (
      u.cells !== undefined ||
      structLevel(u.role) > 0 ||
      DERIVED_ROLES.has(u.role) ||
      body <= 0 ||
      u.size <= body
    )
      return false;
    if (
      !hasLetter(text) ||
      text.length > MAX_TERM ||
      /[.!?:;,]$/.test(text) ||
      parseEntryHeading(u.text, config.entryTypes) !== undefined
    )
      return false;
    const k = key(text);
    const onPage = flat.filter((f) => f.node.pdfPage === u.pdfPage);
    const inMatter = (f: Flat): boolean => {
      let root = f;
      while (root.parent) root = root.parent;
      return MATTER.has(key(root.node.title));
    };
    return (
      !onPage.some((f) => f.node.mark === "sidebar" && sameName(f.key, k)) &&
      onPage.some(
        (f) => !f.used && f.parent !== undefined && !inMatter(f) && f.key === k,
      )
    );
  };

  /** A short unit set larger than the body text and not ending as a sentence: a subheading inside a boxed sidebar, whatever its font. */
  const isBoxSubheading = (u: Unit, body: number): boolean =>
    u.cells === undefined &&
    structLevel(u.role) === 0 &&
    !DERIVED_ROLES.has(u.role) &&
    body > 0 &&
    u.size >= BOX_SUBHEADING_RATIO * body &&
    clean(u.text) !== "" &&
    clean(u.text).length <= MAX_HEADING &&
    !/[.!?:;,]$/.test(clean(u.text)) &&
    parseEntryHeading(u.text, config.entryTypes) === undefined;

  /**
   * Chapters are the outline's "Chapter N:" / "Appendix N:" nodes, or, where it labels none, its top-level nodes other than front and
   * back matter. A labelled node inside another that repeats the name of a labelled node outside any other is a reference to that
   * chapter (a list of the book's chapters), not a chapter.
   */
  const labelled = flat.some((f) => f.node.chapter === true);
  const inLabelled = (f: Flat): boolean => {
    for (let n = f.parent; n; n = n.parent)
      if (n.node.chapter === true) return true;
    return false;
  };
  const outermost = new Set(
    flat
      .filter((f) => f.node.chapter === true && !inLabelled(f))
      .map((f) => f.key),
  );
  const isChapter = (f: Flat): boolean => {
    if (!labelled) return f.depth === 0 && !MATTER.has(key(f.node.title));
    return f.node.chapter === true && !(inLabelled(f) && outermost.has(f.key));
  };
  const chapterOf = (f: Flat | undefined): Flat | undefined => {
    for (let n = f; n; n = n.parent) if (isChapter(n)) return n;
    return undefined;
  };

  /**
   * Chapter titles printed where the outline's page or wording does not find them: the outline node's last words alone
   * (on its own page, the page's first heading, when no heading there has its whole name), or the title alone as the only
   * heading of one of the `TITLE_LEAD` pages before the node's page (after the page of the node before it). Such a chapter starts at its title's page.
   */
  const titleUnits = new Map<Unit, Flat>();
  const startPage = new Map<Flat, number>();
  for (const [n, f] of flat.entries()) {
    const at = f.node.pdfPage;
    if (at === undefined || !isChapter(f)) continue;
    const words = (s: string): string[] =>
      withoutGlyphs(headingText(s))
        .replace(CHAPTER_LABEL, " ")
        .split(/\s+/)
        .map(key)
        .filter((w) => w !== "");
    const whole = (u: Unit): boolean => sameName(f.key, words(u.text).join(""));
    const outlineWords = words(f.node.title);
    const lastWords = (u: Unit): boolean => {
      const w = words(u.text);
      return (
        w.length > 0 &&
        w.length < outlineWords.length &&
        w.join("").length >= NEAR_MIN &&
        outlineWords.slice(-w.length).join() === w.join()
      );
    };
    const heads = (p: number): Unit[] => {
      const pageUnits = byPage.get(p) ?? [];
      const pageBody = sizeMode(pageUnits) ?? bookMode;
      return pageUnits.filter((u) => isCandidate(u, pageBody));
    };
    const own = heads(at);
    if (own.some(whole)) continue;
    const before =
      flat.slice(0, n).findLast((x) => x.node.pdfPage !== undefined)?.node
        .pdfPage ?? 0;
    let found: Unit | undefined =
      own[0] !== undefined && lastWords(own[0]) ? own[0] : undefined;
    for (let p = at - 1; !found && p >= at - TITLE_LEAD && p > before; p--) {
      const h = heads(p);
      if (
        h.length === 1 &&
        h[0] !== undefined &&
        (whole(h[0]) || lastWords(h[0]))
      )
        found = h[0];
    }
    if (found) {
      titleUnits.set(found, f);
      startPage.set(f, found.pdfPage);
    }
  }
  /** The chapter of the last outline node, in outline order, that starts on or before the page. */
  const chapterAt = (p: number): Flat | undefined => {
    let cur: Flat | undefined;
    for (const f of flat) {
      const start = startPage.get(f) ?? f.node.pdfPage;
      if (start !== undefined && start <= p) cur = f;
    }
    return chapterOf(cur);
  };
  /** The titles of the groups of rows in each chapter's tables, for art captions (EXTRACT-039). */
  const groupTitles = new Map<Flat | undefined, Set<string>>();
  for (const [p, pageUnits] of byPage) {
    const at = chapterAt(p);
    const titles = groupTitles.get(at) ?? new Set<string>();
    groupTitles.set(at, titles);
    for (const { cells = [] } of pageUnits)
      for (const [title = "", ...rest] of cells)
        if (rest.every((c) => c.trim() === "")) titles.add(key(title));
  }

  const out: Placed[] = [];
  let stack: Level[] = [];
  let chapter: Flat | undefined;
  let page = -1;
  let body = bookMode;
  let lone: Unit | undefined;
  /** The page's body typeface: a printed level line is set in another one. */
  let bodyFont = "";
  let sidebar: Sidebar | undefined;
  let margins = new Set<number>();
  /** The font and size of the page's units printed with an outline sidebar's name. */
  let boxFaces = new Set<string>();
  /** How many of the page's units each numbered Sect holds. */
  let sectUnits = new Map<number, number>();
  /** The page's main Sect: the one with the most text. */
  let mainSectNo: number | undefined;
  /** The unit that took each outline sidebar node as its box's title. */
  const titledBy = new Map<Flat, Unit>();
  /** Units of diagram keys found so far. */
  const keyUnits = new Set<Unit>();
  /** Diagram keys read before the heading they name: the heading, and the key's captions placed after it. */
  const keyFor = new Map<Unit, Placed[]>();
  const heldKey = new Map<Unit, Unit>();
  /** Places a held key right after the heading it names, under that heading's path. */
  const flushKey = (named: Unit | undefined): void => {
    const held = named === undefined ? undefined : keyFor.get(named);
    if (named === undefined || held === undefined) return;
    keyFor.delete(named);
    const headings = out.at(-1)?.headings ?? path();
    for (const c of held) out.push({ ...c, headings });
  };
  const face = (p: Unit): string => p.font + "|" + String(p.size);
  /** Outline nodes of levels that a heading of their own style, or a larger one, closed: they are never reopened. */
  const closedByType = new Set<Flat>();

  const path = (): string[] => stack.map((l) => l.title);
  /** The path printed down to each outline node that opened a level. */
  const opened = new Map<Flat, string[]>();
  const boxPath = (): string[] => sidebar?.base ?? path();
  /** Whether an outline node lies under another. */
  const under = (f: Flat, of: Flat): boolean =>
    f.parent !== undefined && (f.parent === of || under(f.parent, of));
  /** Whether the outline node's next sibling that is not a sidebar starts on the page. */
  const nextSiblingOn = (node: Flat, page: number): boolean => {
    const next = flat
      .slice(flat.indexOf(node) + 1)
      .find((f) => f.parent === node.parent && f.node.mark !== "sidebar");
    return next?.node.pdfPage === page;
  };
  /**
   * An outline sidebar node sits beside the level at its own depth: when the level open at that depth (a level placed at an
   * outline node) was printed on the box's own page, the box sits under the levels shallower than its node. A level opened on
   * an earlier page holds the box in its text, unless it is the box node's sibling and the box node's next sibling starts
   * on the box's page (the box is printed between two sections of their parent), and a level placed at one of the box node's outline ancestors (the first level
   * carrying that node; a printed heading placed under it by position carries it too) always holds it, whatever depth the
   * printed nesting gave that level. A box that interrupts the text of a heading placed by position deeper than the open
   * level (one the outline does not list, such as an action under a skill's trained actions), so that the main flow after
   * the box on its page is more of that text, is printed inside that heading, which the outline's depth does not describe:
   * it stays there.
   */
  const besideOpen = (
    node: Flat,
    u: Unit,
    at: number,
  ): string[] | undefined => {
    const holds = (l: Level): boolean =>
      l.chapter === true ||
      (l.node !== undefined &&
        under(node, l.node) &&
        stack.find((m) => m.node === l.node) === l);
    const open = stack.find(
      (l) => !holds(l) && l.node !== undefined && l.depth >= node.depth,
    );
    if (open === undefined) return undefined;
    if (
      open.unit.pdfPage !== u.pdfPage &&
      !(open.node?.parent === node.parent && nextSiblingOn(node, u.pdfPage))
    )
      return undefined;
    const last = stack.at(-1);
    if (
      last !== undefined &&
      last !== open &&
      last.positional === true &&
      last.depth > open.depth &&
      textAfterBox(at)
    )
      return undefined;
    return stack
      .filter((l) => holds(l) || l.depth < node.depth)
      .map((l) => l.title);
  };
  const record = (): void =>
    stack.forEach((l, i) => {
      if (l.node)
        opened.set(
          l.node,
          stack.slice(0, i + 1).map((m) => m.title),
        );
    });

  const match = (u: Unit, text: string): Flat | undefined => {
    const k = key(text);
    const open = (f: Flat): boolean =>
      !f.used && f.node.pdfPage === u.pdfPage && f.node.mark !== "sidebar";
    return (
      flat.find((f) => open(f) && f.key === k) ??
      flat.find((f) => open(f) && sameName(f.key, k))
    );
  };

  const hasPrintedUnit = (f: Flat): boolean =>
    (byPage.get(f.node.pdfPage ?? -1) ?? []).some((p) =>
      sameName(f.key, key(p.text)),
    );
  /** The last outline node, in document order, that starts on or before the unit's page (and, on its own page, is already printed or has no printed unit). */
  const positional = (u: Unit): Flat | undefined => {
    let cur: Flat | undefined;
    for (const f of flat) {
      const fp = f.node.pdfPage;
      if (f.node.mark === "sidebar" || fp === undefined || fp > u.pdfPage)
        continue;
      if (fp === u.pdfPage && !f.used && hasPrintedUnit(f)) continue;
      cur = f;
    }
    return cur;
  };
  /** The chapter level and the running levels whose outline node (or the node they stood under) is `f` or an ancestor of it. */
  const ancestry = (f: Flat | undefined): Level[] =>
    stack.filter((l) => {
      if (l.chapter === true) return true;
      for (let n = f; n; n = n.parent) if (n === l.node) return true;
      return false;
    });

  /**
   * `f` and its outline ancestors that are not on the path but print a heading (a unit of the node's own wording on its
   * page) on or before `onPage`, outermost first, as levels in the printed wording. Chapters, nodes whose level a printed
   * heading closed, and nodes whose printed heading is already a level on the path are never included.
   */
  const printedAncestors = (f: Flat | undefined, onPage: number): Level[] => {
    const levels: Level[] = [];
    const onPath = new Set(stack.map((l) => l.node));
    const printedOnPath = new Set(stack.map((l) => l.unit));
    for (let n = f; n && !onPath.has(n) && !isChapter(n); n = n.parent) {
      if (closedByType.has(n)) continue;
      const at = n.node.pdfPage;
      const shown =
        at !== undefined && at <= onPage
          ? (byPage.get(at) ?? []).find((p) =>
              sameName(n.key, key(clean(p.text))),
            )
          : undefined;
      // No style or size: the ancestor's heading may print smaller than its descendants', and only depth closes it.
      if (shown && !printedOnPath.has(shown))
        levels.unshift({
          depth: n.depth,
          title: titleCase(clean(shown.text), n.node.title, keepCaps),
          node: n,
          unit: shown,
        });
    }
    return levels;
  };

  /** Pushes a level after closing the running levels at its depth or deeper. */
  const push = (level: Level): void => {
    while (
      stack.length > 0 &&
      (stack[stack.length - 1] as Level).chapter !== true &&
      (stack[stack.length - 1] as Level).depth >= level.depth
    )
      stack.pop();
    stack.push(level);
  };

  /**
   * On a page whose text is all in Sects, the margin Sects: those other than the main flow's (the Sect with the most
   * text) that lie wholly beside it, left or right, and whose widest unit is at most MARGIN_WIDTH x the main flow's widest.
   */
  const marginSects = (pageUnits: Unit[]): Set<number> => {
    const sects = new Map<
      number,
      { chars: number; widest: number; left: number; right: number }
    >();
    for (const p of pageUnits) {
      if (!p.structPath.includes("Sect")) return new Set();
      if (p.sect === undefined) continue;
      const s = sects.get(p.sect) ?? {
        chars: 0,
        widest: 0,
        left: Infinity,
        right: -Infinity,
      };
      sects.set(p.sect, {
        chars: s.chars + p.text.length,
        widest: Math.max(s.widest, p.bbox[2] - p.bbox[0]),
        left: Math.min(s.left, p.bbox[0]),
        right: Math.max(s.right, p.bbox[2]),
      });
    }
    const main = [...sects.values()].sort((a, b) => b.chars - a.chars)[0];
    if (main === undefined) return new Set();
    const beside = (s: { left: number; right: number }): boolean =>
      s.right <= main.left || s.left >= main.right;
    return new Set(
      [...sects]
        .filter(
          ([, s]) =>
            s !== main && beside(s) && s.widest <= MARGIN_WIDTH * main.widest,
        )
        .map(([n]) => n),
    );
  };

  const order = printedOrder(kept, config.entryTypes);
  /** Whether the first main-flow unit after the box titled at order.units[at] (past it and any box after it) is body text on its page. */
  const textAfterBox = (at: number): boolean => {
    const title = order.units[at] as Unit;
    const inTitleBox = (x: Unit): boolean =>
      order.box.has(x) ||
      (title.sect === undefined
        ? x.structPath.includes("Sect")
        : x.sect === title.sect);
    let j = at + 1;
    while (
      j < order.units.length &&
      (order.units[j] as Unit).pdfPage === title.pdfPage &&
      inTitleBox(order.units[j] as Unit)
    )
      j++;
    const next = order.units[j];
    return (
      next !== undefined &&
      next.pdfPage === title.pdfPage &&
      next.cells === undefined &&
      !DERIVED_ROLES.has(next.role) &&
      !isCandidate(next, body) &&
      !isOutlineTerm(next, body) &&
      parseEntryHeading(next.text, config.entryTypes) === undefined
    );
  };
  /** The main flow's levels where a moved box began. */
  let resume: Level[] | undefined;
  /** The levels open where an ancestry stat box began: the section beside the box resumes at them after it. */
  let besideBox: Level[] | undefined;
  const index = new Map(kept.map((u, i) => [u, i]));
  const printedAt = new Map(order.units.map((u, k) => [u, k]));
  /** Whether a unit is the only one of its numbered Sect on its page, outside the page's main Sect, and set in the face of `like`. */
  const soloSect = (x: Unit | undefined, like: Unit): boolean =>
    x !== undefined &&
    x.pdfPage === like.pdfPage &&
    x.sect !== undefined &&
    x.sect !== mainSectNo &&
    sectUnits.get(x.sect) === 1 &&
    face(x) === face(like);
  /**
   * A name printed on art: a short mixed-case line set larger than the body, no heading, alone in its Sect beside the main flow. Lines
   * of one face in a row are a legend, a line before a box of more lines is that box's title, and a line naming an outline node on its page is a heading.
   */
  const isSoloArt = (u: Unit, i: number): boolean => {
    const text = clean(u.text);
    const next = kept[i + 1];
    const titlesBox =
      next !== undefined &&
      next.pdfPage === u.pdfPage &&
      next.sect !== undefined &&
      next.sect !== mainSectNo &&
      (sectUnits.get(next.sect) ?? 0) > 1;
    return (
      soloSect(u, u) &&
      !soloSect(kept[i - 1], u) &&
      !soloSect(next, u) &&
      !titlesBox &&
      structLevel(u.role) === 0 &&
      !DERIVED_ROLES.has(u.role) &&
      u.cells === undefined &&
      u.size > body &&
      /\p{Ll}/u.test(text) &&
      text.length <= MAX_HEADING &&
      !/[.!?:;,]$/.test(text) &&
      parseEntryHeading(u.text, config.entryTypes) === undefined &&
      !flat.some(
        (f) => f.node.pdfPage === u.pdfPage && sameName(f.key, key(text)),
      )
    );
  };
  /** Each page's first unit in tag order. */
  const firstOnPage = new Map<number, Unit>();
  for (const u of kept)
    if (!firstOnPage.has(u.pdfPage)) firstOnPage.set(u.pdfPage, u);
  /** The page printed after each page that has units. */
  const nextPage = new Map<number, number>();
  const pagesInOrder = [...firstOnPage.keys()];
  pagesInOrder.forEach((p, k) => {
    const q = pagesInOrder[k + 1];
    if (q !== undefined) nextPage.set(p, q);
  });
  for (const [n, u] of order.units.entries()) {
    flushKey(order.units[n - 1]);
    const i = index.get(u) ?? n;
    // A box moved to its printed place ends at the main flow after it, or at the page break: the main flow it was moved
    // before resumes at the levels it had, after any box placed next to it and before a page or chapter change applies.
    const prev = order.units[n - 1];
    const boxEnds =
      prev !== undefined &&
      order.box.has(prev) &&
      (!order.box.has(u) || u.pdfPage !== prev.pdfPage);
    if (boxEnds && (resume !== undefined || order.moved.has(prev))) {
      // An art caption moved into a box leaves that box open (`besideCaption`).
      if (u.sect === undefined || u.sect !== sidebar?.sectNo)
        sidebar = undefined;
      if (resume !== undefined) stack = resume;
      resume = undefined;
    }
    if (u.pdfPage !== page) {
      page = u.pdfPage;
      const pageUnits = byPage.get(page) ?? [];
      body = sizeMode(pageUnits) ?? bookMode;
      bodyFont = bodyFace(pageUnits, body);
      const cands = pageUnits.filter((p) => isCandidate(p, body));
      const first = cands[0];
      const alone = pageUnits.every(
        (p) =>
          p === first || isCandidate(p, body) || p.text.length <= LONE_TEXT,
      );
      lone =
        cands.length === 1 &&
        first !== undefined &&
        structLevel(first.role) === 0 &&
        alone
          ? first
          : undefined;
      sidebar = undefined;
      margins = marginSects(pageUnits);
      sectUnits = new Map();
      for (const p of pageUnits)
        if (p.sect !== undefined)
          sectUnits.set(p.sect, (sectUnits.get(p.sect) ?? 0) + 1);
      const sectChars = new Map<number, number>();
      for (const p of pageUnits)
        if (p.sect !== undefined)
          sectChars.set(p.sect, (sectChars.get(p.sect) ?? 0) + p.text.length);
      mainSectNo = [...sectChars].sort((a, b) => b[1] - a[1])[0]?.[0];
      const sidebarNodes = flat.filter(
        (f) => f.node.mark === "sidebar" && f.node.pdfPage === page,
      );
      boxFaces = new Set(
        pageUnits
          .filter(
            (p) =>
              p.cells === undefined &&
              structLevel(p.role) === 0 &&
              sidebarNodes.some((f) => sameName(f.key, key(clean(p.text)))),
          )
          .map(face),
      );
      // A chapter's level comes from its printed title only: entering a chapter whose title is not printed leaves no level.
      const ch = chapterAt(page);
      if (ch !== chapter) {
        chapter = ch;
        stack = [];
        besideBox = undefined;
      }
      // A sheet page (all map labels) that opens its chapter with no level takes the label naming the chapter as its title.
      const sheetTitle =
        ch &&
        stack.length === 0 &&
        pageUnits.every((p) => p.role === "MapLabel")
          ? pageUnits.find((p) => sameName(ch.key, key(clean(p.text))))
          : undefined;
      if (ch && sheetTitle) {
        ch.used = true;
        stack = [
          {
            depth: ch.depth,
            title: titleCase(clean(sheetTitle.text), ch.node.title, keepCaps),
            node: ch,
            unit: sheetTitle,
            chapter: true,
          },
        ];
      }
    }
    // The levels the main flow had where a moved box begins.
    if (order.starts.has(u) && resume === undefined) resume = [...stack];
    // An ancestry stat box is read under the open regular levels, its minor headings not nesting in the minor section it is
    // printed beside; the levels open before it resume after it.
    if (u.statBox === true && besideBox === undefined) {
      besideBox = [...stack];
      const firstMinor = stack.findIndex((l) => l.minor !== undefined);
      if (firstMinor >= 0) stack = stack.slice(0, firstMinor);
    } else if (u.statBox !== true && besideBox !== undefined) {
      stack = besideBox;
      besideBox = undefined;
    }
    // A margin section's levels end at the next unit of another numbered Sect and at the page break.
    const leftMargin = stack.findIndex(
      (l) =>
        l.margin !== undefined &&
        (l.margin.page !== u.pdfPage ||
          (u.sect !== undefined && l.margin.sect !== u.sect)),
    );
    if (leftMargin >= 0) stack = stack.slice(0, leftMargin);
    const inSect = u.structPath.includes("Sect");
    const { afterMain, runStart, laterSect } = order.tag.get(u) as TagOrder;
    const candidate = isCandidate(u, body) || isOutlineTerm(u, body);
    // A boxed sidebar goes on into the next Sect when that Sect opens with a styled subheading inside the box's width.
    const subhead =
      structLevel(u.role) === 0 &&
      (candidate || isBoxSubheading(u, body)) &&
      /\p{L}{2}/u.test(clean(u.text));
    const within =
      sidebar !== undefined &&
      (u.bbox[1] + u.bbox[3]) / 2 >= sidebar.bottom - BOX_RISE * u.size &&
      (u.bbox[1] + u.bbox[3]) / 2 <= sidebar.top + BOX_RISE * u.size;
    // A box's subheadings are non-structural and never printed larger than its title: a heading that is either is the main flow.
    const overTitle =
      sidebar?.size !== undefined && u.size >= BOX_TITLE_RATIO * sidebar.size;
    const continues =
      sidebar !== undefined &&
      !sidebar.untitled &&
      subhead &&
      !overTitle &&
      u.sect !== undefined &&
      within &&
      u.bbox[0] >= sidebar.left - BOX_SLACK &&
      u.bbox[2] <= sidebar.right + BOX_SLACK;
    // In the box's own Sect (a page's whole column can be one Sect), a heading beyond the box's units, or one that cannot be a box subheading, ends the box.
    const headLike =
      (structLevel(u.role) > 0 || candidate || isBoxSubheading(u, body)) &&
      /\p{L}{2}/u.test(clean(u.text));
    const mainHeading =
      headLike &&
      ((!within && sidebar?.bare !== true) ||
        structLevel(u.role) > 0 ||
        overTitle);
    if (
      sidebar?.sect &&
      !sidebar.page &&
      !sidebar.untitled &&
      u.sect !== undefined &&
      u.sect === sidebar.sectNo &&
      mainHeading
    )
      sidebar = undefined;
    // A line set larger than the body but not a heading may still be an art caption (a stat block's name under its picture).
    const captionSized =
      !candidate &&
      u.cells === undefined &&
      structLevel(u.role) === 0 &&
      !DERIVED_ROLES.has(u.role) &&
      u.size > body &&
      u.text.trim() !== "" &&
      u.text.length <= MAX_HEADING &&
      parseEntryHeading(u.text, config.entryTypes) === undefined;
    const soloArt = !candidate && isSoloArt(u, i);
    const art = (candidate || captionSized) && isCaption(u, i, body);
    // An art caption printed beside the box but placed inside it is no part of the box, which goes on after it.
    const besideCaption =
      (soloArt || art) &&
      sidebar !== undefined &&
      (u.bbox[2] <= sidebar.left || u.bbox[0] >= sidebar.right);
    if (
      sidebar?.sect &&
      !sidebar.page &&
      !besideCaption &&
      (!inSect ||
        (u.sect !== undefined &&
          sidebar.sectNo !== undefined &&
          u.sect !== sidebar.sectNo))
    ) {
      if (inSect && continues && sidebar)
        sidebar = {
          ...sidebar,
          ...(u.sect === undefined ? {} : { sectNo: u.sect }),
        };
      else sidebar = undefined;
    }
    // A box titled like a level on the path, or a heading printed on its page, holding only a numbered key explains a diagram: it opens no level.
    const keyBox = keyBoxes.get(u);
    if (keyBox !== undefined) {
      const k = key(headingText(u.text));
      const pageUnits = byPage.get(u.pdfPage) ?? [];
      const named = pageUnits.find(
        (p) =>
          p !== u &&
          isCandidate(p, body) &&
          sameName(key(headingText(p.text)), k),
      );
      if (stack.some((l) => sameName(key(l.title), k)) || named !== undefined) {
        for (const x of keyBox) keyUnits.add(x);
        // A key read before the heading it names (not yet on the path) explains that heading's section: it goes there, after the heading.
        const later =
          named !== undefined &&
          (printedAt.get(named) ?? -1) > n &&
          !stack.some((l) => sameName(key(l.title), k));
        // A second key naming the same heading joins the captions already held for it.
        if (later && !keyFor.has(named)) keyFor.set(named, []);
        if (later) for (const x of keyBox) heldKey.set(x, named);
      }
    }
    if (keyUnits.has(u)) {
      const held = heldKey.get(u);
      const caption: Placed = {
        ...u,
        role: "Caption",
        caption: true,
        headings: path(),
      };
      // A key line read after its heading's held captions were placed comes out where it is read.
      const waiting = held === undefined ? undefined : keyFor.get(held);
      if (waiting !== undefined) waiting.push(caption);
      else out.push(caption);
      continue;
    }
    if (labels.has(u) || soloArt || art) {
      out.push({
        ...u,
        ...(art ? { text: headingText(u.text) } : {}),
        role: "Caption",
        caption: true,
        headings:
          sidebar && !sidebar.untitled && !besideCaption
            ? [
                ...boxPath(),
                sidebar.title,
                ...(sidebar.sub === undefined ? [] : [sidebar.sub]),
              ]
            : path(),
      });
      continue;
    }

    if (
      sidebar !== undefined &&
      u.sect === sidebar.sectNo &&
      u.role !== "MapLabel"
    ) {
      sidebar.left = Math.min(sidebar.left, u.bbox[0]);
      sidebar.right = Math.max(sidebar.right, u.bbox[2]);
      sidebar.bottom = Math.min(sidebar.bottom, u.bbox[1]);
      sidebar.top = Math.max(sidebar.top, u.bbox[3]);
      sidebar.bare = false;
    }

    // A unit of a derived role is never a sidebar title (a path level), and a map label is never part of a sidebar.
    if (u.role === "MapLabel") {
      out.push({ ...u, headings: path() });
      continue;
    }
    if (!DERIVED_ROLES.has(u.role)) {
      const text = clean(u.text);
      // A structural heading is not the title of an outline sidebar when a plain unit on the page carries that name: the box's title is that unit.
      const boxTitled = (f: Flat): boolean =>
        structLevel(u.role) > 0 &&
        (byPage.get(u.pdfPage) ?? []).some(
          (p) =>
            p !== u &&
            p.cells === undefined &&
            structLevel(p.role) === 0 &&
            sameName(f.key, key(clean(p.text))),
        );
      // A box title printed again on its page, in the same face, after its first box has ended, titles a second box of that name.
      const again = (f: Flat): boolean => {
        const first = titledBy.get(f);
        return (
          !sidebar &&
          first !== undefined &&
          first !== u &&
          first.pdfPage === u.pdfPage &&
          face(first) === face(u)
        );
      };
      const node = flat.find(
        (f) =>
          (!f.used || again(f)) &&
          f.node.mark === "sidebar" &&
          f.node.pdfPage === u.pdfPage &&
          sameName(f.key, key(text)) &&
          !boxTitled(f),
      );
      const fontTitle =
        settings.sidebarTitleFont !== undefined &&
        u.font === settings.sidebarTitleFont &&
        text !== "" &&
        !isSentence(text);
      // On a page all in Sects, a later Sect that opens with a heading, and holds more than that heading, is a box when the
      // heading is in the face of the page's box titles, or has the name of an open level: that box is directly under the level.
      const opensSect =
        runStart &&
        laterSect &&
        candidate &&
        (sectUnits.get(u.sect ?? -1) ?? 0) > 1;
      const faceTitle = opensSect && boxFaces.has(face(u));
      const namesake = stack.findLastIndex((l) =>
        sameName(key(l.title), key(text)),
      );
      const namesakeTitle = opensSect && namesake >= 0;
      const sectTitle =
        runStart &&
        (afterMain || faceTitle || namesakeTitle) &&
        !sidebar &&
        text !== "" &&
        text.length <= MAX_HEADING &&
        !isSentence(text);
      if (
        runStart &&
        afterMain &&
        !sidebar &&
        !sectTitle &&
        !node &&
        !fontTitle
      ) {
        sidebar = {
          title: "",
          sect: true,
          untitled: true,
          left: u.bbox[0],
          right: u.bbox[2],
          bottom: u.bbox[1],
          top: u.bbox[3],
          ...(u.sect === undefined ? {} : { sectNo: u.sect }),
        };
      } else if (node || fontTitle || sectTitle) {
        if (node) {
          node.used = true;
          if (!titledBy.has(node)) titledBy.set(node, u);
        }
        const title = titleCase(text, node?.node.title, keepCaps);
        // A box found by its face whose outline node sits under a level printed earlier is placed under that level.
        const home =
          node || fontTitle || afterMain
            ? undefined
            : flat.find(
                (f) =>
                  f.node.mark !== "sidebar" &&
                  f.node.pdfPage === u.pdfPage &&
                  sameName(f.key, key(text)),
              );
        // A box that opens its page (its first unit in tag order), titled across the page's columns (over the middle of the page's
        // text), and whose outline node holds every outline node starting there, fills the page: its Sects run to the page break.
        const pageUnits = byPage.get(u.pdfPage) ?? [];
        const middle =
          (Math.min(...pageUnits.map((p) => p.bbox[0])) +
            Math.max(...pageUnits.map((p) => p.bbox[2]))) /
          2;
        const fills =
          node !== undefined &&
          firstOnPage.get(u.pdfPage) === u &&
          u.bbox[0] < middle &&
          u.bbox[2] > middle &&
          flat.every(
            (f) => f.node.pdfPage !== u.pdfPage || f === node || under(f, node),
          );
        // It sits beside its outline parent only when that section has ended: the next page opens with a heading of an outline
        // node at the parent's depth or shallower. A section whose text runs on over the page holds the box.
        const next = nextPage.get(u.pdfPage);
        const first = next === undefined ? undefined : firstOnPage.get(next);
        const ended =
          first !== undefined &&
          node?.parent !== undefined &&
          flat.some(
            (f) =>
              f.node.pdfPage === first.pdfPage &&
              f.node.mark !== "sidebar" &&
              f.depth <= (node.parent as Flat).depth &&
              sameName(f.key, key(clean(first.text))),
          );
        const beside =
          fills && ended && node.parent !== undefined
            ? opened.get(node.parent)?.slice(0, -1)
            : undefined;
        const base =
          namesakeTitle && !node
            ? path().slice(0, namesake + 1)
            : home?.parent === undefined
              ? (beside ??
                (node === undefined ? undefined : besideOpen(node, u, n)))
              : opened.get(home.parent);
        sidebar = {
          title,
          size: u.size,
          sect: inSect,
          bare: true,
          left: u.bbox[0],
          right: u.bbox[2],
          bottom: u.bbox[1],
          top: u.bbox[3],
          ...(u.sect === undefined ? {} : { sectNo: u.sect }),
          ...(base === undefined ? {} : { base }),
          ...(fills ? { page: true } : {}),
        };
        out.push({
          ...u,
          headings: [...boxPath(), title],
          sidebar: title,
          heading: {
            level: boxPath().length + 1,
            source: node ? "outline" : "sidebar",
          },
        });
        continue;
      }
      if (sidebar && !sidebar.sect && candidate) sidebar = undefined;
    }
    if (sidebar?.untitled) {
      out.push({
        ...u,
        headings: path(),
        needsReview: [...(u.needsReview ?? []), "sidebar-untitled"],
      });
      continue;
    }
    if (sidebar) {
      // Inside a boxed sidebar a heading is a level under the sidebar's title; the text after it keeps the sidebar.
      if (subhead && sidebar.sect) {
        sidebar.sub = titleCase(clean(u.text), undefined, keepCaps);
        out.push({
          ...u,
          headings: [...boxPath(), sidebar.title, sidebar.sub],
          sidebar: sidebar.title,
          heading: { level: boxPath().length + 2, source: "sidebar" },
        });
        continue;
      }
      out.push({
        ...u,
        headings:
          sidebar.sub === undefined
            ? [...boxPath(), sidebar.title]
            : [...boxPath(), sidebar.title, sidebar.sub],
        sidebar: sidebar.title,
      });
      continue;
    }

    // A printed level divider ("5TH LEVEL") in a heading face is a level of its own that the next divider, or a section above, closes.
    if (
      !candidate &&
      LEVEL_LINE.test(clean(u.text)) &&
      u.cells === undefined &&
      structLevel(u.role) === 0 &&
      !DERIVED_ROLES.has(u.role) &&
      u.font !== bodyFont
    ) {
      const [, n = "", suffix = ""] = LEVEL_LINE.exec(clean(u.text)) ?? [];
      // A divider closes an earlier divider, and a subheading set in its own typeface and smaller than the level it sits under (a "Lineages" band): it is that band's sibling.
      // The book's title level and the section under it are never closed this way.
      const sub = (l: Level | undefined, up: Level | undefined): boolean =>
        l?.font === u.font &&
        l.size !== undefined &&
        up?.size !== undefined &&
        l.size < up.size;
      while (
        stack.at(-1)?.chapter !== true &&
        (stack.at(-1)?.printedLevel === true ||
          (stack.length > 2 && sub(stack.at(-1), stack.at(-2))))
      )
        stack.pop();
      const above = stack.at(-1);
      const cur = above?.node ?? positional(u);
      stack.push({
        depth: above === undefined ? 0 : above.depth + 1,
        title: `${n}${suffix.toLowerCase()} Level`,
        unit: u,
        printedLevel: true,
        ...(cur === undefined ? {} : { node: cur }),
      });
      out.push({
        ...u,
        headings: path(),
        heading: { level: stack.length, source: "styled" },
      });
      continue;
    }
    // A struct heading of digits alone (an HP value set large atop an ancestry's stat panel) opens no level, but its type still closes the levels it is set larger than.
    if (structLevel(u.role) > 0 && !hasLetter(u.text)) {
      const closed = stack.findIndex(
        (l) =>
          l.chapter !== true &&
          l.size !== undefined &&
          u.size >= LARGER * l.size,
      );
      if (closed >= 0) {
        for (const l of stack.slice(closed))
          if (l.node) closedByType.add(l.node);
        stack = stack.slice(0, closed);
      }
    }
    if (!candidate) {
      // A heading whose section holds only tables titles those tables and opens no level over the entries printed after them:
      // they take the path open where that heading was read.
      if (
        u.cells === undefined &&
        parseEntryHeading(u.text, config.entryTypes) !== undefined &&
        (structLevel(u.role) > 0 || isStyledHeading(u, body, styledFonts))
      ) {
        for (
          let top = stack.at(-1);
          top !== undefined && top.chapter !== true && top.content === "tables";
          top = stack.at(-1)
        )
          stack = top.before ?? stack.slice(0, -1);
      }
      const last = stack.at(-1);
      if (last !== undefined && last.content !== "text")
        last.content = u.cells === undefined ? "text" : "tables";
      out.push({ ...u, headings: path() });
      continue;
    }

    const before = [...stack];
    const printed = headingText(u.text);
    const labelText = withoutGlyphs(printed);
    const text = labelText.replace(CHAPTER_LABEL, " ").trim() || labelText;
    const actions = glyphTokens(printed);
    const chapterNode =
      u === lone
        ? flat.find(
            (f) => !f.used && isChapter(f) && f.node.pdfPage === u.pdfPage,
          )
        : undefined;
    const hit = titleUnits.get(u) ?? match(u, text) ?? chapterNode;
    // A styled title at an outline node beside a rooted appendix (the node it matches, else the one it stands at) is a top level of its own.
    const at = hit ?? positional(u);
    const besideAppendix =
      at !== undefined &&
      !isChapter(at) &&
      structLevel(u.role) === 0 &&
      stack.some(
        (l) =>
          l.chapter === true &&
          l.node !== undefined &&
          l.node !== at &&
          l.node.parent === at.parent &&
          !isChapter(l.node),
      );
    const rooted =
      besideAppendix ||
      (u === lone &&
        ((hit !== undefined && isChapter(hit)) ||
          /\b(CHAPTER|APPENDIX)\b/i.test(labelText))) ||
      (structLevel(u.role) === 0 && /\bAPPENDIX\b/i.test(text));
    let depth: number;
    let anchor: Flat | undefined;
    let source: "outline" | "struct" | "styled";
    const cased = titleCase(text, hit?.node.title, keepCaps);
    const title = classFeature(cased)?.name ?? cased;
    // A minor heading with no outline node nests under the open level, closing only open minor headings of its own tier or lower.
    if (u.minor !== undefined && hit === undefined) {
      const rank = MINOR_RANK[u.minor];
      // A section also closes a smaller regular heading placed by position (a "Notable Members" list it follows), never a chapter or an outline level.
      const closes = (l: Level): boolean =>
        l.minor !== undefined
          ? MINOR_RANK[l.minor] <= rank
          : u.minor === "section" &&
            l.chapter !== true &&
            l.positional === true &&
            l.size !== undefined &&
            (l.peak ?? l.size) < MINOR_SECTION_CLOSES * u.size;
      const from = stack.findIndex(closes);
      if (from >= 0) stack = stack.slice(0, from);
      const above = stack.at(-1);
      stack.push({
        depth: above === undefined ? 0 : above.depth + 1,
        title,
        unit: u,
        minor: u.minor,
      });
      out.push({
        ...u,
        text: printed === clean(u.text) ? u.text : printed,
        ...(actions.length > 0 ? { actions } : {}),
        headings: path(),
        heading: { level: stack.length, source: "styled" },
      });
      continue;
    }
    // A chapter's title is its own outline node's heading, or that of a child of the chapter's name printed before the chapter has a level.
    const parent = hit?.parent;
    const titled =
      hit && isChapter(hit)
        ? hit
        : parent &&
            isChapter(parent) &&
            sameName(parent.key, hit?.key ?? "") &&
            !stack.some((l) => l.chapter === true && l.node === parent)
          ? parent
          : undefined;
    if (hit && titled) {
      hit.used = true;
      chapter = titled;
      stack = [
        { depth: titled.depth, title, node: titled, unit: u, chapter: true },
      ];
      record();
      out.push({
        ...u,
        ...(actions.length > 0 ? { actions } : {}),
        headings: path(),
        heading: { level: 1, source: "outline" },
      });
      continue;
    }
    // A heading with no outline node in a margin Sect, set smaller than a heading open in that Sect, is a subheading of it.
    // Strictly smaller, with no tolerance: headings of one style carry the same size exactly, so siblings never nest,
    // and a subheading's style is set clearly smaller (about 0.83 x its title).
    const marginHead =
      hit === undefined &&
      !rooted &&
      u.sect !== undefined &&
      margins.has(u.sect)
        ? before.findLast(
            (l) =>
              l.margin?.page === u.pdfPage &&
              l.margin.sect === u.sect &&
              l.size !== undefined &&
              u.size < l.size,
          )
        : undefined;
    if (hit) {
      hit.used = true;
      depth = hit.depth;
      source = "outline";
      stack = rooted ? [] : ancestry(hit);
      if (!rooted)
        for (const a of printedAncestors(hit.parent, u.pdfPage)) push(a);
      anchor = hit;
    } else if (marginHead) {
      depth = marginHead.depth + 1;
      anchor = marginHead.node;
      source = structLevel(u.role) > 0 ? "struct" : "styled";
      stack = before.slice(0, before.indexOf(marginHead) + 1);
    } else {
      const cur = positional(u);
      depth = cur ? cur.depth + 1 : 0;
      anchor = cur;
      source = structLevel(u.role) > 0 ? "struct" : "styled";
      stack = rooted ? [] : ancestry(cur);
      if (rooted) depth = 0;
      else for (const a of printedAncestors(cur, u.pdfPage)) push(a);
    }
    const style = `${u.role}|${u.font}|${u.size}`;
    // The same printed heading reached twice (an outline ancestor's heading placed before its own unit) takes that level;
    // a heading printed again below a level of the same name is its own level.
    const repeated = stack.findIndex(
      (l) =>
        key(l.title) === key(title) &&
        (l.unit === u || (hit !== undefined && l.node === hit)),
    );
    if (repeated >= 0) {
      const at = stack[repeated] as Level;
      stack = stack.slice(0, repeated + 1);
      if (hit && at.chapter !== true)
        stack[repeated] = { ...at, node: hit, depth: hit.depth };
      record();
      out.push({
        ...u,
        text: printed === clean(u.text) ? u.text : printed,
        ...(actions.length > 0 ? { actions } : {}),
        headings: path(),
        heading: { level: stack.length, source },
      });
      continue;
    }
    // The levels on top of the path that hold only tables title those tables.
    const titling = before.slice(
      before.findLastIndex((l) => l.content !== "tables") + 1,
    );
    // Set larger at any ratio, a struct heading closes a level of a lower tag or one that only titles tables. A heading in a margin
    // Sect closes a level outside that Sect by its style or a clearly larger size only; an open margin level is always of its Sect.
    const byTag = (l: Level): boolean =>
      u.size > (l.size ?? Infinity) &&
      (outranks(u, l.unit) ||
        (structLevel(u.role) > 0 && titling.includes(l))) &&
      (u.sect === undefined || !margins.has(u.sect) || l.margin !== undefined);
    const closed = stack.findIndex(
      (l) =>
        l.chapter !== true &&
        (l.style === style ||
          (l.size !== undefined && u.size >= LARGER * l.size) ||
          byTag(l)),
    );
    if (closed >= 0) {
      // In place of a title over tables at the outline node it was placed under, it takes that title's depth.
      const top = stack[closed] as Level;
      if (hit === undefined && top.node === anchor && titling.includes(top))
        depth = top.depth;
      for (const l of stack.slice(closed)) if (l.node) closedByType.add(l.node);
      stack = stack.slice(0, closed);
    }
    while (
      stack.length > 0 &&
      (stack[stack.length - 1] as Level).chapter !== true &&
      (stack[stack.length - 1] as Level).depth >= depth
    )
      stack.pop();
    const level: Level = {
      depth,
      title,
      unit: u,
      style,
      size: u.size,
      font: u.font,
      before,
    };
    if (anchor) level.node = anchor;
    if (hit === undefined) level.positional = true;
    if (u.peakSize !== undefined) level.peak = u.peakSize;
    if (rooted) level.chapter = true;
    if (u.sect !== undefined && margins.has(u.sect))
      level.margin = { page: u.pdfPage, sect: u.sect };
    stack.push(level);
    record();
    out.push({
      ...u,
      text: printed === clean(u.text) ? u.text : printed,
      ...(actions.length > 0 ? { actions } : {}),
      headings: path(),
      heading: { level: stack.length, source },
    });
  }
  flushKey(order.units.at(-1));
  return out;
}
