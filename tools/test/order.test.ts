// SPDX-License-Identifier: Apache-2.0
import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadRoot } from "../load.ts";
import { orderReleases } from "../order.ts";
import { validateLoaded } from "../validate.ts";
import { sourceTree, tempRoot } from "./helpers.ts";

const R = "SOURCE_KIND_RULEBOOK";
const E = "SOURCE_KIND_ERRATA";
const F = "SOURCE_KIND_FAQ";

const order = (files: Record<string, string>) => {
  const { order, errors } = orderReleases(loadRoot(tempRoot(files)).sources);
  return { keys: order.map((o) => o.key), errors };
};

describe("orderReleases [DATA-010]", () => {
  it("orders two rulebooks by date", () => {
    const { keys } = order({ ...sourceTree("b-book", R, [["2026-01-01"]]), ...sourceTree("a-book", R, [["2026-02-01"]]) });
    expect(keys).toEqual(["b-book@2026-01-01", "a-book@2026-02-01"]);
  });

  it("on one date, errata follows a rulebook and a FAQ follows errata", () => {
    const { keys } = order({
      ...sourceTree("a-faq", F, [["2026-01-01"]]),
      ...sourceTree("b-errata", E, [["2026-01-01"]]),
      ...sourceTree("c-book", R, [["2026-01-01"]]),
    });
    expect(keys).toEqual(["c-book@2026-01-01", "b-errata@2026-01-01", "a-faq@2026-01-01"]);
  });

  it("on one date and kind, orders by source id", () => {
    const { keys } = order({ ...sourceTree("zeta", R, [["2026-01-01"]]), ...sourceTree("alpha", R, [["2026-01-01"]]) });
    expect(keys).toEqual(["alpha@2026-01-01", "zeta@2026-01-01"]);
  });

  it("puts a same-date rulebook after the FAQ it supersedes", () => {
    const { keys, errors } = order({
      ...sourceTree("book", R, [["2026-01-01", [["faq", "2026-01-01"]]]]),
      ...sourceTree("faq", F, [["2026-01-01"]]),
    });
    expect(errors).toEqual([]);
    expect(keys).toEqual(["faq@2026-01-01", "book@2026-01-01"]);
  });

  it("reports a supersedes cycle once, naming both keys, and omits them", () => {
    const { keys, errors } = order({
      ...sourceTree("a", R, [["2026-01-01", [["b", "2026-01-01"]]]]),
      ...sourceTree("b", R, [["2026-01-01", [["a", "2026-01-01"]]]]),
      ...sourceTree("c", R, [["2026-03-01"]]),
    });
    expect(keys).toEqual(["c@2026-03-01"]);
    expect(errors).toHaveLength(1);
    expect(errors[0]!.message).toBe("supersedes cycle among releases: a@2026-01-01, b@2026-01-01");
  });

  it("reports an unknown ReleaseRef on release.yaml and still orders the release", () => {
    const { keys, errors } = order(sourceTree("a", R, [["2026-01-01", [["ghost", "2020-01-01"]]]]));
    expect(keys).toEqual(["a@2026-01-01"]);
    expect(errors).toHaveLength(1);
    expect(errors[0]!.path).toMatch(/\/sources\/a\/2026-01-01\/release\.yaml$/);
    expect(errors[0]!.message).toBe("supersedes unknown release `ghost@2020-01-01`");
  });
});

describe("crossFileChecks release order [DATA-010]", () => {
  it("reports a cycle through validateLoaded", () => {
    const root = tempRoot({
      ...sourceTree("a", R, [["2026-01-01", [["b", "2026-01-01"]]]]),
      ...sourceTree("b", R, [["2026-01-01", [["a", "2026-01-01"]]]]),
      "../reserved-terms.yaml": "[]\n",
    });
    const errors = validateLoaded(loadRoot(root));
    expect(errors.filter((e) => e.message.includes("cycle"))).toHaveLength(1);
  });
});

