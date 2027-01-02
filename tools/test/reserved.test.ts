// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ScalarType } from "@bufbuild/protobuf";
import { describe, expect, it } from "vitest";
import {
  loadReservedTerms,
  reservedHits,
  SCANNED_FIELDS,
  SKIPPED_STRING_FIELDS,
  termsIn,
} from "../reserved.ts";
import { allMessages } from "../schema.ts";
import { type ValidationError, validateRoot } from "../validate.ts";
import { ENTITY, RELEASE, tempRoot, tempTree, validTree } from "./helpers.ts";

const ORC_RULES_TERMS: readonly string[] = [
  // Player Core classes, the android ancestry, and rules terms used as feature names.
  "Envoy",
  "Mystic",
  "Operative",
  "Solarian",
  "Soldier",
  "Witchwarper",
  "Android",
  "android",
  "akashic download",
  "Akashic Download",
  "Terrain Expertise",
  "Skill Module",
  "Creature Speech",
  // Player Core skills.
  "Acrobatics",
  "Arcana",
  "Athletics",
  "Computers",
  "Crafting",
  "Deception",
  "Diplomacy",
  "Intimidation",
  "Lore",
  "Medicine",
  "Nature",
  "Occultism",
  "Performance",
  "Piloting",
  "Religion",
  "Society",
  "Stealth",
  "Survival",
  "Thievery",
  // Player Core traits and ancestries.
  "Concentrate",
  "Manipulate",
  "General",
  "Skill",
  "Mental",
  "Uncommon",
  "Tech",
  "Archetype",
  "Magical",
  "Exploration",
  "Cantrip",
  "Attack",
  "Attuned",
  "Focus",
  "Move",
  "Illusion",
  "Healing",
  "Emotion",
  "Incapacitation",
  "Flourish",
  "Auditory",
  "Polymorph",
  "Anchoring",
  "Vitality",
  "Prismeni",
  "Fortune",
  "Void",
  "Skittermander",
  "Human",
  "Fire",
  "Lashunta",
  "Borai",
  "Vesk",
  "Spellshape",
  "Shirren",
  "Secret",
  "Kasatha",
  "Barathu",
  "Ysoki",
  "Visual",
  "Traversal",
  "Pahtra",
  "Consumable",
  "Teleportation",
  "Summon",
  "Linguistic",
  "Subtle",
  "Plant",
  "Electricity",
  "Earth",
  "Directive",
  "Death",
  "Cold",
  "Wood",
  "Spirit",
  "Manifestation",
  "Detection",
  "Light",
  "Humanoid",
  "Air",
  "Water",
  "Sonic",
  "Invested",
  "Fear",
  "Cycle",
  "Biotech",
  "Rare",
  "Multiclass",
  "Force",
  "Downtime",
  "Dedication",
  "Darkness",
  "Acid",
  "Zone",
  "Serum",
  "Prediction",
  "Lineage",
  "Grenade",
  "Apex",
  "Sanctified",
  "Magitech",
  "Disharmony",
  "Suppressed",
  "Shadow",
  "Scrying",
  "Morph",
  "Metal",
  "Extradimensional",
  "Curse",
  "Unholy",
  "Nonlethal",
  "Misfortune",
  "Holy",
  "Aura",
  "Revelation",
  "Reckless",
  "Radiation",
  "Poison",
  "Olfactory",
  "Divine",
  "Consecration",
  "Cleric",
  "Area",
  "Sleep",
  "Possession",
  "Nanite",
  "Mindless",
  "Medium",
  "Concentration",
  "Aberration",
  // Player Core weapon and armour traits.
  "Aeon",
  "Agile",
  "Analog",
  "Arc",
  "Archaic",
  "Area Fire",
  "Auto-Fire",
  "Automatic",
  "Backstabber",
  "Backswing",
  "Boost",
  "Breakdown",
  "Bulwark",
  "Caster",
  "Comfort",
  "Concealable",
  "Concussive",
  "Critical",
  "Deadly",
  "Disarm",
  "Exposed",
  "Fatal",
  "Finesse",
  "Flexible",
  "Forceful",
  "Free-Hand",
  "Grapple",
  "Injection",
  "Kickback",
  "Modular",
  "Noisy",
  "Parry",
  "Ponderous",
  "Powered",
  "Professional",
  "Propulsive",
  "Ranged Shove",
  "Ranged Trip",
  "Razing",
  "Reach",
  "Recovery",
  "Resilient",
  "Shove",
  "Sweep",
  "Thought",
  "Thrown",
  "Tracking",
  "Trip",
  "Twin",
  "Two-Hand",
  "Unarmed",
  "Unwieldy",
  "Versatile",
  "Volley",
];

