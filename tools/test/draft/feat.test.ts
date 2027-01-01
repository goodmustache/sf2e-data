// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { FEAT } from "../../draft/feat.ts";
import { draftOf, printed, recordsOf, rules, traits } from "./helpers-draft.ts";

const FEATS = ["Classes", "Lampwright", "Lampwright Feats", "2nd Level"];
const over = { entryType: "FEAT", level: "2", page: "31" };
const VERBATIM = "TEXT_ORIGIN_VERBATIM_ORC";

const feat = (name: string, ...lines: Parameters<typeof rules>) =>
  printed(["Feats", name], over, traits("GENERAL"), ...rules(...lines));

describe("feat", () => {
  it("[DATA-045] drafts every field that a feat prints", () => {
    const glow = printed(
      [...FEATS, "Glow Step"],
      { ...over, actions: ["one-action", "two-actions"] },
      { ...traits("UNCOMMON", "LAMPWRIGHT", "TWO WORDS") },
      ...rules(
        "Prerequisites trained in Lamps; Lamp Oil",
        "Frequency once per hour",
        "Trigger A lamp goes out.",
        "Requirements You hold a lamp.",
        "Target one lamp",
        "You step toward the light.",
      ),
      { kind: "outcome", text: "Success You arrive.", page: "32" },
      ...rules("Special You can take this feat multiple times."),
    );
    const block = (markdown: string) => ({
      origin: VERBATIM,
      markdown,
      page: 31,
    });
    expect(recordsOf(FEAT, glow)).toEqual([
      {
        id: "feat.glow-step",
        name: "Glow Step",
        feat: {
          level: 2,
          category: "FEAT_CATEGORY_CLASS",
          actionCost: { kind: "ACTION_KIND_RANGE", actions: 1, maxActions: 2 },
          prerequisitesText: block("trained in Lamps; Lamp Oil"),
          frequency: block("once per hour"),
          trigger: block("A lamp goes out."),
          requirements: block("You hold a lamp."),
          repeatable: true,
        },
        traits: [{ name: "lampwright" }, { name: "two words" }],
        rarity: "RARITY_UNCOMMON",
        text: [
          block(
            "Target one lamp\n\nYou step toward the light.\n\nSuccess You arrive.\n\nSpecial You can take this feat multiple times.",
          ),
        ],
        provenance: { sourceId: "test-book", page: 31 },
      },
    ]);
  });

  it("[DATA-045] leaves out what a feat doesn't print", () => {
    expect(recordsOf(FEAT, feat("Lamp Oil", "You own oil."))).toEqual([
      {
        id: "feat.lamp-oil",
        name: "Lamp Oil",
        feat: { level: 2, category: "FEAT_CATEGORY_GENERAL" },
        traits: [{ name: "general" }],
        rarity: "RARITY_COMMON",
        text: [{ origin: VERBATIM, markdown: "You own oil.", page: 31 }],
        provenance: { sourceId: "test-book", page: 31 },
      },
    ]);
  });

  it.each([
    ["You can select this feat twice.", 2],
    ["You can take this feat a second time.", 2],
    ["You can take this feat three times. Each time, pick a lamp.", 3],
    ["You can take this feat up to four times.", 4],
    ["You can take this feat ten times.", 10],
    ["You can take this feat multiple times.", undefined],
    ["You can select this feat more than once.", undefined],
  ])("[DATA-045] marks a feat with %j as repeatable", (line, limit) => {
    const { files } = draftOf(FEAT, feat("Glow", "You glow.", line));
    const text = files.get("feat.glow")!;
    expect(text).toContain("repeatable: true");
    expect(/maxTimes: (.*)/.exec(text)?.[1]).toBe(limit && String(limit));
    expect(text).not.toContain("TODO");
  });

  it.each([
    "several times",
    "up to the number of lamps you have",
    "a second time as a 4th-level feat and an 8th-level feat",
  ])("[DATA-045] leaves the limit %j to the author", (limit) => {
    const { files } = draftOf(
      FEAT,
      feat("Glow", `You can take this feat ${limit}.`),
    );
    const text = files.get("feat.glow")!;
    expect(text).toMatch(/^# TODO maxTimes: a printed limit\nid:/);
    expect(text).toContain("repeatable: true");
    expect(text).not.toMatch(/^ *maxTimes:/m);
  });

  it("[DATA-045] doesn't mark a feat that can't be taken again", () => {
    const { files } = draftOf(
      FEAT,
      feat("Glow", "When you take this feat, a lamp glows three times."),
    );
    expect(files.get("feat.glow")).not.toMatch(/repeatable|TODO/);
  });

  it.each([
    [["Feats"], ["GENERAL", "SKILL"], "SKILL"],
    [["Feats"], ["GENERAL"], "GENERAL"],
    [["Factions", "Lamp Guild"], ["ARCHETYPE"], "ARCHETYPE"],
    [["Classes", "Archetypes", "Lampwright"], ["LAMPWRIGHT"], "ARCHETYPE"],
    [["Folk", "Moth", "Moth Ancestry Feats", "1st Level"], [], "ANCESTRY"],
    [["Tech Ancestries", "Moth", "Moth Feats", "Lineages"], [], "ANCESTRY"],
    [["Classes", "Archetypes", "Lampwright"], ["SKILL"], "ARCHETYPE"],
    [["Tech Classes", "Lampwright", "Feats"], [], "CLASS"],
  ])(
    "[DATA-045] reads the category of a feat under %j with %j",
    (path, of, category) => {
      const [record] = recordsOf(
        FEAT,
        printed([...path, "Glow"], over, traits(...of), ...rules("You glow.")),
      );
      expect(record?.["feat"]).toMatchObject({
        category: `FEAT_CATEGORY_${category}`,
      });
    },
  );

  it("[DATA-045] fails on a feat whose category isn't printed", () => {
    const { failures } = draftOf(
      FEAT,
      printed(["Lore", "Glow"], over, traits("LIGHT"), ...rules("You glow.")),
    );
    expect(failures).toEqual(["b/lore/glow@p31: no feat category"]);
  });

  it("[DATA-045] makes one record of a feat and its action of the same name", () => {
    const path = ["Feats", "Glow"];
    const [record, ...rest] = recordsOf(
      FEAT,
      printed(path, over, traits("GENERAL"), ...rules("You can Glow.")),
      printed(
        [...path, "Glow"],
        { actions: ["reaction"], page: "32" },
        traits("LIGHT", "GENERAL"),
        ...rules("Trigger It is dark.", "It glows."),
      ),
    );
    expect(rest).toEqual([]);
    expect(record).toMatchObject({
      feat: {
        level: 2,
        actionCost: { kind: "ACTION_KIND_REACTION" },
        trigger: { markdown: "It is dark.", page: 32 },
      },
      traits: [{ name: "general" }, { name: "light" }],
      text: [
        { markdown: "You can Glow.", page: 31 },
        { markdown: "It glows.", page: 32 },
      ],
      provenance: { page: 31 },
    });
  });

  it("[DATA-045] names feats of one name by their ancestry or class", () => {
    const of = (path: string[], page: string) =>
      printed([...path, "Glow"], { ...over, page }, ...rules("You glow."));
    const ids = recordsOf(
      FEAT,
      of(FEATS, "31"),
      of(["Ancestries", "Moth Folk", "Ancestry Feats", "1st Level"], "12"),
      of(["Classes", "Archetypes", "Beacon", "Beacon Characters"], "80"),
    ).map((r) => r["id"]);
    expect(ids).toEqual([
      "feat.glow-lampwright",
      "feat.glow-moth-folk",
      "feat.glow-beacon",
    ]);
  });

  it("[DATA-045] names a feat by its archetype when the archetypes are a chapter", () => {
    const of = (archetype: string) =>
      printed(["Archetypes", archetype, "Glow"], over, ...rules("You glow."));
    expect(
      recordsOf(FEAT, of("Beacon"), of("Moth Keeper")).map((r) => r["id"]),
    ).toEqual(["feat.glow-beacon", "feat.glow-moth-keeper"]);
  });
});
