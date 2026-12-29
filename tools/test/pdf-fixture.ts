// SPDX-License-Identifier: Apache-2.0
/**
 * Hand-written PDF object writer and canned fixture documents for the extractor tests [EXTRACT-029].
 *
 * Every document's text is invented original text; the Icon font is a Type3 font
 * whose glyph procs fill abstract shapes (squares, triangles, a diamond). No PDF is
 * written inside the repo: `writeFixture` writes into a fresh
 * `mkdtempSync(join(tmpdir(), "sf2e-extract-"))` folder. Tests call
 * `afterEach(cleanupFixtures)` to remove every folder created so far.
 *
 * Fonts: Body = Helvetica, Bold = Helvetica-Bold, Heading = Helvetica-Bold under the
 * BaseFont `FixtureHeading`, Footer = Courier, Icon = Type3 `FixtureIcons`. Icon
 * codes 1-5 are one-action, two-actions, three-actions, reaction, free-action; their
 * ToUnicode is the token `[one-action]` etc., as in the books' icon font.
 *
 * pdfjs behaviour to know: the Type3 icon font reports its name as "Type3" (not
 * "FixtureIcons"); pdfjs inserts " " items (and an empty hasEOL item) at the start of
 * MCID runs, so P and cell text may start with a space; hasEOL comes only from text
 * position (a line break between runs), never from the writer. Canned pages are built
 * in reading order: MCIDs and drawing order follow it.
 *
 * Structure: no `/MarkInfo`; marked content is `/P <</MCID n>> BDC ... EMC`, artifacts
 * are `/Artifact BMC ... EMC`; `/StructTreeRoot` has a `/ParentTree` (one array per
 * page, indexed by MCID). A table struct that spans pages is one `Table` node, so
 * pdfjs lists all of its rows (ghosts) on every page it touches. `pageLabels.startPage`
 * is a 1-based PDF page; pages before the first range have no label.
 *
 * Canned documents, each no larger than its tests need:
 * - taggedBook page 3 splits "tink|ered" across two MCIDs of one P (pdfjs merges
 *   adjacent runs of one marked-content sequence into a single item).
 * - untaggedBook: 1 page 612x792, no struct and no outline: a Heading line over two Body lines.
 * - webErrata: tagged, 612x792, no page labels; page 1 is an H1 and an
 *   `L > LI > Lbl + P` list of 3 items each ending "(page N)"; page 2 is a Bold
 *   question P and two Body answer Ps.
 * - scenarioDoc: tagged, 4 pages 612x792; page 1 has the "EVENT 1: ..." H1 and the
 *   "... OBSTACLE 2" H2, page 2 has "CHRONICLE SHEET" and (unless `chronicle` is false)
 *   a "Chronicle   Code" line, page 3 is headed "ORC Notice" and has a "CHRONICLE CODE"
 *   artifact, page 4 has no text items (a drawn rectangle only, for OCR).
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type FixtureFont = "Body" | "Bold" | "Heading" | "Footer" | "Icon";
export type FixtureOp =
  | {
      kind: "text";
      text: string;
      x: number;
      y: number;
      font: FixtureFont;
      size: number;
      mcid?: number;
    }
  | {
      kind: "artifact";
      text: string;
      x: number;
      y: number;
      font: "Body";
      size: number;
    }
  | { kind: "rect"; x: number; y: number; w: number; h: number };
/** `kids` is one /K array mixing marked content and child elements; when set it replaces `mcids` and `children`. */
export interface FixtureStruct {
  role: string;
  mcids?: { page: number; mcid: number }[];
  children?: FixtureStruct[];
  kids?: ({ page: number; mcid: number } | FixtureStruct)[];
}
export interface FixtureOutline {
  title: string;
  page: number;
  children?: FixtureOutline[];
}
export interface FixtureDoc {
  tagged: boolean;
  pages: { width: number; height: number; ops: FixtureOp[] }[];
  struct?: FixtureStruct[];
  outline?: FixtureOutline[];
  pageLabels?: { startPage: number; first: number; prefix?: string }[];
}

// ---- low-level writer -------------------------------------------------------------