const TERMS = (...t: [string, boolean][]): string =>
  t
    .map(
      ([term, a]) => `- { term: ${JSON.stringify(term)}, allowAsName: ${a} }\n`,
    )
    .join("");
const errorsOf = (root: string): ValidationError[] =>
  validateRoot(root, { fixtures: false });
const entityPath = (root: string): string =>
  join(root, "demo/2026-01-01/entities/feat/feat.example.yaml");
const withText = (markdown: string, name = "Example"): string =>
  ENTITY("feat.example")
    .replace("Some invented rules text.", markdown)
    .replace("name: Example", `name: ${name}`);
const tree = (terms: string, entity: string): Record<string, string> =>
  validTree({
    "../reserved-terms.yaml": terms,
    "demo/2026-01-01/entities/feat/feat.example.yaml": entity,
  });

describe("Reserved-term check", () => {
  it("[DATA-016] a hit in Entity.text fails, naming the term and field", () => {
    const root = tempRoot(
      tree(TERMS(["Zed", false]), withText("Invented text about Zed here.")),
    );
    const errors = errorsOf(root);
    expect(errors).toEqual([
      { path: entityPath(root), message: "Reserved term `Zed` in Entity.text" },
    ]);
  });

  it("[DATA-016] the same term in Override.reason fails", () => {
    const root = tempRoot({
      ...tree(TERMS(["Zed", false]), ENTITY("feat.example")),
      "demo/2026-06-01/release.yaml": `sourceId: demo\nreleaseDate: "2026-06-01"\nlabel: Later\n`,
      "demo/2026-06-01/overrides/feat.example.yaml":
        "targetId: feat.example\nop: OVERRIDE_OP_REMOVE\nreason: removed after Zed errata\n",
    });
    const errors = errorsOf(root);
    expect(errors.map((e) => e.message)).toEqual([
      "Reserved term `Zed` in Override.reason",
    ]);
    expect(errors[0]!.path).toBe(
      join(root, "demo/2026-06-01/overrides/feat.example.yaml"),
    );
  });

  it("[DATA-016] the same term in Entity.name passes", () => {
    const root = tempRoot(
      tree(TERMS(["Zed", false]), withText("Plain invented text.", "Zed")),
    );
    expect(errorsOf(root)).toEqual([]);
  });

  it("[DATA-016] an allowAsName term passes anywhere", () => {
    const root = tempRoot(
      tree(TERMS(["Zed", true]), withText("Text about Zed.")),
    );
    expect(errorsOf(root)).toEqual([]);
  });

  it("[DATA-016] matching is whole-word and case-sensitive", () => {
    const root = tempRoot(
      tree(TERMS(["Zed", false]), withText("Zedra and zed and Zeds.")),
    );
    expect(errorsOf(root)).toEqual([]);
  });

  it("[DATA-016] a term with regex metacharacters matches literally", () => {
    const terms = TERMS(["A.B (x)", false]);
    expect(
      errorsOf(tempRoot(tree(terms, withText("See A.B (x) now.")))).map(
        (e) => e.message,
      ),
    ).toEqual(["Reserved term `A.B (x)` in Entity.text"]);
    expect(
      errorsOf(tempRoot(tree(terms, withText("See AxB (x) now.")))),
    ).toEqual([]);
  });

  it("[DATA-016] a scanned field other than markdown is found (FeatBody.trigger, release label)", () => {
    const entity = withText("Fine.").replace(
      "feat: { level: 1, category: FEAT_CATEGORY_GENERAL }",
      'feat: { level: 1, category: FEAT_CATEGORY_GENERAL, trigger: { origin: TEXT_ORIGIN_ORIGINAL, markdown: "Zed appears" } }',
    );
    const files = tree(TERMS(["Zed", false]), entity);
    files["demo/2026-01-01/release.yaml"] =
      `sourceId: demo\nreleaseDate: "2026-01-01"\nlabel: Zed printing\n`;
    const messages = errorsOf(tempRoot(files)).map((e) => e.message);
    expect(messages.sort()).toEqual([
      "Reserved term `Zed` in FeatBody.trigger",
      "Reserved term `Zed` in SourceRelease.label",
    ]);
  });

  it("[DATA-016] a term in a Note's text names Note.text", () => {
    const entity = {
      id: "feat.x",
      name: "X",
      feat: {},
      effects: [
        {
          note: {
            selector: { key: "attack" },
            text: { origin: "TEXT_ORIGIN_ORIGINAL", markdown: "About Zed." },
          },
        },
      ],
    };
    expect(
      reservedHits("Entity", entity, [{ term: "Zed", allowAsName: false }]),
    ).toEqual([{ term: "Zed", field: "Note.text" }]);
  });

  it("[DATA-016] the text of a ritual and of an action is scanned, and an action's skillIds aren't", () => {
    const block = { origin: "TEXT_ORIGIN_ORIGINAL", markdown: "About zed." };
    const cost = { kind: "ACTION_KIND_ACTIVITY", activityText: "1 zed" };
    const fields = (body: Record<string, unknown>) =>
      reservedHits("Entity", { id: "x.y", name: "X", ...body }, [
        { term: "zed", allowAsName: false },
      ]).map((hit) => hit.field);
    expect(
      fields({
        ritual: {
          rank: 2,
          cast: cost,
          cost: block,
          requirements: block,
          secondaryCasters: block,
          primaryCheck: block,
          secondaryChecks: block,
        },
      }).sort(),
    ).toEqual([
      "ActionCost.activity_text",
      "RitualBody.cost",
      "RitualBody.primary_check",
      "RitualBody.requirements",
      "RitualBody.secondary_casters",
      "RitualBody.secondary_checks",
    ]);
    expect(
      fields({
        action: {
          actionCost: cost,
          skillIds: ["skill.zed"],
          prerequisitesText: block,
          trigger: block,
          requirements: block,
        },
      }).sort(),
    ).toEqual([
      "ActionBody.prerequisites_text",
      "ActionBody.requirements",
      "ActionBody.trigger",
      "ActionCost.activity_text",
    ]);
  });

  it("[DATA-016] a curly apostrophe matches a straight one in a term, and the reverse", () => {
    expect(
      hitTerms("About Drifter\u2019s End today.", [["Drifter's End", false]]),
    ).toEqual(["Drifter's End"]);
    expect(
      hitTerms("About Drifter's End today.", [["Drifter\u2019s End", false]]),
    ).toEqual(["Drifter\u2019s End"]);
  });

  it("[DATA-016] an allowed name shields a banned term across apostrophe forms", () => {
    expect(
      hitTerms("A Zed\u2019s Aim.", [
        ["Zed", false],
        ["Zed's Aim", true],
      ]),
    ).toEqual([]);
  });

  it("[DATA-016] each term of a long list is found in its text alone, whatever it is made of", () => {
    const cases: [term: string, text: string][] = [
      ["Of Qorvels", "The Hall Of\n  Qorvels opens."],
      ["Bad  Place", "A Bad Place."],
      ["D\u2019Vex", "Ask D'Vex now."],
      ["Vex\u2019s", "At Vex's, a sign."],
      ["'Nib", "The \u2019Nib falls."],
      ["Yar'", "The Yar\u2019 falls."],
      ["(Mub)", "A lamp (Mub) glows."],
      ["Tog!", "They cry Tog! again."],
      ["Dr. Wim-9", "See Dr. Wim-9."],
      ["K\u2011Ro", "See K\u2011Ro."],
      ["47", "Room 47 is shut."],
      ["Ze\u0301la", "Meet Z\u00e9la."],
      ["\u{10400}\u{10401}", "Runes \u{10400}\u{10401} glow."],
      ["!?", "What !? now."],
      ["zed", "a zed."],
      ["Zed", "a Zed."],
      ["Zed", "a_Zed."],
    ];
    const terms = [...new Set(cases.map(([term]) => term))];
    const list = terms.map((term): [string, boolean] => [term, false]);
    for (const [term, text] of cases)
      expect(hitTerms(text, list), text).toEqual([term]);
    for (const text of [
      "Of Qorvelsk, OfQorvels and BadPlace.",
      "DVex, D' Vex, Vexs, Nib, Yar, Mub, Tog, Dr Wim-9 and Dr. Wim-90.",
      "Room 470, Room 4 7, Z\u00e9lan, zedé, Zedé, 1Zed and ZED.",
    ])
      expect(hitTerms(text, list), text).toEqual([]);
  });

  it("[DATA-016] an allowed name shields a banned term that is not its longest word", () => {
    const list: [string, boolean][] = [
      ["Zed", false],
      ["Quillworks of Zed", true],
    ];
    expect(hitTerms("The Quillworks\nof Zed.", list)).toEqual([]);
    expect(hitTerms("The Quillworks of Zed and Zed.", list)).toEqual(["Zed"]);
  });

  it("[DATA-016] several hits in one text are named in list order", () => {
    const list: [string, boolean][] = [
      ["Vex", false],
      ["Zed", false],
      ["Mub", false],
    ];
    expect(hitTerms("Mub, Zed and **Vex** meet Mub.", list)).toEqual([
      "Vex",
      "Zed",
      "Mub",
    ]);
  });

  it("[DATA-016] a banned term at a sentence start is found", () => {
    expect(hitTerms("Zed is here.", [["Zed", false]])).toEqual(["Zed"]);
  });

  it("[DATA-016] a missing reserved-terms.yaml is one error naming the expected file", () => {
    const files = validTree();
    delete files["../reserved-terms.yaml"];
    const root = tempRoot(files);
    const errors = errorsOf(root);
    expect(errors).toEqual([
      {
        path: join(root, "..", "reserved-terms.yaml"),
        message: `missing reserved-terms.yaml next to ${root}`,
      },
    ]);
  });

  const ITEM_SHAPE =
    "item 0 must be `{ term: <non-empty string>, allowAsName: <boolean> }`";
  it.each([
    ["{}\n", "reserved-terms.yaml must be a list of `{ term, allowAsName }`"],
    ["- { term: '', allowAsName: false }\n", ITEM_SHAPE],
    ["- { term: Zed }\n", ITEM_SHAPE],
    ["- { term: Zed, allowAsName: 'no' }\n", ITEM_SHAPE],
    ["- just text\n", ITEM_SHAPE],
    [
      "[unclosed\n",
      "invalid YAML: Flow sequence must end with a ] at line 2, column 1:",
    ],
  ])(
    "[DATA-016] a malformed list is an error on that file: %j",
    (bad, message) => {
      const dir = tempTree({ "reserved-terms.yaml": bad });
      expect(loadReservedTerms(join(dir, "sources"))).toEqual({
        terms: [],
        issues: [{ path: join(dir, "reserved-terms.yaml"), message }],
      });
    },
  );

  it("[DATA-016] [DATA-032] accepts a non-empty pinned reason", () => {
    const dir = tempTree({
      "reserved-terms.yaml":
        '- { term: "Qorvel", allowAsName: false, pinned: "hand call" }\n',
    });
    expect(loadReservedTerms(join(dir, "sources"))).toEqual({
      terms: [{ term: "Qorvel", allowAsName: false, pinned: "hand call" }],
      issues: [],
    });
  });

  it.each(['""', "3", '"  "'])(
    "[DATA-016] [DATA-032] rejects an empty or non-string pinned: %s",
    (bad) => {
      const dir = tempTree({
        "reserved-terms.yaml": `- { term: "Qorvel", allowAsName: false, pinned: ${bad} }\n`,
      });
      const { terms, issues } = loadReservedTerms(join(dir, "sources"));
      expect(terms).toEqual([]);
      expect(issues).toEqual([
        {
          path: join(dir, "reserved-terms.yaml"),
          message: "item 0: pinned must be a non-empty string",
        },
      ]);
    },
  );

  it("[DATA-016] rejects unknown keys", () => {
    const dir = tempTree({
      "reserved-terms.yaml":
        '- { term: "Qorvel", allowAsName: false, note: "x" }\n',
    });
    const { terms, issues } = loadReservedTerms(join(dir, "sources"));
    expect(terms).toEqual([]);
    expect(issues).toEqual([
      {
        path: join(dir, "reserved-terms.yaml"),
        message: 'item 0: unknown key "note"',
      },
    ]);
  });

  it("[DATA-016] a document that fails the schema layers is not scanned", () => {
    const root = tempRoot(
      tree(
        TERMS(["Zed", false]),
        withText("About Zed.").replace("TEXT_ORIGIN_ORIGINAL", "NONE"),
      ),
    );
    expect(
      errorsOf(root).some((e) => e.message.includes("Reserved term")),
    ).toBe(false);
  });

  it("[DATA-016] a multi-word term matches across a line break, multiple spaces or a tab", () => {
    const hit = (markdown: string): number =>
      reservedHits(
        "Entity",
        {
          id: "feat.x",
          name: "X",
          feat: {},
          text: [{ origin: "TEXT_ORIGIN_ORIGINAL", markdown }],
        },
        [{ term: "Bad Place", allowAsName: false }],
      ).length;
    expect(hit("See the Bad\nPlace now.")).toBe(1);
    expect(hit("See the Bad  \t Place now.")).toBe(1);
    expect(hit("See the BadPlace now.")).toBe(0);
    expect(hit("See the Bad Places now.")).toBe(0);
  });

  it("[DATA-016] markdown emphasis does not hide a multi-word term", () => {
    const hit = (markdown: string): number =>
      reservedHits(
        "Entity",
        {
          id: "feat.x",
          name: "X",
          feat: {},
          text: [{ origin: "TEXT_ORIGIN_ORIGINAL", markdown }],
        },
        [{ term: "Qorvel Reach", allowAsName: false }],
      ).length;
    expect(hit("See Qorvel *Reach* now.")).toBe(1);
    expect(hit("See **Qorvel** Reach now.")).toBe(1);
    expect(hit("See _Qorvel_ `Reach` now.")).toBe(1);
    expect(hit("See **Qorvel**Reach now.")).toBe(0);
    expect(hit("See Qorvel Reaching now.")).toBe(0);
    expect(hit("See Qorvel \\*Reach* now.")).toBe(1);
    expect(hit("See Qorvel \\_Reach\\_ now.")).toBe(1);
  });

  it("[DATA-016] stripping a marker never joins a term to the previous word: raw text is matched too", () => {
    const hit = (markdown: string): number =>
      reservedHits(
        "Entity",
        {
          id: "feat.x",
          name: "X",
          feat: {},
          text: [{ origin: "TEXT_ORIGIN_ORIGINAL", markdown }],
        },
        [{ term: "Zorbix Prime", allowAsName: false }],
      ).length;
    expect(hit("A lamp from snake_Zorbix Prime.")).toBe(1);
    expect(hit("A lamp from x*Zorbix Prime.")).toBe(1);
    expect(hit("A lamp from x`Zorbix Prime.")).toBe(1);
    expect(hit("A lamp from Zorbix Primeval.")).toBe(0);
  });

  it("[DATA-016] escapes, HTML tags, entities and hard line breaks do not hide a term", () => {
    const hit = (markdown: string, term = "Zorbix Prime"): number =>
      reservedHits(
        "Entity",
        {
          id: "feat.x",
          name: "X",
          feat: {},
          text: [{ origin: "TEXT_ORIGIN_ORIGINAL", markdown }],
        },
        [{ term, allowAsName: false }],
      ).length;
    expect(hit("A lamp from Dr\\. Vex.", "Dr. Vex")).toBe(1);
    expect(hit("A lamp from <em>Zorbix</em> Prime.")).toBe(1);
    expect(hit('A lamp from <span class="x">Zorbix</span> <b>Prime</b>.')).toBe(
      1,
    );
    expect(hit("A lamp from Zorbix&nbsp;Prime.")).toBe(1);
    expect(hit("A lamp from Zorbix&#32;Prime.")).toBe(1);
    expect(hit("A lamp from Zorbix&#x20;Prime.")).toBe(1);
    expect(hit("A lamp from Zorbix\\\nPrime.")).toBe(1);
    expect(hit("A lamp from Zorb&#105;x Prime.")).toBe(1);
    // A tag also counts as a word break (the tags-to-space variant).
    expect(hit("A lamp from <b>Zorbix</b>Prime.")).toBe(1);
    expect(hit("Fish &amp; Chips", "Fish & Chips")).toBe(1);
    expect(hit("x &lt;Zed&gt; &quot;Zed&quot; &#39;Zed&#39;", "Zed")).toBe(1);
  });

  it("[DATA-016] comparison signs in prose are not tags: normalizing never loses a hit the marker-only strip finds", () => {
    const hit = (markdown: string): number =>
      reservedHits(
        "Entity",
        {
          id: "feat.x",
          name: "X",
          feat: {},
          text: [{ origin: "TEXT_ORIGIN_ORIGINAL", markdown }],
        },
        [{ term: "Zorbix Prime", allowAsName: false }],
      ).length;
    expect(hit("If level < 5, **Zorbix** Prime grants > 2 bonus.")).toBe(1);
    expect(hit("If level <5, **Zorbix** Prime grants >2 bonus.")).toBe(1);
  });

  it("[DATA-016] entity-encoded tags do not hide a term", () => {
    const hit = (markdown: string): number =>
      reservedHits(
        "Entity",
        {
          id: "feat.x",
          name: "X",
          feat: {},
          text: [{ origin: "TEXT_ORIGIN_ORIGINAL", markdown }],
        },
        [{ term: "Zorbix Prime", allowAsName: false }],
      ).length;
    expect(hit("A lamp from &lt;em&gt;Zorbix&lt;/em&gt; Prime.")).toBe(1);
  });

  it.each(["Foo_Bar", "Foo*Bar", "Foo~Bar", "Foo`Bar"])(
    "[DATA-016] a term containing an emphasis or code marker is a malformed list: %s",
    (bad) => {
      const dir = tempTree({ "reserved-terms.yaml": TERMS([bad, false]) });
      expect(loadReservedTerms(join(dir, "sources"))).toEqual({
        terms: [],
        issues: [
          {
            path: join(dir, "reserved-terms.yaml"),
            message: `item 0: term ${JSON.stringify(bad)} contains an emphasis or code marker (\`*\`, \`_\`, \`~\`, backtick), which is not allowed in terms because scanned text is also matched with those markers stripped`,
          },
        ],
      });
    },
  );

  it.each([" Zed", "Zed ", "Zed\n"])(
    "[DATA-016] a term with leading or trailing whitespace is a malformed list: %j",
    (bad) => {
      const dir = tempTree({ "reserved-terms.yaml": TERMS([bad, false]) });
      expect(loadReservedTerms(join(dir, "sources"))).toEqual({
        terms: [],
        issues: [
          {
            path: join(dir, "reserved-terms.yaml"),
            message: `item 0: term ${JSON.stringify(bad)} has leading or trailing whitespace`,
          },
        ],
      });
    },
  );

  it("[DATA-016] no banned term equals an ORC rules term", () => {
    const { terms, issues } = loadReservedTerms(
      fileURLToPath(new URL("../../sources", import.meta.url)),
    );
    expect(issues).toEqual([]);
    expect(terms.length).toBeGreaterThan(0);
    const banned = new Set(
      terms.filter((t) => !t.allowAsName).map((t) => t.term),
    );
    expect(ORC_RULES_TERMS.filter((t) => banned.has(t))).toEqual([]);
  });

  it("[DATA-016] an allowAsName phrase containing a banned term is not flagged", () => {
    const t: [string, boolean][] = [
      ["Zed", false],
      ["Zed Knight", true],
    ];
    expect(hitTerms("a Zed Knight", t)).toEqual([]);
    expect(hitTerms("Zed alone", t)).toEqual(["Zed"]);
  });

  const hitTerms = (markdown: string, terms: [string, boolean][]): string[] =>
    reservedHits(
      "Entity",
      {
        id: "feat.x",
        name: "X",
        feat: {},
        text: [{ origin: "TEXT_ORIGIN_ORIGINAL", markdown }],
      },
      terms.map(([term, allowAsName]) => ({ term, allowAsName })),
    ).map((h) => h.term);

  it("[DATA-016] soft hyphens, zero-width characters and NFD accents do not hide a term", () => {
    const q: [string, boolean][] = [["Qorvel Reach", false]];
    expect(hitTerms("A Qor\u00advel Reach drill.", q)).toEqual([
      "Qorvel Reach",
    ]);
    expect(hitTerms("A Qorvel Re\u200bach drill.", q)).toEqual([
      "Qorvel Reach",
    ]);
    expect(hitTerms("A Qor\u200dvel Re\u2060a\ufeffch drill.", q)).toEqual([
      "Qorvel Reach",
    ]);
    expect(hitTerms("A Qorvel Rea&#8203;ch drill.", q)).toEqual([
      "Qorvel Reach",
    ]);
    expect(hitTerms("A Qorvel<br>Reach drill.", q)).toEqual(["Qorvel Reach"]);
    // NFC on both sides: a decomposed accent in the text matches a composed term, and the reverse.
    expect(
      hitTerms("The Qui\u0308llon line.", [["Qu\u00efllon", false]]),
    ).toEqual(["Qu\u00efllon"]);
    expect(
      hitTerms("The Qu\u00efllon line.", [["Qui\u0308llon", false]]),
    ).toEqual(["Qui\u0308llon"]);
    // Removing an invisible character never joins a term to its neighbor into a miss of a real hit.
    expect(hitTerms("Zed\u00adx", [["Zed", false]])).toEqual(["Zed"]);
    expect(hitTerms("The Quillon line.", [["Qu\u00efllon", false]])).toEqual(
      [],
    );
  });

  it("[DATA-016] a Markdown inline link does not hide a term", () => {
    const q: [string, boolean][] = [["Qorvel Reach", false]];
    expect(hitTerms("[Qorvel](x) Reach", q)).toEqual(["Qorvel Reach"]);
    expect(
      hitTerms("See [Qorvel Reach](https://example.com/a_b) now.", q),
    ).toEqual(["Qorvel Reach"]);
    expect(hitTerms('See [the *Qorvel*](x "title") Reach.', q)).toEqual([
      "Qorvel Reach",
    ]);
    // The raw variant still sees the URL, so a term inside a URL stays a (conservative) hit.
    expect(
      hitTerms("See [here](https://example.com/Zed) now.", [["Zed", false]]),
    ).toEqual(["Zed"]);
  });

  it("[DATA-016] a tag or link nested to hide a term does not hide it", () => {
    const p: [string, boolean][] = [["Paizo", false]];
    expect(hitTerms("Pai<<b>/b>zo", p)).toEqual(["Paizo"]);
    expect(hitTerms("Pai<<<b>/b>/b>zo", p)).toEqual(["Paizo"]);
    expect(hitTerms("Pai[[](a)](b)zo", p)).toEqual(["Paizo"]);
    expect(hitTerms("Pai[[[](a)](b)](c)zo", p)).toEqual(["Paizo"]);
    expect(hitTerms("Pai<<b>/b> zo", p)).toEqual([]);
  });

  it("[DATA-016] a banned term inside an allowed name is not an error; outside it, it is", () => {
    const terms: [string, boolean][] = [
      ["Quillon", false],
      ["Quillon Station", true],
    ];
    expect(hitTerms("Docked at Quillon Station.", terms)).toEqual([]);
    expect(hitTerms("Docked at **Quillon** Station.", terms)).toEqual([]);
    expect(
      hitTerms("Docked at Quillon Station, far from Quillon.", terms),
    ).toEqual(["Quillon"]);
    expect(hitTerms("Quillon lore.", terms)).toEqual(["Quillon"]);
  });

  const QORVEL_TERMS: [string, boolean][] = [
    ["Qorvel", false],
    ["Qorvel Reach", true],
  ];
  it.each([
    "See **Qorvel** Reach.",
    "See Qorvel&nbsp;Reach.",
    "See <b>Qorvel</b> Reach.",
    "See [Qorvel](x) Reach.",
    "See Qorvel Reach.",
    "See **Qorvel Reach**.",
  ])(
    "[DATA-016] markup around an allowed name does not turn it into a hit: %s",
    (md) => {
      expect(hitTerms(md, QORVEL_TERMS)).toEqual([]);
    },
  );

  it("[DATA-016] a bare occurrence of a reserved term still hits beside an allowed name", () => {
    const terms = QORVEL_TERMS;
    // Still hits: a bare occurrence elsewhere in the same text, and an occurrence no allowed name covers in any variant.
    expect(hitTerms("See **Qorvel** Reach, then Qorvel alone.", terms)).toEqual(
      ["Qorvel"],
    );
    expect(hitTerms("A snake_Qorvel lamp.", terms)).toEqual(["Qorvel"]);
  });

  it("[DATA-016] the same term listed with conflicting allowAsName values is a list error", () => {
    const dir = tempTree({
      "reserved-terms.yaml": TERMS(["Quillon", false], ["Quillon", true]),
    });
    expect(loadReservedTerms(join(dir, "sources"))).toEqual({
      terms: [],
      issues: [
        {
          path: join(dir, "reserved-terms.yaml"),
          message:
            'item 1: term "Quillon" is listed again with a different allowAsName',
        },
      ],
    });
    const same = tempTree({
      "reserved-terms.yaml": TERMS(["Quillon", false], ["Quillon", false]),
    });
    expect(loadReservedTerms(join(same, "sources")).issues).toEqual([]);
  });

  it("[DATA-016] apostrophe twins are one term: conflicting allowAsName values are a list error", () => {
    const dir = tempTree({
      "reserved-terms.yaml": TERMS(
        ["Qorvel's Reach", false],
        ["Qorvel\u2019s Reach", true],
      ),
    });
    expect(loadReservedTerms(join(dir, "sources"))).toEqual({
      terms: [],
      issues: [
        {
          path: join(dir, "reserved-terms.yaml"),
          message:
            'item 1: term "Qorvel\u2019s Reach" is listed again with a different allowAsName',
        },
      ],
    });
    const same = tempTree({
      "reserved-terms.yaml": TERMS(
        ["Qorvel's Reach", false],
        ["Qorvel\u2019s Reach", false],
      ),
    });
    expect(loadReservedTerms(join(same, "sources")).issues).toEqual([]);
  });

  it("[DATA-016] a prose hit does not skip the cross-file checks of its release", () => {
    const item = ENTITY("item.lamp")
      .replace("  - name: general\n", "")
      .replace("text:", "traits:\n  - name: no-such-trait\ntext:");
    const root = tempRoot({
      ...tree(TERMS(["Zed", false]), withText("About Zed.")),
      "demo/2026-01-01/entities/item/item.lamp.yaml": item,
    });
    expect(errorsOf(root)).toEqual([
      { path: entityPath(root), message: "Reserved term `Zed` in Entity.text" },
      {
        path: join(root, "demo/2026-01-01/entities/item/item.lamp.yaml"),
        message: "references unknown id `trait.no-such-trait`",
      },
    ]);
  });

  it("[DATA-012] [DATA-016] a REMOVE with a shape error is not scanned until it is fixed", () => {
    const run = (extra: string): string[] =>
      errorsOf(
        tempRoot({
          ...tree(TERMS(["Zed", false]), withText("Fine.")),
          "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
          "demo/2026-06-01/overrides/feat.example.yaml": `targetId: feat.example\nop: OVERRIDE_OP_REMOVE\nreason: About Zed.\n${extra}`,
        }),
      ).map((e) => e.message);
    expect(run("fieldMask: name\n")).toEqual([
      "`OVERRIDE_OP_REMOVE` override must not carry `fieldMask`",
    ]);
    expect(run("")).toEqual(["Reserved term `Zed` in Override.reason"]);
  });

  it("reservedHits walks lists and nested messages", () => {
    const entity = {
      id: "feat.x",
      name: "X",
      feat: {},
      text: [
        { origin: "TEXT_ORIGIN_ORIGINAL", markdown: "ok" },
        { origin: "TEXT_ORIGIN_ORIGINAL", markdown: "has Zed" },
      ],
    };
    expect(
      reservedHits("Entity", entity, [{ term: "Zed", allowAsName: false }]),
    ).toEqual([{ term: "Zed", field: "Entity.text" }]);
  });
});

