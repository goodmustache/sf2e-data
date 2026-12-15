// SPDX-License-Identifier: Apache-2.0
import { titleCase } from "./case.ts";
import { settingsFor } from "./config.ts";
import { glyphTokens } from "./glyphs.ts";
import { clean, isStyledHeading, sizeMode } from "./headings.ts";
import type { BookEntry, BooksConfig, EntryHead, EntryUnit, Placed } from "./types.ts";

/** Types whose stat blocks merge with the H2 above them. */
export const STAT_BLOCK_TYPES = new Set(["CREATURE", "STARSHIP", "HAZARD", "VEHICLE"]);

/** A class-feature level suffix ("SILVER TONGUE 19TH"): the stripped name and the digits. */
export function classFeature(text: string): { name: string; level: string } | undefined {
  const m = /^(.+?)\s+\(?(\d+)(?:st|nd|rd|th)\)?$/i.exec(clean(text));
  return m?.[1] === undefined || m[2] === undefined ? undefined : { name: m[1], level: m[2] };
}

/**
 * Parses an entry heading ("NAME [glyphs] TYPE n") [EXTRACT-011].
 * Level bands, class-feature suffixes and headings whose TYPE is not in `types` are not entries.
 */
export function parseEntryHeading(text: string, types: string[]): EntryHead | undefined {
  const t = clean(text);
  const m = /^(.+?)\s*([–−-]?\d+\+?)$/.exec(t);
  if (m?.[1] === undefined || m[2] === undefined) return undefined;
  const stray = /\[\s*(?=\[[a-z-]+\])/.test(m[1]);
  const head = m[1].replace(/\[\s*(?=\[[a-z-]+\])/g, "").trimEnd();
  const byLength = types.filter((ty) => head.endsWith(ty)).sort((x, y) => y.length - x.length);
  const boundary = (ty: string): boolean => /(?:^|[\s\]])$/.test(head.slice(0, head.length - ty.length));
  const letters = (ty: string): number => (head.slice(0, head.length - ty.length).match(/\p{L}/gu) ?? []).length;
  const type = byLength.find(boundary) ?? byLength.find((ty) => letters(ty) >= 3);
  if (type === undefined) return undefined;

  let rest = head.slice(0, head.length - type.length).trimEnd();
  for (;;) {
    const unglyphed = rest.replace(/\s*\[[a-z-]+\]$/, "");
    const next = unglyphed === rest ? rest : unglyphed.replace(/(\[[a-z-]+\])\s*(?:TO|OR)$/, "$1");
    if (next === rest) break;
    rest = next;
  }
  const name = rest.trim();
  if (!/\p{L}/u.test(name)) return undefined;
  const actions = glyphTokens(head.slice(name.length));
  const out: EntryHead = { name, type, level: m[2].replace(/[–−]/g, "-") };
  if (actions.length > 0) out.actions = actions;
  if (stray) out.needsReview = ["stray-bracket"];
  return out;
}

/** The WORD of an uppercase `… WORD n` heading whose WORD is neither a known TYPE nor a level band; reported so a new type is noticed. */
export function unknownTypeHeading(text: string, types: string[]): string | undefined {
  const t = clean(text);
  if (t !== t.toUpperCase() || parseEntryHeading(t, types) !== undefined) return undefined;
  const word = /^.+\s+([A-Z]{3,})\s+[–−-]?\d+\+?$/.exec(t)?.[1];
  if (word === undefined || word === "LEVEL" || types.includes(word)) return undefined;
  return word;
}

const norm = (s: string): string => clean(s).toLowerCase();

function prefixRelated(a: string, b: string): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short === "" || !long.startsWith(short)) return false;
  const next = long.charAt(short.length);
  return next === "" || !/[\p{L}\p{N}]/u.test(next);
}

/**
 * Whether the entry `name` equals the printed `level` or extends it, so the two can be one level without dropping a
 * printed word. A level that extends the entry's name ("Glowmoth Statistics" over "GLOWMOTH") keeps its own level.
 */
const extendsLevel = (level: string, name: string): boolean => name.length >= level.length && prefixRelated(level, name);

/** Whether `parent` names the entry `name` more closely than `last` does: a subheading under a family heading. */
function closer(parent: string, last: string, name: string): boolean {
  return prefixRelated(parent, name) && Math.abs(parent.length - name.length) < Math.abs(last.length - name.length);
}

