// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { parse } from "yaml";
import type {
  BookEntry,
  BooksConfig,
  ExcerptEntry,
  ExcerptNames,
  NamedIn,
  OutlineCorrection,
  OutlineRef,
  Profile,
  ProfileSettings,
  SourceKind,
} from "./types.ts";

const PROFILES: readonly Profile[] = [
  "tagged",
  "scenario",
  "web",
  "sheet",
  "map",
  "excerpt",
];
const KINDS: readonly SourceKind[] = [
  "core",
  "adventure",
  "errata",
  "faq",
  "blog",
  "scenario",
  "supplement",
];
const BAND_KEYS = ["sideTabX", "headerY", "chapterTabY", "footerY"] as const;
const SHA = /^[0-9a-f]{64}$/;
/** The shape of a book id: it names a folder, so nothing else is allowed. */
export const ID = /^[a-z0-9-]+$/;
/** Page size of the core books, in points. */
const CORE_AREA = 603 * 783;

/** First line of books.yaml and of every overrides file. */
export const HEADER_COMMENT =
  "# Names in this file belong to Paizo Inc. and are used as descriptive references under the Paizo Community Use Policy. They are not covered by the Apache-2.0 grant of tools/LICENSE.";

export const DEFAULT_BOOKS_YAML = join(import.meta.dirname, "books.yaml");

class ConfigError extends Error {}

type Obj = Record<string, unknown>;

function fail(path: string, expected: string): never {
  throw new ConfigError(`books.yaml: ${path}: expected ${expected}`);
}

function obj(v: unknown, path: string): Obj {
  if (typeof v !== "object" || v === null || Array.isArray(v))
    fail(path, "a mapping");
  return v as Obj;
}

function str(v: unknown, path: string): string {
  if (typeof v !== "string" || v === "") fail(path, "a non-empty string");
  return v;
}

function list<T>(
  v: unknown,
  path: string,
  item: (x: unknown, p: string) => T,
): T[] {
  if (!Array.isArray(v)) fail(path, "a list");
  return v.map((x, i) => item(x, `${path}[${i}]`));
}

function num(v: unknown, path: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) fail(path, "a number");
  return v;
}

function noExtra(o: Obj, path: string, allowed: readonly string[]): void {
  for (const k of Object.keys(o)) {
    if (!allowed.includes(k))
      fail(`${path}.${k}`, `a known key (one of ${allowed.join(", ")})`);
  }
}

function oneOf<T extends string>(
  v: unknown,
  path: string,
  allowed: readonly T[],
): T {
  if (typeof v !== "string" || !allowed.includes(v as T))
    fail(path, `one of ${allowed.join(", ")}`);
  return v as T;
}

function settings(
  v: unknown,
  path: string,
  partial: boolean,
): Partial<ProfileSettings> {
  const o = obj(v, path);
  noExtra(o, path, [
    "bands",
    "footerFont",
    "glyphFont",
    "styledHeadingFonts",
    "proseFonts",
  ]);
  const out: Partial<ProfileSettings> = {};
  if (o["bands"] !== undefined || !partial) {
    const b = obj(o["bands"], `${path}.bands`);
    const bands: Partial<Record<(typeof BAND_KEYS)[number], number>> = {};
    for (const k of BAND_KEYS) {
      if (b[k] !== undefined || !partial)
        bands[k] = num(b[k], `${path}.bands.${k}`);
    }
    out.bands = bands as ProfileSettings["bands"];
  }
  for (const k of ["footerFont", "glyphFont"] as const) {
    if (o[k] !== undefined) out[k] = str(o[k], `${path}.${k}`);
  }
  if (o["styledHeadingFonts"] !== undefined)
    out.styledHeadingFonts = list(
      o["styledHeadingFonts"],
      `${path}.styledHeadingFonts`,
      str,
    );
  if (o["proseFonts"] !== undefined)
    out.proseFonts = list(o["proseFonts"], `${path}.proseFonts`, str);
  return out;
}

function outlineRef(o: Obj, path: string): OutlineRef {
  return {
    title: str(o["title"], `${path}.title`),
    pdfPage: num(o["pdfPage"], `${path}.pdfPage`),
  };
}

