// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { type CorpusEntry, entriesOf } from "../../corpus-text.ts";
import { checkEntity, type Entity } from "../../text-check/compare.ts";
import { checkPatched } from "../../text-check/patch.ts";
import { entity, entryBlocks, stored } from "./fixtures.ts";

const INTRO =
  "Each kind of horn has a knack. The knack shows when you blow it.";
const COLD = "Cold hums slow a foe.";
const HOT = "Hot hums burn a foe.";
const ACTION = { kind: "trait-line", text: "Piper" } as const;
const TIP = { kind: "sidebar", text: "Loud Tip: Stomp on wood." } as const;
const BOOK: CorpusEntry[] = entriesOf([
  ...entryBlocks("tb/knacks", "Horn Knacks", undefined, "20", [
    INTRO,
    { text: "The knacks follow. They run on.", page: "21" },
  ]),
  ...entryBlocks("tb/hums", "Kinds of Hums", undefined, "30", [
    `Hums come in kinds. ${COLD} ${HOT} All kinds are loud.`,
    "A hum lasts a round.",
  ]),
  ...entryBlocks("tb/box", "Humming in Space", undefined, "30", [
    { kind: "sidebar", text: "No hum carries in space." },
  ]),
  ...entryBlocks("tb/rounds", "Rounds", undefined, "30", [
    "A round is six beats.",
  ]),
  ...entryBlocks("tb/dirge", "Dirge", undefined, "40", [
    "A dirge is a sad hum.",
  ]),
  ...entryBlocks("tb/terms", "Hum Words", undefined, "60", [
    { kind: "sidebar", text: "Dirge: These hums are sad. They last." },
    { kind: "sidebar", text: "Jig: These hums are glad." },
  ]),
  ...entryBlocks("tb/polka", "Polka", "TRAIT", "61", ["A polka is quick."]),
  ...entryBlocks("tb/flare", "Flare", "SPELL", "62", ["A flare lights up."]),
  ...entryBlocks("tb/belt", "Belt Out", "FEAT", "62", ["You belt out a hum."]),
  ...(
    [
      ["tb/waltz", "61", "Hum Traits/Waltz", "A waltz turns."],
      ["tb/hummer", "70", "Hummer", "Hummers hum for a living."],
      ["tb/verse", "70", "Hummer/Class Features/Verse", "You know a verse."],
      [
        "tb/meter",
        "70",
        "Hummer/Class Features/Verse/Meter",
        "A verse has a meter.",
      ],
      [
        "tb/skills",
        "70",
        "Hummer/Class Features/Skill Increases",
        "You hone it.",
      ],
      ["tb/hornfolk", "80", "Kin/Hornfolk", "All hornfolk hum at dawn."],
      ["tb/brass", "80", "Kin/Hornfolk/Hornfolk Heritages/Brass", "You gleam."],
      ["tb/tin", "80", "Kin/Hornfolk/Hornfolk Heritages/Tin", "You rattle."],
      ["tb/drumfolk", "80", "Kin/Drumfolk", "All drumfolk beat time."],
      ["tb/versatile", "80", "Kin/Versatile Heritages", "Any kin can hum so."],
      [
        "tb/playing",
        "80",
        "Kin/Versatile Heritages/Playing a Heritage",
        "You keep your voice.",
      ],
      [
        "tb/echo-intro",
        "80",
        "Kin/Versatile Heritages/Echo",
        "Echoes answer all.",
      ],
      [
        "tb/echo",
        "80",
        "Kin/Versatile Heritages/Echo/Echo (Heritage)",
        "You answer back.",
      ],
      [
        "tb/hush-intro",
        "80",
        "Kin/Versatile Heritages/Hush",
        "Hushes are still.",
      ],
      [
        "tb/hush",
        "80",
        "Kin/Versatile Heritages/Hush/Hush (Heritage)",
        "You fall silent.",
      ],
      [
        "tb/hush-feat",
        "80",
        "Kin/Versatile Heritages/Hush/Hush Feats",
        "Feats hush foes.",
      ],
    ] as const
  ).flatMap(([id, page, headings, text]) =>
    entryBlocks(id, "", undefined, page, [text]).map((block) => ({
      ...block,
      headings: headings.split("/"),
    })),
  ),
  ...entryBlocks("tb/kin-hum", "Kin Hum", "FEAT", "80", [
    "You hum with your kin.",
  ]).map((block) => ({
    ...block,
    headings: ["Kin", "Versatile Heritages", "Kin Hum"],
  })),
  ...(
    [
      ["Loud Path", "You are loud."],
      ["Stomp", ACTION, "You stomp.", "Better Stomp: You stomp twice.", TIP],
      ["Clap", ACTION, "You clap.", "Better Clap: You clap twice."],
      ["Soft Path", "You are soft.", "Better Hush: You hush twice."],
      ["Tiptoe", ACTION, "You tiptoe.", "Better Tiptoe: You sneak."],
    ] as const
  ).flatMap(([name, ...blocks]) =>
    entryBlocks(`tb/${name}`, name, undefined, "95", [...blocks]).map(
      (block) => ({
        ...block,
        headings: ["Piper", "Class Features", "Paths", name],
      }),
    ),
  ),
  ...entryBlocks("tb/bow", "Bow", undefined, "95", [
    ACTION,
    "You bow.",
    "Better Bow: You bow twice.",
  ]).map((block) => ({
    ...block,
    headings: ["Piper", "Class Features", "Moves", "Bow"],
  })),
  ...entryBlocks("tb/encore", "Encore", undefined, "95", [
    "You play on.",
    "Better Encore: You play twice.",
  ]).map((block) => ({
    ...block,
    headings: ["Piper", "Class Features", "Encore"],
  })),
  ...(
    [
      ["tb/mutes", "", undefined, "A mute fits in any horn."],
      ["tb/mutes/plug", "Plug", "ITEM", "The plug fills the bell."],
      ["tb/mutes/fitting", "Fitting a Mute", undefined, "Push it in."],
      ["tb/mutes/mutes", "Mutes", undefined, "They are cones."],
      ["tb/straps", "", undefined, "A strap holds one horn."],
      ["tb/straps/sling", "Sling", "ITEM", "The sling goes round your neck."],
      ["tb/straps/straps", "Straps", "ITEM", "These hold two horns."],
    ] as const
  ).flatMap(([id, name, type, text]) =>
    entryBlocks(id, name, type, "97", [text]).map((block) => ({
      ...block,
      headings: [
        "Gear",
        id.startsWith("tb/mutes") ? "Mutes" : "Straps",
        ...(name ? [name] : []),
      ],
    })),
  ),
  ...(
    [
      ["Archetypes", undefined, "An archetype adds a knack."],
      ["Archetypes/Humming Archetypes", undefined, "Some add hums."],
      ["Archetypes/Extra Feats", undefined, "Some list extra feats."],
      ["Archetypes/Extra Feats/Limits", undefined, "You take one."],
      ["Archetypes/Piping", undefined, "Extra Feats: Belt Out."],
      ["Archetypes/Piping/Playing Pipes", undefined, "Pipers play loud."],
      ["Archetypes/Piping/Pipe Dedication", "FEAT", "You learn to pipe."],
      ["Archetypes/Piping/Long Pipe", "FEAT", "Your pipe grows."],
      ["Archetypes/Drumming", undefined, "Drummers keep time."],
      ["Archetypes/Drumming/Sticks", undefined, "Sticks are in pairs."],
      ["Archetypes/Drumming/Roll", "FEAT", "You roll."],
      ["Feats", undefined, "A feat is a knack."],
      ["Feats/Whistle", "FEAT", "You whistle."],
    ] as const
  ).flatMap(([headings, type, text]) =>
    entryBlocks(`tb/${headings}`, headings.split("/").at(-1)!, type, "99", [
      text,
    ]).map((block) => ({
      ...block,
      headings: ["Classes", ...headings.split("/")],
    })),
  ),
  ...(
    [
      ["tb/skills/hum", "Humming (Cha)", ["You hum well."]],
      ["tb/skills/whistling", "Whistling (Dex)", ["You whistle well."]],
      ["tb/skills/trill", "Whistling (Dex)/Trill", [ACTION, "You trill."]],
      [
        "tb/skills/off-key",
        "Whistling (Dex)/Trill/Off Key",
        ["An off-key hum is hard to bear."],
      ],
      ["tb/skills/duck", "Whistling (Dex)/Duck", ["You duck."]],
      [
        "tb/skills/keen-in",
        "Whistling (Dex)/Keen (Trained)",
        ["Keening hurts."],
      ],
      [
        "tb/skills/keen",
        "Whistling (Dex)/Keen (Trained)/Keen",
        [ACTION, "You keen."],
      ],
      [
        "tb/skills/keen-ways",
        "Whistling (Dex)/Keen (Trained)/Ways",
        ["Keen high."],
      ],
      [
        "tb/skills/keen-box",
        "Whistling (Dex)/Keen (Trained)/Tasks",
        [{ kind: "sidebar", text: "Keening and trilling take a breath." }],
      ],
    ] as const
  ).flatMap(([id, headings, blocks]) =>
    entryBlocks(id, headings.split("/").at(-1)!, undefined, "98", [
      ...blocks,
    ]).map((block) => ({
      ...block,
      headings: ["Skills", "Skills", ...headings.split("/")],
      // The icon beside the heading is all that shows this action.
      ...(block.id === "tb/skills/duck#0"
        ? { actions: ["one-action" as const] }
        : {}),
    })),
  ),
  ...entryBlocks("tb/solo", "Solo", "FEAT", "98", ["You hum alone."]),
  ...entryBlocks("tb/twin-a", "First Twin", undefined, "50", ["Both hum."]),
  ...entryBlocks("tb/twin-b", "Second Twin", undefined, "50", ["Both hum."]),
]);

