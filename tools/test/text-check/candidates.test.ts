// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { entriesOf } from "../../corpus-text.ts";
import { furtherEntries } from "../../entity-text.ts";
import { candidatesOf } from "../../text-check/compare.ts";
import { type Line, printed, rules, traits } from "../draft/helpers-draft.ts";

const SPEECH = ["Skills", "Speech (Cha)"];
const CONDITIONS = ["Appendix", "List of Conditions"];
const HUM = ["Actions", "Recall a Hum (Untrained)"];
const MOTH = ["Ancestries", "Moth"];
const TRAITS = ["Spells", "Other Spell Traits"];
const GEAR = ["Goods", "Adventuring Gear"];
const boxed = (text: string): Line => ({ kind: "sidebar", text });

const BOOK = entriesOf(
  [
    printed(SPEECH, {}, ...rules("You speak.")),
    printed([...SPEECH, "Speech Trained Actions"], {}, ...rules("Use these.")),
    printed([...SPEECH, "Whisper"], {}, traits("AUDITORY"), ...rules("Hush.")),
    printed(
      [...SPEECH, "Speech Trained Actions", "Tones"],
      {},
      ...rules("Low and high."),
    ),
    printed([...SPEECH, "Long Talk"], {}, ...rules("Talk on."), {
      kind: "outcome",
      text: "Success They listen.",
    }),
    printed(["Skills", "Dancing (Dex)"], {}, ...rules("You dance.")),

    printed([...CONDITIONS, "Sooty"], {}, ...rules("Soot covers you.")),
    printed([...CONDITIONS, "Sooty", "Wash"], {}, ...rules("You scrub.")),
    printed([...CONDITIONS, "Sooty Rules"], {}, boxed("Soot adds up.")),
    printed([...CONDITIONS, "Sooty Rules", "Rain"], {}, boxed("Rain helps.")),
    printed([...CONDITIONS, "Sootyish"], {}, boxed("Not that.")),
    printed([...CONDITIONS, "Sooty Tales"], {}, ...rules("No box.")),

    printed(HUM, {}, ...rules("You can hum.")),
    printed([...HUM, "Recall a Hum"], {}, traits("SECRET"), ...rules("Hum.")),
    printed([...HUM, "Sample Hums"], {}, ...rules("Low, high.")),
    printed([...HUM, "Sample Hums", "Low Hums"], {}, ...rules("Lowest.")),
    printed([...HUM, "Hum Songs"], {}, boxed("A song on a hum.")),
    printed([...HUM, "Empty Hums"], {}),
    printed([...HUM, "Forget a Hum"], {}, ...rules("Forget."), {
      kind: "outcome",
      text: "Success You forget.",
    }),
    printed(["Actions", "Buzz"], {}, traits("LOUD"), ...rules("You buzz.")),
    printed(["Actions", "Buzz Kinds"], {}, ...rules("Loud, soft.")),
    printed(
      ["Actions", "Zoom [Reaction]"],
      {},
      boxed("Trigger A moth flies by."),
    ),
    printed(["Materials"], {}, ...rules("Materials have grades.")),
    printed(
      ["Materials", "Mothsteel"],
      { entryType: "ITEM" },
      ...rules("Soft."),
    ),
    printed(
      ["Materials", "Mothsteel Ammunition"],
      { entryType: "ITEM" },
      ...rules("It flutters."),
    ),

    printed(MOTH, {}, ...rules("Moths fly.")),
    printed([...MOTH, "Dust"], {}, ...rules("You have dust.")),
    printed([...MOTH, "You Might..."], {}, ...rules("Flutter.")),
    printed([...MOTH, "Moth Names"], {}, ...rules("Flit.")),
    printed(["Ancestries", "Newt"], {}, ...rules("Newts swim.")),
    printed(["Ancestries", "Newt", "Slime"], {}, ...rules("You ooze.")),

    printed(["Glossary", "Mirage"], {}, ...rules("A deceit.")),
    printed(["Glossary", "Soot"], {}, ...rules("Black dust.")),
    printed(["Glossary", "Ash"], {}, ...rules("Grey dust.")),
    printed([...TRAITS, "Mirages"], {}, ...rules("They deceive.")),
    printed([...TRAITS, "Soot and Ash"], {}, ...rules("They smear.")),
    printed([...TRAITS, "Glow"], {}, ...rules("It glows.")),
    printed([...TRAITS, "Ashes to Embers"], {}, ...rules("They burn.")),
    printed(["Spells", "Mirages"], {}, ...rules("A tale of mirages.")),
    printed(
      [...TRAITS, "Mirages"],
      { entryType: "FEAT", page: "4" },
      ...rules("A feat."),
    ),

    printed(
      [...GEAR, "Glow Stone"],
      { entryType: "ITEM", level: "1+" },
      ...rules(
        "It glows.",
        "Type red; Level 1; Price 5",
        "It is red.",
        "Type big glow stone; Level 3; Price 8",
        "It is big.",
      ),
    ),
    printed(GEAR, {}, ...rules("Horn: It hoots.", "Boxes: They hold.")),
    printed([...GEAR, "Horn, tin"], { entryType: "ITEM" }, ...rules("Tinny.")),
  ].flat(),
);

/** The texts of the candidates, without their headings. */
const textsOf = (id: string, name: string): string[] =>
  candidatesOf({ id, name }, BOOK).map((entry) =>
    entry.blocks
      .filter(({ kind }) => kind !== "heading")
      .map(({ text }) => text)
      .join(" "),
  );

