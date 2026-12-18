// SPDX-License-Identifier: Apache-2.0

const SMALL = new Set([
  "a",
  "an",
  "the",
  "and",
  "but",
  "or",
  "nor",
  "for",
  "of",
  "to",
  "in",
  "on",
  "at",
  "by",
  "as",
]);

function squash(s: string): string {
  return s.replace(/\s+/g, "").toLowerCase();
}

/** Splits a token into leading punctuation, core and trailing punctuation (`!` belongs to the core). */
function split(token: string): { lead: string; core: string; trail: string } {
  const m = /^([^\p{L}\p{N}!]*)(.*?)([^\p{L}\p{N}!]*)$/su.exec(token);
  return { lead: m?.[1] ?? "", core: m?.[2] ?? token, trail: m?.[3] ?? "" };
}

function ordinal(core: string): string | undefined {
  const m = /^(\d+)(st|nd|rd|th)$/i.exec(core);
  return m?.[1] === undefined ? undefined : m[1] + (m[2] ?? "").toLowerCase();
}

/** `!` keeps a word's capitals only in a heading with lowercase letters: in an all-caps heading they mark nothing. */
function keepAsPrinted(core: string, shouts: boolean): boolean {
  return (
    core === "" ||
    (shouts ? /[0-9!]/ : /[0-9]/).test(core) ||
    !/[aeiouy]/i.test(core)
  );
}

/** Dice notation ("d20", "2d6") is always lower-case, even in an all-caps heading. */
function dice(core: string): string | undefined {
  return /^\d*d\d+$/i.test(core) ? core.toLowerCase() : undefined;
}

function lowerDice(title: string): string {
  return title.replace(/(?<![\p{L}\p{N}])\d*D\d+(?![\p{L}\p{N}])/gu, (t) =>
    t.toLowerCase(),
  );
}

function capitalise(core: string): string {
  const lower = core.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

/** The outline matches letter for letter; it may add parentheses the printed text lacks ("(Trivial)"), never drop them. */
function outlineCasing(printed: string, outlineTitle: string): boolean {
  if (squash(outlineTitle) === squash(printed)) return true;
  const bare = (s: string): string => squash(s).replace(/[()]/g, "");
  return !/[()]/.test(printed) && bare(outlineTitle) === bare(printed);
}

/** Heading case: the outline's casing (and parentheses) when it matches the printed text and has a lowercase letter, else title case (EXTRACT-012). */
export function titleCase(
  printed: string,
  outlineTitle: string | undefined,
  keepCaps: string[],
): string {
  if (
    outlineTitle !== undefined &&
    /\p{Ll}/u.test(outlineTitle) &&
    outlineCasing(printed, outlineTitle)
  )
    return lowerDice(outlineTitle.trim());
  const kept = new Map(keepCaps.map((k) => [k.toLowerCase(), k]));
  const words = printed
    .trim()
    .replace(/\s*—\s*/g, "—")
    .split(/\s+/)
    .filter((w) => w !== "");
  const lastWord = words.length - 1;
  const shouts = /\p{Ll}/u.test(printed);
  return words
    .map((word, wi) => {
      const whole = split(word);
      const keep = kept.get(whole.core.toLowerCase());
      if (keep !== undefined) return whole.lead + keep + whole.trail;
      const pieces = word.split(/([-–—])/);
      const parts = pieces.filter((_, k) => k % 2 === 0);
      const dashes = pieces.filter((_, k) => k % 2 === 1);
      return parts
        .map((part, pi) => {
          const { lead, core, trail } = split(part);
          const partKeep = kept.get(core.toLowerCase());
          if (partKeep !== undefined) return lead + partKeep + trail;
          const ord = ordinal(core);
          if (ord !== undefined) return lead + ord + trail;
          const die = dice(core);
          if (die !== undefined) return lead + die + trail;
          if (keepAsPrinted(core, shouts)) return part;
          const afterColon =
            pi === 0 && wi > 0 && (words[wi - 1] ?? "").endsWith(":");
          const edge =
            afterColon ||
            (wi === 0 && pi === 0) ||
            (wi === lastWord && pi === parts.length - 1);
          if (!edge && SMALL.has(core.toLowerCase()))
            return lead + core.toLowerCase() + trail;
          return lead + capitalise(core) + trail;
        })
        .map((part, pi) => part + (dashes[pi] ?? ""))
        .join("");
    })
    .join(" ");
}