function correction(v: unknown, path: string): OutlineCorrection {
  const o = obj(v, path);
  noExtra(o, path, ["title", "pdfPage", "as", "under"]);
  if (o["as"] === undefined && o["under"] === undefined)
    fail(path, "`as`, `under` or both");
  const out: OutlineCorrection = outlineRef(o, path);
  if (o["as"] !== undefined) out.as = str(o["as"], `${path}.as`);
  if (o["under"] !== undefined) {
    const under = obj(o["under"], `${path}.under`);
    noExtra(under, `${path}.under`, ["title", "pdfPage"]);
    out.under = outlineRef(under, `${path}.under`);
  }
  return out;
}

/** The `namedIn` of a listed entry or of listed names, checked on its own. */
function namedInList(v: unknown, path: string): NamedIn[] {
  const namedIn = list(v, path, (x, p): NamedIn => {
    const n = obj(x, p);
    noExtra(n, p, ["book", "page", "errata"]);
    return {
      book: str(n["book"], `${p}.book`),
      page: str(n["page"], `${p}.page`),
      ...(n["errata"] === undefined
        ? {}
        : { errata: str(n["errata"], `${p}.errata`) }),
    };
  });
  if (namedIn.length === 0) fail(path, "at least one book that names it");
  return namedIn;
}

/** One entry of an `excerpt` book, checked on its own. */
function excerptEntry(v: unknown, path: string): ExcerptEntry {
  const o = obj(v, path);
  noExtra(o, path, [
    "heading",
    "type",
    "level",
    "pdfPages",
    "under",
    "blocks",
    "blocksSha",
    "namedIn",
  ]);
  const pdfPages = list(o["pdfPages"], `${path}.pdfPages`, num);
  const first = pdfPages[0];
  if (
    first === undefined ||
    !Number.isInteger(first) ||
    first < 1 ||
    pdfPages.some((p, i) => p !== first + i)
  )
    fail(`${path}.pdfPages`, "consecutive PDF page numbers, first to last");
  const level = str(o["level"], `${path}.level`);
  if (!/^\d+$/.test(level)) fail(`${path}.level`, "a whole number in quotes");
  const under = list(o["under"], `${path}.under`, str);
  if (under.length === 0) fail(`${path}.under`, "at least one printed level");
  const blocks = num(o["blocks"], `${path}.blocks`);
  if (!Number.isInteger(blocks) || blocks < 1)
    fail(`${path}.blocks`, "how many blocks the entry has");
  const blocksSha = str(o["blocksSha"], `${path}.blocksSha`);
  if (!/^[0-9a-f]{64}$/.test(blocksSha))
    fail(`${path}.blocksSha`, "a sha256 in lowercase hex");
  return {
    heading: str(o["heading"], `${path}.heading`),
    type: str(o["type"], `${path}.type`),
    level,
    pdfPages,
    under,
    blocks,
    blocksSha,
    namedIn: namedInList(o["namedIn"], `${path}.namedIn`),
  };
}

/** The `entries` of a book, which the `excerpt` profile needs and no other may have [EXTRACT-045]. */
function excerptEntries(
  v: unknown,
  path: string,
  profile: Profile,
): ExcerptEntry[] | undefined {
  if (profile !== "excerpt") {
    if (v !== undefined) fail(path, "no entries unless the profile is excerpt");
    return undefined;
  }
  const entries = list(v, path, excerptEntry);
  if (entries.length === 0) fail(path, "at least one entry");
  const seen = new Set<string>();
  entries.forEach((e, i) => {
    const key = slug(e.heading);
    if (seen.has(key))
      fail(`${path}[${i}].heading`, `a unique heading (${e.heading} repeats)`);
    seen.add(key);
  });
  return entries;
}

/** One item of the `names` of an `excerpt` book, checked on its own. */
function excerptName(v: unknown, path: string): ExcerptNames {
  const o = obj(v, path);
  noExtra(o, path, ["kind", "page", "names", "namedIn"]);
  const names = list(o["names"], `${path}.names`, str);
  if (names.length === 0) fail(`${path}.names`, "at least one name");
  return {
    kind: oneOf(o["kind"], `${path}.kind`, ["language"] as const),
    page: str(o["page"], `${path}.page`),
    names,
    namedIn: namedInList(o["namedIn"], `${path}.namedIn`),
  };
}

