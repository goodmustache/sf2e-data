// SPDX-License-Identifier: Apache-2.0
// The forms that compare as equal (AON-006), and headings and traits (AON-007).
import type { Heading, Mark } from "./types.ts";

const AROUND_ICON =
  / ?(\[(?:one-action|two-actions|three-actions|free-action|reaction)\]) ?/g;

/** The rules for prose. */
export function normalizeText(text: string): string {
  return (
    text
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^• ?/, "")
      .replace(/[‘’]/g, "'")
      .replace(/[“”]/g, '"')
      .replaceAll("…", "...")
      // U+2010 and U+2011 are hyphens too.
      .replace(/(?<=\p{L})[-\u2010\u2011] (?=\p{L})/gu, "-")
      .replace(/[\u2010\u2011\u2212–]/g, "-")
      .replace(AROUND_ICON, "$1")
      .replace(/(?<=\d),(?=\d{3}(?!\d))/g, "")
  );
}

/** The rules for prose, and lower case: for headings, field labels and traits. */
export function normalizeLabel(text: string): string {
  return normalizeText(text).toLowerCase();
}

/** The rules for prose, for a whole field value or table cell: a dash alone means "no value", whichever dash it is. */
export function normalizeCell(text: string): string {
  const normal = normalizeText(text);
  return normal === "-" ? "—" : normal;
}

/** A price of a shared table: "N credits" is "N", with or without a sign (AON-012). */
export function normalizePrice(text: string): string {
  return normalizeCell(text).replace(/^(\+?\d+) credits$/, "$1");
}

/** A distance of a shared table, alone or in a trait: "N feet" is "N ft." (AON-012). */
export function normalizeDistance(text: string): string {
  return normalizeCell(text).replace(/(?<=\d) feet(?!\p{L})/gu, " ft.");
}

/** Type names that AoN prints as Item. */
const ITEM_TYPES: ReadonlySet<string> = new Set([
  "upgrade",
  "augmentation",
  "crystal",
]);

function headingParts(heading: Heading) {
  let name = normalizeLabel(heading.name);
  let type = normalizeLabel(heading.type ?? "");
  if (type === "" && name.endsWith(" background")) {
    name = name.slice(0, -" background".length);
    type = "background";
  }
  const level = normalizeLabel(heading.level ?? "").replace(
    /^(\d+)(?:st|nd|rd|th)$/,
    "$1",
  );
  // "3rd" is "Level 3", so the word Level names no type.
  if (type === "level" && level !== "") type = "";
  return {
    name,
    type,
    level,
    actions: normalizeLabel(heading.actions),
    rest: normalizeLabel(heading.rest ?? ""),
  };
}

export function sameHeading(
  book: Heading,
  aon: Heading,
): { equal: boolean; note?: string } {
  const a = headingParts(book);
  const b = headingParts(aon);
  if (a.name !== b.name || a.actions !== b.actions || a.rest !== b.rest)
    return { equal: false };
  const notes: string[] = [];
  if (a.type !== b.type) {
    if (ITEM_TYPES.has(a.type) && b.type === "item")
      notes.push(`${a.type} in the book, Item on AoN`);
    // The word may be missing on either side.
    else if (`${a.type}${b.type}` !== "background") return { equal: false };
  }
  if (a.level !== b.level) {
    if (
      ![a.level, b.level].every((level) => /^\d+\+?$/.test(level)) ||
      a.level.replace("+", "") !== b.level.replace("+", "")
    )
      return { equal: false };
    notes.push(`level ${a.level} in the book, ${b.level} on AoN`);
  }
  return notes.length === 0
    ? { equal: true }
    : { equal: true, note: notes.join("; ") };
}

/** A piece that belongs to the trait before it, such as "or F" of "switchable A, B, or F" or the 6 of "capacity 4, 6". */
export const VALUE_PIECE = /^(?:(?:and|or) .*|\p{L}|\d.*)$/u;

export function sameTraits(
  book: string[],
  aon: string[],
): { equal: boolean; mark?: Mark } {
  const a = book.map(normalizeLabel);
  const b = aon.map(normalizeLabel);
  const asPrinted = a.join(", ") === b.join(", ");
  // Without its place in the line, a piece of a value could move to another trait.
  if (
    [...a, ...b].some((t) => VALUE_PIECE.test(t) || splitTraits(t).length > 1)
  )
    return { equal: asPrinted };

  const onlyAon = [...b];
  const onlyBook = a.filter((trait) => {
    const at = onlyAon.indexOf(trait);
    if (at >= 0) onlyAon.splice(at, 1);
    return at < 0;
  });
  if (onlyBook.length === 0 && onlyAon.length === 0) {
    // With two values in the line, any piece may be part of one and have moved to the other.
    const values = a.filter((trait) => trait.includes(" "));
    return { equal: asPrinted || values.length < 2 };
  }
  const valueOnOneSide = onlyBook.some((x) =>
    onlyAon.some((y) => x.startsWith(`${y} `) || y.startsWith(`${x} `)),
  );
  return valueOnOneSide
    ? { equal: false, mark: "trait-value" }
    : { equal: false };
}

/** Splits at commas outside brackets. */
export function splitTraits(text: string): string[] {
  if (text.trim() === "") return [];
  const traits: string[] = [];
  let depth = 0;
  let start = 0;
  for (const [i, c] of text.split("").entries()) {
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth = Math.max(0, depth - 1);
    else if (c === "," && depth === 0) {
      traits.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  traits.push(text.slice(start).trim());
  return traits;
}
