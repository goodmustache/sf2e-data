// SPDX-License-Identifier: Apache-2.0
import { unionBbox } from "./geometry.ts";
import { inlineMcids, joinItems, kidsInOrder, walkChildren } from "./join.ts";
import type {
  Bbox,
  ProfileSettings,
  RawPage,
  StructNode,
  TextItem,
  Unit,
} from "./types.ts";

function allMcids(node: StructNode, into: number[]): void {
  for (const k of kidsInOrder(node)) {
    if ("mcid" in k) into.push(k.mcid);
    else allMcids(k.child, into);
  }
}

const TRAIT_CELL = /^[\p{Lu}\p{N}'’-]+(?: [\p{Lu}\p{N}'’-]+){0,2}$/u;

const TRAIT_TOKEN = /^[\p{Lu}\p{N}'’-]+$/u;

/** Text of a paragraph's inline siblings that reads as trait cells: every token is uppercase. */
function isTraitText(text: string): boolean {
  return (
    text !== "" &&
    text
      .trim()
      .split(/ +/)
      .every((t) => TRAIT_TOKEN.test(t) && /\p{Lu}/u.test(t))
  );
}

function isTraitRow(cells: string[]): boolean {
  return (
    cells.length > 0 &&
    cells.every((c) => TRAIT_CELL.test(c) && /\p{Lu}/u.test(c))
  );
}

const sameRow = (a: string[] | undefined, b: string[] | undefined): boolean =>
  a !== undefined &&
  b !== undefined &&
  a.length === b.length &&
  a.every((c, i) => c === b[i]);

interface Row {
  cells: string[];
  allTh: boolean;
}

/**
 * One Unit per `Table` struct node of `page`, in the order `joinPage` emits its placeholders
 * [EXTRACT-014]. Rows come from `TR` with `TH`/`TD` children; cell text is `joinItems` over the
 * kept items of the cell's MCIDs. A row is kept only if at least one of its MCIDs has a kept item
 * on this page (split tables list the other page's rows as empty ghosts). A row of one cell in a
 * table that has wider rows is a banner (`bannerRows`); leading all-`TH` rows are `headerRows`, and
 * a later run of rows equal to them (the header reprinted at a column break) is dropped.
 * A one-row table whose every cell is 1-3 uppercase words, or that is nested in a `P`, becomes
 * `{ role: "TraitLine", text }` with the cells joined by a space; a nested table also absorbs the
 * text of its `P`'s inline siblings (Span, Em, ...) as trailing cells. A table of several rows whose every
 * filled cell is 1-3 uppercase words becomes a `TraitLine` too, read row by row. A table with no kept row
 * yields a Table unit with empty `cells`. Text in the table outside TR > TH/TD (Caption, MCIDs of
 * Table/THead/TBody/TR or of non-cell TR children) becomes `Caption` units joined with `joinItems`,
 * before the table unit when it precedes the first TR and after it otherwise; their `structPath`
 * is the table's path plus `"Table"` and `"before"` or `"after"`.
 */
export function pageTables(
  page: RawPage,
  kept: TextItem[],
  settings: ProfileSettings,
): Unit[] {
  const byMcid = new Map<number, TextItem[]>();
  for (const item of kept) {
    if (item.mcid === undefined) continue;
    const list = byMcid.get(item.mcid) ?? [];
    list.push(item);
    byMcid.set(item.mcid, list);
  }
  const itemsOf = (mcids: number[]): TextItem[] =>
    mcids.flatMap((m) => byMcid.get(m) ?? []);
  const out: Unit[] = [];
  const absorbed = new Set<StructNode>();

  const build = (
    table: StructNode,
    path: string[],
    para: StructNode | undefined,
  ): Unit[] => {
    const rows: Row[] = [];
    const used: TextItem[] = [];
    const collectRows = (node: StructNode): void => {
      for (const c of node.children) {
        if (c.role === "TR") {
          const m: number[] = [];
          allMcids(c, m);
          if (itemsOf(m).length === 0) continue;
          const cellNodes = c.children.filter(
            (x) => x.role === "TH" || x.role === "TD",
          );
          const cells = cellNodes.map((cn) => {
            const cm: number[] = [];
            allMcids(cn, cm);
            const items = itemsOf(cm);
            used.push(...items);
            return joinItems(items, settings);
          });
          rows.push({
            cells,
            allTh:
              cellNodes.length > 0 && cellNodes.every((x) => x.role === "TH"),
          });
        } else if (c.role !== "Table") collectRows(c);
      }
    };
    collectRows(table);

    // Text in the table outside TR > TH/TD (Caption, MCIDs of Table/THead/TBody/TR or of non-cell TR children).
    // `kidsInOrder` walks /K in document order, so an MCID is a before-caption until the first TR is entered and an after-caption once it has been.
    const before: number[] = [];
    const after: number[] = [];
    let seenRow = false;
    const orphans = (node: StructNode): void => {
      if (node.role === "TR") seenRow = true;
      for (const k of kidsInOrder(node)) {
        if ("mcid" in k) (seenRow ? after : before).push(k.mcid);
        else if (
          k.child.role === "Table" ||
          (node.role === "TR" &&
            (k.child.role === "TH" || k.child.role === "TD"))
        )
          continue;
        else orphans(k.child);
      }
    };
    orphans(table);
    const caption = (mcids: number[], where: "before" | "after"): Unit[] => {
      const items = itemsOf(mcids);
      const text = joinItems(items, settings);
      if (text === "") return [];
      const f = items.find((i) => i.str.trim() !== "") ?? items[0];
      return [
        {
          pdfPage: page.pdfPage,
          role: "Caption",
          structPath: [...path, "Table", where],
          text,
          font: f?.font ?? "",
          size: f?.size ?? 0,
          bbox: unionBbox(items),
        },
      ];
    };
    const wrap = (u: Unit): Unit[] => [
      ...caption(before, "before"),
      u,
      ...caption(after, "after"),
    ];

    const first = used.find((i) => i.str.trim() !== "") ?? used[0];
    const base = {
      pdfPage: page.pdfPage,
      structPath: path,
      font: first?.font ?? "",
      size: first?.size ?? 0,
    };
    const all = rows.flatMap((r) => r.cells);
    const oneRow = rows.length === 1;
    const nested = para !== undefined;
    const isTraits = isTraitRow(
      oneRow ? all : all.filter((c) => c.trim() !== ""),
    );
    if (isTraits || (oneRow && nested)) {
      const cells = [...all];
      const extra: TextItem[] = [];
      let text = "";
      if (para && !absorbed.has(para)) {
        absorbed.add(para);
        const m: number[] = [];
        inlineMcids(para, m);
        extra.push(...itemsOf(m));
        text = joinItems(extra, settings);
        if (isTraitText(text)) cells.push(text);
        else extra.length = 0;
      }
      const traits = cells.map((c) => c.trim()).filter((c) => c !== "");
      const line: Unit = {
        ...base,
        role: "TraitLine",
        text: traits.join(" "),
        cells: [traits],
        bbox: unionBbox([...used, ...extra]),
      };
      if (extra.length > 0)
        absorbedText.set(line, { text, bbox: unionBbox(extra) });
      return wrap(line);
    }

    const width = Math.max(0, ...rows.map((r) => r.cells.length));
    const isBanner = (r: Row): boolean => r.cells.length === 1 && width > 1;
    let headerRows = 0;
    while (
      headerRows < rows.length &&
      rows[headerRows]?.allTh === true &&
      !isBanner(rows[headerRows] as Row)
    )
      headerRows++;
    const header = rows.slice(0, headerRows).map((r) => r.cells);
    const kept = rows.slice(0, headerRows);
    for (let i = headerRows; i < rows.length; i++) {
      if (
        headerRows > 0 &&
        header.every((h, k) => sameRow(h, rows[i + k]?.cells))
      )
        i += headerRows - 1;
      else kept.push(rows[i] as Row);
    }
    const bannerRows = kept.flatMap((r, i) => (isBanner(r) ? [i] : []));
    return wrap({
      ...base,
      role: "Table",
      text: "",
      cells: kept.map((r) => r.cells),
      headerRows,
      bannerRows,
      bbox: unionBbox(used),
    });
  };

  const walk = (
    node: StructNode,
    path: string[],
    para: StructNode | undefined,
  ): void => {
    if (node.role === "Table") {
      out.push(...build(node, path, para));
      return;
    }
    const childPath = [...path, node.role];
    const nextPara =
      node.role === "P" ? node : node.role === "Sect" ? undefined : para;
    for (const c of walkChildren(node)) walk(c, childPath, nextPara);
  };
  if (page.struct) walk(page.struct, [], undefined);
  return out;
}

/** The inline text of its `P` that a trait line of `pageTables` absorbed, and where it is printed. */
const absorbedText = new WeakMap<Unit, Pick<Unit, "text" | "bbox">>();

const contains = (outer: Bbox, inner: Bbox): boolean =>
  outer[0] <= inner[0] &&
  outer[1] <= inner[1] &&
  outer[2] >= inner[2] &&
  outer[3] >= inner[3];

const isTable = (u: Unit): boolean =>
  u.role === "Table" && u.cells !== undefined;
/** A Table unit of `joinPage`, which `spliceTables` replaces. */
const isPlaceholder = (u: Unit): boolean =>
  u.role === "Table" && u.cells === undefined;

/** A table's own caption from `pageTables`: its structPath ends in "Table" then "before" or "after". */
function isTableCaption(u: Unit): boolean {
  const n = u.structPath.length;
  const where = u.structPath[n - 1];
  return (
    u.role === "Caption" &&
    u.structPath[n - 2] === "Table" &&
    (where === "before" || where === "after")
  );
}

function columns(u: Unit): number {
  return Math.max(
    0,
    ...(u.cells ?? []).map((r, i) =>
      u.bannerRows?.includes(i) ? 0 : r.length,
    ),
  );
}

/**
 * Merges a Table with the next Table in `units` (`noMcid` units and table captions between them are skipped and keep their place; any other unit, a figure Caption included, blocks the merge) when the second sits on the next page
 * after the first's last page, both have the same column count (banner rows excluded), and the
 * second either has no header row or repeats the first's header rows exactly [EXTRACT-014]. The
 * repeated header is dropped, whether its cells are TH or plain rows equal to the first's header;
 * `pageEnd` is set and `bbox` becomes the union.
 */
export function mergeTables(units: Unit[]): Unit[] {
  const out: Unit[] = [];
  for (const u of units) {
    let at = out.length - 1;
    while (
      at >= 0 &&
      ((out[at] as Unit).noMcid || isTableCaption(out[at] as Unit))
    )
      at--;
    const prev = out[at];
    if (
      prev &&
      isTable(prev) &&
      isTable(u) &&
      u.pdfPage === (prev.pageEnd ?? prev.pdfPage) + 1 &&
      canMerge(prev, u)
    ) {
      const skip = repeatedHeader(prev, u);
      const offset = (prev.cells ?? []).length - skip;
      out[at] = {
        ...prev,
        pageEnd: u.pageEnd ?? u.pdfPage,
        cells: [...(prev.cells ?? []), ...(u.cells ?? []).slice(skip)],
        bannerRows: [
          ...(prev.bannerRows ?? []),
          ...(u.bannerRows ?? [])
            .filter((i) => i >= skip)
            .map((i) => i + offset),
        ],
        bbox: [
          Math.min(prev.bbox[0], u.bbox[0]),
          Math.min(prev.bbox[1], u.bbox[1]),
          Math.max(prev.bbox[2], u.bbox[2]),
          Math.max(prev.bbox[3], u.bbox[3]),
        ],
      };
    } else out.push(u);
  }
  return out;
}

/** Leading rows of continuation `b` that repeat `a`'s header: its own header rows, or as many plain rows as equal `a`'s header. */
function repeatedHeader(a: Unit, b: Unit): number {
  const hb = b.headerRows ?? 0;
  if (hb > 0) return hb;
  const ha = a.headerRows ?? 0;
  if (ha === 0) return 0;
  for (let i = 0; i < ha; i++)
    if (!sameRow(a.cells?.[i], b.cells?.[i])) return 0;
  return ha;
}

function canMerge(a: Unit, b: Unit): boolean {
  const ca = columns(a);
  if (ca === 0 || ca !== columns(b)) return false;
  const hb = b.headerRows ?? 0;
  if (hb === 0) return true;
  if (hb !== (a.headerRows ?? 0)) return false;
  for (let i = 0; i < hb; i++)
    if (!sameRow(a.cells?.[i], b.cells?.[i])) return false;
  return true;
}

/**
 * Replaces each `Table` placeholder of `joined` (from `joinPage`) with the next unit of `tables`
 * from the same page, in order [EXTRACT-014]; a placeholder with no table left is dropped, as is a
 * table with no rows (its captions stay, before and after the table's place). A `TraitLine` that came from a Table nested in a `P` also removes the `P`'s
 * own unit when the trait line absorbed its text: the unit directly before the placeholder, or the first one after it
 * that is no placeholder. A neighboring paragraph that only reads the same is printed elsewhere, and stays.
 */
export function spliceTables(joined: Unit[], tables: Unit[]): Unit[] {
  const queue = [...tables];
  const out: Unit[] = [];
  const side = (u: Unit | undefined, where: string): boolean =>
    u !== undefined &&
    u.role === "Caption" &&
    u.structPath[u.structPath.length - 1] === where;
  let absorbed: Unit | undefined;
  for (const [n, u] of joined.entries()) {
    if (u === absorbed) continue;
    if (!isPlaceholder(u)) {
      out.push(u);
      continue;
    }
    const idx = queue.findIndex(
      (t) => t.role !== "Caption" && t.pdfPage === u.pdfPage,
    );
    if (idx < 0) continue;
    let start = idx;
    while (start > 0 && side(queue[start - 1], "before")) start--;
    let end = idx;
    while (side(queue[end + 1], "after")) end++;
    const group = queue.splice(start, end - start + 1);
    const t = group[idx - start] as Unit;
    const before = group.slice(0, idx - start);
    const after = group.slice(idx - start + 1);
    if (
      t.role === "TraitLine" &&
      u.structPath[u.structPath.length - 1] === "P"
    ) {
      const own = absorbedText.get(t);
      const isAbsorbed = (x: Unit | undefined): boolean =>
        x !== undefined &&
        own !== undefined &&
        x.role === "P" &&
        x.pdfPage === u.pdfPage &&
        x.structPath.join("/") === u.structPath.slice(0, -1).join("/") &&
        x.text === own.text &&
        contains(own.bbox, x.bbox);
      let next = n + 1;
      while (joined[next] && isPlaceholder(joined[next] as Unit)) next++;
      if (isAbsorbed(out[out.length - 1])) out.pop();
      else if (isAbsorbed(joined[next])) absorbed = joined[next];
    }
    out.push(...before);
    if (!(t.role === "Table" && (t.cells ?? []).length === 0)) out.push(t);
    out.push(...after);
  }
  return out;
}