const FONT_NAME: Record<FixtureFont, string> = {
  Body: "F1",
  Bold: "F2",
  Heading: "F3",
  Footer: "F4",
  Icon: "F5",
};
const WIN_ANSI: Record<string, number> = {
  "•": 0x95,
  "’": 0x92,
  "—": 0x97,
  é: 0xe9,
};

const REG_WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278,
  278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584,
  584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556,
  833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278,
  278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222,
  500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500,
  500, 334, 260, 334, 584,
];
const BOLD_WIDTHS = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278,
  278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584,
  584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611,
  833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333,
  278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278,
  556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556,
  500, 389, 280, 389, 584,
];

/** Advance width in points of `text` set in `font` at `size` (for laying out canned pages). */
export function textWidth(
  text: string,
  font: FixtureFont,
  size: number,
): number {
  let w = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 32;
    if (font === "Footer") w += 600;
    else if (font === "Icon") w += 1000;
    else {
      const table = font === "Body" ? REG_WIDTHS : BOLD_WIDTHS;
      w += table[c - 32] ?? 556;
    }
  }
  return (w * size) / 1000;
}

function esc(s: string): string {
  let out = "";
  for (const ch of s) {
    const c = WIN_ANSI[ch] ?? ch.codePointAt(0) ?? 63;
    if (c === 0x28 || c === 0x29 || c === 0x5c)
      out += `\\${String.fromCharCode(c)}`;
    else if (c < 32 || c > 126) out += `\\${c.toString(8).padStart(3, "0")}`;
    else out += String.fromCharCode(c);
  }
  return out;
}

function num(n: number): string {
  return String(Math.round(n * 1000) / 1000);
}

function hex4(c: number): string {
  return c.toString(16).toUpperCase().padStart(4, "0");
}