describe("termsIn", () => {
  const term = (t: string, allowAsName = false) => ({ term: t, allowAsName });

  it("[DATA-016] names each listed term once, in list order, allowed names included", () => {
    expect(
      termsIn("The Quill Order met Zed. Zed left.", [
        term("Zed"),
        term("Quill Order", true),
        term("Absent"),
      ]),
    ).toEqual(["Zed", "Quill Order"]);
  });

  it("[DATA-016] reports a term inside a longer allowed name", () => {
    expect(
      termsIn("The Order of Zed", [term("Zed"), term("Order of Zed", true)]),
    ).toEqual(["Zed", "Order of Zed"]);
  });

  it("[DATA-016] matches whole words with their case", () => {
    expect(termsIn("Zedling, zed and unZed", [term("Zed")])).toEqual([]);
  });

  it("[DATA-016] finds a term behind markup, a line break or a curly apostrophe", () => {
    const terms = [term("Zed's Gate")];
    for (const text of [
      "Zed's\nGate",
      "Zed\u2019s Gate",
      "**Zed's** Gate",
      "Zed&#39;s Gate",
      "Z\u00aded's Gate",
    ])
      expect(termsIn(text, terms), text).toEqual(["Zed's Gate"]);
  });

  it("[AON-009] finds a term printed all in capitals", () => {
    const terms = [term("Zed's Gate"), term("quill order")];
    expect(termsIn("ZED\u2019S GATE AND THE QUILL ORDER", terms)).toEqual([
      "Zed's Gate",
      "quill order",
    ]);
  });

  it("[AON-009] matches no other change of case", () => {
    const terms = [term("quill order"), term("McZed")];
    const text = "Quill Order, QUILL Order, Mczed, mczed and MCZEDS";
    expect(termsIn(text, terms)).toEqual([]);
  });

  it("[DATA-016] gives the same answer on every call", () => {
    // Only the raw text holds a term with a marker character, so no other variant can hide a kept position.
    const terms = [term("Zed_Gate")];
    for (const text of ["A tale of Zed_Gate", "Zed_Gate", "ZED_GATE"])
      expect(termsIn(text, terms), text).toEqual(["Zed_Gate"]);
  });

  it("[DATA-016] leaves the field check case-sensitive", () => {
    const entity = { id: "feat.x", name: "X", feat: {}, effects: [] };
    const note = {
      selector: { key: "attack" },
      text: { origin: "TEXT_ORIGIN_ORIGINAL", markdown: "About ZED." },
    };
    expect(
      reservedHits("Entity", { ...entity, effects: [{ note }] }, [term("Zed")]),
    ).toEqual([]);
  });

  it("[DATA-016] finds nothing without terms", () => {
    expect(termsIn("Zed", [])).toEqual([]);
  });
});

