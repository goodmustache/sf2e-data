// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { ANCESTRY } from "../../draft/ancestry.ts";
import type { Block } from "../../extract/types.ts";
import { draftOf, printed, recordsOf, rules, traits } from "./helpers-draft.ts";

const HEAD = ["Peoples", "Moth"];
const STATS = [
  "SIZE: SMALL",
  "SPEED: 25 FEET",
  "HP 6",
  "ATTRIBUTE BOOSTS",
  "Dexterity",
  "Free",
  "ATTRIBUTE FLAW",
  "Strength",
  "LANGUAGES",
  "Common, Moth",
  "Additional languages equal to your Intelligence modifier (if it’s positive). Choose from a list.",
  "TRAITS",
];
const moth = (...stats: string[]) =>
  printed(
    HEAD,
    { page: "7" },
    ...rules("Moths seek light.", ...stats),
    traits("HUMANOID", "MOTH"),
  );
/** The section that makes the heading above it an ancestry. */
const heritages = printed([...HEAD, "Moth Heritages"], { page: "8" });
/** The heading that ends its abilities. */
const people = printed([...HEAD, "You Might..."], { page: "8" });
const changed = (from: string, ...to: string[]) =>
  STATS.flatMap((line) => (line === from ? to : [line]));
const draftedWith = (stats: string[]) => {
  const blocks = [moth(...stats), people, heritages];
  const [file] = draftOf(ANCESTRY, ...blocks).files.values();
  return {
    record: recordsOf(ANCESTRY, ...blocks)[0]!,
    todo: file!.split("\n").filter((line) => line.startsWith("# TODO")),
  };
};
const INTELLIGENCE = {
  op: {
    operator: "OPERATOR_MAX",
    args: [
      { constant: 0 },
      {
        ref: {
          kind: "REF_KIND_ATTRIBUTE_MODIFIER",
          attribute: "ATTRIBUTE_INTELLIGENCE",
        },
      },
    ],
  },
};

