// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/release.md: regular expressions are built from text only through escapeRegExp.
import { describe, expect, it } from "vitest";
import { escapeRegExp } from "../scripts/cli.mjs";
import { scan, violations } from "./helpers/regexp-scan.ts";

const NEW = "new Reg" + "Exp(";
const REPLACE = ".rep" + "lace(";
const ALL = "\\.*+?^${}()|[]/-";

describe("escapeRegExp [RELEASE-009]", () => {
  it("[RELEASE-009] a regex built from escaped text matches exactly that text", () => {
    for (const text of [ALL, "a\\.b", "\\", "\\\\n", "(a|b)+", "plain", "github.ref == 'refs/heads/main'"]) {
      const exact = new RegExp(`^${escapeRegExp(text)}$`);
      expect(exact.test(text), text).toBe(true);
      expect(exact.test(text + "x"), text).toBe(false);
      expect(exact.test("x" + text), text).toBe(false);
    }
    expect(new RegExp(`^${escapeRegExp("a.c")}$`).test("abc")).toBe(false);
    expect(new RegExp(`^${escapeRegExp("a\\d")}$`).test("a1")).toBe(false);
  });
});

describe("regular expressions in scripts/ and test/ [RELEASE-009]", () => {
  it("[RELEASE-009] none is built from unescaped text", () => {
    expect(scan(["scripts", "test"], [".mjs", ".ts"])).toEqual([]);
  });

  it("[RELEASE-009] the scan flags a partial escape and a bare variable", () => {
    expect(violations(`${NEW}\`^\${GUARD${REPLACE}/\\./g, "\\\\.")}$\`)`)).not.toEqual([]);
    expect(violations(`const x = text${REPLACE}/\\./g, "\\\\.");`)).not.toEqual([]);
    expect(violations(`${NEW}someVar)`)).not.toEqual([]);
    expect(violations(`${NEW}\`^\${what}$\`, "m")`)).not.toEqual([]);
    expect(violations(`${NEW}"a" + b)`)).not.toEqual([]);
  });

  it("[RELEASE-009] the scan allows literals, escaped text, pattern constants and stub matches", () => {
    expect(violations(`${NEW}"^a+$", "m")`)).toEqual([]);
    expect(violations(`${NEW}\`^\${escapeRegExp(name)}\\\\.x\`)`)).toEqual([]);
    expect(violations(`${NEW}\`\\\\[(\${ID})\\\\]\`, "g")`)).toEqual([]);
    expect(violations(`${NEW}f.match).test(x)`)).toEqual([]);
    expect(violations(`// ${NEW}someVar)\n${NEW}"a")`)).toEqual([]);
  });

  it("[RELEASE-009] the scan flags a one-pass removal of a tag, a link or a comment", () => {
    expect(violations(`const full = decoded${REPLACE}TAG, "");`.replace("TAG", "/<\\/?[A-Za-z][^<>\\n]*>/g"))).not.toEqual([]);
    expect(violations(`const TAG = /<\\/?[A-Za-z][^<>\\n]*>/g;\nconst full = decoded${REPLACE}TAG, "");`)).not.toEqual([]);
    expect(violations(`x${REPLACE}/\\[([^[\\]]*)\\]\\([^()]*\\)/g, "$1");`)).not.toEqual([]);
    expect(violations(`x${REPLACE}/\\/\\*[\\s\\S]*?\\*\\//g, "");`)).not.toEqual([]);
  });

  it("[RELEASE-009] the scan allows replaceUntilStable and unrelated replacements", () => {
    expect(violations(`replaceUntilStable(x, /<[^>]*>/g, "");`)).toEqual([]);
    expect(violations(`x${REPLACE}/\\s+/g, " ");`)).toEqual([]);
    expect(violations(`x${REPLACE}/(?<![a-z])y/g, "");`)).toEqual([]);
  });
});