describe("failed releases in the graph [DATA-010]", () => {
  it("orderReleases keeps skipped releases in the graph but out of the order", () => {
    const sources = loadRoot(
      tempRoot({
        ...sourceTree("a", R, [["2026-01-01"]]),
        ...sourceTree("b", R, [["2026-02-01", [["a", "2026-01-01"]]]]),
      }),
    ).sources;
    const { order, errors } = orderReleases(sources, new Set(["a@2026-01-01"]));
    expect(errors).toEqual([]);
    expect(order.map((o) => o.key)).toEqual(["b@2026-02-01"]);
  });

  it("a healthy release superseding a failed one gets no unknown-release error", () => {
    const root = tempRoot({
      ...sourceTree("a", R, [["2026-01-01"]]),
      ...sourceTree("b", R, [["2026-02-01", [["a", "2026-01-01"]]]]),
      "a/2026-01-01/entities/trait/trait.bad.yaml": "id: trait.bad\n",
      "../reserved-terms.yaml": "[]\n",
    });
    const errors = validateLoaded(loadRoot(root));
    expect(errors.some((e) => e.message.includes("a@2026-01-01"))).toBe(false);
  });

  it("reports a cycle through a failed release", () => {
    const root = tempRoot({
      ...sourceTree("a", R, [["2026-01-01", [["b", "2026-01-01"]]]]),
      ...sourceTree("b", R, [["2026-01-01", [["a", "2026-01-01"]]]]),
      "a/2026-01-01/entities/trait/trait.bad.yaml": "id: trait.bad\n",
      "../reserved-terms.yaml": "[]\n",
    });
    const errors = validateLoaded(loadRoot(root));
    expect(errors.filter((e) => e.message.includes("cycle"))).toHaveLength(1);
  });

  it("a failed source.yaml skips its releases from ordering without false errors", () => {
    const root = tempRoot({
      ...sourceTree("a", R, [["2026-01-01"]]),
      ...sourceTree("b", R, [["2026-02-01", [["a", "2026-01-01"]]]]),
      "a/source.yaml": "id: a\n",
      "../reserved-terms.yaml": "[]\n",
    });
    const errors = validateLoaded(loadRoot(root));
    expect(errors.some((e) => e.message.includes("unknown release"))).toBe(false);
  });

  it("a release.yaml whose releaseDate mismatches its folder gives exactly one error", () => {
    const root = tempRoot({
      ...sourceTree("a", R, [["2026-01-01"], ["2026-02-01", [["a", "2026-01-01"]]]]),
      "../reserved-terms.yaml": "[]\n",
    });
    const path = `${root}/a/2026-01-01/release.yaml`;
    writeFileSync(path, readFileSync(path, "utf8").replace('releaseDate: "2026-01-01"', 'releaseDate: "2026-01-02"'));
    const errors = validateLoaded(loadRoot(root));
    expect(errors.map((e) => e.message)).toEqual(["releaseDate `2026-01-02` does not match its folder name `2026-01-01`"]);
  });

  it("a source.yaml whose id mismatches its folder gives exactly one error", () => {
    const root = tempRoot({
      ...sourceTree("a", R, [["2026-01-01"], ["2026-02-01", [["a", "2026-01-01"]]]]),
      "../reserved-terms.yaml": "[]\n",
    });
    const path = `${root}/a/source.yaml`;
    writeFileSync(path, readFileSync(path, "utf8").replace("id: a\n", "id: b\n"));
    const errors = validateLoaded(loadRoot(root));
    expect(errors.map((e) => e.message)).toEqual(["source id `b` does not match its folder name `a`"]);
  });

  it("keys releases by folder names", () => {
    const sources = loadRoot(tempRoot(sourceTree("a", R, [["2026-01-01"]]))).sources;
    sources[0]!.data.id = "zzz";
    sources[0]!.releases[0]!.data.releaseDate = "1999-01-01";
    expect(orderReleases(sources).order.map((o) => o.key)).toEqual(["a@2026-01-01"]);
  });
});
