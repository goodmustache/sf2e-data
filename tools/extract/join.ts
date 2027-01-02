// SPDX-License-Identifier: Apache-2.0
import { unionBbox } from "./geometry.ts";
import type {
  ProfileSettings,
  RawPage,
  StructNode,
  TextItem,
  Unit,
} from "./types.ts";

const LEAF_ROLES = new Set([
  "P",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "LI",
  "Lbl",
  "LBody",
  "Caption",
  "TOCI",
]);
const INLINE_ROLES = new Set(["Span", "Em", "Strong", "Link", "NonStruct"]);

/**
 * The glyph font leaves zero-width residue beside an icon: a character at a time ("[", "o", "n" ...) with spaces
 * between, the icon itself being the next whole-token item at that x. Of its items, one holding only spaces stays
 * (U+0008 is a space in this font); any other under RESIDUE_WIDTH wide goes, and a wider one keeps only its whole
 * tokens and spaces.
 */
const RESIDUE_WIDTH = 0.2;
const TOKEN_OR_SPACES =
  /\[(?:one-action|two-actions|three-actions|reaction|free-action)\]| +/gi;
function dropGlyphResidue(items: TextItem[], glyphFont: string): TextItem[] {
  const out: TextItem[] = [];
  for (const item of items) {
    if (item.font !== glyphFont) {
      out.push(item);
      continue;
    }
    const spaced = item.str.replaceAll("\u0008", " ");
    const spacesOnly = /^ +$/.test(spaced);
    if (!spacesOnly && item.w < RESIDUE_WIDTH) continue;
    const str = spaced.match(TOKEN_OR_SPACES)?.join("") ?? "";
    if (str !== "") out.push({ ...item, str });
  }
  return out;
}

/** The separator a line end adds after `text` [EXTRACT-009]: one space, or none after a hyphen or dash. */
export const eolSeparator = (text: string): string =>
  /[-–—]$/.test(text) ? "" : " ";

/** The least width, in sizes, at which an item of control characters only is a space (a fallback font's space glyph). */
const CONTROL_SPACE_WIDTH = 0.2;

/** An item's text without control characters, or a space for a wide item of nothing else. */
const itemText = (item: TextItem): string =>
  /^\p{Cc}+$/u.test(item.str) && item.w >= CONTROL_SPACE_WIDTH * item.size
    ? " "
    : item.str.replace(/\p{Cc}/gu, "");

/**
 * Whether `b` starts a new line away from `a`. pdfjs can put the `hasEOL` between two columns on a header or footer
 * item that is dropped. A raised mark also sits on another baseline, but its size differs.
 */
const jumpsLine = (a: TextItem, b: TextItem): boolean =>
  a.size === b.size &&
  Math.abs(b.y - a.y) > 2 &&
  Math.abs(b.x - (a.x + a.w)) > 0.5 * b.size;

/**
 * Joins items in order [EXTRACT-009]: no separator between items; `" "` items are kept;
 * `hasEOL`, or a line jump with no space at it, adds one space unless the text so far ends in `-`, `–` or `—` (no dehyphenation);
 * a hyphen before "and " or "or " gets a space; kerning spaces inside brackets and before a comma are dropped;
 * control characters are stripped; NFKC applies to U+FB00-U+FB06 only; runs of spaces collapse and the result is trimmed.
 *
 * Known limits, left as they are because no safe rule tells them from text that is right:
 * - A letter-spaced word stays split ("l a m p"): pdfjs adds the spaces, and real single letters look the same.
 * - A drop cap that is a word of its own ("A") can lose the space after it: its geometry is that of a split word.
 * - A space glyph that a negative kern hides inside one item is lost.
 * - A raised mark (a footnote letter or digit, a trademark sign) stays against its word, as printed: set apart, a
 *   footnote number would read as a value.
 */
