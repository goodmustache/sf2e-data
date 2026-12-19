// SPDX-License-Identifier: Apache-2.0
import type { SweepBlock } from "./corpus.ts";
import { type EntryInfo, LABEL } from "./entries.ts";
import { fold, titleCase } from "./text.ts";

const SKIP_PATH =
  /orc notice|available now|paizo inc|aliens by level|example of play|sample character|example of starship combat|credits|table of contents/i;
const PAGE_LIST = /\d+(\s*[,–-]\s*\d+){2,}/;
const TRAIT_NAME = /([\p{L}\p{N}'-]+)\s*\(trait\)/gu;
// The lowercase words before a trait's last word, when they reach back to the block start, a sentence end or a page number.
const NAME_START =
  /(?<=^|[.!?]\s+|(?<!\S)\d+(?:[–-]\d+)?\s+)(?:\p{Ll}[\p{Ll}'-]*\s+)+$/u;
const SENTENCE_END = /[.!?](?=\s|$)/;
const PAGE_REF = /(?<!\S)\d+(?:[–-]\d+)?(?:,\s*\d+(?:[–-]\d+)?)*(?!\S)/;
const POPULATION = /Population/;
const STAT_LABEL =
  /^(AC|Speed|Melee|Perception|Str|HP|Skills|Ranged|Languages|Stealth|Disable|Hardness|Space|Reset|Price|Crew|Piloting|Collision|Area|Routine|Reactive|Items|Battle|Rituals|Deploy|Sense|Senses|Techsense|Primal|Occult|Divine|Arcane|Akashic|Stellar)\b/;
const MECH_SENT =
  /\b(gains?|trained|bonus|penalty|resist\w*|DC \d+|Strikes?|saving throw|Saving Throw|proficien\w+|immun\w+|Hit Points|languages?|Choose|choose|attribute boost|Activate|Trigger|Requirements?|Frequency|Prerequisites?)\b|\+\d|\d+d\d+/;
const SENT_SPLIT = /([.!?])\s+/g;
const USAGE = /^Usage [^;]*; Bulk \S+ /;
const DESCRIPTION = /^Description(?![a-z])/;

function traitDefinitions(t: string): string[] {
  const heads = [...t.matchAll(TRAIT_NAME)];
  const out: string[] = [];
  heads.forEach((h, i) => {
    const from = h.index + h[0].length;
    const seg = t.slice(from, heads[i + 1]?.index ?? t.length);
    const sentence = SENTENCE_END.exec(seg);
    const page = PAGE_REF.exec(seg);
    let end = sentence ? sentence.index + 1 : seg.length;
    let skipped = "";
    if (page && page.index < end) {
      end = page.index;
      skipped = page[0];
    }
    const word = h[1] as string;
    const start =
      word === word.toLowerCase()
        ? (NAME_START.exec(t.slice(0, h.index))?.[0] ?? "")
        : "";
    const def = `${start}${word} (trait)${seg.slice(0, end)}`.trimEnd();
    if (!POPULATION.test(def) && !PAGE_LIST.test(`${def} ${skipped}`))
      out.push(def);
  });
  return out;
}

export interface MechBlock {
  block: SweepBlock;
  text: string;
  name: boolean;
}

export function sentences(t: string): string {
  return t
    .replace(SENT_SPLIT, "$1\n")
    .split("\n")
    .filter((s) => MECH_SENT.test(s))
    .join(" ");
}

function stripUsage(t: string): string {
  return USAGE.test(t) ? sentences(t.replace(USAGE, "")) : t;
}

const words = (t: string): number =>
  t.split(/\s+/).filter((w) => w !== "").length;
const NONE: EntryInfo = {
  counted: false,
  noRules: false,
  spellList: false,
  spell: false,
  langs: false,
  hack: false,
  research: false,
  grantsLore: false,
};

function mechanics(
  b: SweepBlock,
  ents: Map<string, EntryInfo>,
): [string, boolean] {
  const h = b.headings.join(">");
  if (SKIP_PATH.test(h) || b.class === "reserved") return ["", false];
  const t = fold(b.text).trim();
  if (t === "") return ["", false];
  if (b.kind === "stat-block" && DESCRIPTION.test(t)) return ["", false];
  if (b.id.includes("glossary") || h.toLowerCase().includes("glossary")) {
    if (b.kind !== "rules" && b.kind !== "errata-item") return ["", false];
    // Only trait definitions count: each runs from the trait's name before "(trait)" to the earliest of the first sentence end, a page reference, the next trait's name and the end of the block.
    const defs = traitDefinitions(t);
    return [defs.join(" "), false];
  }
  const e = ents.get(b.entry) ?? NONE;
  if (
    e.research &&
    (b.kind === "sidebar" ||
      b.kind === "stat-block" ||
      (b.kind === "rules" && !b.id.endsWith("#rules-1")))
  )
    return [t, false];
  switch (b.kind) {
    case "heading":
      return e.counted ? [t, true] : ["", false];
    case "trait-line":
      return [t, false];
    case "table":
    case "outcome":
      return POPULATION.test(t) ? ["", false] : [t, false];
    case "stat-block":
      if (!e.counted || POPULATION.test(t)) return ["", false];
      if (STAT_LABEL.test(t)) return [t, false];
      if (words(t) >= 25 && !/[0-9]/.test(t)) return [sentences(t), false];
      return [t, false];
    case "form":
      return words(t) <= 10 && !t.endsWith(".")
        ? [t, true]
        : [sentences(t), false];
    case "rules":
    case "errata-item": {
      if (POPULATION.test(t)) return ["", false];
      if (e.spellList) return [t, false];
      const first = b.id.endsWith("#rules-1");
      if (e.hack && !first) return [t, false];
      if (!e.counted || e.noRules) return ["", false];
      if (e.spell || e.langs) return [t, false];
      if (LABEL.test(t)) return [stripUsage(t), false];
      return [sentences(t), false];
    }
  }
  return ["", false];
}

export function selectMechanics(
  blocks: SweepBlock[],
  info: Map<string, EntryInfo>,
): MechBlock[] {
  const out: MechBlock[] = [];
  for (const block of blocks) {
    const [mt, name] = mechanics(block, info);
    if (mt.trim() === "") continue;
    const isName = block.kind === "heading" || name;
    const f = fold(mt);
    out.push({ block, text: isName ? titleCase(f) : f, name: isName });
  }
  return out;
}
