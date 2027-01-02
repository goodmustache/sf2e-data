// SPDX-License-Identifier: Apache-2.0
import type { CorpusEntry } from "../corpus-text.ts";
import { isTypeLine, MATERIAL_GRADES, valuesOf } from "../entity-text.ts";
import type { Block } from "../extract/types.ts";
import type { Context, DraftType, Reading } from "./record.ts";

const SECTION = "Precious Ammunition & Weapons";

/** The items directly under the section's heading. A material is named without "Ammunition". */
const select = (entries: CorpusEntry[]): CorpusEntry[][] =>
  entries
    .filter(
      ({ type, blocks }) =>
        type === "ITEM" && blocks[0]!.headings?.at(-2) === SECTION,
    )
    .map((entry) => [
      { ...entry, name: entry.name.replace(/ Ammunition$/i, "") },
    ]);

const TYPE = /^(\S+)-grade .+ (?:ammunition|weapon)$/;

/** The price of one projectile, then of a weapon and what it adds for each Bulk. */
const PRICE =
  /^([\d,]+) credits \(([\d,]+) \+ ([\d,]+) credits per Bulk for weapons\)$/;

/**
 * One grade, from its line `Type …; Level …; Price …`.
 *
 * Rules: Starfinder Player Core › Equipment › Precious Ammunition & Weapons
 */
function gradeOf(
  { id, text = "" }: Block,
  todo: string[],
): Record<string, unknown> {
  const values = valuesOf(text);
  const grade = TYPE.exec(values.get("Type") ?? "")?.[1];
  if (grade === undefined || !MATERIAL_GRADES.includes(grade))
    throw new Error(`${id}: unknown type of material`);
  const level = values.get("Level") ?? "";
  const hasLevel = /^\d+$/.test(level);
  if (!hasLevel) todo.push(`level: ${grade}`);
  const prices = PRICE.exec(values.get("Price") ?? "")
    ?.slice(1)
    .map((credits) => Number(credits.replaceAll(",", "")));
  const result = {
    grade: `MATERIAL_GRADE_${grade.toUpperCase()}`,
    ...(hasLevel ? { level: Number(level) } : {}),
  };
  if (prices === undefined) {
    todo.push(`price: ${grade}`);
    return result;
  }
  const [ammunition, weapon, perBulk] = prices as [number, number, number];
  // Modelling choice: a weapon costs 10 projectiles and each Bulk adds one more, as the section's lines have it.
  if (weapon !== 10 * ammunition || perBulk !== ammunition)
    todo.push(`price off the pattern: ${grade}`);
  return {
    ...result,
    ammunitionPrice: { credits: ammunition },
    weaponPrice: { credits: weapon },
    weaponPricePerBulk: { credits: perBulk },
  };
}

function body({ entry }: Reading, { todo }: Context) {
  const grades = entry.blocks
    .filter((block) => isTypeLine(block))
    .map((block) => gradeOf(block, todo));
  if (grades.length === 0) todo.push("no grades");
  return { grades };
}

export const MATERIAL: DraftType = {
  name: "material",
  field: "material",
  labels: {},
  select,
  body,
};
