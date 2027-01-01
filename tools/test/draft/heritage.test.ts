// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { HERITAGE } from "../../draft/heritage.ts";
import { draftOf, printed, recordsOf, rules, traits } from "./helpers-draft.ts";

const SECTION = ["Peoples", "Gray Moth", "Gray Moth Heritages"];

describe("heritage", () => {
  it("[DATA-052] drafts a heritage with its ancestry", () => {
    expect(
      recordsOf(
        HERITAGE,
        printed(SECTION, {}, ...rules("Moths differ.")),
        printed([...SECTION, "Dusk Moth"], {}, ...rules("You see at dusk.")),
      ),
    ).toEqual([
      {
        id: "heritage.dusk-moth",
        name: "Dusk Moth",
        heritage: { ancestryId: "ancestry.gray-moth" },
        rarity: "RARITY_COMMON",
        text: [
          {
            origin: "TEXT_ORIGIN_VERBATIM_ORC",
            markdown: "You see at dusk.",
            page: 3,
          },
        ],
        provenance: { sourceId: "test-book", page: 3 },
      },
    ]);
  });

  it("[DATA-052] drafts a versatile heritage without an ancestry", () => {
    const records = recordsOf(
      HERITAGE,
      printed(
        ["Peoples", "Echo", "Echo (Heritage)"],
        {},
        traits("UNCOMMON", "ECHO"),
        ...rules("You resound."),
      ),
    );
    expect(records).toMatchObject([
      {
        id: "heritage.echo",
        name: "Echo",
        traits: [{ name: "echo" }],
        rarity: "RARITY_UNCOMMON",
      },
    ]);
    expect(records[0]!["heritage"]).toEqual({});
  });

  it("[DATA-052] reads the trait of a versatile heritage's feats", () => {
    const echo = (line: string) =>
      printed(["Peoples", "Echo", "Echo (Heritage)"], {}, ...rules(line));
    expect(
      recordsOf(
        HERITAGE,
        echo("You can choose from echo feats and feats from your ancestry."),
      )[0]!["heritage"],
    ).toEqual({ featTraits: ["echo"] });
    const [file] = draftOf(HERITAGE, echo("You resound.")).files.values();
    expect(file!.split("\n")[0]).toBe("# TODO feat traits");
  });

  it("[DATA-052] leaves out boxes, printed types and other sections of heritages", () => {
    expect(
      recordsOf(
        HERITAGE,
        printed([...SECTION, "Names"], {}, { kind: "sidebar", text: "Ash." }),
        printed(
          [...SECTION, "Quick Wing"],
          { entryType: "FEAT", level: "1" },
          ...rules("You flap."),
        ),
        printed(
          ["Peoples", "Mixed Heritages", "Half Moth"],
          {},
          ...rules("You are both."),
        ),
      ),
    ).toEqual([]);
  });
});