describe("candidates", () => {
  it.each<[string, string, string, string[]]>([
    [
      "a skill's entries under its heading, and no action or deeper entry",
      "skill.speech",
      "Speech",
      ["You speak.", "Use these."],
    ],
    ["nothing of another skill", "skill.dancing", "Dancing", ["You dance."]],
    [
      "a condition's entries and the boxes on it",
      "condition.sooty",
      "Sooty",
      ["Soot covers you.", "You scrub.", "Soot adds up.", "Rain helps."],
    ],
    [
      "an ancestry's abilities, before the tales about its people",
      "ancestry.moth",
      "Moth",
      ["Moths fly.", "You have dust."],
    ],
    [
      "no ability of an ancestry whose tales have no heading",
      "ancestry.newt",
      "Newt",
      ["Newts swim."],
    ],
    [
      "the plural of a trait",
      "trait.mirage",
      "Mirage",
      ["A deceit.", "They deceive."],
    ],
    [
      "a trait joined with another",
      "trait.soot",
      "Soot",
      ["Black dust.", "They smear."],
    ],
    [
      "the other joined trait",
      "trait.ash",
      "Ash",
      ["Grey dust.", "They smear."],
    ],
    ["a trait by its own name once", "trait.glow", "Glow", ["It glows."]],
    [
      "no joined heading for another type",
      "feat.soot",
      "Soot",
      ["Black dust."],
    ],
    [
      "what an item's entry prints for all types and for one",
      "item.glow-stone-red",
      "Glow Stone, red",
      ["It glows. Type red; Level 1; Price 5 It is red."],
    ],
    [
      "a type with a name of its own",
      "item.big-glow-stone",
      "Big glow stone",
      ["It glows. Type big glow stone; Level 3; Price 8 It is big."],
    ],
    [
      "no type of another entity type",
      "spell.big-glow-stone",
      "Big glow stone",
      [],
    ],
    [
      "the paragraph that names a row",
      "item.horn-heavy",
      "Horn, heavy",
      ["It hoots."],
    ],
    ["its plural", "item.box-oil", "Box, oil", ["They hold."]],
    [
      "no paragraph for a row that has an entry",
      "item.horn-tin",
      "Horn, tin",
      ["Tinny."],
    ],
  ])("[DATA-049] has %s", (_, id, name, texts) => {
    expect(textsOf(id, name)).toEqual(texts);
  });

  it("[DATA-049] doesn't add an action without a trait line or icon to itself", () => {
    const book = entriesOf(
      [
        printed(["Actions", "Hum"], {}, ...rules("You can hum.")),
        printed(["Actions", "Hum", "Hum"], {}, ...rules("Hum.")),
      ].flat(),
    );
    const [section, main] = book;
    expect(furtherEntries("action", main!, book)).toEqual([section]);
  });

  it.each<[string, string, string, string[]]>([
    [
      "an action's section and the entries in it",
      "action.recall-a-hum",
      "Recall a Hum",
      ["Recall a Hum (Untrained)", "Recall a Hum", "Sample Hums"],
    ],
    ["an action in another section", "action.buzz", "Buzz", ["Buzz"]],
    ["an action with its icon", "action.zoom", "Zoom", ["Zoom [Reaction]"]],
    [
      "a material and its ammunition",
      "material.mothsteel",
      "Mothsteel",
      ["Mothsteel", "Mothsteel Ammunition"],
    ],
    [
      "an item, without the ammunition",
      "item.mothsteel",
      "Mothsteel",
      ["Mothsteel"],
    ],
    [
      "a feat of a section's name",
      "feat.recall-a-hum",
      "Recall a Hum",
      ["Recall a Hum (Untrained)", "Recall a Hum"],
    ],
  ])("[DATA-049] takes %s", (_, id, name, names) => {
    expect(
      candidatesOf({ id, name }, BOOK)
        .map((entry) => entry.name)
        .sort(),
    ).toEqual([...names].sort());
  });

  it("[DATA-049] has no further entry with only a heading", () => {
    const soot = [...CONDITIONS, "Sooty"];
    const book = entriesOf(
      [
        printed(MOTH, {}, ...rules("Moths fly.")),
        printed([...MOTH, "Abilities"], {}),
        printed([...MOTH, "Dust"], {}, ...rules("You have dust.")),
        printed([...MOTH, "You Might..."], {}),
        printed([...MOTH, "Moth Names"], {}, ...rules("Flit.")),
        printed(["Glossary", "Mirage"], {}, ...rules("A deceit.")),
        printed([...TRAITS, "Mirages"], {}),
        printed([...TRAITS, "Mirage and Glow"], {}, ...rules("They shine.")),
        printed(soot, {}, ...rules("Soot covers you.")),
        printed([...soot, "Wash"], {}),
        printed([...soot, "Rinse"], {}, ...rules("You scrub.")),
      ].flat(),
    );
    const furtherOf = (type: string, name: string) =>
      furtherEntries(
        type,
        book.find((entry) => entry.name === name)!,
        book,
      ).map((entry) => entry.name);
    expect(furtherOf("ancestry", "Moth")).toEqual(["Dust"]);
    expect(furtherOf("trait", "Mirage")).toEqual(["Mirage and Glow"]);
    expect(furtherOf("condition", "Sooty")).toEqual(["Rinse"]);
  });

  it("[DATA-049] leaves a definition under the trait's own name to the comparison of names", () => {
    const glow = BOOK.find(({ name }) => name === "Glow")!;
    expect(
      furtherEntries("trait", { ...glow, id: "b/glossary" }, BOOK),
    ).toEqual([]);
  });
});