describe("scanned-field coverage", () => {
  const stringFields = allMessages().flatMap((m) =>
    m.fields
      .filter((f) => f.scalar === ScalarType.STRING)
      .map((f) => `${m.name}.${f.name}`),
  );

  it.each(stringFields)(
    "[DATA-016] string field %s is in exactly one of the two lists",
    (f) => {
      const n =
        Number(SCANNED_FIELDS.includes(f)) +
        Number(SKIPPED_STRING_FIELDS.includes(f));
      expect(n).toBe(1);
    },
  );

  it("[DATA-016] both lists name only real fields", () => {
    const real = new Set(stringFields);
    for (const f of [...SCANNED_FIELDS, ...SKIPPED_STRING_FIELDS])
      expect(real.has(f), f).toBe(true);
  });
});

it("[DATA-016] the real reserved-terms.yaml starts with the Paizo legal statement", () => {
  const file = fileURLToPath(
    new URL("../../reserved-terms.yaml", import.meta.url),
  );
  const header = readFileSync(file, "utf8")
    .split("\n")
    .filter((_, i, a) => a.slice(0, i + 1).every((l) => l.startsWith("#")));
  const statement = header.map((l) => l.replace(/^# ?/, "")).join(" ");
  expect(
    statement.startsWith(
      "Legal: this file lists proper nouns (names of deities, places, organizations, characters and other setting terms) from works by Paizo Inc. ",
    ),
  ).toBe(true);
  expect(statement).toContain(
    "They are used only as descriptive references under Paizo's Community Use Policy (paizo.com/licenses/communityuse), so validation can check how this repository's game data uses those names. This file is not game data and is not licensed under the ORC License. This project is not published, endorsed, or specifically approved by Paizo. See LEGAL.md.",
  );
});
