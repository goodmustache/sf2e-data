// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { entriesOf } from "../../corpus-text.ts";
import { checkEntity, hashOf, keyOf } from "../../text-check/compare.ts";
import { entity, entryBlocks, stored } from "./fixtures.ts";

const at = (headings: string, page: string, lines: string[]) =>
  entryBlocks(`tb/${headings}`, "", undefined, page, lines).map((block) => ({
    ...block,
    headings: headings.split("/"),
  }));

const COLD = "Cold hums slow a foe.";
const HOT = "Hot hums burn a foe.";
const GENERAL = "Hums come in kinds.";
const KEEN = "You hear a hum through walls.";
const KEENER = "As keen ear, and you hear its pitch.";
const RING = "As keen ear, and your ears ring.";
const MIND = "You hum without a sound.";
const STEPS = "A dance has steps.";
const REEL = "You turn on your toes.";
const JIG = "A jig hops.";
const BOOK = entriesOf([
  ...at("Hums/Kinds", "30", [
    GENERAL,
    `${COLD} ${HOT}`,
    "A cold or hot hum is loud.",
  ]),
  ...at("Ears/Keen Ear", "40", [KEEN]),
  ...at("Ears/Keener Ear", "40", [KEENER]),
  ...at("Ears/Keen Ear and Keener Ear", "42", [RING]),
  ...at("Ears/Sharp Ears/Hearing", "40", ["You hear well."]),
  ...at("Talking/Mindspeech", "41", [MIND, "Cold minds hum."]),
  ...at("Dances", "50", [STEPS]),
  ...at("Dances/Reel", "50", [REEL]),
  ...at("Dances/Hopping", "50", [JIG]),
  ...at("Players/Piper/Skills", "60", ["You hone a craft."]),
  ...at("Players/Drummer/Skills", "60", ["You keep a beat."]),
  ...at("Players/Both", "60", ["A piper and a drummer play on."]),
  ...at("Players/Drummer Basics", "60", ["You tap.", "A piper may tap."]),
  ...at("Players/Piper and Drummer", "60", ["You bow."]),
  ...at("Players/Piper/Drummer Kit", "60", ["You unpack."]),
  ...at("Players/Rules", "60", ["You listen."]),
  ...at("Bands/piper/Solos", "70", ["Your horn hums."]),
  ...at("Bands/drummer/Solos", "70", ["Your horn roars."]),
  ...at("Bands/All", "70", ["Each horn is brass."]),
  ...at("Moves/Ready", "80", ["You get set."]),
  ...at("Moves/Search", "80", ["You look around."]),
  ...at("Moves/Ready/Search Details", "81", ["A search takes a while."]),
  ...at("Moves/Order", "81", ["When you act late, you lose your turn."]),
  ...at("Moves/Stop Signs", "81", ["A sign halts a cart."]),
  ...at("Drummer", "61", ["You drum."]),
  ...at("Waltz", "51", ["You waltz."]),
  ...entryBlocks("tb/mothsteel", "Mothsteel Ammunition", "ITEM", "90", [
    "It flutters.",
  ]),
  ...entryBlocks("tb/hornglass", "Hornglass Ammunition", "ITEM", "90", [
    "It rings.",
  ]),
]);

const check = (
  id: string,
  name: string,
  peers: string[],
  blocks: [string, string][],
  reviewed?: ReadonlySet<string>,
) =>
  checkEntity(
    {
      ...entity(
        id,
        name,
        ...blocks.map(([markdown, page], i) => ({
          ...stored(markdown, page),
          path: `text[${i}]`,
        })),
      ),
      peers: peers.map((peer) =>
        peer.includes(".")
          ? { id: peer, name }
          : { id: `${id.split(".")[0]}.${peer}`, name: peer },
      ),
      ...(reviewed ? { reviewed } : {}),
    },
    BOOK,
  );

/** The path of each block that fails, and of each that is listed. */
const result = (r: ReturnType<typeof check>) => ({
  fails: r.mismatches.map((m) => `${m.path} ${m.reason}`),
  lists: r.elsewhere.map((e) => e.path),
});
const passes = (n = 1) => ({
  fails: [],
  lists: Array.from({ length: n }, (_, i) => `text[${i}]`),
});
const ANOTHER = "text[0] text of another entity";

