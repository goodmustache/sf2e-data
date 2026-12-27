// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { parse } from "yaml";
import type {
  BookEntry,
  BooksConfig,
  OutlineCorrection,
  OutlineRef,
  Profile,
  ProfileSettings,
  SourceKind,
} from "./types.ts";

const PROFILES: readonly Profile[] = [
  "tagged",
  "absalom",
  "scenario",
  "web",
  "sheet",
  "map",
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
    "glyphMap",
    "footerFont",
    "sidebarTitleFont",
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
  if (o["glyphMap"] !== undefined || !partial) {
    const g = obj(o["glyphMap"], `${path}.glyphMap`);
    out.glyphMap = Object.fromEntries(
      Object.entries(g).map(([k, x]) => [k, str(x, `${path}.glyphMap.${k}`)]),
    );
  }
  for (const k of ["footerFont", "sidebarTitleFont", "glyphFont"] as const) {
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
    "mapPages",
    "sheetPages",
    "ocrPages",
    "outline",
    "settings",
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
  if (o["reserved"] !== undefined)
    entry.reserved = list(o["reserved"], `${path}.reserved`, (x, p) =>
      list(x, p, str),
    );
  for (const k of ["mapPages", "sheetPages", "ocrPages"] as const) {
    if (o[k] !== undefined) entry[k] = list(o[k], `${path}.${k}`, num);
  }
  if (o["outline"] !== undefined)
    entry.outline = list(o["outline"], `${path}.outline`, correction);
  if (o["settings"] !== undefined)
    entry.settings = settings(o["settings"], `${path}.settings`, true);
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
  return {
    books,
    profiles,
    entryTypes: list(root["entryTypes"], "entryTypes", str),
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
    glyphMap: { ...base.glyphMap, ...own.glyphMap },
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

/** Hash of every books.yaml setting that applies to one book. */
export function bookSettingsHash(
  config: BooksConfig,
  entry: BookEntry,
): string {
  const applied = {
    entry,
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
