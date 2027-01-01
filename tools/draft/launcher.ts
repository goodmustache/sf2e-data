// SPDX-License-Identifier: Apache-2.0
import type { Block } from "../extract/types.ts";
import { enumOf, listOf, unlessEmpty } from "./tokens.ts";

type Stats = Record<string, unknown>;

const NUMBERS = [
  ...["zero", "one", "two", "three", "four", "five", "six"],
  ...["seven", "eight", "nine", "ten", "eleven", "twelve"],
];

const AREA_FIRE = /^Activate \[(\w+)-actions?\] Area Fire$/;
const LAUNCH = /^Activate—Launch \[(\w+)-actions?\]/;

const RANGE = /\brange(?: is| of)? (\d+) feet\b/;
const TRACKING = /^the tracking \+(\d) trait$/;
const SLOTS = /^(\d+) upgrade slots?$/;
const IS_RANGE = /^(?:the range is|a range of) \d+ feet$/;

const numberIn = (text: string, form: RegExp): number | undefined => {
  const printed = form.exec(text)?.[1];
  return printed === undefined ? undefined : Number(printed);
};

/** What a paragraph under a grade makes of a launcher. */
export interface Grade {
  stats: Stats;
  /** The value of the tracking trait that the grade gains. */
  tracking?: string;
  /** Whether the fields hold all that the paragraph says. */
  isRead: boolean;
}

export function gradeOf(text: string): Grade {
  const parts = listOf(
    /^(?:The|This) [\p{L} -]+? (?:gains|has) (.+)\.$/u.exec(text)?.[1] ?? "",
  );
  const valueOf = (form: RegExp) =>
    parts.map((part) => form.exec(part)?.[1]).find(Boolean);
  const tracking = valueOf(TRACKING);
  const slots = valueOf(SLOTS);
  return {
    stats: {
      ...unlessEmpty("range", numberIn(text, RANGE)),
      ...(slots && { upgradeSlots: Number(slots) }),
    },
    ...(tracking && { tracking }),
    isRead:
      parts.length > 0 &&
      parts.every((part) =>
        [TRACKING, SLOTS, IS_RANGE].some((form) => form.test(part)),
      ),
  };
}

/** The statistics that `blocks` print for all grades of a launcher; none for another item. */
export function launcherOf(
  blocks: Block[],
  traits: string[],
): Stats | undefined {
  if (traits.includes("grenade")) return undefined;
  const texts = blocks.map(({ text = "" }) => text);
  const actions = texts
    .map((text) => (AREA_FIRE.exec(text) ?? LAUNCH.exec(text))?.[1])
    .find(Boolean);
  if (actions === undefined) return undefined;
  const text = texts.join("\n");
  const category = /\ban? (simple|martial|advanced) ranged weapon\b/.exec(
    text,
  )?.[1];
  const magazine = NUMBERS.indexOf(
    /\bholds up to (\w+) grenades?\b/.exec(text)?.[1] ?? "",
  );
  return {
    ...(category && { category: enumOf("WEAPON_CATEGORY", category) }),
    ...unlessEmpty("reload", numberIn(text, /\breload of (\d+)\b/)),
    ...unlessEmpty("range", numberIn(text, RANGE)),
    ...(magazine >= 0 && { magazine }),
    // Rules: Starfinder Player Core › Equipment › Grenades › Grenade Launchers
    launches: actions === "two" ? {} : { actions: NUMBERS.indexOf(actions) },
  };
}

/** Whether the fields of a launcher hold all that an activation says. */
export const isAreaFire = ({ text = "" }: Block): boolean =>
  AREA_FIRE.test(text);