/** An open entry; a boxed entry also records the box level its units sit under. */
interface Current { head: EntryHead; path: string[]; level?: string[] }

/**
 * The family headings: main-flow headings with two or more stat blocks under them before the next heading or map
 * page. A family heading is a level of its own above its stat blocks, never merged with the first of them.
 */
function familyHeadings(units: Placed[], isStatBlock: (u: Placed) => boolean): Set<Placed> {
  const families = new Set<Placed>();
  let open: Placed | undefined;
  let count = 0;
  const close = (): void => {
    if (open !== undefined && count >= 2) families.add(open);
  };
  for (const u of units) {
    if (u.sidebar !== undefined || u.role === "Caption") continue;
    if (u.heading !== undefined || u.role === "MapLabel") {
      close();
      open = u.heading === undefined ? undefined : u;
      count = 0;
    } else if (open !== undefined && isStatBlock(u)) count++;
  }
  close();
  return families;
}

/** A level renamed by an entry merge: units whose printed path starts with `from` take `to` instead. */
interface Rename { from: string[]; to: string[] }

const startsWith = (path: string[], prefix: string[]): boolean => prefix.every((l, i) => path[i] === l);

/** The merged level's name: the printed level's casing for the part both names share, the entry's name for the rest. */
function mergedLevel(printed: string | undefined, name: string): string {
  if (printed === undefined || !name.toLowerCase().startsWith(printed.toLowerCase())) return name;
  return printed + name.slice(printed.length);
}

/** An entry's name nested under a level that extends it ("AAC Vigil (Mk 2)" over "AAC VIGIL"), in the level's printed casing. */
function nestedName(level: string | undefined, name: string): string {
  return level !== undefined && prefixRelated(norm(level), norm(name)) && level.toLowerCase().startsWith(name.toLowerCase()) ? level.slice(0, name.length) : name;
}

/**
 * Turns heading-styled units that parse as entry headings into entries and attaches the following units
 * to them [EXTRACT-011]. `entry` selects the book's styled-heading fonts.
 */
