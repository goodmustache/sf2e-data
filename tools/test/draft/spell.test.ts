// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { SPELL } from "../../draft/spell.ts";
import { draftOf, printed, recordsOf, rules, traits } from "./helpers-draft.ts";

const over = { entryType: "SPELL", level: "3", page: "31" };
const LINES = ["Range 30 feet; Targets 1 lamp", "Defense Will", "It glows."];
const spell = (
  more: Partial<typeof over> & { actions?: ["two-actions"] },
  ...lines: string[]
) =>
  printed(
    ["Spells", "Glow"],
    { ...over, ...more },
    traits("LIGHT"),
    ...rules(...lines),
  );

describe("spell", () => {
  it("[DATA-045] drafts the cast, traditions and rank of a spell", () => {
    expect(
      recordsOf(
        SPELL,
        spell(
          { actions: ["two-actions"] },
          "Traditions arcane, occult",
          ...LINES,
          "Heightened (+1) It glows more.",
        ),
      ),
    ).toEqual([
      {
        id: "spell.glow",
        name: "Glow",
        spell: {
          rank: 3,
          traditions: ["tradition.arcane", "tradition.occult"],
          cast: { kind: "ACTION_KIND_ACTIONS", actions: 2 },
        },
        traits: [{ name: "light" }],
        rarity: "RARITY_COMMON",
        text: [
          {
            origin: "TEXT_ORIGIN_VERBATIM_ORC",
            markdown:
              "Range 30 feet; Targets 1 lamp\n\nDefense Will\n\nIt glows.\n\nHeightened (+1) It glows more.",
            page: 31,
          },
        ],
        provenance: { sourceId: "test-book", page: 31 },
      },
    ]);
  });

  it("[DATA-045] reads a printed casting time as an activity", () => {
    const [record] = recordsOf(SPELL, spell({}, "Cast 10 minutes", ...LINES));
    expect(record?.["spell"]).toEqual({
      rank: 3,
      cast: { kind: "ACTION_KIND_ACTIVITY", activityText: "10 minutes" },
    });
    expect(JSON.stringify(record?.["text"])).not.toContain("Cast");
  });

  it("[DATA-045] notes a Cast line beside the icons", () => {
    const { files } = draftOf(
      SPELL,
      spell({ actions: ["two-actions"] }, "Cast 10 minutes", ...LINES),
    );
    expect(files.get("spell.glow")).toMatch(
      /^# TODO icons and a Cast line: b\/[^\n]+@p31#rules-2\n/,
    );
    expect(files.get("spell.glow")).toContain("ACTION_KIND_ACTIONS");
  });

  it("[DATA-045] notes a spell without a cast", () => {
    const { files } = draftOf(SPELL, spell({}, ...LINES));
    expect(files.get("spell.glow")).toMatch(/^# TODO no cast\n/);
  });

  it.each([
    ["CANTRIP", true],
    ["FOCUS", undefined],
  ])("[DATA-045] drafts a %s as a spell", (entryType, cantrip) => {
    const [record] = recordsOf(SPELL, spell({ entryType }, ...LINES));
    expect(record).toMatchObject({ id: "spell.glow", spell: { rank: 3 } });
    expect(record!["spell"]).toHaveProperty("rank", 3);
    expect((record!["spell"] as Record<string, unknown>)["cantrip"]).toBe(
      cantrip,
    );
  });

  it("[DATA-045] reads the cantrip trait of a focus spell", () => {
    const [record] = recordsOf(
      SPELL,
      printed(
        ["Spells", "Glow"],
        { ...over, entryType: "FOCUS" },
        traits("CANTRIP"),
        ...rules(...LINES),
      ),
    );
    expect(record?.["spell"]).toEqual({ rank: 3, cantrip: true });
  });
});