describe("ancestry", () => {
  it("[DATA-052] drafts its statistics, and its abilities with their pages", () => {
    const blocks = [
      moth(...STATS),
      printed([...HEAD, "Wings"], { page: "7" }, ...rules("You glide.")),
      printed([...HEAD, "You Might..."], { page: "8" }, ...rules("Hum.")),
      printed([...HEAD, "Society"], { page: "8" }, ...rules("They gather.")),
      heritages,
    ];
    expect(recordsOf(ANCESTRY, ...blocks)).toEqual([
      {
        id: "ancestry.moth",
        name: "Moth",
        ancestry: { hp: 6, size: "SIZE_SMALL", featTraits: ["moth"] },
        traits: [{ name: "humanoid" }, { name: "moth" }],
        rarity: "RARITY_COMMON",
        effects: [
          {
            id: "speed",
            activation: "ACTIVATION_PASSIVE",
            setSpeed: { movementId: "movement.land", value: { constant: 25 } },
          },
          {
            id: "boosts",
            activation: "ACTIVATION_PASSIVE",
            attributeBoosts: {
              fixed: ["ATTRIBUTE_DEXTERITY"],
              freeCount: 1,
              flaws: ["ATTRIBUTE_STRENGTH"],
            },
          },
          {
            id: "languages",
            activation: "ACTIVATION_PASSIVE",
            grantLanguage: {
              fixed: ["language.common", "language.moth"],
              choiceCount: INTELLIGENCE,
            },
          },
        ],
        text: [
          {
            origin: "TEXT_ORIGIN_VERBATIM_ORC",
            markdown: "You glide.",
            page: 7,
          },
        ],
        provenance: { sourceId: "test-book", page: 7 },
      },
    ]);
    const [file] = draftOf(ANCESTRY, ...blocks).files.values();
    expect(file!.split("\n").slice(0, 3)).toEqual([
      "# TODO left out: b/peoples/moth@p7#rules-1",
      "# TODO ability: b/peoples/moth/wings@p7",
      "id: ancestry.moth",
    ]);
  });

  it("[DATA-052] drafts two free boosts, no flaw and one language more", () => {
    const { record } = draftedWith([
      ...STATS.slice(0, 4),
      "Two free attribute boosts",
      "LANGUAGES",
      "Common",
      "Additional languages equal to 1 + your Intelligence modifier (if it’s positive). Choose from a list.",
      "TRAITS",
    ]);
    expect(record["effects"]).toMatchObject([
      {},
      { attributeBoosts: { freeCount: 2 } },
      {
        grantLanguage: {
          fixed: ["language.common"],
          choiceCount: {
            op: {
              operator: "OPERATOR_ADD",
              args: [{ constant: 1 }, INTELLIGENCE],
            },
          },
        },
      },
    ]);
    expect(
      (record["effects"] as Record<string, unknown>[])[1]!["attributeBoosts"],
    ).toEqual({ freeCount: 2 });
  });

  it("[DATA-052] drafts boosts of which none is free", () => {
    const { record } = draftedWith(changed("Free"));
    expect(record["effects"]).toContainEqual({
      id: "boosts",
      activation: "ACTIVATION_PASSIVE",
      attributeBoosts: {
        fixed: ["ATTRIBUTE_DEXTERITY"],
        flaws: ["ATTRIBUTE_STRENGTH"],
      },
    });
  });

  it("[DATA-052] drafts each Speed, with a TODO for a note in brackets", () => {
    const { record, todo } = draftedWith(
      changed("SPEED: 25 FEET", "SPEED: 5 FEET (HOVER); FLY 20 FEET"),
    );
    expect(record["effects"]).toMatchObject([
      {
        id: "speed",
        setSpeed: { movementId: "movement.land", value: { constant: 5 } },
      },
      {
        id: "fly-speed",
        setSpeed: { movementId: "movement.fly", value: { constant: 20 } },
      },
      {},
      {},
    ]);
    expect(todo).toContain("# TODO by hand: b/peoples/moth@p7#rules-3");
  });

  it.each([
    ["SIZE: SMALL", "SIZE: ODD", 2],
    ["SPEED: 25 FEET", "SPEED: FAST", 3],
    ["HP 6", "HP MANY", 4],
    ["Dexterity", "Speediness", 6],
    ["Strength", "Weakness", 9],
    ["Common, Moth", "One regional language of your choice", 11],
    [STATS[10]!, "Additional languages as the GM decides.", 12],
  ])("[DATA-052] names the line when %j reads %j", (from, to, block) => {
    expect(draftedWith(changed(from, to)).todo).toEqual([
      "# TODO left out: b/peoples/moth@p7#rules-1",
      `# TODO by hand: b/peoples/moth@p7#rules-${block}`,
      "# TODO no text",
    ]);
  });

  it.each([
    ["HP 6", "or seven", 5],
    ["HP 6", "7", 5],
    ["SIZE: SMALL", "LARGE", 3],
  ])("[DATA-052] names a line after %j", (line, next, block) => {
    expect(draftedWith(changed(line, line, next)).todo).toContain(
      `# TODO by hand: b/peoples/moth@p7#rules-${block}`,
    );
  });

  it("[DATA-052] names a statistic and a trait that aren't printed", () => {
    const blocks = [
      printed(HEAD, { page: "7" }, ...rules("SIZE: SMALL")),
      people,
      heritages,
    ];
    expect(recordsOf(ANCESTRY, ...blocks)[0]!["effects"]).toEqual([]);
    const [file] = draftOf(ANCESTRY, ...blocks).files.values();
    expect(
      file!.split("\n").filter((line) => line.startsWith("# TODO")),
    ).toEqual([
      "# TODO hit points",
      "# TODO trait of its feats",
      "# TODO speed",
      "# TODO attribute boosts",
      "# TODO languages",
      "# TODO no text",
    ]);
  });

  it("[DATA-052] names the heading without which it finds no abilities", () => {
    const wings = printed([...HEAD, "Wings"], {}, ...rules("You glide."));
    const deeper = printed([...HEAD, "Wings", "You Might..."], {});
    const todoOf = (...blocks: Block[][]) =>
      [
        ...draftOf(
          ANCESTRY,
          moth(...STATS),
          ...blocks,
          heritages,
        ).files.values(),
      ][0]!
        .split("\n")
        .filter((line) => line.startsWith("# TODO"));
    expect(todoOf(wings, deeper)).toEqual([
      "# TODO left out: b/peoples/moth@p7#rules-1",
      '# TODO abilities: no "You Might" heading',
      "# TODO no text",
    ]);
    expect(todoOf(wings, people)).toEqual([
      "# TODO left out: b/peoples/moth@p7#rules-1",
      "# TODO ability: b/peoples/moth/wings@p3",
    ]);
  });

  it("[DATA-045] takes no box", () => {
    const box = printed(HEAD, {}, { kind: "sidebar", text: "Moths vary." });
    expect(draftOf(ANCESTRY, box, heritages)).toEqual({
      files: new Map(),
      failures: [],
    });
  });

  it("[DATA-052] reports an ancestry without statistics", () => {
    const { files, failures } = draftOf(ANCESTRY, moth(), heritages);
    expect(files.size).toBe(0);
    expect(failures).toEqual(["b/peoples/moth@p7: no statistics"]);
  });

  it("[DATA-052] takes no heading without a section of heritages", () => {
    expect(recordsOf(ANCESTRY, moth(...STATS))).toEqual([]);
  });
});