/** The `names` of a book, which only the `excerpt` profile may have [EXTRACT-045]. */
function excerptNames(
  v: unknown,
  path: string,
  profile: Profile,
): ExcerptNames[] | undefined {
  if (v === undefined) return undefined;
  if (profile !== "excerpt")
    fail(path, "no names unless the profile is excerpt");
  const names = list(v, path, excerptName);
  if (names.length === 0) fail(path, "at least one item");
  return names;
}

/** Checks each listed entry's type, and the books that name it or the listed names, against the rest of the file. */
function checkExcerpts(books: BookEntry[], entryTypes: string[]): void {
  const naming = books.filter((b) => b.entries === undefined).map((b) => b.id);
  const checkNamedIn = (namedIn: NamedIn[], path: string): void => {
    namedIn.forEach((n, j) => {
      for (const k of ["book", "errata"] as const) {
        const id = n[k];
        if (id !== undefined && !naming.includes(id))
          fail(`${path}.namedIn[${j}].${k}`, "the id of a registered book");
      }
    });
  };
  for (const b of books) {
    b.entries?.forEach((e, i) => {
      const path = `books.${b.sha256}.entries[${i}]`;
      oneOf(e.type, `${path}.type`, entryTypes);
      checkNamedIn(e.namedIn, path);
    });
    b.names?.forEach((n, i) => {
      checkNamedIn(n.namedIn, `books.${b.sha256}.names[${i}]`);
    });
  }
}

function book(sha: string, v: unknown, path: string): BookEntry {
  if (!SHA.test(sha)) fail(path, "a 64-hex sha256 key");
  const o = obj(v, path);
  noExtra(o, path, [
    "id",
    "title",
    "kind",
    "profile",
    "errataFor",
    "reserved",
    "notReserved",
    "mapPages",
    "sheetPages",
    "ocrPages",
    "outline",
    "settings",
    "entries",
    "names",
  ]);
  const id = str(o["id"], `${path}.id`);
  if (!ID.test(id)) fail(`${path}.id`, "only a-z, 0-9 and -");
  const entry: BookEntry = {
    sha256: sha,
    id,
    title: str(o["title"], `${path}.title`),
    kind: oneOf(o["kind"], `${path}.kind`, KINDS),
    profile: oneOf(o["profile"], `${path}.profile`, PROFILES),
  };
  if (o["errataFor"] !== undefined)
    entry.errataFor = list(o["errataFor"], `${path}.errataFor`, str);
  for (const k of ["reserved", "notReserved"] as const) {
    if (o[k] !== undefined)
      entry[k] = list(o[k], `${path}.${k}`, (x, p) => list(x, p, str));
  }
  for (const k of ["mapPages", "sheetPages", "ocrPages"] as const) {
    if (o[k] !== undefined) entry[k] = list(o[k], `${path}.${k}`, num);
  }
  if (o["outline"] !== undefined)
    entry.outline = list(o["outline"], `${path}.outline`, correction);
  if (o["settings"] !== undefined)
    entry.settings = settings(o["settings"], `${path}.settings`, true);
  const entries = excerptEntries(
    o["entries"],
    `${path}.entries`,
    entry.profile,
  );
  if (entries !== undefined) entry.entries = entries;
  const names = excerptNames(o["names"], `${path}.names`, entry.profile);
  if (names !== undefined) entry.names = names;
  return entry;
}