export function joinItems(
  items: TextItem[],
  settings: ProfileSettings,
): string {
  let text = "";
  let last: TextItem | undefined;
  for (const item of settings.glyphFont === undefined
    ? items
    : dropGlyphResidue(items, settings.glyphFont)) {
    const str = itemText(item);
    if (str.trim() !== "") {
      if (
        last &&
        !/\s$/.test(text) &&
        !/^\s/.test(str) &&
        jumpsLine(last, item)
      )
        text += eolSeparator(text);
      last = item;
    }
    text += str;
    if (item.hasEOL) text += eolSeparator(text);
  }
  return text
    .replace(/[\uFB00-\uFB06]/g, (c) => c.normalize("NFKC"))
    .replace(
      /\[(?:one-action|two-actions|three-actions|reaction|free-action)\]/gi,
      (t) => t.toLowerCase(),
    )
    .replace(
      /([\p{L}\p{N}])(\[(?:one-action|two-actions|three-actions|reaction|free-action)\])/gu,
      "$1 $2",
    )
    .replace(/ {2,}/g, " ")
    .replace(/(?<=\() (?=[\p{L}\p{N}])/gu, "")
    .replace(/(?<=[\p{L}\p{N}]) (?=[,)])/gu, "")
    .replace(/(?<=\p{L}-)(?=(?:and|or) )/gu, " ")
    .trim();
}

function firstVisible(items: TextItem[]): TextItem | undefined {
  return items.find((i) => i.str.trim() !== "") ?? items[0];
}

function allMcids(node: StructNode, into: Set<number>): void {
  for (const m of node.mcids) into.add(m);
  for (const c of node.children) allMcids(c, into);
}

/**
 * Whether a struct walk descends into `child` for structure (units, tables). An inline child
 * (Span, Em, Strong, Link, and a NonStruct wrapper with no block child) never is, at any depth: its text, including any Table under it, belongs
 * to the enclosing leaf or to an inline run. `joinPage` and `pageTables` both use this rule.
 */
export function isStructChild(child: StructNode): boolean {
  if (!INLINE_ROLES.has(child.role)) return true;
  return child.role === "NonStruct" && child.children.some(isStructChild);
}

/** A node's own MCIDs and child elements in /K order. */
export function kidsInOrder(
  node: StructNode,
): ({ mcid: number } | { child: StructNode })[] {
  const out: ({ mcid: number } | { child: StructNode })[] = [];
  let m = 0;
  for (let c = 0; c <= node.children.length; c++) {
    while (m < node.mcids.length && (node.mcidAt?.[m] ?? 0) <= c)
      out.push({ mcid: node.mcids[m++] as number });
    if (c < node.children.length)
      out.push({ child: node.children[c] as StructNode });
  }
  return out;
}

/** The children a struct walk descends into for structure (see `isStructChild`). */
export function walkChildren(node: StructNode): StructNode[] {
  return node.children.filter(isStructChild);
}

/**
 * MCIDs of `node` and of its inline descendants, in document order. A Table under an inline child
 * is inline content: its cells' MCIDs are included (and it gets no placeholder).
 */
export function inlineMcids(
  node: StructNode,
  into: number[],
  inInline = false,
): void {
  for (const k of kidsInOrder(node)) {
    if ("mcid" in k) into.push(k.mcid);
    else if (!isStructChild(k.child)) inlineMcids(k.child, into, true);
    else if (inInline && k.child.role === "Table") allMcidList(k.child, into);
  }
}

function allMcidList(node: StructNode, into: number[]): void {
  for (const k of kidsInOrder(node)) {
    if ("mcid" in k) into.push(k.mcid);
    else allMcidList(k.child, into);
  }
}

const isBlank = (i: TextItem): boolean => i.str.trim() === "";

/**
 * Collects a struct leaf's items, run by run (one run per MCID, in order). Runs join with no
 * separator, but pdfjs starts runs with a `" "` item (or an empty `hasEOL` item), and real books
 * start a new MCID at each style run, which is usually a word boundary. A run's leading blank
 * items are kept (they are the word separator) unless they add nothing: the text so far already
 * ends in a space or in a `hasEOL`, there is no text yet, or the previous run's last visible item
 * and this run's first visible item sit on one line (|dy| <= 2) with a gap under 0.07 x the font
 * size (a mid-word split such as "tink|ered").
 */
