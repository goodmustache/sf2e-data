// SPDX-License-Identifier: Apache-2.0
import { escapeForLog } from "../../scripts/cli.mjs";
import { normalizeForSearch } from "./normalize.ts";
import type { Block, BlockKind } from "./types.ts";

export function textOf(b: Block | undefined): string {
  if (b === undefined) return "";
  if (b.cells !== undefined)
    return b.cells.map((r) => r.join(" | ")).join("\n");
  return b.text ?? "";
}

/** At most `width` characters, with `…` marking a cut. */
export function cut(line: string, width: number | undefined): string {
  if (width === undefined) return line;
  const chars = Array.from(line);
  return chars.length > width ? `${chars.slice(0, width).join("")}…` : line;
}

// Keyed by the type, so a kind added to `BlockKind` fails to typecheck here.
const KIND_SET: Record<BlockKind, true> = {
  heading: true,
  rules: true,
  "trait-line": true,
  outcome: true,
  "stat-block": true,
  table: true,
  sidebar: true,
  flavor: true,
  list: true,
  "errata-item": true,
  "faq-item": true,
  form: true,
  "map-label": true,
  boilerplate: true,
  caption: true,
};
export const KINDS: string[] = Object.keys(KIND_SET);

const FIELD_VALUES = {
  id: (b: Block) => b.id,
  kind: (b: Block) => b.kind,
  page: (b: Block) => b.page,
  pdfPage: (b: Block) => b.pdfPage,
  class: (b: Block) => b.class,
  headings: (b: Block) => b.headings,
  bbox: (b: Block) => b.bbox ?? null,
  text: textOf,
};
export type Field = keyof typeof FIELD_VALUES;
export const FIELDS = Object.keys(FIELD_VALUES) as Field[];
export const DEFAULT_FIELDS: Field[] = ["id", "kind", "page", "class", "text"];
export const isField = (s: string): s is Field =>
  (FIELDS as string[]).includes(s);

export interface BlockFilter {
  pdfPages?: [number, number];
  page?: string;
  heading?: string;
  entry?: string;
  kind?: string;
}

/** `heading` and `entry` are plain text, matched as a substring under search normalization. */
export function filterBlocks(
  blocks: Block[],
  filter: BlockFilter,
  entryNames: Map<string, string>,
): Block[] {
  const contains = (value: string, wanted: string): boolean =>
    normalizeForSearch(value).includes(normalizeForSearch(wanted));
  const { pdfPages, page, heading, entry, kind } = filter;
  return blocks.filter(
    (b) =>
      (pdfPages === undefined ||
        (b.pdfPage >= pdfPages[0] && b.pdfPage <= pdfPages[1])) &&
      (page === undefined || b.page === page) &&
      (kind === undefined || b.kind === kind) &&
      (heading === undefined || contains(b.headings.join(" › "), heading)) &&
      (entry === undefined ||
        contains(b.entry, entry) ||
        contains(entryNames.get(b.entry) ?? "", entry)),
  );
}

/** The requested fields of a block, unescaped; `width` cuts the text. */
export function blockFields(
  b: Block,
  fields: Field[],
  width: number | undefined,
): Record<string, unknown> {
  return Object.fromEntries(
    fields.map((f) => [
      f,
      f === "text" ? cut(textOf(b), width) : FIELD_VALUES[f](b),
    ]),
  );
}

/** The content of a JSON string, with DEL and U+2028 and U+2029 escaped too, as `escapeForLog` does; `#` stays. */
const escapeTsv = (s: string): string =>
  s
    .split("#")
    .map((part) => escapeForLog(part).slice(1, -1))
    .join("#");

/** One line: headings joined by `›`, bbox numbers by commas, an unprinted page `?`. */
export function tsvLine(row: Record<string, unknown>): string {
  return Object.entries(row)
    .map(([field, value]) => {
      if (value === null) return field === "page" ? "?" : "";
      if (Array.isArray(value))
        return escapeTsv(value.join(field === "bbox" ? "," : " › "));
      return escapeTsv(
        typeof value === "number" ? `${value}` : (value as string),
      );
    })
    .join("\t");
}
