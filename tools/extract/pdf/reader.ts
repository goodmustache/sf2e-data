// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import type {
  PDFDocumentProxy,
  PDFPageProxy,
} from "pdfjs-dist/legacy/build/pdf.mjs";
import type {
  OutlineNode,
  RawDoc,
  RawPage,
  StructNode,
  TextItem,
} from "../types.ts";

const PDFJS_DIR = join(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "node_modules",
  "pdfjs-dist",
);

/** pdfjs reports bogus widths for some glyphs (one character at 1000+ pt): at most 2.1 x size per character (the widest real multi-character item in Absalom Station measures 2.03). */
export function clampWidth(width: number, str: string, size: number): number {
  return Math.min(width, Math.max(str.length, 1) * size * 2.1);
}

/** The pdfjs typings omit `isEvalSupported`; the option is still passed. */
interface ReaderOptions {
  data: Uint8Array;
  standardFontDataUrl: string;
  cMapUrl: string;
  cMapPacked: boolean;
  isEvalSupported: boolean;
  useSystemFonts: boolean;
  fontExtraProperties: boolean;
}

interface Dest {
  0: unknown;
}
interface OutlineItem {
  title: string;
  dest: string | Dest | null;
  items: OutlineItem[];
}
interface StructJson {
  role?: string;
  type?: string;
  id?: string;
  children?: StructJson[];
}
interface MarkedFrame {
  tag: string;
  mcid?: number;
}

const SUBSET_PREFIX = /^[A-Z]{6}\+/;
const MCID_SUFFIX = /_mc(\d+)$/;

function mcidOf(id: unknown): number | undefined {
  if (typeof id === "number") return id;
  if (typeof id !== "string") return undefined;
  const m = MCID_SUFFIX.exec(id);
  return m?.[1] === undefined ? undefined : Number(m[1]);
}

function mapStruct(node: StructJson): StructNode {
  const mcids: number[] = [];
  const mcidAt: number[] = [];
  const children: StructNode[] = [];
  for (const child of node.children ?? []) {
    // pdfjs reports /Stm (form XObject) content children the same way; they are treated as page MCIDs.
    if (child.type === "content") {
      const n = mcidOf(child.id);
      if (n !== undefined) {
        mcids.push(n);
        mcidAt.push(children.length);
      }
    } else if (child.role !== undefined) {
      children.push(mapStruct(child));
    }
  }
  return { role: node.role ?? "", mcids, children, mcidAt };
}

async function resolvePage(
  pdf: PDFDocumentProxy,
  dest: OutlineItem["dest"],
): Promise<number | undefined> {
  const explicit =
    typeof dest === "string" ? await pdf.getDestination(dest) : dest;
  const target: unknown = explicit?.[0];
  if (target === null || target === undefined) return undefined;
  if (typeof target === "number") return target + 1;
  if (typeof target !== "object") return undefined;
  try {
    return (
      (await pdf.getPageIndex(
        target as Parameters<PDFDocumentProxy["getPageIndex"]>[0],
      )) + 1
    );
  } catch {
    return undefined;
  }
}

async function mapOutline(
  pdf: PDFDocumentProxy,
  nodes: OutlineItem[],
): Promise<OutlineNode[]> {
  const out: OutlineNode[] = [];
  for (const n of nodes) {
    const pdfPage = await resolvePage(pdf, n.dest);
    const children = await mapOutline(pdf, n.items);
    out.push(
      pdfPage === undefined
        ? { title: n.title, children }
        : { title: n.title, pdfPage, children },
    );
  }
  return out;
}

async function readPage(
  pdf: PDFDocumentProxy,
  pdfPage: number,
): Promise<RawPage> {
  const page: PDFPageProxy = await pdf.getPage(pdfPage);
  await page.getOperatorList();
  const content = await page.getTextContent({
    includeMarkedContent: true,
    disableNormalization: true,
  });
  const view = page.view;
  const stack: MarkedFrame[] = [];
  const items: TextItem[] = [];
  for (const raw of content.items) {
    if ("str" in raw) {
      const t = raw.transform;
      const font = page.commonObjs.has(raw.fontName)
        ? ((page.commonObjs.get(raw.fontName) as { name?: string }).name ??
          raw.fontName)
        : raw.fontName;
      const size = Math.hypot(t[2] ?? 0, t[3] ?? 0);
      const item: TextItem = {
        str: raw.str,
        x: t[4] ?? 0,
        y: t[5] ?? 0,
        w: clampWidth(raw.width, raw.str, size),
        h: raw.height,
        font: font.replace(SUBSET_PREFIX, ""),
        size,
        hasEOL: raw.hasEOL,
      };
      const mcid = [...stack].reverse().find((f) => f.mcid !== undefined)?.mcid;
      if (mcid !== undefined) item.mcid = mcid;
      if (stack.some((f) => f.tag === "Artifact")) item.artifact = true;
      items.push(item);
    } else if (
      raw.type === "beginMarkedContentProps" ||
      raw.type === "beginMarkedContent"
    ) {
      const frame: MarkedFrame = { tag: (raw as { tag?: string }).tag ?? "" };
      const mcid = "id" in raw ? mcidOf(raw.id) : undefined;
      if (mcid !== undefined) frame.mcid = mcid;
      stack.push(frame);
    } else if (raw.type === "endMarkedContent") {
      stack.pop();
    }
  }
  const tree = (await page.getStructTree()) as StructJson | null;
  const result: RawPage = {
    pdfPage,
    width: (view[2] ?? 0) - (view[0] ?? 0),
    height: (view[3] ?? 0) - (view[1] ?? 0),
    items,
  };
  if (tree) result.struct = mapStruct(tree);
  page.cleanup();
  return result;
}

export async function readPdf(
  path: string,
  opts?: { pages?: number[] },
): Promise<RawDoc> {
  const bytes = await readFile(path);
  const options: ReaderOptions = {
    data: new Uint8Array(bytes),
    standardFontDataUrl: `${join(PDFJS_DIR, "standard_fonts")}/`,
    cMapUrl: `${join(PDFJS_DIR, "cmaps")}/`,
    cMapPacked: true,
    isEvalSupported: false,
    useSystemFonts: false,
    fontExtraProperties: true,
  };
  const task = getDocument(options);
  try {
    const pdf = await task.promise;
    const wanted =
      opts?.pages ?? Array.from({ length: pdf.numPages }, (_, i) => i + 1);
    const pages: RawPage[] = [];
    for (const n of wanted) pages.push(await readPage(pdf, n));
    const labels = await pdf.getPageLabels();
    const outline = (await pdf.getOutline()) as OutlineItem[] | null;
    const doc: RawDoc = {
      file: path,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      pdfPages: pdf.numPages,
      outline: outline ? await mapOutline(pdf, outline) : [],
      pages,
    };
    if (labels) doc.pageLabels = labels;
    return doc;
  } finally {
    await task.destroy();
  }
}
