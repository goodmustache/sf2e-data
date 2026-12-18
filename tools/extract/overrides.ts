// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { HEADER_COMMENT, loadConfig } from "./config.ts";
import type { Block, BlockKind, Class, Override } from "./types.ts";

const DEFAULT_DIR = join(import.meta.dirname, "overrides");
const KINDS: readonly BlockKind[] = [
  "heading",
  "rules",
  "trait-line",
  "outcome",
  "stat-block",
  "table",
  "sidebar",
  "flavor",
  "list",
  "errata-item",
  "faq-item",
  "form",
  "map-label",
  "boilerplate",
  "caption",
];
const CLASSES: readonly Class[] = ["orc", "reserved", "mixed", "unknown"];
const SET_KEYS = [
  "kind",
  "class",
  "entryType",
  "level",
  "page",
  "headings",
  "drop",
];
const MAX_STRING = 80;

type Obj = Record<string, unknown>;

function fileFor(bookId: string, dir: string): string {
  return join(dir, `${bookId}.yaml`);
}

function fail(file: string, index: number, why: string): never {
  throw new Error(`${file}: item [${index}]: ${why}`);
}

function plain(v: unknown): v is Obj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** A string within the length limit and free of sentence punctuation (EXTRACT-021). */
function checkString(
  v: unknown,
  file: string,
  i: number,
  field: string,
): string {
  if (typeof v !== "string") return fail(file, i, `${field} must be a string`);
  if (v.length > MAX_STRING)
    return fail(file, i, `${field} is over ${MAX_STRING} characters`);
  if (/[.;!?](\s|$)/.test(v))
    return fail(file, i, `${field} contains sentence punctuation`);
  return v;
}

function checkSet(
  raw: unknown,
  file: string,
  i: number,
  entryTypes: () => string[],
): Override["set"] {
  if (!plain(raw)) return fail(file, i, "set must be a mapping");
  for (const k of Object.keys(raw)) {
    if (!SET_KEYS.includes(k))
      fail(file, i, `set.${k} is not allowed (one of ${SET_KEYS.join(", ")})`);
  }
  const set: Override["set"] = {};
  if (raw["kind"] !== undefined) {
    const v = checkString(raw["kind"], file, i, "set.kind");
    if (!KINDS.includes(v as BlockKind))
      fail(file, i, `set.kind must be one of ${KINDS.join(", ")}`);
    set.kind = v as BlockKind;
  }
  if (raw["class"] !== undefined) {
    const v = checkString(raw["class"], file, i, "set.class");
    if (!CLASSES.includes(v as Class))
      fail(file, i, `set.class must be one of ${CLASSES.join(", ")}`);
    set.class = v as Class;
  }
  if (raw["entryType"] !== undefined) {
    const v = checkString(raw["entryType"], file, i, "set.entryType");
    if (!entryTypes().includes(v))
      fail(file, i, "set.entryType must be one of the books.yaml entryTypes");
    set.entryType = v;
  }
  if (raw["level"] !== undefined) {
    const v =
      typeof raw["level"] === "number"
        ? String(raw["level"])
        : checkString(raw["level"], file, i, "set.level");
    if (!/^-?\d+\+?$/.test(v))
      fail(file, i, "set.level must look like 3, -1 or 3+");
    set.level = v;
  }
  if (raw["page"] !== undefined) {
    const p = raw["page"];
    if (p === null) set.page = null;
    else {
      const v =
        typeof p === "number" ? String(p) : checkString(p, file, i, "set.page");
      if (!/^\d+$/.test(v)) fail(file, i, "set.page must be digits or null");
      set.page = v;
    }
  }
  if (raw["headings"] !== undefined) {
    if (!Array.isArray(raw["headings"]))
      fail(file, i, "set.headings must be a list of strings");
    set.headings = raw["headings"].map((h, j) => {
      const v = checkString(h, file, i, `set.headings[${j}]`);
      if (v.trim() === "")
        fail(file, i, `set.headings[${j}] must not be blank`);
      return v;
    });
    if (set.headings.length === 0)
      fail(file, i, "set.headings must hold at least one string");
  }
  if (raw["drop"] !== undefined) {
    if (typeof raw["drop"] !== "boolean")
      fail(file, i, "set.drop must be a boolean");
    set.drop = raw["drop"];
  }
  return set;
}

/** Reads `<dir>/<bookId>.yaml`; absent gives `[]`, an invalid file throws with its path and item index. */
export function readOverrides(
  bookId: string,
  dir: string = DEFAULT_DIR,
): Override[] {
  const file = fileFor(bookId, dir);
  if (!existsSync(file)) return [];
  const text = readFileSync(file, "utf8");
  if (text.split(/\r?\n/)[0] !== HEADER_COMMENT)
    throw new Error(`${file}: the first line must be the header comment`);
  let doc: unknown;
  try {
    doc = parse(text);
  } catch (e) {
    throw new Error(`${file}: ${e instanceof Error ? e.message : String(e)}`, {
      cause: e,
    });
  }
  if (doc === null || doc === undefined) return [];
  if (!Array.isArray(doc))
    throw new Error(`${file}: expected a list of overrides`);
  let types: string[] | undefined;
  const entryTypes = (): string[] => (types ??= loadConfig().entryTypes);
  return doc.map((raw: unknown, i): Override => {
    if (!plain(raw)) return fail(file, i, "expected a mapping");
    for (const k of Object.keys(raw)) {
      if (!["entry", "textSha", "set"].includes(k))
        fail(file, i, `${k} is not allowed (one of entry, textSha, set)`);
    }
    const entry = raw["entry"];
    if (typeof entry !== "string" || !/^[a-z0-9][a-z0-9/@.-]*$/.test(entry))
      fail(file, i, "entry must be a block entry id");
    const textSha = checkString(raw["textSha"], file, i, "textSha");
    if (!/^[0-9a-f]{4,64}$/.test(textSha))
      fail(file, i, "textSha must be 4-64 lowercase hex characters");
    return { entry, textSha, set: checkSet(raw["set"], file, i, entryTypes) };
  });
}

/** sha256 of the file's bytes, or `""` when there is no file. */
export function overridesHash(
  bookId: string,
  dir: string = DEFAULT_DIR,
): string {
  const file = fileFor(bookId, dir);
  return existsSync(file)
    ? createHash("sha256").update(readFileSync(file)).digest("hex")
    : "";
}

/** Applies overrides by entry plus `textSha` prefix; overrides that match no block come back as `"<entry> <textSha>"`. */
export function applyOverrides(
  blocks: Block[],
  overrides: Override[],
): { blocks: Block[]; stale: string[] } {
  const used = new Set<Override>();
  const out: Block[] = [];
  for (const b of blocks) {
    let cur: Block | undefined = b;
    for (const o of overrides) {
      if (b.entry !== o.entry || !b.textSha.startsWith(o.textSha)) continue;
      used.add(o);
      if (cur === undefined) continue;
      const { drop, headings, ...fields } = o.set;
      if (drop === true) cur = undefined;
      else
        cur = {
          ...cur,
          ...fields,
          ...(headings === undefined ? {} : { headings: [...headings] }),
        };
    }
    if (cur !== undefined) out.push(cur);
  }
  return {
    blocks: out,
    stale: overrides
      .filter((o) => !used.has(o))
      .map((o) => `${o.entry} ${o.textSha}`),
  };
}
