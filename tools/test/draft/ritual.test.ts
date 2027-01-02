// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { RITUAL } from "../../draft/ritual.ts";
import type { Block } from "../../extract/types.ts";
import { draftOf, printed, recordsOf, rules, traits } from "./helpers-draft.ts";

const ritual = (...lines: string[]) =>
  printed(
    ["Rituals", "Light Beacon"],
    { entryType: "RITUAL", level: "4", page: "31" },
    traits("UNCOMMON", "LIGHT"),
    ...rules(...lines),
  );

const CASTING = "Cast 1 day; Cost lamp oil; Secondary Casters 2";
const CHECKS = "Primary Check Crafting (expert); Secondary Checks Society";
const TEXT = "A beacon glows.";

const block = (markdown: string, page = 31) => ({
  origin: "TEXT_ORIGIN_VERBATIM_ORC",
  markdown,
  page,
});

/** The TODO lines of the one record in `blocks`. */
const todosOf = (...blocks: Block[][]): string[] => {
  const { files, failures } = draftOf(RITUAL, ...blocks);
  expect(failures).toEqual([]);
  expect([...files.keys()]).toEqual(["ritual.light-beacon"]);
  return [...files.values()][0]!
    .split("\n")
    .filter((line) => line.startsWith("# TODO "));
};

describe("ritual", () => {
  it("[DATA-056] drafts the rank, cast and labelled lines of a ritual", () => {
    expect(
      recordsOf(
        RITUAL,
        ritual(
          "Cast 1 day; Requirements a dark hill; Cost lamp oil; Secondary Casters 2",
          CHECKS,
          "Range 30 feet; Target 1 hill",
          TEXT,
          "Heightened (+1) The cost increases to two lamps.",
        ),
      ),
    ).toEqual([
      {
        id: "ritual.light-beacon",
        name: "Light Beacon",
        ritual: {
          rank: 4,
          cast: { kind: "ACTION_KIND_ACTIVITY", activityText: "1 day" },
          cost: block("lamp oil"),
          requirements: block("a dark hill"),
          secondaryCasters: block("2"),
          primaryCheck: block("Crafting (expert)"),
          secondaryChecks: block("Society"),
        },
        traits: [{ name: "light" }],
        rarity: "RARITY_UNCOMMON",
        text: [
          block(
            "Range 30 feet; Target 1 hill\n\nA beacon glows.\n\nHeightened (+1) The cost increases to two lamps.",
          ),
        ],
        provenance: { sourceId: "test-book", page: 31 },
      },
    ]);
  });

  it("[DATA-056] gives a labelled line the page that prints it", () => {
    const [heading, trait, casting, checks, text] = ritual(
      CASTING,
      CHECKS,
      TEXT,
    );
    const [record] = recordsOf(RITUAL, [
      heading!,
      trait!,
      casting!,
      { ...checks!, page: "32" },
      { ...text!, page: "32" },
    ]);
    expect(record).toMatchObject({
      ritual: {
        cost: block("lamp oil"),
        primaryCheck: block("Crafting (expert)", 32),
      },
      text: [block(TEXT, 32)],
      provenance: { page: 31 },
    });
  });

  it("[DATA-056] drafts a ritual that prints only a cast and a primary check", () => {
    const blocks = ritual(
      "Cast 1 day",
      "Primary Check Crafting (expert; you must be a lamp)",
      "Area 1 hill",
      "Duration 1 year",
      "Range 30 feet",
      "Target 1 lamp",
      "Targets 2 lamps",
      TEXT,
    );
    const [record] = recordsOf(RITUAL, blocks);
    expect(record!["ritual"]).toEqual({
      rank: 4,
      cast: { kind: "ACTION_KIND_ACTIVITY", activityText: "1 day" },
      primaryCheck: block("Crafting (expert; you must be a lamp)"),
    });
    expect(record!["text"]).toEqual([
      block(
        `Area 1 hill\n\nDuration 1 year\n\nRange 30 feet\n\nTarget 1 lamp\n\nTargets 2 lamps\n\n${TEXT}`,
      ),
    ]);
    expect(todosOf(blocks)).toEqual([]);
  });

  it("[DATA-056] selects only what is printed as a ritual", () => {
    const other = (entryType: string | undefined) =>
      printed(["Rituals", `Dark ${entryType}`], { entryType }, ...rules(TEXT));
    const { files } = draftOf(
      RITUAL,
      other(undefined),
      other("SPELL"),
      other("FOCUS"),
      ritual(CASTING, CHECKS, TEXT),
    );
    expect([...files.keys()]).toEqual(["ritual.light-beacon"]);
  });

  it("[DATA-056] notes casters with a condition by their block", () => {
    const line = "Cast 1 day; Secondary Casters 2, must own a lamp";
    expect(todosOf(ritual(line, CHECKS, TEXT))).toEqual([
      "# TODO casters with a condition: b/rituals/light-beacon@p31#rules-2",
    ]);
    expect(todosOf(ritual(CASTING, CHECKS, TEXT))).toEqual([]);
  });

  it("[DATA-056] notes the table that the cost names by its block", () => {
    const shared = ritual(
      "Cast 1 day; Cost lamp oil, see Lamp Prices (page 30)",
      CHECKS,
      TEXT,
    );
    const entry = (name: string, kind: "table" | "rules") =>
      printed(["Rituals", name], { page: "30" }, { kind, text: "1 | 2" });
    expect(
      todosOf(
        entry("Oil Prices", "table"),
        entry("Lamp Prices", "rules"),
        printed(
          ["Lamps", "Lamp Prices"],
          { page: "30" },
          { kind: "table", text: "1 | 2" },
        ),
        shared,
      ),
    ).toEqual(["# TODO cost in a table: b/lamps/lamp-prices@p30#table-1"]);
  });

  it("[DATA-056] notes a ritual without a cast or a primary check", () => {
    expect(todosOf(ritual("Cost lamp oil", TEXT))).toEqual([
      "# TODO no cast",
      "# TODO no primary check",
    ]);
  });
});
