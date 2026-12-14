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

/** Whether `parent` names the entry `name` more closely than `last` does: a subheading under a family heading. */
function closer(parent: string, last: string, name: string): boolean {
  return prefixRelated(parent, name) && Math.abs(parent.length - name.length) < Math.abs(last.length - name.length);
}

interface Current { head: EntryHead; path: string[] }

/** A level renamed by an entry merge: units whose printed path starts with `from` take `to` instead. */
interface Rename { from: string[]; to: string[] }

const startsWith = (path: string[], prefix: string[]): boolean => prefix.every((l, i) => path[i] === l);

/** The merged level's name: the printed level's casing for the part both names share, the entry's name for the rest. */
function mergedLevel(printed: string | undefined, name: string): string {
  if (printed === undefined) return name;
  const p = printed.toLowerCase();
  const n = name.toLowerCase();
  if (n.startsWith(p)) return printed + name.slice(printed.length);
  if (p.startsWith(n)) return printed.slice(0, name.length);
  return name;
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

  const unknown: string[] = [];
  const out: EntryUnit[] = [];
  let current: Current | undefined;
  let lastHead: Placed | undefined;
  const entryPaths = new Set<string>();

  let renames: Rename[] = [];

  for (const printed of units) {
    // A level renamed by an entry merge is renamed for every unit under it until the level closes.
    // A caption sits under whatever path is current, so it never ends a rename.
    if (printed.role !== "Caption") renames = renames.filter((r) => startsWith(printed.headings, r.from));
    const rename = renames.reduce<Rename | undefined>((best, r) => (best === undefined || r.from.length > best.from.length ? r : best), undefined);
    const u: Placed = rename === undefined ? printed : { ...printed, headings: [...rename.to, ...printed.headings.slice(rename.from.length)] };
    // A map page closes any open entry: a map label is never part of an entry's body or an entry heading.
    if (u.role === "MapLabel") {
      current = undefined;
      out.push({ ...u, entryPath: u.headings });
      continue;
    }
    if (u.sidebar !== undefined) {
      out.push({ ...u, entryPath: u.headings });
      continue;
    }
    const styled =
      u.role !== "Caption" && u.cells === undefined && u.text.trim() !== "" &&
      (/^H[1-3]$/.test(u.role) || isStyledHeading(u, pageBody.get(u.pdfPage) ?? bookBody, fonts));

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
          (closes || lastHead.headings.length === u.headings.length) && prefixRelated(norm(last), norm(head.name));
        const own = STAT_BLOCK_TYPES.has(head.type) ? base.findLastIndex((l) => norm(l) === norm(head.name)) : -1;
        const same = own >= 0 && !base.slice(own + 1).some((l) => prefixRelated(norm(l), norm(head.name))) ? own : -1;
        const equal = last !== undefined && norm(last) === norm(head.name);
        const renamed = same >= 0 ? base.slice(0, same + 1) : merge || equal ? base : undefined;
        const path = renamed === undefined ? [...base, name] : [...renamed.slice(0, -1), mergedLevel(renamed.at(-1), name)];
        // The level's own heading and the units under it up to this entry take the merged path, so one entry cites one path.
        if (renamed !== undefined && !startsWith(path, renamed)) {
          for (let i = out.length - 1; i >= 0 && startsWith(out[i]?.entryPath ?? [], renamed); i--) {
            const x = out[i];
            if (x !== undefined) out[i] = { ...x, entryPath: [...path, ...x.entryPath.slice(renamed.length)] };
          }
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
      const feature = classFeature(u.text);
      out.push(feature === undefined ? { ...u, entryPath: u.headings } : { ...u, entryPath: u.headings, level: feature.level });
      continue;
    }
    out.push(current ? { ...u, entry: current.head, entryPath: current.path } : { ...u, entryPath: u.headings });
  }
  return { units: out, unknownTypes: unknown };
}