function itemsOfMcids(
  mcids: number[],
  byMcid: Map<number, TextItem[]>,
): TextItem[] {
  const out: TextItem[] = [];
  for (const m of mcids) {
    const run = byMcid.get(m) ?? [];
    let start = 0;
    while (start < run.length && isBlank(run[start] as TextItem)) start++;
    const next = run[start];
    const last = out[out.length - 1];
    const prev = [...out].reverse().find((i) => !isBlank(i));
    let drop =
      start > 0 &&
      (last === undefined ||
        prev === undefined ||
        last.hasEOL ||
        last.str.endsWith(" "));
    if (!drop && start > 0 && prev && next) {
      const gap = next.x - (prev.x + prev.w);
      drop = Math.abs(next.y - prev.y) <= 2 && gap < 0.07 * next.size;
    }
    out.push(...(drop ? run.slice(start) : run));
  }
  return out;
}

export interface JoinOptions {
  /** Join consecutive untagged lines of one column, font and size at a tight pitch into one paragraph [EXTRACT-008]. */
  joinLoose?: boolean;
}

/** A style suffix after `-` or `,`: a weight (Regular, Roman, Semibold, Bold), a slant (Italic, It, Oblique), or a weight then a slant. */
const STYLE =
  /[-,](?:Regular|Roman|Semibold|Bold|Italic|It|Oblique|(?:Semibold|Bold)(?:Italic|It|Oblique))$/i;
/** A font name without its subset prefix. */
const unprefixed = (font: string): string => font.replace(/^[A-Z]{6}\+/, "");
/** A font name without its subset prefix and its style suffix: the face's family. */
const family = (font: string): string => unprefixed(font).replace(STYLE, "");
/** Whether a font's style suffix is a bold weight (Semibold or Bold, with or without a slant). */
export const isBold = (font: string): boolean =>
  /bold/i.test(STYLE.exec(unprefixed(font))?.[0] ?? "");

/** Whether an item is a proficiency rank set in bold, as it opens a line of a sample-task list. */
const isRankWord = (i: TextItem): boolean =>
  isBold(i.font) &&
  /^(?:Untrained|Trained|Expert|Master|Legendary)$/.test(i.str.trim());

/**
 * The items of a paragraph, in parts [EXTRACT-049]: the PDF can tag two rank lines as one paragraph, so in one that
 * opens with a bold rank word, each later line that opens with one starts a part. Blank items between two parts are
 * dropped: they hold no text and would stretch a part's box.
 */
function rankParts(items: TextItem[]): TextItem[][] {
  let prev = items[0]; // visible: `itemsOfMcids` drops leading blanks
  if (prev === undefined || !isRankWord(prev)) return [items];
  let part: TextItem[] = [];
  const parts = [part];
  for (const item of items) {
    if (isRankWord(item) && Math.abs(item.y - prev.y) > 2) {
      while (isBlank(part[part.length - 1] as TextItem)) part.pop();
      part = [];
      parts.push(part);
    }
    part.push(item);
    if (!isBlank(item)) prev = item;
  }
  return parts;
}

/** Whether a line ends a sentence (closing quotes and brackets after the stop count). */
const endsSentence = (line: TextItem[]): boolean =>
  /[.!?:]["'”’)\]]*$/.test(
    line
      .map((i) => i.str)
      .join("")
      .trimEnd(),
  );

/** The widest line pitch, in sizes, between two untagged lines of one paragraph. */
const LOOSE_PITCH = 1.5;

/**
 * Walks `page.struct` in order and joins `kept` items into one Unit per leaf-text role
 * [EXTRACT-008, EXTRACT-009], or one per rank line of a "P" [EXTRACT-049]. `Table` subtrees become `{ role: "Table", text: "" }` placeholders in
 * order. A non-leaf node with its own MCIDs emits one Unit with its role before its children's; a run of consecutive inline children (Span, Em, Strong, Link) under a non-leaf node is one `P` Unit. Kept items whose MCID is absent from the struct tree become `noMcid` Units, one per line,
 * appended after the struct Units; their role is "P" and their `structPath` is empty.
 */