const HUMS = ["Cold", "Hot", "Kinds of Cold"];
const hum = (name: string, ...texts: string[]) =>
  check(
    `damage-type.${name.toLowerCase()}`,
    name,
    HUMS,
    texts.map((t) => [t, "30"]),
  );
const EARS = ["Keen Ear", "Keener Ear", "Silent Mindspeech", "Hearing Aid"];
const ear = (name: string, text: string, page = "40", peers = EARS) =>
  check("sense.ear", name, peers, [[text, page]]);
const DANCES = ["Reel", "Jig", "Waltz"];
const dance = (name: string, ...texts: [string, string][]) =>
  check("movement.dance", name, DANCES, texts);

describe("text:check of what ties a text to its entity", () => {
  it("[DATA-055] fails when two damage types have each other's text", () => {
    expect(result(hum("Cold", COLD))).toEqual(passes());
    expect(result(hum("Hot", HOT))).toEqual(passes());
    expect(hum("Cold", HOT)).toMatchObject({
      elsewhere: [],
      mismatches: [
        {
          path: "text[0]",
          page: "30",
          reason: "text of another entity",
          texts: [HOT],
          entry: "tb/Hums/Kinds",
          hash: hashOf(HOT),
        },
      ],
    });
    expect(result(hum("Hot", COLD)).fails).toEqual([ANOTHER]);
  });

  it("[DATA-055] fails on a sentence that names only others, also beside one of its own", () => {
    expect(result(hum("Cold", `${COLD} ${HOT}`)).fails).toEqual([ANOTHER]);
    expect(result(hum("Cold", "A cold or hot hum is loud."))).toEqual(passes());
  });

  it("[DATA-055] fails on general text that nothing ties to the entity", () => {
    expect(result(hum("Cold", GENERAL)).fails).toEqual([ANOTHER]);
  });

  it("[DATA-055] judges each block of such a type alone", () => {
    expect(result(hum("Cold", COLD, HOT))).toEqual({
      fails: ["text[1] text of another entity"],
      lists: ["text[0]"],
    });
  });

  it("[DATA-055] needs no tie for the only name of a type", () => {
    for (const peers of [[], ["Cold", "cold (hum)"]])
      expect(
        result(check("damage-type.cold", "Cold", peers, [[HOT, "30"]])),
      ).toEqual(passes());
  });

  it("[DATA-055] ties a text by its entry's own heading, also when it names another", () => {
    for (const name of ["Keen Ear", "Keener Ear"])
      expect(result(ear(name, RING, "42"))).toEqual(passes());
    expect(result(ear("Hearing Aid", RING, "42")).fails).toEqual([ANOTHER]);
  });

  it("[DATA-055] fails when two senses have each other's text, also when it names this one", () => {
    expect(result(ear("Keener Ear", KEEN)).fails).toEqual([ANOTHER]);
    expect(result(ear("Keen Ear", KEENER)).fails).toEqual([ANOTHER]);
  });

  it("[DATA-055] takes the longer of two names that overlap", () => {
    const report = check(
      "sense.ear",
      "Ear",
      ["Ear", "Keen Ear"],
      [[KEEN, "40"]],
    );
    expect(result(report).fails).toEqual([ANOTHER]);
  });

  it("[DATA-055] ties a text by a heading that is a part of only this entity's name", () => {
    expect(result(ear("Silent Mindspeech", MIND, "41"))).toEqual(passes());
    expect(result(ear("Keen Ear", MIND, "41")).fails).toEqual([ANOTHER]);
    const two = [...EARS, "Loud Mindspeech"];
    expect(result(ear("Silent Mindspeech", MIND, "41", two)).fails).toEqual([
      ANOTHER,
    ]);
  });

  it("[DATA-055] ties an introduction by another tied block or a candidate in its section", () => {
    expect(result(dance("Reel", [STEPS, "50"]))).toEqual(passes());
    expect(result(dance("Jig", [STEPS, "50"], [JIG, "50"]))).toEqual(passes(2));
    expect(result(dance("Jig", [STEPS, "50"])).fails).toEqual([ANOTHER]);
    expect(
      result(dance("Waltz", [STEPS, "50"], ["You waltz.", "51"])).fails,
    ).toEqual([ANOTHER]);
    expect(result(dance("Jig", [STEPS, "50"], [REEL, "50"])).fails).toEqual([
      ANOTHER,
      "text[1] text of another entity",
    ]);
  });

  const player = (name: string, ...texts: [string, string][]) =>
    check("class.player", name, ["Piper", "Drummer"], texts);

  it("[DATA-055] ties the blocks of another type together, by any heading, a text or an entry of its own", () => {
    const craft: [string, string] = ["You hone a craft.", "60"];
    const beat: [string, string] = ["You keep a beat.", "60"];
    const both: [string, string] = ["A piper and a drummer play on.", "60"];
    expect(result(player("Piper", craft))).toEqual(passes());
    expect(result(player("Piper", beat, craft))).toEqual(passes(2));
    expect(result(player("Piper", beat, both))).toEqual(passes(2));
    expect(result(player("Piper", beat)).fails).toEqual([ANOTHER]);
    expect(result(player("Drummer", craft)).fails).toEqual([ANOTHER]);
    expect(result(player("Drummer", craft, ["You drum.", "61"]))).toEqual(
      passes(),
    );
  });

  it("[DATA-055] fails on a block whose own heading names only another entity, whatever ties the others", () => {
    const tap: [string, string] = ["You tap.", "60"];
    const both = player("Piper", ["You hone a craft.", "60"], tap);
    expect(result(both)).toEqual({
      fails: ["text[1] text of another entity"],
      lists: ["text[0]"],
    });
    const drummer = player("Drummer", ["You drum.", "61"], tap);
    expect(result(drummer)).toEqual({ fails: [], lists: ["text[1]"] });
    expect(
      result(check("class.player", "Waltz", DANCES, [["You waltz.", "51"]])),
    ).toEqual(passes(0));
    const own = check(
      "class.waltz",
      "Waltz",
      ["Waltz", "Drummer"],
      [["You waltz.", "51"], tap],
    );
    expect(result(own).fails).toEqual(["text[1] text of another entity"]);
    const none = player("Piper", ["You listen.", "60"], ["You unpack.", "60"]);
    expect(result(none).lists).toEqual([]);
  });

  it.each(["skill", "trait"])(
    "[DATA-055] judges each block of a %s alone",
    (type) => {
      const of = (name: string, ...texts: [string, string][]) =>
        result(check(`${type}.player`, name, ["Piper", "Drummer"], texts));
      const craft: [string, string] = ["You hone a craft.", "60"];
      const both: [string, string] = ["A piper and a drummer play on.", "60"];
      const rules: [string, string] = ["You listen.", "60"];
      expect(of("Piper", craft, both)).toEqual(passes(2));
      const second = ["text[1] text of another entity"];
      expect(of("Piper", craft, rules)).toEqual({
        fails: second,
        lists: ["text[0]"],
      });
      expect(of("Drummer", ["You drum.", "61"], craft).fails).toEqual(second);
      expect(of("Drummer", both, craft).fails).toEqual(second);
      expect(of("Piper", ["You unpack.", "60"]).fails).toEqual([ANOTHER]);
      expect(
        result(check(`${type}.player`, "Piper", ["Piper"], [rules])),
      ).toEqual(passes());
    },
  );

  it("[DATA-055] keeps a block under a heading that names both, and every block of a type's only name", () => {
    const bow: [string, string] = ["You bow.", "60"];
    expect(result(player("Piper", bow))).toEqual(passes());
    const only = check(
      "class.player",
      "Piper",
      ["Piper"],
      [["You listen.", "60"]],
    );
    expect(result(only)).toEqual(passes());
  });

  it("[DATA-055] passes a block under another's heading when its text names the entity", () => {
    expect(result(player("Piper", ["A piper may tap.", "60"]))).toEqual(
      passes(),
    );
  });

  it("[DATA-049] takes the text under a material's name and Ammunition as the material's own", () => {
    const material = (name: string, markdown: string) =>
      result(
        check(
          `material.${name.toLowerCase()}`,
          name,
          ["Mothsteel", "Hornglass"],
          [[markdown, "90"]],
        ),
      );
    expect(material("Mothsteel", "It flutters.")).toEqual({
      fails: [],
      lists: [],
    });
    expect(material("Mothsteel", "It rings.").fails).toHaveLength(1);
  });

  it("[DATA-055] ties a box to the action that its text or heading names, or that has a text of its own", () => {
    const move = (name: string, ...texts: [string, string][]) =>
      result(
        check(
          `action.${name.toLowerCase()}`,
          name,
          ["Ready", "Search", "Stop"],
          texts,
        ),
      );
    const details: [string, string] = ["A search takes a while.", "81"];
    const order: [string, string] = [
      "When you act late, you lose your turn.",
      "81",
    ];
    expect(move("Search", details)).toEqual(passes());
    expect(move("Ready", ["You get set.", "80"], order)).toEqual({
      fails: [],
      lists: ["text[1]"],
    });
    expect(move("Ready", order).fails).toEqual([ANOTHER]);
    for (const other of [
      details,
      ["A sign halts a cart.", "81"] as [string, string],
    ])
      expect(move("Ready", ["You get set.", "80"], other)).toEqual({
        fails: ["text[1] text of another entity"],
        lists: [],
      });
  });

  it("[DATA-055] tells two entities of one name apart by the heading of their owner", () => {
    const horn = (id: string, text: string) =>
      result(
        check(
          id,
          "Horn",
          ["item.horn-piper", "item.horn-drummer"],
          [[text, "70"]],
        ),
      );
    for (const [id, own, other] of [
      ["item.horn-piper", "Your horn hums.", "Your horn roars."],
      ["item.horn-drummer", "Your horn roars.", "Your horn hums."],
    ] as const) {
      expect(horn(id, own)).toEqual(passes());
      expect(horn(id, other).fails).toEqual([ANOTHER]);
      expect(horn(id, "Each horn is brass.")).toEqual(passes());
    }
  });

  it("[DATA-055] passes a block of the reviewed list, until its text or page changes", () => {
    const key = (text: string, page = "30") => keyOf(page, hashOf(text));
    const general = (...keys: string[]) =>
      check("damage-type.cold", "Cold", HUMS, [[GENERAL, "30"]], new Set(keys));
    const listed = general(key(GENERAL));
    expect(result(listed)).toEqual(passes());
    expect(listed.reviewed).toEqual([key(GENERAL)]);
    for (const other of [key(`${GENERAL} More.`), key(GENERAL, "31")]) {
      const report = general(other);
      expect(result(report).fails).toEqual([ANOTHER]);
      expect(report.reviewed).toEqual([]);
    }
    const tied = check(
      "damage-type.cold",
      "Cold",
      HUMS,
      [[COLD, "30"]],
      new Set([key(COLD)]),
    );
    expect(tied.reviewed).toEqual([]);
  });

  it("[DATA-055] passes a block that isn't in its entry when the reviewed list names it", () => {
    const key = (text: string, page = "50") => keyOf(page, hashOf(text));
    const WRONG = "You turn on your heels.";
    const reel = (text: string, page = "50", ...keys: string[]) =>
      check("action.reel", "Reel", ["Reel"], [[text, page]], new Set(keys));
    const open = reel(WRONG);
    expect(open.mismatches).toMatchObject([
      { reason: "not in the entry", hash: hashOf(WRONG) },
    ]);
    expect(open.confirmed).toEqual([]);

    const listed = reel(WRONG, "50", key(WRONG));
    expect(listed.mismatches).toEqual([]);
    expect(listed.confirmed).toEqual([{ path: "text[0]", page: "50" }]);
    expect(listed.reviewed).toEqual([key(WRONG)]);

    for (const other of [key(`${WRONG} More.`), key(WRONG, "51")])
      expect(reel(WRONG, "50", other)).toMatchObject({
        mismatches: [{ reason: "not in the entry" }],
        confirmed: [],
        reviewed: [],
      });
    // A text that is as printed, and one at fault for another reason.
    expect(reel(REEL, "50", key(REEL))).toMatchObject({
      mismatches: [],
      confirmed: [],
      reviewed: [],
    });
    expect(reel(REEL, "51", key(REEL, "51"))).toMatchObject({
      mismatches: [{ reason: "wrong page" }],
      confirmed: [],
      reviewed: [],
    });
  });

  it("[DATA-055] hashes a text without its line breaks and kind of quotation marks", () => {
    expect(hashOf("It’s “loud”.\n\nVery.\n")).toBe(
      hashOf('It\'s "loud". Very.'),
    );
    expect(hashOf("Loud.")).not.toBe(hashOf("loud."));
  });
});
