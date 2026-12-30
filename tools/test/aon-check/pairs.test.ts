// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { AON_ORIGIN, parseList, parsePageUrl } from "../../aon-check/pairs.ts";

const FEAT = `${AON_ORIGIN}/feats/100-example-feat`;

/** The message `run` throws with. */
function thrown(run: () => unknown): string {
  try {
    run();
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error("nothing was thrown");
}

describe("parsePageUrl [AON-002]", () => {
  it.each([
    "feats/100-example-feat",
    "equipment/weapons/8-example",
    "ancestries/2-example/heritages",
    "equipment/weapon-parts/12-example",
    "actions/7-3d-example",
  ])("[AON-002] accepts /%s", (key) => {
    const href = `${AON_ORIGIN}/${key}`;
    expect(parsePageUrl(href)).toEqual({ href, key });
  });

  it.each([
    ["another host", "https://example.com/feats/100-example", /host/],
    ["a sibling host", "https://2e.aonprd.com/feats/100-example", /host/],
    ["a host suffix", `${AON_ORIGIN}.example.com/feats/100-example`, /host/],
    ["http", "http://2e.aonsrd.com/feats/100-example", /must use https/],
    ["a port", `${AON_ORIGIN}:8443/feats/100-example`, /port/],
    ["the default port", `${AON_ORIGIN}:443/feats/100-example`, /port/],
    [
      "credentials",
      "https://user:pw@2e.aonsrd.com/feats/100-example",
      /credentials/,
    ],
    [
      "the host as credentials",
      `${AON_ORIGIN}@example.com/feats/100-example`,
      /credentials/,
    ],
    ["a query", `${FEAT}?x=1`, /query/],
    ["an empty query", `${FEAT}?`, /query/],
    ["a fragment", `${FEAT}#top`, /fragment/],
    ["no slug", `${AON_ORIGIN}/feats/100`, /slug/],
    ["an empty slug", `${AON_ORIGIN}/feats/100-`, /slug/],
    ["no slug before a sub-page", `${AON_ORIGIN}/classes/3/feats`, /slug/],
    ["an index page", `${AON_ORIGIN}/feats`, /index page/],
    ["a two-part index page", `${AON_ORIGIN}/equipment/weapons`, /index page/],
    ["the home page", `${AON_ORIGIN}/`, /index page/],
    ["no path", AON_ORIGIN, /index page/],
    ["a parent folder", `${AON_ORIGIN}/feats/../feats/100-example`, /"\.\."/],
    ["an encoded slash", `${AON_ORIGIN}/feats%2F100-example`, /encoded/],
    ["an encoded dot", `${AON_ORIGIN}/%2e%2e/100-example`, /encoded/],
    ["a trailing slash", `${FEAT}/`, /form/],
    ["a doubled slash", `${AON_ORIGIN}//feats/100-example`, /form/],
    ["a backslash", `${AON_ORIGIN}/feats\\100-example`, /form/],
    ["capitals", `${AON_ORIGIN}/feats/100-Example`, /form/],
    ["a leading zero", `${AON_ORIGIN}/feats/0100-example`, /form/],
    ["three section parts", `${AON_ORIGIN}/a/b/c/100-example`, /form/],
    ["two sub-pages", `${AON_ORIGIN}/classes/3-example/feats/more`, /form/],
    ["a line break", `${FEAT}\n`, /form/],
    ["a leading space", ` ${FEAT}`, /start with/],
    ["no address", "feats/100-example", /start with/],
  ])("[AON-002] refuses %s", (_what, text, rule) => {
    expect(() => parsePageUrl(text)).toThrow(rule);
  });

  it("[AON-002] escapes the address in its message", () => {
    expect(thrown(() => parsePageUrl(`${FEAT}\n::error::pwn`))).not.toContain(
      "\n",
    );
  });
});

describe("parseList [AON-001]", () => {
  it("[AON-001] reads id, urls and as", () => {
    const action = `${AON_ORIGIN}/actions/7-example-action`;
    expect(
      parseList(
        `- id: demo/a\n  urls:\n    - ${FEAT}\n    - ${action}\n- { id: demo/b, urls: ["${FEAT}"], as: Other Name }\n`,
      ),
    ).toEqual([
      { id: "demo/a", urls: [parsePageUrl(FEAT), parsePageUrl(action)] },
      { id: "demo/b", urls: [parsePageUrl(FEAT)], as: "Other Name" },
    ]);
  });

  it.each([
    ["an unknown key", `- { id: a, urls: ["${FEAT}"], note: x }`, /note/],
    ["a missing id", `- { urls: ["${FEAT}"] }`, /item 1.*id/],
    ["an empty id", `- { id: "", urls: ["${FEAT}"] }`, /id/],
    ["an id that isn't text", `- { id: 5, urls: ["${FEAT}"] }`, /id/],
    ["missing urls", "- { id: a }", /urls/],
    ["empty urls", "- { id: a, urls: [] }", /urls/],
    ["urls that aren't a list", `- { id: a, urls: "${FEAT}" }`, /urls/],
    ["an address that isn't text", "- { id: a, urls: [5] }", /urls/],
    ["a refused address", `- { id: a, urls: ["${FEAT}?x"] }`, /query/],
    ["an empty as", `- { id: a, urls: ["${FEAT}"], as: "" }`, /as must/],
    ["an item that isn't a mapping", "- a", /item 1/],
    ["a null item", "-", /item 1/],
    ["a list that isn't a sequence", "id: a", /must be a YAML list/],
    ["an empty list", "[]", /no items/],
    ["an empty file", "", /must be a YAML list/],
    ["broken YAML", "- { id: a", /not valid YAML/],
    [
      "a repeated key",
      `- { id: a, id: b, urls: ["${FEAT}"] }`,
      /not valid YAML/,
    ],
  ])("[AON-001] refuses %s", (_what, yaml, message) => {
    expect(() => parseList(yaml)).toThrow(message);
  });

  it("[AON-001] refuses a repeated id", () => {
    const item = `- { id: demo/a, urls: ["${FEAT}"] }\n`;
    expect(() => parseList(item + item)).toThrow(/item 2.*"demo\/a".*repeated/);
  });

  it("[AON-001] lists every bad item, and each fault of one, at once", () => {
    const message = thrown(() =>
      parseList(
        `- { urls: ["${FEAT}"] }\n- { id: good, urls: ["${FEAT}"] }\n- { id: b, urls: [], extra: 1 }\n- { id: c, urls: ["${FEAT}#x", "${FEAT}?y"] }\n`,
      ),
    );
    for (const part of [
      /item 1.*id/,
      /item 3.*extra/,
      /item 3.*urls/,
      /item 4.*fragment/,
      /item 4.*query/,
    ])
      expect(message).toMatch(part);
    expect(message).not.toMatch(/item 2/);
  });

  it("[AON-001] reports only the missing id of an item without one", () => {
    const item = `- { urls: ["${FEAT}"] }\n`;
    expect(thrown(() => parseList(item + item, () => false))).toBe(
      "the list is refused:\nitem 1 must have an id, as text\nitem 2 must have an id, as text",
    );
  });

  it("[AON-001] lists an id that `known` refuses with the other bad items", () => {
    const item = (id: string) => `- { id: ${id}, urls: ["${FEAT}"] }\n`;
    const known = (id: string) => id === "good";
    const message = thrown(() =>
      parseList(
        `${item("good")}${item("bad")}- { id: good2, urls: [] }\n`,
        known,
      ),
    );
    expect(message).toMatch(/item 2.*"bad".*corpus/);
    expect(message).toMatch(/item 3.*urls/);
    expect(message).toMatch(/item 3.*"good2".*corpus/);
    expect(message).not.toMatch(/item 1/);
    expect(parseList(item("good"), known)).toHaveLength(1);
  });

  it("[AON-001] gives only a list that is not valid YAML a cause, and quotes none of it", () => {
    const caught = (yaml: string): Error => {
      try {
        parseList(yaml, (id) => id !== "unknown");
      } catch (e) {
        return e as Error;
      }
      throw new Error("nothing was thrown");
    };
    for (const yaml of [
      "- { id: secret",
      "- *secret",
      "secret: a\nsecret: b",
    ]) {
      const error = caught(yaml);
      expect(error.cause).toBeInstanceOf(Error);
      expect(error.message).toMatch(/not valid YAML/);
      expect(error.message).not.toContain("secret");
    }
    for (const yaml of [
      "",
      "[]",
      "id: secret",
      "- secret",
      `- { id: a, urls: ["${FEAT}"], as: [secret], note: secret }`,
      `- { id: a, urls: secret }`,
      `- { id: a, urls: [{ secret: 1 }] }`,
      `- { id: a, urls: ["${FEAT}?x"] }`,
      `- { id: unknown, urls: ["${FEAT}"] }`,
    ]) {
      const error = caught(yaml);
      expect("cause" in error).toBe(false);
      expect(error.message).not.toContain("secret");
    }
  });

  it("[AON-001] escapes what it quotes from the list", () => {
    const message = thrown(() =>
      parseList(
        `- { "x\\n::error::pwn": 1, id: "y\\n::error::pwn", urls: [] }`,
      ),
    );
    expect(message).not.toContain("\n::error::");
  });
});