export function joinPage(
  page: RawPage,
  kept: TextItem[],
  settings: ProfileSettings,
  options: JoinOptions = {},
): Unit[] {
  const byMcid = new Map<number, TextItem[]>();
  const loose: TextItem[] = [];
  const claimed = new Set<number>();
  if (page.struct) allMcids(page.struct, claimed);
  for (const item of kept) {
    if (item.mcid !== undefined && claimed.has(item.mcid)) {
      const list = byMcid.get(item.mcid) ?? [];
      list.push(item);
      byMcid.set(item.mcid, list);
    } else loose.push(item);
  }

  const units: Unit[] = [];
  const make = (
    role: string,
    structPath: string[],
    items: TextItem[],
    sect?: number,
  ): Unit => {
    const first = firstVisible(items);
    return {
      ...(sect === undefined ? {} : { sect }),
      pdfPage: page.pdfPage,
      role,
      structPath,
      text: joinItems(items, settings),
      font: first?.font ?? "",
      size: first?.size ?? 0,
      bbox: unionBbox(items),
    };
  };

  /** A leaf's block children before its first own text (a trait table atop its paragraph): they are read before it. */
  const leadingBlocks = (node: StructNode): StructNode[] => {
    const lead: StructNode[] = [];
    for (const k of kidsInOrder(node)) {
      if ("child" in k && isStructChild(k.child)) {
        lead.push(k.child);
        continue;
      }
      const own: number[] = [];
      if ("mcid" in k) own.push(k.mcid);
      else inlineMcids(k.child, own, true);
      if (joinItems(itemsOfMcids(own, byMcid), settings) !== "") break;
    }
    return lead;
  };

  let sects = 0;
  const walk = (node: StructNode, path: string[], enclosing?: number): void => {
    const sect = node.role === "Sect" ? ++sects : enclosing;
    if (node.role === "Table") {
      const m = new Set<number>();
      allMcids(node, m);
      units.push({
        ...make("Table", path, itemsOfMcids([...m], byMcid), enclosing),
        text: "",
      });
      return;
    }
    const childPath = [...path, node.role];
    if (LEAF_ROLES.has(node.role)) {
      const mcids: number[] = [];
      inlineMcids(node, mcids);
      const items = itemsOfMcids(mcids, byMcid);
      const parts = node.role === "P" ? rankParts(items) : [items];
      const lead = leadingBlocks(node);
      for (const c of lead) walk(c, childPath, sect);
      for (const part of parts) {
        const unit = make(node.role, path, part, sect);
        if (unit.text !== "") units.push(unit);
      }
      for (const c of walkChildren(node).slice(lead.length))
        walk(c, childPath, sect);
      return;
    }
    // Own MCIDs and consecutive inline children, in /K order, form one run; a structural child ends it.
    // A run holding own MCIDs keeps the node's role, an all-inline run is a "P".
    let run: number[] = [];
    let ownRun = false;
    const flush = (): void => {
      if (run.length === 0) return;
      const unit = ownRun
        ? make(node.role, path, itemsOfMcids(run, byMcid), sect)
        : make("P", childPath, itemsOfMcids(run, byMcid), sect);
      if (unit.text !== "") units.push(unit);
      run = [];
      ownRun = false;
    };
    for (const k of kidsInOrder(node)) {
      if ("mcid" in k) {
        run.push(k.mcid);
        ownRun = true;
      } else if (isStructChild(k.child)) {
        flush();
        walk(k.child, childPath, sect);
      } else inlineMcids(k.child, run, true);
    }
    flush();
  };
  if (page.struct) walk(page.struct, []);

  units.push(...looseUnits(page, loose, make, options.joinLoose === true));
  return units;
}

/** Items grouped into columns by x: a new column starts where sorted x jumps by over 25% of the page width. */
function columnsOf(items: TextItem[], width: number): TextItem[][] {
  const sorted = [...items].sort((a, b) => a.x - b.x);
  const columns: TextItem[][] = [];
  let prevX = -Infinity;
  for (const i of sorted) {
    if (columns.length === 0 || i.x - prevX > 0.25 * width) columns.push([]);
    (columns[columns.length - 1] as TextItem[]).push(i);
    prevX = i.x;
  }
  return columns;
}