export function assignEntries(units: Placed[], config: BooksConfig, entry: BookEntry): { units: EntryUnit[]; unknownTypes: string[] } {
  const settings = settingsFor(config, entry);
  const fonts = new Set(settings.styledHeadingFonts ?? []);
  const types = config.entryTypes;
  const bookBody = sizeMode(units) ?? 0;
  const pageBody = new Map<number, number>();
  for (const page of new Set(units.map((u) => u.pdfPage))) {
    pageBody.set(page, sizeMode(units.filter((u) => u.pdfPage === page)) ?? bookBody);
  }
  const isStyled = (u: Placed): boolean =>
    u.role !== "Caption" && u.cells === undefined && u.text.trim() !== "" &&
    (/^H[1-3]$/.test(u.role) || isStyledHeading(u, pageBody.get(u.pdfPage) ?? bookBody, fonts));
  const entryHead = (u: Placed): EntryHead | undefined => (u.heading === undefined && isStyled(u) ? parseEntryHeading(u.text, types) : undefined);
  const families = familyHeadings(units, (u) => STAT_BLOCK_TYPES.has(entryHead(u)?.type ?? ""));

  const unknown: string[] = [];
  const out: EntryUnit[] = [];
  let current: Current | undefined;
  let box: Current | undefined;
  let lastHead: Placed | undefined;
  let family = false;
  const entryPaths = new Set<string>();

  let renames: Rename[] = [];
  /** Gives the units read before an entry under the level `renamed` the entry's merged `path`, back to the previous entry. */
  const renameBack = (renamed: string[], path: string[]): void => {
    for (let i = out.length - 1; i >= 0; i--) {
      const x = out[i];
      if (x === undefined || x.entry !== undefined || !startsWith(x.entryPath, renamed)) break;
      out[i] = { ...x, entryPath: [...path, ...x.entryPath.slice(renamed.length)] };
    }
  };

  for (const printed of units) {
    // A level renamed by an entry merge is renamed for every unit under it until the level closes.
    // A caption sits under whatever path is current, so it never ends a rename.
    if (printed.role !== "Caption") renames = renames.filter((r) => startsWith(printed.headings, r.from));
    const rename = renames.reduce<Rename | undefined>((best, r) => (best === undefined || r.from.length > best.from.length ? r : best), undefined);
    const u: Placed = rename === undefined ? printed : { ...printed, headings: [...rename.to, ...printed.headings.slice(rename.from.length)] };
    // Back matter, or a new top level, is never part of the entry open before it.
    if (current !== undefined && u.headings[0] !== current.path[0]) current = undefined;
    // A map page closes any open entry: a map label is never part of an entry's body or an entry heading.
    if (u.role === "MapLabel") {
      current = undefined;
      family = false;
      out.push({ ...u, entryPath: u.headings });
      continue;
    }
    // A box holds its own entries: one starts at an entry heading in the box and ends with the box or at a heading
    // in it, and the main-flow entry open before the box resumes after it.
    if (u.sidebar !== undefined) {
      if (box !== undefined && (u.heading !== undefined || !startsWith(u.headings, box.level ?? []))) box = undefined;
      const head = entryHead(u);
      if (head !== undefined) {
        const name = titleCase(head.name, undefined, config.keepCaps);
        const title = u.headings.at(-1);
        const merge = title !== undefined && extendsLevel(norm(title), norm(head.name));
        const path = merge ? [...u.headings.slice(0, -1), mergedLevel(title, name)] : [...u.headings, nestedName(title, name)];
        if (merge && !startsWith(path, u.headings)) {
          renameBack(u.headings, path);
          renames.push({ from: printed.headings, to: path });
        }
        box = { head, path, level: merge ? path : u.headings };
        entryPaths.add(JSON.stringify(path));
        out.push({ ...u, entry: head, entryPath: path });
        continue;
      }
      out.push(box === undefined ? { ...u, entryPath: u.headings } : { ...u, entry: box.head, entryPath: box.path });
      continue;
    }
    box = undefined;
    const styled = isStyled(u);

    if (styled && u.heading === undefined) {
      const head = parseEntryHeading(u.text, types);
      if (head !== undefined) {
        const name = titleCase(head.name, undefined, config.keepCaps);
        let base = u.headings;
        while (base.length > 0 && entryPaths.has(JSON.stringify(base))) base = base.slice(0, -1);
        const closes = base !== u.headings;
        const last = base.at(-1);
        const parent = base.at(-2);
        const subheading = parent !== undefined && last !== undefined && closer(norm(parent), norm(last), norm(head.name));
        const merge =
          STAT_BLOCK_TYPES.has(head.type) && last !== undefined && lastHead !== undefined && !subheading &&
          (closes || lastHead.headings.length === u.headings.length) && extendsLevel(norm(last), norm(head.name));
        const equal = last !== undefined && norm(last) === norm(head.name);
        // A family heading stays its own level, with each of its stat blocks a level under it.
        const renamed = family ? undefined : merge || equal ? base : undefined;
        const path = renamed === undefined ? [...base, nestedName(last, name)] : [...renamed.slice(0, -1), mergedLevel(renamed.at(-1), name)];
        // The level's own heading and the units under it up to this entry take the merged path, so one entry cites one path.
        if (renamed !== undefined && !startsWith(path, renamed)) {
          renameBack(renamed, path);
          renames.push({ from: printed.headings.slice(0, renamed.length), to: path });
        }
        current = { head, path };
        entryPaths.add(JSON.stringify(path));
        out.push({ ...u, entry: head, entryPath: path });
        continue;
      }
      const word = unknownTypeHeading(u.text, types);
      if (word !== undefined) {
        if (!unknown.includes(word)) unknown.push(word);
        current = undefined;
      }
    } else if (styled) {
      const word = unknownTypeHeading(u.text, types);
      if (word !== undefined && !unknown.includes(word)) unknown.push(word);
    }

    if (u.heading !== undefined) {
      current = undefined;
      lastHead = u;
      family = families.has(printed);
      const feature = classFeature(u.text);
      out.push(feature === undefined ? { ...u, entryPath: u.headings } : { ...u, entryPath: u.headings, level: feature.level });
      continue;
    }
    out.push(current ? { ...u, entry: current.head, entryPath: current.path } : { ...u, entryPath: u.headings });
  }
  return { units: out, unknownTypes: unknown };
}