/** Loads and validates books.yaml; an invalid field throws with its YAML path. */
export function loadConfig(path: string = DEFAULT_BOOKS_YAML): BooksConfig {
  const root = obj(parse(readFileSync(path, "utf8")) as unknown, "$");
  const booksNode = obj(root["books"], "books");
  const books = Object.entries(booksNode).map(([sha, v]) =>
    book(sha, v, `books.${sha}`),
  );
  const ids = new Set<string>();
  for (const b of books) {
    if (ids.has(b.id))
      fail(`books.${b.sha256}.id`, `a unique id (${b.id} repeats)`);
    ids.add(b.id);
  }
  const profilesNode = obj(root["profiles"], "profiles");
  const profiles = {} as Record<Profile, ProfileSettings>;
  for (const p of PROFILES)
    profiles[p] = settings(
      profilesNode[p],
      `profiles.${p}`,
      false,
    ) as ProfileSettings;
  for (const k of Object.keys(profilesNode))
    oneOf(k, `profiles.${k}`, PROFILES);
  const entryTypes = list(root["entryTypes"], "entryTypes", str);
  checkExcerpts(books, entryTypes);
  return {
    books,
    profiles,
    entryTypes,
    keepCaps: list(root["keepCaps"], "keepCaps", str),
    reservedHeadings: list(root["reservedHeadings"], "reservedHeadings", str),
    skipDirs:
      root["skipDirs"] === undefined
        ? []
        : list(root["skipDirs"], "skipDirs", skipDir),
  };
}

/** A folder relative to `--pdfs` that stays inside it. */
function skipDir(v: unknown, path: string): string {
  const s = str(v, path);
  if (isAbsolute(s) || s.split(/[\\/]/).includes(".."))
    fail(path, "a folder inside --pdfs, relative to it");
  return s;
}

/** Lowercase ASCII words joined by `-`: NFKD, marks stripped, anything else a separator. */
export function slug(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** The profile's settings with the book's own merged over them. */
export function settingsFor(
  config: BooksConfig,
  entry: BookEntry,
): ProfileSettings {
  const base = config.profiles[entry.profile];
  const own = entry.settings ?? {};
  return {
    ...base,
    ...own,
    bands: { ...base.bands, ...own.bands },
  };
}

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (typeof v === "object" && v !== null) {
    const o = v as Obj;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

/** Hash of an excerpt book's list of entries [EXTRACT-046]. */
export function entriesHash(entries: readonly ExcerptEntry[]): string {
  return createHash("sha256").update(canonical(entries)).digest("hex");
}

/** Hash of every books.yaml setting that the extraction of one book uses, so not of its `names` [EXTRACT-045]. */
export function bookSettingsHash(
  config: BooksConfig,
  entry: BookEntry,
): string {
  const applied = {
    entry: { ...entry, names: undefined },
    profile: config.profiles[entry.profile],
    entryTypes: config.entryTypes,
    keepCaps: config.keepCaps,
    reservedHeadings: config.reservedHeadings,
  };
  return createHash("sha256").update(canonical(applied)).digest("hex");
}

/**
 * The registered entry for a PDF, or an unregistered one derived from its file name, real absolute path and page size.
 * `realPath` defaults to `file`.
 */
export function bookFor(
  config: BooksConfig,
  sha256: string,
  file: string,
  pageSize: { pages: number; width: number; height: number },
  realPath: string = file,
): BookEntry {
  const registered = config.books.find((b) => b.sha256 === sha256);
  if (registered !== undefined) return registered;
  const stem = basename(file).replace(/\.pdf$/i, "");
  const lower = stem.toLowerCase();
  const id =
    slug(stem.replace(/ - PZO\w*$/i, "")) || `book-${sha256.slice(0, 12)}`;
  const entry: BookEntry = {
    sha256,
    id,
    title: stem,
    kind: "core",
    profile: "tagged",
    unregistered: true,
  };
  const web = lower.includes("blog")
    ? "blog"
    : lower.includes("faq")
      ? "faq"
      : lower.includes("errata")
        ? "errata"
        : undefined;
  if (web !== undefined) {
    entry.kind = web;
    entry.profile = "web";
    entry.errataFor = config.books
      .filter((b) => b.kind === "core")
      .map((b) => b.id);
    return entry;
  }
  const path = `/${file}`;
  const segments = realPath.split(/[\\/]/);
  const scenario =
    /Society Scenario/i.test(stem) ||
    segments.includes("Starfinder Society") ||
    path.includes("/Starfinder Society/");
  entry.kind = path.includes("/Supplement/")
    ? "supplement"
    : scenario
      ? "scenario"
      : "core";
  if (scenario && entry.kind === "scenario") {
    entry.profile = "scenario";
    return entry;
  }
  const sheet =
    pageSize.pages <= 4 || pageSize.width * pageSize.height >= 1.5 * CORE_AREA;
  entry.profile = sheet ? "sheet" : "tagged";
  return entry;
}