class Objects {
  private readonly bodies: string[] = [];
  reserve(): number {
    this.bodies.push("");
    return this.bodies.length;
  }
  set(id: number, body: string): void {
    this.bodies[id - 1] = body;
  }
  add(body: string): number {
    const id = this.reserve();
    this.set(id, body);
    return id;
  }
  stream(dict: string, data: string): number {
    return this.add(
      `<< ${dict} /Length ${data.length} >>\nstream\n${data}\nendstream`,
    );
  }
  serialize(rootId: number): string {
    let out = "%PDF-1.7\n%âãÏÓ\n";
    const offsets: number[] = [];
    this.bodies.forEach((b, i) => {
      offsets.push(out.length);
      out += `${i + 1} 0 obj\n${b}\nendobj\n`;
    });
    const xref = out.length;
    out += `xref\n0 ${this.bodies.length + 1}\n0000000000 65535 f \n`;
    for (const o of offsets) out += `${String(o).padStart(10, "0")} 00000 n \n`;
    out += `trailer\n<< /Size ${this.bodies.length + 1} /Root ${rootId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return out;
  }
}

function cmap(chars: [number, string][]): string {
  const lines = [
    "/CIDInit /ProcSet findresource begin",
    "12 dict begin",
    "begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /Adobe-Identity-UCS def",
    "/CMapType 2 def",
    "1 begincodespacerange",
    "<00> <FF>",
    "endcodespacerange",
  ];
  if (chars.length > 0) {
    lines.push(`${chars.length} beginbfchar`);
    for (const [c, u] of chars)
      lines.push(
        `<${c.toString(16).padStart(2, "0")}> <${Array.from({ length: u.length }, (_, i) => hex4(u.charCodeAt(i))).join("")}>`,
      );
    lines.push("endbfchar");
  }
  lines.push(
    "endcmap",
    "CMapName currentdict /CMap defineresource pop",
    "end",
    "end",
  );
  return lines.join("\n");
}

/** Abstract filled shapes only; operators are limited to d1, re, m, l, h, f. */
const ICON_PROCS = [
  "1000 0 0 0 1000 1000 d1\n100 100 800 800 re\nf",
  "1000 0 0 0 1000 1000 d1\n100 100 350 800 re\n550 100 350 800 re\nf",
  "1000 0 0 0 1000 1000 d1\n500 900 m\n900 100 l\n100 100 l\nh\nf",
  "1000 0 0 0 1000 1000 d1\n500 900 m\n900 500 l\n500 100 l\n100 500 l\nh\nf",
  "1000 0 0 0 1000 1000 d1\n100 100 800 250 re\n100 650 800 250 re\nf",
];

function fontsAndResources(o: Objects): number {
  const std = (base: string, name: string, widths?: number[]): string => {
    const metrics = widths
      ? ` /FirstChar 32 /LastChar 126 /Widths [${widths.join(" ")}] /FontDescriptor << /Type /FontDescriptor /FontName /${name} /Flags 32 /FontBBox [-170 -228 1003 962] /ItalicAngle 0 /Ascent 718 /Descent -207 /CapHeight 718 /StemV 140 >>`
      : "";
    return `<< /Type /Font /Subtype /Type1 /BaseFont /${base} /Encoding /WinAnsiEncoding${metrics} >>`;
  };
  const f1 = o.add(std("Helvetica", "Helvetica"));
  const f2 = o.add(std("Helvetica-Bold", "Helvetica-Bold"));
  const f3 = o.add(std("FixtureHeading", "FixtureHeading", BOLD_WIDTHS));
  const f4 = o.add(
    "<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>",
  );
  const procs = ICON_PROCS.map((p) => o.stream("", p));
  const tokens: [number, string][] = [
    [1, "[one-action]"],
    [2, "[two-actions]"],
    [3, "[three-actions]"],
    [4, "[reaction]"],
    [5, "[free-action]"],
  ];
  const tu = o.stream("", cmap(tokens));
  const names = procs.map((_, i) => `/g${i + 1}`).join(" ");
  const f5 = o.add(
    `<< /Type /Font /Subtype /Type3 /Name /FixtureIcons /FontBBox [0 0 1000 1000] /FontMatrix [0.001 0 0 0.001 0 0] ` +
      `/CharProcs << ${procs.map((p, i) => `/g${i + 1} ${p} 0 R`).join(" ")} >> ` +
      `/Encoding << /Type /Encoding /Differences [1 ${names}] >> /FirstChar 1 /LastChar ${procs.length} ` +
      `/Widths [${procs.map(() => "1000").join(" ")}] /Resources << >> /ToUnicode ${tu} 0 R >>`,
  );
  return o.add(
    `<< /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R /F3 ${f3} 0 R /F4 ${f4} 0 R /F5 ${f5} 0 R >> >>`,
  );
}

function contentStream(ops: FixtureOp[]): string {
  const chunks: string[] = [];
  const show = (
    text: string,
    x: number,
    y: number,
    font: FixtureFont,
    size: number,
  ): string =>
    `BT /${FONT_NAME[font]} ${num(size)} Tf 1 0 0 1 ${num(x)} ${num(y)} Tm (${esc(text)}) Tj ET`;
  let open: number | null = null;
  const close = (): void => {
    if (open !== null) chunks.push("EMC");
    open = null;
  };
  for (const op of ops) {
    if (op.kind === "text") {
      if (op.mcid === undefined) {
        close();
        chunks.push(show(op.text, op.x, op.y, op.font, op.size));
      } else {
        if (open !== op.mcid) {
          close();
          chunks.push(`/P <</MCID ${op.mcid}>> BDC`);
          open = op.mcid;
        }
        chunks.push(show(op.text, op.x, op.y, op.font, op.size));
      }
    } else if (op.kind === "artifact") {
      close();
      chunks.push(
        `/Artifact BMC ${show(op.text, op.x, op.y, op.font, op.size)} EMC`,
      );
    } else {
      close();
      chunks.push(
        `/Artifact BMC 0.9 g ${num(op.x)} ${num(op.y)} ${num(op.w)} ${num(op.h)} re f 0 g EMC`,
      );
    }
  }
  close();
  return chunks.join("\n");
}

export function writePdf(doc: FixtureDoc): Uint8Array {
  const o = new Objects();
  const catalog = o.reserve();
  const pagesRoot = o.reserve();
  const resources = fontsAndResources(o);
  const pageIds = doc.pages.map(() => o.reserve());

  // Struct tree: node objects first so the parent tree can reference them.
  const parentArrays: (number | null)[][] = doc.pages.map(() => []);
  let structRoot: number | undefined;
  if (doc.tagged && doc.struct) {
    structRoot = o.reserve();
    const build = (node: FixtureStruct, parent: number): number => {
      const id = o.reserve();
      const kids: string[] = [];
      const mark = (m: { page: number; mcid: number }): void => {
        const pageId = pageIds[m.page - 1];
        if (pageId === undefined)
          throw new Error(`struct references page ${m.page}`);
        kids.push(`<< /Type /MCR /Pg ${pageId} 0 R /MCID ${m.mcid} >>`);
        const arr = parentArrays[m.page - 1];
        if (arr && arr[m.mcid] === undefined) arr[m.mcid] = id;
      };
      const ordered = node.kids ?? [
        ...(node.mcids ?? []),
        ...(node.children ?? []),
      ];
      for (const k of ordered) {
        if ("mcid" in k) mark(k);
        else kids.push(`${build(k, id)} 0 R`);
      }
      const first = (node.kids ?? node.mcids ?? []).find(
        (k): k is { page: number; mcid: number } => "mcid" in k,
      );
      const pg = first ? ` /Pg ${pageIds[first.page - 1]} 0 R` : "";
      o.set(
        id,
        `<< /Type /StructElem /S /${node.role} /P ${parent} 0 R${pg} /K [${kids.join(" ")}] >>`,
      );
      return id;
    };
    const tops = doc.struct.map((n) => build(n, structRoot as number));
    const nums = parentArrays
      .map((arr, i) =>
        arr.length === 0
          ? ""
          : `${i} [${Array.from(arr, (v) => (v === undefined || v === null ? "null" : `${v} 0 R`)).join(" ")}]`,
      )
      .filter((s) => s !== "")
      .join(" ");
    const parentTree = o.add(`<< /Nums [${nums}] >>`);
    o.set(
      structRoot,
      `<< /Type /StructTreeRoot /K [${tops.map((t) => `${t} 0 R`).join(" ")}] /ParentTree ${parentTree} 0 R /ParentTreeNextKey ${doc.pages.length} >>`,
    );
  }

  doc.pages.forEach((p, i) => {
    const content = o.stream("", contentStream(p.ops));
    const sp = (parentArrays[i]?.length ?? 0) > 0 ? ` /StructParents ${i}` : "";
    o.set(
      pageIds[i] as number,
      `<< /Type /Page /Parent ${pagesRoot} 0 R /MediaBox [0 0 ${num(p.width)} ${num(p.height)}] /Resources ${resources} 0 R /Contents ${content} 0 R${sp} >>`,
    );
  });
  o.set(
    pagesRoot,
    `<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map((p) => `${p} 0 R`).join(" ")}] >>`,
  );

  let outlines = "";
  if (doc.outline && doc.outline.length > 0) {
    const root = o.reserve();
    const level = (items: FixtureOutline[], parent: number): number[] => {
      const ids = items.map(() => o.reserve());
      items.forEach((it, i) => {
        const kids = it.children ? level(it.children, ids[i] as number) : [];
        const links =
          (i > 0 ? ` /Prev ${ids[i - 1]} 0 R` : "") +
          (i < ids.length - 1 ? ` /Next ${ids[i + 1]} 0 R` : "") +
          (kids.length > 0
            ? ` /First ${kids[0]} 0 R /Last ${kids[kids.length - 1]} 0 R /Count ${kids.length}`
            : "");
        o.set(
          ids[i] as number,
          `<< /Title (${esc(it.title)}) /Parent ${parent} 0 R /Dest [${pageIds[it.page - 1]} 0 R /Fit]${links} >>`,
        );
      });
      return ids;
    };
    const tops = level(doc.outline, root);
    o.set(
      root,
      `<< /Type /Outlines /First ${tops[0]} 0 R /Last ${tops[tops.length - 1]} 0 R /Count ${tops.length} >>`,
    );
    outlines = ` /Outlines ${root} 0 R`;
  }

  const labels = doc.pageLabels
    ? ` /PageLabels << /Nums [${doc.pageLabels
        .map(
          (l) =>
            `${l.startPage - 1} << /S /D /St ${l.first}${l.prefix === undefined ? "" : ` /P (${esc(l.prefix)})`} >>`,
        )
        .join(" ")}] >>`
    : "";
  o.set(
    catalog,
    `<< /Type /Catalog /Pages ${pagesRoot} 0 R${structRoot === undefined ? "" : ` /StructTreeRoot ${structRoot} 0 R`}${outlines}${labels} >>`,
  );
  return new Uint8Array(Buffer.from(o.serialize(catalog), "latin1"));
}

const made: string[] = [];

/** Writes the PDF into a fresh temp folder; `cleanupFixtures` removes every folder made so far. */
export function writeFixture(doc: FixtureDoc, name = "fixture.pdf"): string {
  const dir = mkdtempSync(join(tmpdir(), "sf2e-extract-"));
  made.push(dir);
  const path = join(dir, name);
  writeFileSync(path, writePdf(doc));
  return path;
}

export function cleanupFixtures(): void {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
}

// ---- canned documents -------------------------------------------------------------

class PageB {
  readonly ops: FixtureOp[] = [];
  private n = 0;
  readonly page: number;
  constructor(page: number) {
    this.page = page;
  }
  mc(): number {
    const m = this.n;
    this.n += 1;
    return m;
  }
  text(
    text: string,
    x: number,
    y: number,
    font: FixtureFont,
    size: number,
    mcid?: number,
  ): void {
    this.ops.push(
      mcid === undefined
        ? { kind: "text", text, x, y, font, size }
        : { kind: "text", text, x, y, font, size, mcid },
    );
  }
  /** One text op as its own marked-content paragraph. */
  leaf(
    role: string,
    text: string,
    x: number,
    y: number,
    font: FixtureFont,
    size: number,
  ): FixtureStruct {
    const m = this.mc();
    this.text(text, x, y, font, size, m);
    return { role, mcids: [{ page: this.page, mcid: m }] };
  }
  /** Several text ops sharing one MCID. */
  multi(
    role: string,
    parts: {
      text: string;
      x: number;
      y: number;
      font: FixtureFont;
      size: number;
    }[],
  ): FixtureStruct {
    const m = this.mc();
    for (const p of parts) this.text(p.text, p.x, p.y, p.font, p.size, m);
    return { role, mcids: [{ page: this.page, mcid: m }] };
  }
  /** A line of consecutive runs starting at x, each placed at the previous run's end. */
  run(
    role: string,
    x: number,
    y: number,
    runs: { text: string; font: FixtureFont; size: number }[],
  ): FixtureStruct {
    let cx = x;
    const parts = runs.map((r) => {
      const part = { ...r, x: cx, y };
      cx += textWidth(r.text, r.font, r.size);
      return part;
    });
    return this.multi(role, parts);
  }
  artifact(text: string, x: number, y: number): void {
    this.ops.push({ kind: "artifact", text, x, y, font: "Body", size: 9 });
  }
  rect(x: number, y: number, w: number, h: number): void {
    this.ops.push({ kind: "rect", x, y, w, h });
  }
}

/**
 * A tagged book for the excerpt profile: 4 pages 603x783, printed 9 to 12. Page 1 is a chapter opening. Page 2 has the
 * entries GLOW MITE SPELL 1, ASH VEIL SPELL 2 and MOON JAR CANTRIP 1. LAMP HYMN SPELL 3 starts on page 3, with its traits
 * in a table, and ends on page 4 before NIGHT MOTH SPELL 5. `change` rewrites each printed heading and
 * paragraph.
 */
export function excerptBook(
  change: (text: string) => string = (t) => t,
): FixtureDoc {
  const pages = [1, 2, 3, 4].map((n) => new PageB(n));
  const [p1, p2, p3, p4] = pages as [PageB, PageB, PageB, PageB];
  const entry = (pb: PageB, text: string, y: number): FixtureStruct =>
    pb.leaf("P", change(text), 60, y, "Heading", 12);
  const body = (pb: PageB, text: string, y: number): FixtureStruct =>
    pb.leaf("P", change(text), 60, y, "Body", 9);
  const struct: FixtureStruct[] = [
    p1.leaf("P", "HYMNS", 60, 600, "Heading", 24),
    body(p1, "The opening page of the chapter is never read.", 500),
    entry(p2, "GLOW MITE SPELL 1", 700),
    p2.leaf("TraitLine", "LIGHT", 60, 685, "Heading", 7),
    body(p2, "A mite of light circles the target until dawn.", 670),
    entry(p2, "ASH VEIL SPELL 2", 600),
    body(p2, "A veil of ash hides the target from every lamp.", 580),
    entry(p2, "MOON JAR CANTRIP 1", 500),
    body(p2, "The jar holds a sliver of moon for an hour.", 480),
    entry(p3, "LAMP HYMN SPELL 3", 300),
    {
      role: "Table",
      children: [
        {
          role: "TR",
          children: [
            p3.leaf("TD", "LIGHT", 60, 285, "Heading", 7),
            p3.leaf("TD", "SONIC", 100, 285, "Heading", 7),
          ],
        },
        {
          role: "TR",
          children: [
            p3.leaf("TD", "UNCOMMON", 60, 273, "Heading", 7),
            { role: "TD", children: [] },
          ],
        },
      ],
    },
    body(p3, "Range 30 feet", 250),
    body(p3, "You hum a tune that every lamp in the area repeats until", 235),
    body(p4, "the lamps burn out.", 700),
    body(p4, "Success The target hears one verse.", 685),
    entry(p4, "NIGHT MOTH SPELL 5", 600),
    body(p4, "A moth the size of a cart lands beside you.", 580),
  ];
  return {
    tagged: true,
    pages: pages.map((p) => ({ width: 603, height: 783, ops: p.ops })),
    struct,
    outline: [
      { title: "Hymns", page: 1 },
      { title: "Night Moth", page: 4 },
    ],
    pageLabels: [{ startPage: 1, first: 9 }],
  };
}

const ONE = "\u0001";
const TWO = "\u0002";

/** Footer number (Footer 10, y=19) and side tab (x=560) of a book page; the running header artifact is drawn by the caller. */
function chrome(pb: PageB, footer: string): FixtureStruct[] {
  return [
    pb.leaf("P", footer, 300, 19, "Footer", 10),
    pb.leaf("P", "HAZARDS", 560, 600, "Bold", 9),
  ];
}

export function taggedBook(): FixtureDoc {
  const W = 603;
  const H = 783;
  const p1 = new PageB(1);
  const p2 = new PageB(2);
  const p3 = new PageB(3);
  const p4 = new PageB(4);
  const p5 = new PageB(5);

  const s1 = [
    p1.leaf("H1", "Contents", 60, 700, "Heading", 20),
    p1.leaf("P", "Hazard Appendix 1", 60, 660, "Body", 10),
    p1.leaf("P", "List of Hazards 2", 60, 645, "Body", 10),
    p1.leaf("P", "Lamp Tables 3", 60, 630, "Body", 10),
  ];

  p2.artifact("FIXTURE MANUAL", 60, 755);
  const s2 = [
    p2.leaf("P", "HAZARD APPENDIX", 60, 400, "Heading", 24),
    ...chrome(p2, "1"),
  ];

  const heading = (
    pb: PageB,
    name: string,
    glyph: string,
    tail: string,
    y: number,
  ): FixtureStruct => {
    const nameW = textWidth(name, "Heading", 12);
    return pb.multi("P", [
      { text: name, x: 60, y, font: "Heading", size: 12 },
      { text: glyph, x: 60 + nameW + 4, y, font: "Icon", size: 12 },
      { text: tail, x: 60 + nameW + 18, y, font: "Body", size: 12 },
    ]);
  };
  // Page 3 is built strictly in reading order so MCIDs and drawing order follow it.
  const at = (m: number) => [{ page: 3, mcid: m }];
  p3.artifact("FIXTURE MANUAL", 60, 755);
  const h1 = p3.leaf("H1", "LIST OF HAZARDS", 60, 700, "Heading", 20);
  const glow = heading(p3, "GLOWMOTH SWARM", TWO, " CREATURE 3", 670);
  const glowA = p3.leaf(
    "P",
    "A cloud of drifting lights clings to lanterns.",
    60,
    650,
    "Body",
    10,
  );
  const glowB = p3.leaf(
    "P",
    "It dims when the oil runs low.",
    60,
    635,
    "Body",
    10,
  );
  const tinker = heading(p3, "QUICK TINKER", ONE, " FEAT 2", 605);
  const uncommon = p3.mc();
  p3.text("UNCOMMON", 60, 585, "Bold", 9, uncommon);
  const light = p3.mc();
  p3.text("LIGHT", 122, 585, "Bold", 9, light);
  const tool = p3.mc();
  p3.text("TOOL", 160, 585, "Bold", 9, tool);
  const traitLine: FixtureStruct = {
    role: "P",
    children: [
      {
        role: "Table",
        children: [
          {
            role: "TR",
            children: [
              { role: "TD", mcids: at(uncommon) },
              { role: "TD", mcids: at(light) },
            ],
          },
        ],
      },
      { role: "Span", mcids: at(tool) },
    ],
  };
  const tinkM = p3.mc();
  p3.text("Once you tink", 60, 565, "Body", 10, tinkM);
  const restM = p3.mc();
  p3.text(
    "ered with it, a lamp works well-",
    60 + textWidth("Once you tink", "Body", 10),
    565,
    "Body",
    10,
    restM,
  );
  p3.text("made and hums softly. A lamp", 60, 553, "Body", 10, restM);
  p3.text("glows brightly for one hour.", 60, 541, "Body", 10, restM);
  const bodyA: FixtureStruct = {
    role: "P",
    mcids: [
      { page: 3, mcid: tinkM },
      { page: 3, mcid: restM },
    ],
  };
  const bodyB = p3.multi("P", [
    {
      text: "A swarm lingers near every lit lamp.",
      x: 310,
      y: 565,
      font: "Body",
      size: 10,
    },
    {
      text: "Learn more about lamps (see page 3).",
      x: 310,
      y: 553,
      font: "Body",
      size: 10,
    },
  ]);
  const dropCap = p3.leaf("P", "T", 60, 440, "Heading", 30);
  const dropBody = p3.multi("P", [
    {
      text: "he lamp hums softly when a glowmoth",
      x: 84,
      y: 457,
      font: "Body",
      size: 10,
    },
    {
      text: "settles on its brass rim.",
      x: 84,
      y: 445,
      font: "Body",
      size: 10,
    },
  ]);
  p3.rect(60, 250, 240, 110);
  const sidebar: FixtureStruct = { role: "Sect", children: [] };
  sidebar.children?.push(
    p3.leaf("P", "LAMP SAFETY", 70, 345, "Heading", 11),
    p3.leaf("P", "Keep a lamp away from damp rope.", 70, 325, "Body", 9),
    p3.leaf("P", "Shade it before opening the hatch.", 70, 305, "Body", 9),
  );
  const s3 = [
    h1,
    glow,
    glowA,
    glowB,
    tinker,
    traitLine,
    bodyA,
    bodyB,
    dropCap,
    dropBody,
    sidebar,
    ...chrome(p3, "2"),
  ];

  // Page 4/5: H2 first, then the table row by row.
  p4.artifact("FIXTURE MANUAL", 60, 755);
  const h2 = p4.leaf("H2", "LAMP TABLES", 60, 700, "Heading", 16);
  const row = (
    pb: PageB,
    y: number,
    cells: string[],
    role: string,
    font: FixtureFont,
  ): FixtureStruct => ({
    role: "TR",
    children: cells.map((c, i) => pb.leaf(role, c, 60 + i * 140, y, font, 10)),
  });
  const rows: FixtureStruct[] = [];
  rows.push(row(p4, 670, ["Lamp", "Brightness", "Cost"], "TH", "Bold"));
  rows.push({
    role: "TR",
    children: [p4.leaf("TD", "Small Lamps", 60, 650, "Bold", 10)],
  });
  rows.push(row(p4, 630, ["Candle", "dim", "1 cr"], "TD", "Body"));
  rows.push(row(p4, 615, ["Hand lamp", "bright", "3 cr"], "TD", "Body"));
  rows.push(row(p4, 600, ["Lantern", "bright", "5 cr"], "TD", "Body"));
  p5.artifact("FIXTURE MANUAL", 60, 755);
  rows.push(row(p5, 700, ["Beacon", "blazing", "40 cr"], "TD", "Body"));
  rows.push(row(p5, 685, ["Glow rod", "dim", "2 cr"], "TD", "Body"));
  const s4 = [h2, { role: "Table", children: rows }, ...chrome(p4, "3")];
  const s5 = chrome(p5, "4");

  const page = (pb: PageB) => ({ width: W, height: H, ops: pb.ops });
  return {
    tagged: true,
    pages: [page(p1), page(p2), page(p3), page(p4), page(p5)],
    struct: [
      { role: "Document", children: [...s1, ...s2, ...s3, ...s4, ...s5] },
    ],
    outline: [
      { title: "Contents", page: 1 },
      {
        title: "Chapter 2: Playing Along",
        page: 2,
        children: [
          {
            title: "Hazzard Appendix",
            page: 2,
            children: [
              {
                title: "List of Hazards",
                page: 3,
                children: [{ title: "Sidebar: Lamp Safety", page: 3 }],
              },
              { title: "Lamp Tables", page: 4 },
            ],
          },
        ],
      },
    ],
    pageLabels: [{ startPage: 2, first: 1 }],
  };
}

export function untaggedBook(): FixtureDoc {
  const p1 = new PageB(1);
  p1.text("FIXTURE ALMANAC", 60, 700, "Heading", 15);
  p1.text("Lanterns hang over the quiet", 60, 670, "Body", 10);
  p1.text("harbor and sway in the wind.", 60, 656, "Body", 10);
  return { tagged: false, pages: [{ width: 612, height: 792, ops: p1.ops }] };
}

export function webErrata(): FixtureDoc {
  const p1 = new PageB(1);
  const p2 = new PageB(2);
  const items = [
    "Lamp Tables: change the cost of a candle to 2 cr (page 4).",
    "Glowmoth Swarm: the swarm is a level 2 creature (page 3).",
    "Quick Tinker: add the tool trait (page 3).",
  ];
  const h1 = p1.leaf("H1", "Fixture Manual Errata", 60, 700, "Heading", 20);
  const list: FixtureStruct = {
    role: "L",
    children: items.map((t, i) => ({
      role: "LI",
      children: [
        p1.leaf("Lbl", "•", 60, 660 - i * 20, "Body", 10),
        p1.leaf("P", t, 75, 660 - i * 20, "Body", 10),
      ],
    })),
  };
  const s1 = [h1, list];
  const s2 = [
    p2.leaf("P", "Can a glowmoth swarm light a lamp?", 60, 700, "Bold", 11),
    p2.leaf(
      "P",
      "Yes, when it settles on the lamp for a full round.",
      60,
      680,
      "Body",
      10,
    ),
    p2.leaf(
      "P",
      "A swarm that is driven off cannot do so.",
      60,
      660,
      "Body",
      10,
    ),
  ];
  return {
    tagged: true,
    pages: [
      { width: 612, height: 792, ops: p1.ops },
      { width: 612, height: 792, ops: p2.ops },
    ],
    struct: [{ role: "Document", children: [...s1, ...s2] }],
  };
}

export function scenarioDoc(opts: { chronicle?: boolean } = {}): FixtureDoc {
  const pages = [1, 2, 3, 4].map((n) => new PageB(n));
  const [p1, p2, p3, p4] = pages as [PageB, PageB, PageB, PageB];
  const s = [
    p1.leaf("H1", "EVENT 1: THE LANTERN CROSSING", 60, 700, "Heading", 18),
    p1.leaf(
      "P",
      "The party meets the ferry keeper at dusk.",
      60,
      670,
      "Body",
      10,
    ),
    p1.leaf("H2", "SOUTH GATE OBSTACLE 2", 60, 620, "Heading", 14),
    p1.leaf(
      "P",
      "A rusted gate bars the road past the pier.",
      60,
      595,
      "Body",
      10,
    ),
    p2.leaf("H1", "CHRONICLE SHEET", 60, 700, "Heading", 18),
    p2.leaf(
      "P",
      "Record items gained and fame earned here.",
      60,
      670,
      "Body",
      10,
    ),
    ...(opts.chronicle === false
      ? []
      : [p2.leaf("P", "Chronicle   Code: LX-01", 60, 640, "Body", 10)]),
    p3.leaf("H1", "ORC Notice", 60, 700, "Heading", 18),
    p3.leaf(
      "P",
      "This invented notice stands in for a license page.",
      60,
      670,
      "Body",
      10,
    ),
  ];
  p3.artifact("CHRONICLE CODE", 60, 755);
  p4.rect(100, 100, 400, 500);
  return {
    tagged: true,
    pages: pages.map((p) => ({ width: 612, height: 792, ops: p.ops })),
    struct: [{ role: "Document", children: s }],
    outline: [
      { title: "Event 1", page: 1 },
      { title: "Chronicle Sheet", page: 2 },
    ],
  };
}
