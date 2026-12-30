// SPDX-License-Identifier: Apache-2.0
import type { Unit } from "./types.ts";

export const STYLED_RATIO = 1.4;
export const LONE_TEXT = 20;
export const MAX_HEADING = 150;

export const clean = (s: string): string => s.replace(/\s+/g, " ").trim();

/** A heading's text, cleaned; six or more letters with a space after each are one letter-spaced word. */
export const headingText = (s: string): string => {
  const t = clean(s);
  return /^\p{L}( \p{L}){5,}$/u.test(t) ? t.replace(/ /g, "") : t;
};

/** The level of a struct heading role (H1 to H3), else 0. */
export const structLevel = (role: string): number => {
  const m = /^H([1-3])$/.exec(role);
  return m?.[1] === undefined ? 0 : Number(m[1]);
};

/** Text-length-weighted mode of the font sizes of paragraph-length units: the body size. */
export function sizeMode(units: Unit[]): number | undefined {
  const weight = new Map<number, number>();
  for (const u of units)
    if (u.text.length > LONE_TEXT)
      weight.set(u.size, (weight.get(u.size) ?? 0) + u.text.length);
  let best: number | undefined;
  let bestW = 0;
  for (const [size, w] of weight) {
    if (w > bestW) {
      best = size;
      bestW = w;
    }
  }
  return best;
}

/** Roles a profile gives a unit that is already something else: never a path level, whatever its font. */
export const DERIVED_ROLES = new Set([
  "Badge",
  "FaqItem",
  "ErrataItem",
  "Form",
  "Boilerplate",
  "Flavor",
  "MapLabel",
  "TraitLine",
]);

/** Whether a heading candidate's text holds a letter: a line of digits alone is a number, never a heading. */
export const hasLetter = (s: string): boolean => /\p{L}/u.test(s);

/** Whether the text, glyph tokens aside, has a lowercase letter: a title in capitals is never running text. */
export const hasLowercase = (s: string): boolean =>
  /\p{Ll}/u.test(withoutGlyphs(clean(s)));

/** Whether the text is running text, not a title: it has a lowercase letter and is over `MAX_HEADING` characters or ends in one full stop. */
export const isSentence = (s: string): boolean =>
  hasLowercase(s) &&
  (clean(s).length > MAX_HEADING || /(?<!\.)\.$/.test(clean(s)));

/** A styled-P heading: a heading font, or a size of at least 1.4x the body size, that is not a sentence. */
export function isStyledHeading(
  u: Unit,
  body: number,
  styledFonts: ReadonlySet<string>,
): boolean {
  return (
    structLevel(u.role) === 0 &&
    !DERIVED_ROLES.has(u.role) &&
    u.cells === undefined &&
    hasLetter(u.text) &&
    clean(u.text).length <= MAX_HEADING &&
    !isSentence(u.text) &&
    (styledFonts.has(u.font) || (body > 0 && u.size >= STYLED_RATIO * body))
  );
}

/** A heading without its glyph tokens or the TO/OR between two of them ("STRIKE [one-action] TO [three-actions]" is "STRIKE"). */
export const withoutGlyphs = (s: string): string =>
  s
    .replace(/(\[[a-z-]+\])\s*(?:TO|OR)\s*(?=\[)/g, "$1 ")
    .replace(/\s*\[[a-z-]+\]/g, "")
    .trim();
