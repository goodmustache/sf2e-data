// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { entriesOf } from "../../corpus-text.ts";
import type { StoredBlock } from "../../text-check/compare.ts";
import { checkPatched } from "../../text-check/patch.ts";
import {
  ENTRIES,
  entity,
  entryBlocks,
  ERRATA,
  hum,
  type Line,
  stored,
} from "./fixtures.ts";

const check = (...blocks: StoredBlock[]) =>
  checkPatched(hum(...blocks), ENTRIES, ERRATA);
const reasons = (...blocks: StoredBlock[]): string[] =>
  check(...blocks).mismatches.map((m) => m.reason);

const OLD = "You hum at one foe within 30 feet.";
const NEW = "You hum at one foe within 60 feet.";
const DAZED = "The foe is dazed until your next turn.";

describe("text:check of patches", () => {
  it("[DATA-047] lists the sentences that an errata changes and adds, and passes the others", () => {
    const report = check(stored(`${NEW} ${DAZED}\n\nA deaf foe is immune.`));
    expect(report.mismatches).toEqual([]);
    expect(report.changed).toEqual([
      {
        path: "text",
        from: OLD,
        to: NEW,
        adds: ["60"],
        drops: ["30"],
        lost: [],
        unquoted: true,
      },
      {
        path: "text",
        from: "",
        to: "A deaf foe is immune.",
        adds: expect.arrayContaining(["deaf", "immune"]) as string[],
        drops: [],
        lost: [],
      },
    ]);
  });

  it("[DATA-047] fails on a typo in a changed and in an unchanged sentence", () => {
    expect(reasons(stored("You hum at one fow within 60 feet."))).toEqual([
      "not in the errata",
    ]);
    expect(
      reasons(stored(`${NEW} The foe is dazzed until your next turn.`)),
    ).toEqual(["not in the errata"]);
  });

  it("[DATA-047] fails on another page, another order and a sentence without an errata item", () => {
    expect(reasons(stored(NEW, "9"))).toEqual(["wrong page"]);
    expect(reasons(stored(OLD, "8"))).toEqual(["wrong page"]);
    expect(reasons(stored(`${DAZED} ${OLD} ${NEW}`))).toEqual(["wrong order"]);
    const none = checkPatched(hum(stored(NEW)), ENTRIES, []);
    expect(none.mismatches).toHaveLength(1);
    // Dropped words need an item too.
    expect(
      checkPatched(hum(stored("You hum at one foe.")), ENTRIES, []).mismatches,
    ).toHaveLength(1);
    expect(reasons(stored("You hum at one foe."))).toEqual([]);
  });

  /** The report of a condition whose entry has `lines` and whose errata item is `item`. */
  const dazed = (lines: string, item: string | string[], text: string) =>
    checkPatched(
      entity("condition.dazed", "Dazed", stored(text, "13")),
      entriesOf(entryBlocks("tb/dazed", "Dazed", undefined, "13", [lines])),
      entriesOf(entryBlocks("te/x", "Changes", undefined, "1", [item].flat())),
    );

  it("[DATA-047] changes a later note of a cell with its mark as a plain digit", () => {
    const cells = [["Robe", "Bulk"], ["1 It is heavy. 2 It is very loud."]];
    const report = checkPatched(
      entity("condition.dazed", "Dazed", stored("2 It is very quiet.", "13")),
      entriesOf(
        entryBlocks("tb/dazed", "Dazed", undefined, "13", [
          { kind: "table", cells },
        ]),
      ),
      entriesOf(
        entryBlocks("te/x", "Changes", undefined, "1", [
          "In Dazed, change “very loud” to “very quiet”.",
        ]),
      ),
    );
    expect(report.mismatches).toEqual([]);
    expect(report.changed).toMatchObject([
      { from: "2 It is very loud.", to: "2 It is very quiet." },
    ]);
  });

  it("[DATA-047] fails on a dropped word that no item has", () => {
    const at = (text: string) =>
      dazed(
        "You can not think. You do not act.",
        "Dazed now says you think, and can act twice.",
        text,
      );
    expect(at("You can think.").mismatches).toHaveLength(1);
    expect(at("You do act.").mismatches).toHaveLength(1);
    // The closest sentence is the first of two at the same distance.
    expect(at("You can not act.").changed).toMatchObject([
      { from: "You can not think.", adds: ["act"], drops: ["think"] },
    ]);
  });

  it("[DATA-047] passes a sentence that only drops words when an item has it whole", () => {
    const at = (item: string, text = "You hum at one foe.") =>
      dazed("Until dusk, you hum at one foe. You do not act.", item, text);
    expect(at('Dazed now reads: "You hum at one foe."')).toMatchObject({
      mismatches: [],
      changed: [
        {
          from: "Until dusk, you hum at one foe.",
          adds: [],
          drops: ["until", "dusk"],
          lost: ["until", "dusk"],
        },
      ],
    });
    for (const item of [
      'Dazed now reads: "You hum at one foe now."',
      'Dazed now reads: "You hum at a foe."',
    ])
      expect(at(item).mismatches).toHaveLength(1);
  });

  it.each([
    "Dazed: change it to “You hum at one foe.”",
    "Dazed: Add the following: You hum at one foe.",
    "Dazed changes. You hum at one foe. It rests.",
    "Dazed changes. (You hum at one foe.)",
    "Dazed — You hum at one foe.",
    "Dazed changes: • You hum at one foe.",
    "Dazed: You sing! You hum at one foe.",
    "You hum at one foe. That is for Dazed.",
    ["Dazed now reads:", "You hum at one", "foe. It rests."],
  ])("[DATA-047] reads a whole sentence in %j", (item) => {
    const lines = "Until dusk, you hum at one foe. You do not act.";
    expect(dazed(lines, item, "You hum at one foe.").mismatches).toEqual([]);
  });

  it("[DATA-047] fails on a piece of a sentence that an item has", () => {
    const at = (text: string) =>
      dazed(
        "Until dusk, you hum at one foe and it hears a song. You rest.",
        "Dazed now reads: “You hum at one foe and it hears a song.”",
        text,
      ).mismatches.length;
    expect(at("You hum at one foe and it hears a song.")).toBe(0);
    for (const piece of [
      "You hum at one foe and it hears",
      "hum at one foe and it hears a song.",
    ])
      expect([piece, at(piece)]).toEqual([piece, 1]);
  });

  it("[DATA-047] marks a changed or new sentence and a field that no item has whole", () => {
    const at = (item: string, text: string, field = "text") =>
      checkPatched(
        entity("condition.dazed", "Dazed", stored(text, "13", field)),
        entriesOf(
          entryBlocks("tb/dazed", "Dazed", undefined, "13", [
            "Trigger You hum at one foe",
            "You hum at one loud foe. You rest.",
          ]),
        ),
        entriesOf(entryBlocks("te/x", "Changes", undefined, "1", [item])),
      ).changed.map((c) => c.unquoted);
    const TWO = "You hum at two loud foes.";
    expect(at(`Dazed: read "${TWO}"`, TWO)).toEqual([undefined]);
    expect(at("Dazed: read “You hum at two loud foes”", TWO)).toEqual([
      undefined,
    ]);
    expect(at("Dazed: two loud foes.", TWO)).toEqual([true]);
    expect(at("Dazed: two loud foes, You hum at", TWO)).toEqual([true]);
    const ADDED = "It rests until dawn and then sleeps.";
    expect(at(`Dazed: add "${ADDED}"`, `You rest. ${ADDED}`)).toEqual([
      undefined,
    ]);
    expect(
      at(
        "Dazed: it sleeps, rests and then waits until dawn.",
        `You rest. ${ADDED}`,
      ),
    ).toEqual([true]);
    const FIELD = "You hum at two foes";
    expect(
      at(`Dazed: read Trigger ${FIELD}; Effect`, FIELD, "trigger"),
    ).toEqual([undefined]);
    expect(at("Dazed has two foes.", FIELD, "trigger")).toEqual([true]);
    for (const end of [";", ".", "”"])
      expect([
        end,
        at(`Dazed: read Trigger ${FIELD}${end} Effect`, `${FIELD}.`, "trigger"),
      ]).toEqual([end, [undefined]]);
    expect(
      at(`Dazed: Trigger ${FIELD} now; Effect`, `${FIELD}.`, "trigger"),
    ).toEqual([true]);
  });

  it("[DATA-047] ends a sentence without an end mark at the end of its block", () => {
    const at = (item: string[]) =>
      dazed("You rest.", ["Add to Dazed:", ...item], "You rest. You hum loud.")
        .mismatches.length;
    expect(at(["You hum loud", "Page 5: another change."])).toBe(0);
    expect(at(["You hum", "loud", "Page 5: another change."])).toBe(0);
  });

  it("[DATA-047] fails on a piece of a sentence that an item adds", () => {
    const at = (text: string) =>
      dazed(
        "You hum at one foe. You rest.",
        "Add to Dazed: “You hum at one loud foe until the next dawn.”",
        `You hum at one foe. ${text}`,
      ).mismatches.length;
    expect(at("You hum at one loud foe until the next dawn.")).toBe(0);
    for (const piece of [
      "You hum at one loud foe until.",
      "Hum at one loud foe until the next dawn.",
    ])
      expect([piece, at(piece)]).toEqual([piece, 1]);
  });

  it("[DATA-047] passes the usual label of a heightened line for an item's other form of it", () => {
    const at = (
      text: string,
      item = "Dazed has heighten (+1) The hum hits 2 more foes.",
    ) => dazed("You hum at one foe.", item, text).mismatches.length;
    const LINE = "Heightened (+1) The hum hits 2 more foes.";
    expect(at(LINE)).toBe(0);
    expect(
      at(LINE, 'Add "heightens (+1) The hum hits 2 more foes" to Dazed.'),
    ).toBe(0);
    expect(
      at(
        "Heightened (3rd) The hum hits 2 more foes.",
        "Dazed has HEIGHTEN (3rd) The hum hits 2 more foes.",
      ),
    ).toBe(0);
    for (const wrong of [
      "Heightened (+2) The hum hits 2 more foes.",
      "Heightened (1st) The hum hits 2 more foes.",
      "Heightened (+1) The hum hits 3 more foes.",
      "Heightened (+1) The hum hits 2 foes more.",
      "Heightened (+1) The hum hits 2 more.",
      "Heightened The hum hits 2 more foes.",
    ])
      expect([wrong, at(wrong)]).toEqual([wrong, 1]);
    // Only the label may have another form.
    expect(
      at("You hum at one foe!", 'Dazed has "You hum at one foe" in it.'),
    ).toBe(1);
    expect(
      at(
        "The heightened hum hits 2 more foes.",
        "Dazed: the heighten hum hits 2 more foes.",
      ),
    ).toBe(1);
  });

  it("[DATA-047] names the dropped words that no item has apart from the others", () => {
    expect(
      dazed(
        "You hum loudly at one foe within 30 feet.",
        "Dazed: change 30 feet to 60 feet.",
        "You hum at one foe within 60 feet.",
      ).changed,
    ).toMatchObject([
      { adds: ["60"], drops: ["loudly", "30"], lost: ["loudly"] },
    ]);
    expect(
      check(stored("trained in 60", "7", "prerequisites_text")),
    ).toMatchObject({
      changed: [{ adds: ["60"], lost: ["humming", "wisdom", "+2"] }],
    });
  });

  it("[DATA-047] fails on a changed sentence that stands elsewhere than its closest one", () => {
    const LORE = "Your people love to hum. They do it all day long.";
    expect(reasons(stored(`${LORE} ${NEW} ${DAZED}`))).toEqual([]);
    expect(reasons(stored(`${LORE} ${DAZED} ${NEW}`))).toEqual(["wrong order"]);
    expect(reasons(stored(`${NEW} ${LORE}`))).toEqual(["wrong order"]);
    expect(reasons(stored(`${NEW} ${NEW}`))).toEqual(["wrong order"]);
    expect(reasons(stored(NEW, "8"))).toEqual(["wrong page"]);
  });

  it("[DATA-047] lets a new sentence stand anywhere on the candidate's pages", () => {
    const deaf = "A deaf foe is immune.";
    expect(reasons(stored(`${deaf} ${NEW} ${DAZED}`))).toEqual([]);
    expect(reasons(stored(`${NEW} ${deaf} ${DAZED}`))).toEqual([]);
    expect(reasons(stored(deaf, "8"))).toEqual([]);
    expect(reasons(stored(deaf, "9"))).toEqual(["wrong page"]);
  });

  it("[DATA-047] passes a new sentence that is like a stored one of the book, in any place", () => {
    const at = (item: string, text: string) =>
      dazed("You hum. The foe is dazed.", `Dazed: ${item}`, text);
    const [HUM, OLD, NEW] = [
      "You hum.",
      "The foe is dazed.",
      "A deaf foe is immune.",
    ];
    for (const [to, adds] of [
      [NEW, ["a", "deaf", "immune"]],
      ["The foe is deaf.", ["deaf"]],
      ["The foe is.", ["the", "foe", "is"]],
    ] as const)
      for (const text of [
        `${to} ${HUM} ${OLD}`,
        `${HUM} ${to} ${OLD}`,
        `${HUM} ${OLD} ${to}`,
      ])
        expect(at(`add “${to}”`, text)).toMatchObject({
          mismatches: [],
          changed: [{ from: "", to, adds, drops: [], lost: [] }],
          notStored: [],
        });
    // An item that quotes the old sentence or has no whole new one changes it, so the two can't both be stored.
    for (const item of [
      `change “${OLD}” to “${NEW}”`,
      "a deaf foe is now immune.",
    ])
      for (const text of [`${NEW} ${HUM} ${OLD}`, `${HUM} ${OLD} ${NEW}`])
        expect(at(item, text).mismatches).toMatchObject([
          { reason: "wrong order" },
        ]);
    // Of two old ones, the one that the block lacks is changed.
    expect(
      dazed(
        "You hum. The foe is dazed. The foe is blind.",
        "Dazed: add “The foe is deaf.”",
        `The foe is deaf. ${HUM} ${OLD}`,
      ).mismatches,
    ).toMatchObject([{ reason: "wrong order" }]);
    // Without the old one it is a changed sentence, which has a place.
    expect(at(`add “${NEW}”`, `${NEW} ${HUM}`).mismatches).toMatchObject([
      { reason: "wrong order" },
    ]);
  });

  it("[DATA-047] names the old sentence that a block keeps beside the new one", () => {
    const old = [
      "The foe is dazed until your next turn.",
      "You can hum again as a free action.",
      "Deaf creatures are immune to this hum.",
    ];
    const rewritten = [
      "The foe is dazed for one minute.",
      "You can hum again as a reaction.",
      "Deaf and mindless creatures are immune.",
    ];
    const kept = (add: string[], stored: string[], book = old) =>
      dazed(book.join(" "), `Dazed: read “${add.join(" ")}”`, stored.join(" "));
    const both = kept(rewritten, [...old, ...rewritten]);
    expect(both.mismatches).toEqual([]);
    expect(both.changed.map(({ to, beside }) => [to, beside])).toEqual(
      rewritten.map((to, i) => [to, old[i]]),
    );
    // The new text alone changes each sentence, and none is beside it.
    const alone = kept(rewritten, rewritten);
    expect(alone.changed.map((c) => c.from)).toEqual(old);
    expect(alone.changed.some((c) => "beside" in c)).toBe(false);
    // An unrelated sentence isn't named, also one at a smaller distance.
    const unrelated = "Your allies can't hear it.";
    const added = kept([unrelated], [...old, unrelated]);
    expect(added.changed).toMatchObject([{ from: "", to: unrelated }]);
    expect("beside" in added.changed[0]!).toBe(false);
    const long =
      "You can hum again as a free action after a foe in the area falls asleep or leaves.";
    const short = "You hum again as a reaction.";
    expect(
      kept([short], ["You sing.", long, short], ["You sing.", long]).changed,
    ).toMatchObject([{ from: "", to: short, beside: long }]);
  });

  it("[DATA-047] names an old sentence that shares 40% of the words of both", () => {
    const beside = (book: string, to: string) =>
      dazed(book, `Dazed: add “${to}”`, `${book} ${to}`).changed.map(
        (c) => c.beside,
      );
    // Two shared words of ten, then of eleven.
    expect(
      beside("Foes hear one two three.", "Foes hear six ten nine."),
    ).toEqual(["Foes hear one two three."]);
    expect(
      beside("Foes hear one two three.", "Foes hear six ten nine four."),
    ).toEqual([undefined]);
    // The same when the item doesn't have the new sentence whole.
    const [OLD_ONE, NEW_ONE] = [
      "One two three foes hear.",
      "One six ten foes.",
    ];
    expect(
      dazed(OLD_ONE, "Dazed: add six and ten foes.", `${OLD_ONE} ${NEW_ONE}`)
        .changed,
    ).toMatchObject([{ from: "", to: NEW_ONE, beside: OLD_ONE }]);
  });

  it("[DATA-047] takes the one of two equally close sentences that stands in place", () => {
    const at = (text: string) =>
      dazed(
        "You hum once. You rest. You hum twice.",
        "Dazed: you hum 60 times.",
        text,
      );
    expect(at("You hum 60. You rest.")).toMatchObject({
      mismatches: [],
      changed: [{ from: "You hum once." }],
    });
    expect(at("You rest. You hum 60.")).toMatchObject({
      mismatches: [],
      changed: [{ from: "You hum twice." }],
      notStored: [{ text: "You hum once." }],
    });
  });

  it("[DATA-047] passes a sentence that an errata splits, but no part of it twice", () => {
    const at = (text: string) =>
      dazed(
        "You rest for a while each day in the hall. You hum at one foe and the foe hears a loud song.",
        "Dazed: split it before “the foe” and add “60”.",
        text,
      );
    const [ONE, TWO] = [
      "You hum at one 60 foe.",
      "The foe hears a loud 60 song.",
    ];
    expect(at(`${ONE} ${TWO}`)).toMatchObject({
      mismatches: [],
      notStored: [{ text: "You rest for a while each day in the hall." }],
    });
    expect(at(`${ONE} ${TWO} ${TWO}`).mismatches).toHaveLength(1);
  });

  it("[DATA-047] passes a split sentence that keeps every word", () => {
    expect(
      dazed(
        "You hum at one foe, the foe hears a loud song.",
        "Dazed: split it before “the foe” and add “60”.",
        "You hum at one 60 foe. The foe hears a loud 60 song.",
      ).mismatches,
    ).toEqual([]);
  });

  it("[DATA-047] compares a changed sentence with both halves that the corpus cuts", () => {
    const at = (text: string) =>
      checkPatched(
        entity("condition.dazed", "Dazed", stored(text, "13")),
        entriesOf(
          entryBlocks("tb/dazed", "Dazed", undefined, "13", [
            "You rest. The foe hears 30 loud",
            "Hymns. You stop.",
          ]),
        ),
        entriesOf(
          entryBlocks("te/x", "Changes", undefined, "1", [
            "Dazed: change 30 to 60.",
          ]),
        ),
      );
    expect(at("The foe hears 60 loud Hymns.")).toMatchObject({
      mismatches: [],
      changed: [{ from: "The foe hears 30 loud Hymns.", lost: [] }],
      notStored: [{ text: "You rest." }, { text: "You stop." }],
    });
    for (const half of [
      "The foe hears 60 loud",
      "You rest. The foe hears 30 loud",
    ])
      expect(at(half).mismatches).toMatchObject([{ reason: "cut sentence" }]);
  });

  it("[DATA-047] fails on a patched block without text and on a malformed table", () => {
    expect(reasons(stored("- "))).toEqual(["no text"]);
    expect(reasons(stored("| 60 | feet |"))).toEqual(["malformed table"]);
  });

  it("[DATA-047] counts an added word as one edit", () => {
    expect(
      dazed(
        "You sing now softly. You hum loudly.",
        "Dazed: you hum now.",
        "You hum now loudly.",
      ).changed,
    ).toMatchObject([{ from: "You hum loudly.", adds: ["now"], drops: [] }]);
  });

  it("[DATA-047] fails on another case or punctuation, unless an item has the sentence", () => {
    const at = (text: string) =>
      dazed(
        "You sing or hum a song. You rest, sleep or eat.",
        "Dazed: change it to “You rest; it’s sleep.” and “You sing, or hum a song.”",
        text,
      );
    expect(at("You sing, or hum a song.")).toMatchObject({
      mismatches: [],
      changed: [{ from: "You sing or hum a song.", adds: [], drops: [] }],
    });
    expect(at("You rest sleep or eat.").mismatches).toHaveLength(1);
    expect(at("You Rest, sleep or eat.").mismatches).toHaveLength(1);
  });

  it("[DATA-047] keeps the sign of a number and reads a range of pages", () => {
    const at = (text: string) =>
      dazed("You gain a +1 bonus.", "On pages 12–14: a +2 bonus.", text)
        .mismatches.length;
    expect(at("You gain a +2 bonus.")).toBe(0);
    expect(at("You gain a -2 bonus.")).toBe(1);
    // A minus sign can be printed as a dash.
    expect(
      dazed("The penalty is –5.", "Dazed: it is -4.", "The penalty is –4."),
    ).toMatchObject({ mismatches: [], changed: [{ adds: ["-4"] }] });
  });

  it("[DATA-047] finds an item by a page reference, also in a range", () => {
    const lamp = (text: string) =>
      checkPatched(
        entity("spell.lamp-hymn", "Lamp Hymn", stored(text, "9")),
        ENTRIES,
        ERRATA,
      );
    expect(lamp("Every candle in the area goes out.")).toMatchObject({
      mismatches: [],
      changed: [{ from: "Every lamp in the area goes out." }],
    });
    // "shouts" is in the item of another entry.
    expect(lamp("Every lamp in the area shouts.").mismatches).toHaveLength(1);
  });

  it("[DATA-047] compares a patched field with its label's line", () => {
    const at = (text: string, page = "7") =>
      check(stored(text, page, "prerequisites_text"));
    expect(at("trained in Humming, Wisdom +2")).toMatchObject({
      mismatches: [],
      changed: [],
    });
    expect(at("trained in Humming, Wisdom 60")).toMatchObject({
      mismatches: [],
      changed: [{ from: "trained in Humming, Wisdom +2" }],
    });
    expect(at("trained in Singing").mismatches).toHaveLength(1);
    expect(at("trained in Humming", "9").mismatches).toHaveLength(1);
    expect(check(stored("A deaf foe", "7", "trigger"))).toMatchObject({
      mismatches: [],
      changed: [{ from: "" }],
    });
  });

  it.each([
    ["Dazed: change it to “Trigger You hum at one foe.”", 0],
    ["Dazed: read Trigger You hum at one foe; Effect It rests.", 0],
    ["Dazed: the trigger is now “You hum at one foe”.", 0],
    ["Dazed: read Trigger You hum at one foe and a moth.", 1],
    ["Dazed: when You hum at one foe.", 1],
  ])(
    "[DATA-047] reads a labelled field whole after its label in %j",
    (item, mismatches) => {
      const report = checkPatched(
        entity(
          "condition.dazed",
          "Dazed",
          stored("You hum at one foe", "13", "trigger"),
        ),
        entriesOf(
          entryBlocks("tb/dazed", "Dazed", undefined, "13", [
            "Trigger You hum at one foe until dusk",
          ]),
        ),
        entriesOf(entryBlocks("te/x", "Changes", undefined, "1", [item])),
      );
      expect(report.mismatches).toHaveLength(mismatches);
    },
  );

  it("[DATA-047] takes the page of the candidate that a block matches", () => {
    const book = entriesOf(
      ["3", "5"].flatMap((page) =>
        entryBlocks(`tb/echo-${page}`, "Echo", undefined, page, [
          "Trigger You hum once",
          "It repeats one word.",
          page === "3" ? "It is loud." : "It is soft.",
        ]),
      ),
    );
    const items = entriesOf(
      entryBlocks("te/x", "Changes", undefined, "1", ["Echo repeats twice."]),
    );
    const at = (text: string, page: string, field = "text") =>
      checkPatched(
        entity("trait.echo", "Echo", stored(text, page, field)),
        book,
        items,
      );
    for (const page of ["3", "5"]) {
      expect(at("It repeats twice word.", page)).toMatchObject({
        mismatches: [],
        unused: [{ page: page === "3" ? "5" : "3" }],
      });
      expect(at("You hum twice", page, "trigger")).toMatchObject({
        mismatches: [],
        unused: [{ page: page === "3" ? "5" : "3" }],
      });
    }
    expect(
      at("It repeats twice word. It is loud.", "5").mismatches,
    ).toHaveLength(1);
    expect(at("You hum twice", "4", "trigger").mismatches).toMatchObject([
      { reason: "wrong page" },
    ]);
  });

  it("[DATA-047] compares a patched table by row", () => {
    const kit = (row: string) =>
      checkPatched(
        entity(
          "item.choir-kit",
          "Choir Kit",
          stored(`| Robe | Bulk | Price |\n|---|---|---|\n${row}`, "11"),
        ),
        ENTRIES,
        ERRATA,
      );
    expect(kit("| Bright | L | 25 |")).toMatchObject({
      mismatches: [],
      changed: [{ from: "| Bright | L | 20 |", to: "| Bright | L | 25 |" }],
    });
    expect(kit("| Bright | L | 26 |").mismatches).toHaveLength(1);
    expect(kit("| Bright | 25 |").mismatches).toHaveLength(1);
  });

  it("[DATA-047] lists what a whole entity leaves out, without the sentences it changes", () => {
    expect(check(stored(NEW)).notStored.map((n) => n.text)).toEqual([
      "Prerequisites trained in Humming, Wisdom +2",
      "Your people love to hum.",
      "They do it all day long.",
      DAZED,
      "If the foe hums too, it isn't dazed.",
      'It gains "verve" instead.',
    ]);
  });

  it("[DATA-047] fails without an entry, and passes a table of another entry", () => {
    expect(
      checkPatched(
        entity("feat.nope", "Nope", stored(NEW)),
        ENTRIES,
        ERRATA,
      ).mismatches.map((m) => m.reason),
    ).toEqual(["no entry"]);
    expect(check(stored("Perception +4; darkvision", "12")).borrowed).toEqual([
      { path: "text", entry: "tb/moth" },
    ]);
  });

  describe("a moved sentence", () => {
    const TOP = "The moths join in.";
    const NEXT = "They sing until dawn.";
    const LAST = "Then they sleep.";
    const ITEM =
      "The sentence at the top of page 12 should be at the end of the Moth Song feat (page 7).";
    const rest = entryBlocks("tb/cage", "Cage", "FEAT", "12", [
      { kind: "heading", text: "Cage" },
      `${TOP} ${NEXT}`,
      LAST,
    ]);
    const song = (
      text: string,
      { page = "12", item = ITEM, field = "text", book = rest } = {},
    ) =>
      checkPatched(
        entity(
          "feat.moth-song",
          "Moth Song",
          stored("You call a moth."),
          stored(text, page, field),
        ),
        entriesOf([
          ...entryBlocks("tb/song", "Moth Song", "FEAT", "7", [
            "You call a moth.",
          ]),
          ...book,
        ]),
        entriesOf(entryBlocks("te/x", "Changes", undefined, "1", [item])),
      );

    it.each<[string, string, string?]>([
      ["the sentence at the top of a page", TOP],
      [
        "the sentence at the bottom of a page",
        LAST,
        ITEM.replace("top", "bottom"),
      ],
      [
        "sentences at the top of a page",
        `${TOP} ${NEXT}`,
        ITEM.replace("sentence", "sentences"),
      ],
    ])("[DATA-054] lists %s", (_, text, item) => {
      expect(song(text, { item })).toMatchObject({
        mismatches: [],
        moved: [{ path: "text", entry: "tb/cage" }],
        borrowed: [],
        elsewhere: [],
        changed: [],
      });
    });

    it.each<[string, string[][]]>([
      ["a table", [["Cage", "Bulk"]]],
      ["a table with a footnote", [["Cage", "Bulk"], ["* The cage can hum."]]],
    ])(
      "[DATA-054] lists the sentence at the bottom of a page above %s",
      (_, cells) => {
        const table: Line = { kind: "table", cells };
        const book = entryBlocks("tb/cage", "Cage", "FEAT", "12", [
          LAST,
          table,
        ]);
        const item = ITEM.replace("top", "bottom");
        expect(song(LAST, { item, book })).toMatchObject({
          mismatches: [],
          moved: [{ entry: "tb/cage" }],
        });
      },
    );

    it.each<[string, string, Parameters<typeof song>[1]?]>([
      [
        "no item that names its place",
        TOP,
        { item: "The Moth Song feat (page 7) has a new sentence." },
      ],
      [
        "an item of another entity",
        TOP,
        { item: ITEM.replace("Moth Song", "Cage") },
      ],
      ["another page in the item", TOP, { item: ITEM.replace("12", "13") }],
      ["another page in the block", TOP, { page: "13" }],
      ["another sentence of the page", NEXT],
      ["the other end of the page", LAST],
      ["another wording", "The moths all join in."],
      ["more sentences than the item names", `${TOP} ${NEXT}`],
      [
        "a place that the item names in other words",
        TOP,
        {
          item: "The first sentence of the Cage feat (page 12) is Moth Song's.",
        },
      ],
      ["a labelled field", TOP, { field: "trigger" }],
      [
        "sentences of two entries",
        `${TOP} ${NEXT}`,
        {
          item: ITEM.replace("sentence", "sentences"),
          book: [
            ...entryBlocks("tb/cage", "Cage", "FEAT", "12", [TOP]),
            ...entryBlocks("tb/net", "Net", "FEAT", "12", [NEXT]),
          ],
        },
      ],
      [
        "sentences of which another entry has the second place",
        `${TOP} ${NEXT}`,
        {
          item: ITEM.replace("sentence", "sentences"),
          book: [
            ...entryBlocks("tb/cage", "Cage", "FEAT", "12", [
              TOP,
              { text: NEXT, page: "13" },
            ]),
            ...entryBlocks("tb/net", "Net", "FEAT", "12", [
              { kind: "heading", text: "Net" },
              LAST,
            ]),
          ],
        },
      ],
    ])("[DATA-054] fails on a sentence with %s", (_, text, options) => {
      const report = song(text, options);
      expect(report.mismatches).toMatchObject([
        { path: options?.field ?? "text" },
      ]);
      expect(report.moved).toEqual([]);
    });
  });

  describe("a corrected block of another entry", () => {
    const SENSES = "Perception +4; darkvision";
    const FLIES = "Speed 5 feet, fly 60 feet";
    const moth = (id: string, lines: (string | Line)[] = []) =>
      entryBlocks(`tb/${id}`, id, "CREATURE", "12", [
        { kind: "trait-line", text: "TINY INSECT" },
        { kind: "stat-block", text: "Perception +4; darkvision" },
        { kind: "stat-block", text: "Speed 5 feet, fly 30 feet" },
        "The moth follows your hum.",
        ...lines,
      ]);
    const own = (type: string) =>
      entryBlocks("tb/song", "Moth Song", type, "7", ["You call a moth."]);
    const FLY = "Moth Song: the moth can fly 60 feet and is silent.";
    const song = (
      text: string,
      { page = "12", item = FLY, book = moth("moth"), field = "text" } = {},
    ) =>
      checkPatched(
        entity(
          "feat.moth-song",
          "Moth Song",
          stored("You call a moth."),
          stored(text, page, field),
        ),
        entriesOf([...own("FEAT"), ...book]),
        entriesOf(entryBlocks("te/x", "Changes", undefined, "1", [item])),
      );

    it("[DATA-054] passes statistics of one other entry with a correction, and lists both", () => {
      expect(song(`${SENSES}\n\n${FLIES}`)).toMatchObject({
        mismatches: [],
        borrowed: [{ path: "text", entry: "tb/moth" }],
        changed: [
          {
            from: "Speed 5 feet, fly 30 feet",
            to: FLIES,
            adds: ["60"],
            drops: ["30"],
          },
        ],
        unused: [],
      });
      // As the base does without a correction.
      expect(song(`${SENSES}\n\nSpeed 5 feet, fly 30 feet`)).toMatchObject({
        mismatches: [],
        borrowed: [{ entry: "tb/moth" }],
        changed: [],
      });
    });

    it("[DATA-047] finds an item that names the entity only in the possessive", () => {
      const named = (name: string) =>
        song(`${SENSES}\n\n${FLIES}`, {
          item: `In ${name} statblock, the moth can fly 60 feet.`,
        }).mismatches;
      expect(named("Moth Song's")).toEqual([]);
      expect(named("Moth Song’s")).toEqual([]);
      expect(named("the Moth's Song")).toHaveLength(1);
      expect(named("the Moth Songster's")).toHaveLength(1);
    });

    it("[DATA-054] passes a table of one other entry with a corrected row", () => {
      const book = entryBlocks("tb/cage", "Cage", undefined, "12", [
        {
          kind: "table",
          cells: [
            ["Cage", "Bulk"],
            ["Small", "1"],
            ["Large", "2"],
          ],
        },
      ]);
      const rows = (bulk: string) =>
        song(`| Cage | Bulk |\n|---|---|\n| Small | 1 |\n| Large | ${bulk} |`, {
          book,
        });
      expect(rows("60")).toMatchObject({
        mismatches: [],
        borrowed: [{ entry: "tb/cage" }],
        changed: [{ from: "| Large | 2 |", to: "| Large | 60 |" }],
      });
      expect(rows("70").mismatches).toHaveLength(1);
    });

    it.each<[string, string, Parameters<typeof song>[1]?]>([
      [
        "a changed word that no item has",
        `${SENSES}\n\nSpeed 5 feet, fly 70 feet`,
      ],
      [
        "an item of another entity",
        `${SENSES}\n\n${FLIES}`,
        { item: "The moth can fly 60 feet." },
      ],
      ["another page", `${SENSES}\n\n${FLIES}`, { page: "11" }],
      ["another order", `${FLIES}\n\n${SENSES}`],
      [
        "rules text of the other entry",
        `${SENSES}\n\n${FLIES}\n\nThe moth follows your hum.`,
      ],
      [
        "text of the own entry",
        `${SENSES}\n\n${FLIES}\n\nYou call a moth.`,
        { book: moth("moth", ["You call a moth."]) },
      ],
      [
        "a new sentence",
        `${SENSES}\n\nSpeed 5 feet, fly 30 feet\n\nThe moth is silent.`,
      ],
      ["no sentence as the book prints it", FLIES],
      [
        "two other entries that have it",
        `${SENSES}\n\n${FLIES}`,
        { book: [...moth("moth"), ...moth("gnat")] },
      ],
      [
        "statistics of two other entries",
        `${SENSES}\n\nAC 60; HP 4`,
        {
          book: [
            ...moth("moth"),
            ...entryBlocks("tb/gnat", "gnat", "CREATURE", "12", [
              { kind: "stat-block", text: "AC 10; HP 4" },
            ]),
          ],
        },
      ],
      ["a labelled field", `${SENSES}\n\n${FLIES}`, { field: "trigger" }],
    ])("[DATA-054] fails on %s", (_, text, options) => {
      const report = song(text, options);
      expect(report.mismatches).toMatchObject([
        { path: options?.field ?? "text" },
      ]);
      expect(report.borrowed).toEqual([]);
      expect(report.changed).toEqual([]);
    });

    it("[DATA-054] passes a corrected text of a general section for the types of DATA-051", () => {
      const book = [
        ...moth("moth"),
        ...entryBlocks("tb/singing", "Singing", undefined, "12", [
          "You can sing at dusk. Your song lasts 1 hour.",
        ]),
        ...entryBlocks("tb/other", "Other Song", "SPELL", "12", [
          "You can hum at dusk. Your hum lasts 1 hour.",
        ]),
      ];
      const item = "Moth Song: it lasts 2 minutes.";
      const at = (text: string) =>
        checkPatched(
          entity("spell.moth-song", "Moth Song", stored(text, "12")),
          entriesOf([...own("SPELL"), ...book]),
          entriesOf(entryBlocks("te/x", "Changes", undefined, "1", [item])),
        );
      const text = "You can sing at dusk. Your song lasts 2 minutes.";
      expect(at(text)).toMatchObject({
        mismatches: [],
        borrowed: [],
        elsewhere: [{ path: "text", entry: "tb/singing" }],
        changed: [
          { from: "Your song lasts 1 hour.", to: "Your song lasts 2 minutes." },
        ],
      });
      for (const report of [
        at("You can sing at dusk. Your song lasts 3 minutes."),
        at("You can sing at dusk. It lasts."),
        at("Your song lasts 2 minutes."),
        // Another spell's entry.
        at("You can hum at dusk. Your hum lasts 2 minutes."),
      ])
        expect(report).toMatchObject({
          mismatches: [{ path: "text" }],
          elsewhere: [],
          changed: [],
        });
    });
  });
});
