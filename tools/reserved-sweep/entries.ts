// SPDX-License-Identifier: Apache-2.0
import type { SweepBlock } from "./corpus.ts";

export interface EntryInfo {
  counted: boolean;
  noRules: boolean;
  spellList: boolean;
  spell: boolean;
  langs: boolean;
  hack: boolean;
  research: boolean;
  grantsLore: boolean;
}

const SUFFIX =
  /\b(FEAT|ITEM|SPELL|CANTRIP|CREATURE|HAZARD|STARSHIP|VEHICLE|BACKGROUND|RITUAL|DISEASE|COMPUTER|RESEARCH|ARMOR|WEAPON|DRONE)( \d+\+?)?$/i;
const SPELL = /\b(SPELL|CANTRIP|RITUAL)( \d+\+?)?$/i;
const NO_RULES = /\b(CREATURE|HAZARD|STARSHIP|VEHICLE|COMPUTER)( \d+\+?)?$/i;
const RESEARCH = /\bRESEARCH \d+\+?$/;
const LORE_HEADING = /\b(BACKGROUND|FEAT)( \d+\+?)?$/i;
/** The whole trait line of a settlement box, which holds no rules. */
const SETTLEMENT_TRAIT = /^NEIGHBORHOOD$/i;
export const LABEL =
  /^(Prerequisites?|Trigger|Requirements?|Frequency|Usage|Price|Traditions|Range|Area|Duration|Defense|Heightened|Activate|Saving Throw|Cast|Access|Bulk|Hands|Damage|Critical Success|Success|Failure|Critical Failure|Effect|Languages|Skills|Choose|Additional|Hit Points|Size|Speed|Attribute|Traits|Senses|Targets?|Type|Special|Vulnerabilities|Countermeasures)\b/;

export const heritagePath = (e: string): boolean =>
  e.includes("/heritages/") || e.includes("-heritages/");

export function entryInfo(blocks: SweepBlock[]): Map<string, EntryInfo> {
  const dedication = new Set<string>();
  for (const b of blocks) {
    if (b.kind === "heading" && b.text.toUpperCase().includes("DEDICATION")) {
      const i = b.entry.lastIndexOf("/");
      if (i >= 0) dedication.add(b.entry.slice(0, i));
    }
  }
  const m = new Map<string, EntryInfo>();
  for (const b of blocks) {
    let x = m.get(b.entry);
    if (x === undefined) {
      x = {
        counted: false,
        noRules: false,
        spellList: false,
        spell: false,
        langs: false,
        hack: false,
        research: false,
        grantsLore: false,
      };
      m.set(b.entry, x);
      if (b.entry.includes("/hacking/sample-stat-blocks/")) x.hack = true;
      if (b.entry.includes("spell-lists")) x.spellList = true;
      if (heritagePath(b.entry)) x.grantsLore = true;
      if (heritagePath(b.entry) || dedication.has(b.entry.split("@")[0] ?? ""))
        x.counted = true;
    }
    const t = b.text.trim();
    if (b.kind === "heading" && SUFFIX.test(t)) {
      x.counted = true;
      if (SPELL.test(t)) x.spell = true;
      if (NO_RULES.test(t)) x.noRules = true;
      if (RESEARCH.test(t)) x.research = true;
      if (LORE_HEADING.test(t)) x.grantsLore = true;
    } else if (
      b.kind === "heading" &&
      (t.toUpperCase() === "LANGUAGES" ||
        t.toUpperCase() === "ADDITIONAL LANGUAGES")
    ) {
      x.counted = true;
      x.langs = true;
    } else if (b.kind === "trait-line" && !SETTLEMENT_TRAIT.test(t)) {
      x.counted = true;
    } else if (
      (b.kind === "rules" || b.kind === "stat-block") &&
      LABEL.test(t) &&
      b.class !== "reserved"
    ) {
      x.counted = true;
    }
  }
  return m;
}