/** One line's items in x order, with a synthetic space where the gap is at least 0.15 x size. */
function withGaps(line: TextItem[]): TextItem[] {
  const out: TextItem[] = [];
  for (const i of line) {
    const prev = out[out.length - 1];
    if (
      prev &&
      !prev.str.endsWith(" ") &&
      !i.str.startsWith(" ") &&
      i.x - (prev.x + prev.w) >= 0.15 * i.size
    ) {
      out.push({ ...i, str: " ", w: 0, hasEOL: false });
    }
    out.push(i);
  }
  return out;
}

function looseUnits(
  page: RawPage,
  loose: TextItem[],
  make: (role: string, structPath: string[], items: TextItem[]) => Unit,
  joinLoose: boolean,
): Unit[] {
  const out: Unit[] = [];
  for (const col of columnsOf(loose, page.width)) {
    col.sort((a, b) => b.y - a.y);
    const lines: TextItem[][] = [];
    for (const i of col) {
      const line = lines[lines.length - 1];
      if (line && Math.abs((line[0] as TextItem).y - i.y) <= 2) line.push(i);
      else lines.push([i]);
    }
    for (const line of lines) line.sort((a, b) => a.x - b.x);
    const emit = (items: TextItem[]): void => {
      const unit = make("P", [], items);
      unit.noMcid = true;
      if (unit.text !== "") out.push(unit);
    };
    // A paragraph is a run of lines in one font and size whose baselines sit at most LOOSE_PITCH sizes apart.
    let para: TextItem[] = [];
    let prev: TextItem[] | undefined;
    for (const line of lines) {
      const head = firstVisible(line) as TextItem;
      const before = prev === undefined ? undefined : firstVisible(prev);
      // A paragraph set wholly in a bold weight so far is a heading on its own lines: it takes no line of another style.
      const boldLead =
        para.length > 0 &&
        para.every((i) => i.str.trim() === "" || isBold(i.font));
      const joins =
        joinLoose &&
        prev !== undefined &&
        before !== undefined &&
        (head.font === before.font ||
          (family(head.font) === family(before.font) &&
            !endsSentence(prev) &&
            !boldLead)) &&
        head.size === before.size &&
        before.y - head.y <= LOOSE_PITCH * head.size;
      if (!joins && para.length > 0) {
        emit(para);
        para = [];
      }
      const gapped = withGaps(line);
      if (joins && para.length > 0) {
        const last = para[para.length - 1] as TextItem;
        para[para.length - 1] = { ...last, hasEOL: true };
      }
      para.push(...gapped);
      prev = line;
    }
    if (para.length > 0) emit(para);
  }
  return out;
}

/**
 * Merges a drop cap into its paragraph: a P of one or two capitals followed by a P that starts
 * lowercase becomes one P (`"T" + "he lamp"` → `"The lamp"`) with the second's font, size and path
 * and the union of both boxes [EXTRACT-009].
 */
export function mergeDropCaps(units: Unit[]): Unit[] {
  const out: Unit[] = [];
  for (let i = 0; i < units.length; i++) {
    const cur = units[i] as Unit;
    const next = units[i + 1];
    if (
      next &&
      cur.role === "P" &&
      next.role === "P" &&
      cur.pdfPage === next.pdfPage &&
      /^\p{Lu}{1,2}$/u.test(cur.text) &&
      /^\p{Ll}/u.test(next.text)
    ) {
      out.push({
        ...next,
        text: cur.text + next.text,
        bbox: [
          Math.min(cur.bbox[0], next.bbox[0]),
          Math.min(cur.bbox[1], next.bbox[1]),
          Math.max(cur.bbox[2], next.bbox[2]),
          Math.max(cur.bbox[3], next.bbox[3]),
        ],
      });
      i++;
    } else out.push(cur);
  }
  return out;
}