const check = (e: Entity) => checkEntity(e, BOOK);
const cold = (...blocks: Parameters<typeof entity>[2][]) =>
  check(entity("damage-type.cold", "Cold", ...blocks));
const dirge = (...blocks: Parameters<typeof entity>[2][]) =>
  check(entity("trait.dirge", "Dirge", ...blocks));
const reasons = ({ mismatches }: { mismatches: { reason: string }[] }) =>
  mismatches.map((m) => m.reason);

describe("text:check of text under another heading", () => {
  it("[DATA-051] lists a sentence of another entry on the block's page with its headings", () => {
    const report = cold(stored(COLD, "30"));
    expect(report).toMatchObject({ mismatches: [], notStored: [], unused: [] });
    expect(report.elsewhere).toEqual([
      {
        path: "text",
        page: "30",
        entry: "tb/hums",
        headings: ["Chapter", "Kinds of Hums"],
      },
    ]);
  });

  it("[DATA-051] accepts a section's introduction in each entity of its group", () => {
    for (const name of ["Brass", "Reed"]) {
      const id = `weapon-group.${name.toLowerCase()}`;
      const report = check(entity(id, name, stored(INTRO, "20")));
      expect(report.mismatches).toEqual([]);
      expect(report.elsewhere).toHaveLength(1);
    }
  });

  it("[DATA-051] accepts several blocks of one page, a sidebar and an entry over a page turn", () => {
    const report = cold(
      { ...stored(COLD, "30"), path: "text[0]" },
      { ...stored("A hum lasts a round.", "30"), path: "text[1]" },
      { ...stored("No hum carries in space.", "30"), path: "text[2]" },
      { ...stored("They run on.", "21"), path: "text[3]" },
    );
    expect(report.mismatches).toEqual([]);
    expect(report.elsewhere.map((e) => `${e.path} ${e.entry}`)).toEqual([
      "text[0] tb/hums",
      "text[1] tb/hums",
      "text[2] tb/box",
      "text[3] tb/knacks",
    ]);
  });

  it("[DATA-051] is silent about a block that a candidate holds, and checks the others", () => {
    const report = dirge(
      { ...stored("A dirge is a sad hum.", "40"), path: "text[0]" },
      { ...stored(COLD, "30"), path: "text[1]" },
    );
    expect(report.mismatches).toEqual([]);
    expect(report.elsewhere.map((e) => e.path)).toEqual(["text[1]"]);
  });

  it.each([
    ["a changed word", "Cold hums slow a friend.", "30"],
    ["another page", COLD, "20"],
    ["a cut sentence", "Cold hums slow", "30"],
    ["two sentences in another order", `${HOT} ${COLD}`, "30"],
    [
      "sentences of two entries",
      "A hum lasts a round. A round is six beats.",
      "30",
    ],
    ["text that two entries of the page hold", "Both hum.", "50"],
  ])("[DATA-051] fails on %s", (_, markdown, page) => {
    const block = stored(markdown, page);
    for (const report of [cold(block), dirge(block)]) {
      expect(report.mismatches).toHaveLength(1);
      expect(report.elsewhere).toEqual([]);
    }
  });

  it("[DATA-051] leaves out the entity's own name before a paragraph, and no other", () => {
    const jig = (text: string) =>
      check(entity("trait.jig", "Jig", stored(text, "60")));
    expect(dirge(stored("These hums are sad.", "60")).elsewhere).toHaveLength(
      1,
    );
    expect(jig("These hums are glad.").elsewhere).toHaveLength(1);
    expect(jig("Jig: These hums are glad.").mismatches).toMatchObject([
      { reason: "no entry", texts: ["Jig: These hums are glad."] },
    ]);
    expect(jig("These hums are sad.").mismatches).toHaveLength(1);
    expect(jig("These hums are glad. They hum.").mismatches).toMatchObject([
      { texts: ["They hum."] },
    ]);
  });

  const under = (id: string, markdown: string, page: string) =>
    check(entity(id, "Loud", stored(markdown, page)));

  it.each([
    "armor-group",
    "class",
    "class-feature",
    "damage-type",
    "item",
    "movement",
    "progression",
    "sense",
    "skill",
    "spell",
    "tradition",
    "trait",
    "weapon-group",
  ])("[DATA-051] lists a general section's text for a %s", (type) => {
    const report = under(`${type}.loud`, COLD, "30");
    expect(report.mismatches).toEqual([]);
    expect(report.elsewhere).toMatchObject([{ entry: "tb/hums" }]);
  });

  it.each(["feat", "condition", "subclass", "ancestry"])(
    "[DATA-051] fails on a general section's text for a %s",
    (type) => {
      const report = under(`${type}.loud`, COLD, "30");
      expect(reasons(report)).toEqual(["no entry"]);
      expect(report.elsewhere).toEqual([]);
    },
  );

  it.each([
    ["another trait's definition", "trait.loud", "A polka is quick.", "61"],
    ["another trait's own heading", "trait.loud", "A waltz turns.", "61"],
    ["another spell's text", "spell.loud", "A flare lights up.", "62"],
    ["another feature's", "class-feature.loud", "You know a verse.", "70"],
    ["a feature's text in a class", "class.loud", "You know a verse.", "70"],
    ["another skill's text", "skill.loud", "You whistle well.", "98"],
    ["an action's text in a skill", "skill.loud", "You trill.", "98"],
    [
      "the text of an action with only an icon",
      "skill.loud",
      "You duck.",
      "98",
    ],
    ["a feat's text in a skill", "skill.loud", "You hum alone.", "98"],
    [
      "a feat's text in a progression",
      "progression.loud",
      "You hum alone.",
      "98",
    ],
  ])("[DATA-051] fails on %s", (_, id, markdown, page) => {
    const report = under(id, markdown, page);
    expect(reasons(report)).toEqual(["no entry"]);
    expect(report.elsewhere).toEqual([]);
  });

  it("[DATA-051] lists a general section's text for an action, a ritual and a spell, and none of an action or a printed type", () => {
    for (const type of ["action", "ritual", "spell"]) {
      for (const [markdown, page, entry] of [
        ["No hum carries in space.", "30", "tb/box"],
        ["Keening and trilling take a breath.", "98", "tb/skills/keen-box"],
        ["A strap holds one horn.", "97", "tb/straps"],
        ["A mute fits in any horn.", "97", "tb/mutes"],
      ] as const) {
        const box = under(`${type}.loud`, markdown, page);
        expect(box.mismatches).toEqual([]);
        expect(box.elsewhere).toMatchObject([{ entry }]);
      }
      for (const [markdown, page] of [
        ["A flare lights up.", "62"],
        ["You belt out a hum.", "62"],
        ["You bow.", "95"],
        ["You duck.", "98"],
        ["Keening hurts.", "98"],
        ["Keen high.", "98"],
      ] as const)
        expect(under(`${type}.loud`, markdown, page)).toMatchObject({
          elsewhere: [],
          mismatches: [{ reason: "no entry" }],
        });
    }
  });

  it("[DATA-051] passes the text of an action's own section", () => {
    const report = check(
      entity(
        "action.keen",
        "Keen",
        { ...stored("Keening hurts.", "98"), path: "text[0]" },
        { ...stored("You keen.", "98"), path: "text[1]" },
        { ...stored("Keen high.", "98"), path: "text[2]" },
      ),
    );
    expect(report).toMatchObject({ mismatches: [], elsewhere: [] });
  });

  it("[DATA-051] lists the text of an entry of another type, and of a class's part that is no feature", () => {
    for (const [id, markdown, page, entry] of [
      ["sense.loud", "You belt out a hum.", "62", "tb/belt"],
      ["sense.loud", "You know a verse.", "70", "tb/verse"],
      ["class-feature.loud", "Hummers hum for a living.", "70", "tb/hummer"],
      ["class-feature.loud", "A verse has a meter.", "70", "tb/meter"],
      ["class.loud", "You hone it.", "70", "tb/skills"],
    ] as const)
      expect(under(id, markdown, page).elsewhere).toMatchObject([{ entry }]);
  });

  it("[DATA-051] lists a box for a skill that stands below another skill's action", () => {
    const report = under("skill.loud", "An off-key hum is hard to bear.", "98");
    expect(report.mismatches).toEqual([]);
    expect(report.elsewhere).toMatchObject([{ entry: "tb/skills/off-key" }]);
  });

  const heir = (name: string, markdown: string) =>
    check(
      entity(`heritage.${name.toLowerCase()}`, name, stored(markdown, "80")),
    );

  it.each([
    ["Brass", "All hornfolk hum at dawn.", "tb/hornfolk"],
    ["Echo", "Any kin can hum so.", "tb/versatile"],
    ["Echo", "You keep your voice.", "tb/playing"],
  ])(
    "[DATA-051] lists the text of a general section for the heritage %s: %s",
    (name, markdown, entry) => {
      const report = heir(name, markdown);
      expect(report.mismatches).toEqual([]);
      expect(report.elsewhere).toMatchObject([{ entry }]);
    },
  );

  it.each([
    ["another heritage of the ancestry", "Brass", "You rattle."],
    ["another ancestry's section", "Brass", "All drumfolk beat time."],
    ["a section on versatile heritages", "Brass", "You keep your voice."],
    ["another versatile heritage", "Echo", "You fall silent."],
    ["another versatile heritage's section", "Echo", "Hushes are still."],
    ["a section below that", "Echo", "Feats hush foes."],
    ["a feat", "Echo", "You hum with your kin."],
    ["an ancestry's section", "Echo", "All hornfolk hum at dawn."],
    ["a heritage that the book lacks", "Brss", "All hornfolk hum at dawn."],
  ])("[DATA-051] fails on a heritage's text from %s", (_, name, markdown) => {
    const report = heir(name, markdown);
    expect(report.mismatches).toHaveLength(1);
    expect(report.elsewhere).toEqual([]);
  });

  const gear = (name: string, markdown: string) =>
    check(
      entity(
        `item.${name.toLowerCase().replaceAll(" ", "-")}`,
        name,
        stored(markdown, "97"),
      ),
    );

  it.each([
    ["its own section", "Plug", "A mute fits in any horn.", "tb/mutes"],
    [
      "a section for its kind",
      "Wax Mute",
      "A mute fits in any horn.",
      "tb/mutes",
    ],
    ["rules without items", "Sling", "Push it in.", "tb/mutes/fitting"],
  ])("[DATA-051] lists an item's text from %s", (_, name, markdown, entry) => {
    const report = gear(name, markdown);
    expect(report.mismatches).toEqual([]);
    expect(report.elsewhere).toMatchObject([{ entry }]);
  });

  it.each([
    ["another item", "Plug", "The sling goes round your neck."],
    ["a section on other items", "Plug", "A strap holds one horn."],
    ["that, when the book lacks the item", "Plg", "A mute fits in any horn."],
  ])("[DATA-051] fails on an item's text from %s", (_, name, markdown) => {
    const report = gear(name, markdown);
    expect(report.mismatches).toHaveLength(1);
    expect(report.elsewhere).toEqual([]);
  });

  describe.each([
    ["item", "Adventuring Gear", "rules"],
    ["item", "Weapon Descriptions", "rules"],
    ["armor-group", "Armor Specialization Effects", "rules"],
    ["weapon-group", "Critical Specialization Effects", "rules"],
    ["trait", "Key Terms", "rules"],
    ["trait", "Key Terms", "sidebar"],
  ] as const)(
    "for a type %s in the list section %s of %s blocks",
    (type, section, kind) => {
      const book = entriesOf(
        entryBlocks(
          "tb/list",
          section,
          undefined,
          "97",
          [
            "All of these hum.",
            "Kazoo: A kazoo buzzes. It wakes the baby.",
            "Ocarina: An ocarina is round. It fits a pocket.",
            "It floats. It never rusts.",
          ].map((text) => ({ kind, text })),
        ),
      );
      const listed = (name: string, markdown: string) =>
        checkEntity(
          entity(`${type}.${name.toLowerCase()}`, name, stored(markdown, "97")),
          book,
        );

      it("[DATA-051] lists the section's other text, and is silent about the entity's own paragraph", () => {
        const report = listed("Kazoo", "All of these hum.");
        expect(report.mismatches).toEqual([]);
        expect(report.elsewhere).toMatchObject([{ entry: "tb/list" }]);
        expect(
          listed("Kazoo", "A kazoo buzzes. It wakes the baby."),
        ).toMatchObject({ mismatches: [], elsewhere: [] });
      });

      it("[DATA-051] lists a listed entity's paragraph for an entity of another type", () => {
        const buzz = entity(
          "movement.buzz",
          "Buzz",
          stored("It wakes the baby.", "97"),
        );
        const report = checkEntity(buzz, book);
        expect(report.mismatches).toEqual([]);
        expect(report.elsewhere).toMatchObject([
          { entry: expect.stringMatching(/:kazoo$/) },
        ]);
      });

      it.each([
        ["a sentence of its neighbor", "Kazoo", "It fits a pocket."],
        [
          "its own text with its neighbor's",
          "Kazoo",
          "A kazoo buzzes. It wakes the baby. It fits a pocket.",
        ],
        [
          "the general text with its neighbor's",
          "Kazoo",
          "All of these hum. It fits a pocket.",
        ],
        ["its neighbor's next paragraph", "Kazoo", "It never rusts."],
        ["a paragraph, when it has none", "Gong", "It wakes the baby."],
      ])("[DATA-051] fails on %s", (_, name, markdown) => {
        const report = listed(name, markdown);
        expect(report.mismatches).toHaveLength(1);
        expect(report.elsewhere).toEqual([]);
      });
    },
  );

  const feat = (name: string, markdown: string) =>
    check(entity("feat.knack", name, stored(markdown, "99")));

  it.each([
    ["the chapter", "An archetype adds a knack.", "Archetypes"],
    [
      "a general section of it",
      "Some add hums.",
      "Archetypes/Humming Archetypes",
    ],
    ["a rule below one", "You take one.", "Archetypes/Extra Feats/Limits"],
    ["its own archetype", "Extra Feats: Belt Out.", "Archetypes/Piping"],
  ])(
    "[DATA-051] lists an archetype feat's text from %s",
    (_, markdown, entry) => {
      const report = feat("Pipe Dedication", markdown);
      expect(report.mismatches).toEqual([]);
      expect(report.elsewhere).toMatchObject([{ entry: `tb/${entry}` }]);
    },
  );

  it.each([
    ["another feat", "Pipe Dedication", "Your pipe grows."],
    ["another archetype's feat", "Pipe Dedication", "You roll."],
    ["another archetype", "Pipe Dedication", "Drummers keep time."],
    ["a section of it", "Pipe Dedication", "Sticks are in pairs."],
    ["a section beside it", "Pipe Dedication", "Pipers play loud."],
    ["another chapter", "Pipe Dedication", "A feat is a knack."],
    ["the archetypes, for a class's", "Whistle", "Some add hums."],
    ["its chapter, for a class's", "Whistle", "A feat is a knack."],
    ["a name the book lacks", "Pip Dedication", "Some add hums."],
  ])("[DATA-051] fails on a feat's text from %s", (_, name, markdown) => {
    const report = feat(name, markdown);
    expect(report.mismatches).toHaveLength(1);
    expect(report.elsewhere).toEqual([]);
  });

  const path = (name: string, markdown: string) =>
    check(entity("subclass.path", name, stored(markdown, "95")));

  it.each([
    ["the action", "Loud Path", "Better Stomp: You stomp twice.", "tb/Stomp"],
    ["a later action", "Loud Path", "Better Clap: You clap twice.", "tb/Clap"],
    ["its action", "Soft Path", "Better Tiptoe: You sneak.", "tb/Tiptoe"],
  ])(
    "[DATA-051] lists a subclass's benefit below %s",
    (_, name, markdown, entry) => {
      const report = path(name, markdown);
      expect(report.mismatches).toEqual([]);
      expect(report.elsewhere).toMatchObject([{ entry }]);
    },
  );

  it.each([
    ["another subclass's entry", "Loud Path", "You are soft."],
    ["another's benefit", "Loud Path", "Better Hush: You hush twice."],
    ["another's action", "Loud Path", "Better Tiptoe: You sneak."],
    ["an earlier action", "Soft Path", "Better Clap: You clap twice."],
    ["the action's own text", "Loud Path", "You stomp."],
    [
      "the action's text with the benefit",
      "Loud Path",
      "You stomp.\n\nBetter Stomp: You stomp twice.",
    ],
    ["a sidebar of the action", "Loud Path", "Loud Tip: Stomp on wood."],
    ["another section's action", "Soft Path", "Better Bow: You bow twice."],
    ["a class feature", "Loud Path", "You play on."],
    ["a feature's benefit", "Loud Path", "Better Encore: You play twice."],
    ["a name the book lacks", "Lod Path", "Better Stomp: You stomp twice."],
  ])("[DATA-051] fails on a subclass's text from %s", (_, name, markdown) => {
    const report = path(name, markdown);
    expect(report.mismatches).toHaveLength(1);
    expect(report.elsewhere).toEqual([]);
  });

  it("[DATA-051] fails on a trait whose name is misspelled", () => {
    const named = (name: string) =>
      reasons(
        check(entity("trait.polka", name, stored("A polka is quick.", "61"))),
      );
    expect(named("Polka")).toEqual([]);
    expect(named("Polca")).toEqual(["no entry"]);
  });

  it("[DATA-051] shows what the closest entry of the page lacks when there is no candidate", () => {
    const texts = (markdown: string, page = "30") =>
      cold(stored(markdown, page)).mismatches.map((m) => [m.reason, m.texts]);
    expect(texts(`${COLD} A round is long.`)).toEqual([
      ["no entry", ["A round is long."]],
    ]);
    expect(texts(`${HOT} ${COLD}`)).toEqual([["no entry", [HOT, COLD]]]);
    expect(texts(COLD, "90")).toEqual([["no entry", [COLD]]]);
  });

  it("[DATA-051] isn't for a labelled field, an act or a spell's note", () => {
    for (const block of [
      stored(COLD, "30", "prerequisites_text"),
      { ...stored(COLD, "30", "edicts"), path: "edicts[0]" },
      { ...stored(COLD, "30", "note"), spell: "spell.cold" },
    ]) {
      const report = dirge(block);
      expect(reasons(report)).toHaveLength(1);
      expect(report.elsewhere).toEqual([]);
    }
  });

  it("[DATA-047] lists a block of an errata's change that stands under another heading", () => {
    const report = checkPatched(
      entity("trait.dirge", "Dirge", stored(COLD, "30")),
      BOOK,
      [],
    );
    expect(report.mismatches).toEqual([]);
    expect(report.elsewhere).toHaveLength(1);
  });
});
