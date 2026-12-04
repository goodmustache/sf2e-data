// SPDX-License-Identifier: Apache-2.0
// Tests for the option parser shared by the release scripts (docs/specs/release.md).
import { describe, expect, it } from "vitest";
import { parseOptions, replaceUntilStable } from "../scripts/cli.mjs";

const spec = { required: ["--event", "--head"], optional: ["--before"] };

describe("parseOptions [RELEASE-002]", () => {
  it("returns required and optional values by flag", () => {
    expect(parseOptions(["--event", "push", "--head", "abc"], spec)).toEqual({ "--event": "push", "--head": "abc" });
    expect(parseOptions(["--before", "x", "--head", "h", "--event", "e"], spec)).toEqual({
      "--event": "e",
      "--head": "h",
      "--before": "x",
    });
  });

  it("takes a value that contains a dash but is not a flag", () => {
    expect(parseOptions(["--event", "a-b", "--head", "-1"], spec)["--head"]).toBe("-1");
  });

  it.each([
    ["a missing required flag", ["--event", "push"], /--head/],
    ["a flag without a value at the end", ["--event", "push", "--head"], /--head/],
    ["a flag followed by another flag", ["--event", "--head", "h"], /--event/],
    ["an unknown flag", ["--event", "e", "--head", "h", "--bogus", "x"], /--bogus/],
    ["a positional argument", ["--event", "e", "--head", "h", "extra"], /extra/],
    ["a repeated flag", ["--event", "e", "--event", "f", "--head", "h"], /--event/],
  ])("rejects %s", (_n, args, message) => {
    expect(() => parseOptions(args, spec)).toThrow(message);
  });
});

describe("replaceUntilStable [RELEASE-009]", () => {
  it("[RELEASE-009] repeats until a removal can't join its neighbours into a new construct", () => {
    expect(replaceUntilStable("<<b>b>", /<\/?[a-z][^<>]*>/g, "")).toBe("");
    expect(replaceUntilStable("a<<i><b>b>c", /<\/?[a-z][^<>]*>/g, "")).toBe("ac");
    expect(replaceUntilStable("//**/* b */x", /\/\*[\s\S]*?\*\//g, "")).toBe("x");
  });

  it("[RELEASE-009] returns an already-stable input unchanged", () => {
    expect(replaceUntilStable("plain text", /<[^>]*>/g, "")).toBe("plain text");
    expect(replaceUntilStable("", /<[^>]*>/g, "")).toBe("");
  });
});
