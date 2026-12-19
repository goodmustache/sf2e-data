// SPDX-License-Identifier: Apache-2.0
import type { MechBlock } from "./mechanics.ts";
import { containsWord, findWord } from "./text.ts";

const TYPE_SUFFIX =
  /\s+(Feats?|Creature|Starships?|Items?|Spell|Hazard|Vehicle|Ritual|Disease|Computer|Research|Weapon|Armor|Cantrip|Focus|Drone|Upgrade|Rune|Companion|Ancestry|Background)(\s+\d+\+?)?$|\s+\d+\+?$|\s*\[[a-z-]+\]/gi;

/** A heading without its type suffix (`Feat 4`, `Item 3+`) and its bracketed tags (`[one-action]`). */
export const stripTypeSuffix = (heading: string): string =>
  heading.replace(TYPE_SUFFIX, "").trim();

const PHRASE = /^[\p{L}][\p{L}\p{N}' \-!]*$/u;

export interface PhraseOptions {
  keepListed?: boolean;
}

const wordCount = (s: string): number =>
  s.split(/\s+/).filter((w) => w !== "").length;

/** Lowercase text that keeps the original's indices: a block whose lowercase form changes length is kept as is. */
function lowerSame(s: string): string {
  const l = s.toLowerCase();
  return l.length === s.length ? l : s;
}

/** Whole-word, case-insensitive occurrences of `phrase` in the non-name texts, as written there, other than `phrase` itself. */
function casings(
  texts: string[],
  lowers: string[],
  phrase: string,
  into: Set<string>,
): void {
  const lp = phrase.toLowerCase();
  if (lp.length !== phrase.length) return;
  for (let k = 0; k < texts.length; k++) {
    const hay = texts[k] as string;
    const low = lowers[k] as string;
    let at = 0;
    for (;;) {
      const i = findWord(low, lp, at);
      if (i < 0) break;
      at = i + 1;
      const v = hay.slice(i, i + lp.length);
      if (v !== phrase) into.add(v);
    }
  }
}

/**
 * Multi-word phrases built around listed terms: name/heading text without its type suffix (listed casing restored,
 * 1-6 words) plus the casings the rules text uses for those phrases and for listed multi-word terms.
 * Listed terms are left out unless `keepListed`.
 */
export function derivePhrases(
  mech: MechBlock[],
  terms: string[],
  opts: PhraseOptions = {},
): string[] {
  const listed = new Set(terms);
  const lterms = terms.map((t) => t.toLowerCase());
  const texts = mech.filter((m) => !m.name).map((m) => m.text);
  const lowers = texts.map(lowerSame);
  const out = new Set<string>();
  const headings = new Set<string>();
  for (const m of mech) {
    if (!m.name) continue;
    let h = stripTypeSuffix(m.text);
    let lh = lowerSame(h);
    for (let k = 0; k < terms.length; k++) {
      const lt = lterms[k] as string;
      const i = lt.length === terms[k]?.length ? findWord(lh, lt, 0) : -1;
      if (i >= 0) {
        h = h.slice(0, i) + (terms[k] as string) + h.slice(i + lt.length);
        lh = lowerSame(h);
      }
    }
    const n = wordCount(h);
    if (n < 1 || n > 6 || !PHRASE.test(h)) continue;
    if (!opts.keepListed && listed.has(h)) continue;
    if (!lterms.some((lt) => containsWord(lh, lt))) continue;
    headings.add(h);
  }
  for (const h of headings) {
    out.add(h);
    casings(texts, lowers, h, out);
  }
  for (const t of terms) if (t.includes(" ")) casings(texts, lowers, t, out);
  return [...out]
    .filter((p) => wordCount(p) > 1 && (opts.keepListed || !listed.has(p)))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
