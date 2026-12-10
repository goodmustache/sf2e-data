// SPDX-License-Identifier: Apache-2.0
// Tests for the tokenizer behind the scans of docs/specs/release.md (RELEASE-009, RELEASE-010).
import { describe, expect, it } from "vitest";
import { lex } from "./helpers/source.ts";

describe("source tokenizer [RELEASE-010]", () => {
  it("[RELEASE-010] keeps offsets and lines while comments and literal contents are blanked", () => {
    const source = 'a("x/*y") // z\n/* c\n d */ b(/"/, `t${f("q")}u`, \'s\');';
    const { stripped, masked } = lex(source);
    expect(stripped).toHaveLength(source.length);
    expect(masked).toHaveLength(source.length);
    expect(masked.split("\n")).toHaveLength(source.split("\n").length);
    expect(stripped).toContain('"x/*y"');
    expect(stripped).not.toContain("z");
    expect(masked).not.toContain("x/*y");
    expect(masked).toContain('f(" ")');
    expect(masked).toContain("b(/ /");
  });

  it("[RELEASE-010] keeps offsets past characters outside the Basic Multilingual Plane", () => {
    const source = 'a("😀", `😀${b}😀`, /😀/u); // 😀\n/* 😀 */ c("d");';
    const { stripped, masked } = lex(source);
    expect(stripped).toBe(source.replace(/\/\/.*|\/\*.*?\*\//g, (m) => " ".repeat(m.length)));
    expect(masked).toHaveLength(source.length);
    expect(masked.slice(source.indexOf('c("d")'))).toBe('c(" ");');
  });

  it("[RELEASE-010] a line comment that mentions a block comment opener hides nothing after it", () => {
    expect(lex("// workflows/*.yml\ncode();\n").masked).toContain("code();");
  });

  it("[RELEASE-010] a quote inside a regex literal or a comment does not start a string", () => {
    expect(lex('x.test(/"/); y();').masked).toContain("y();");
    expect(lex("// it's\ny();").masked).toContain("y();");
    expect(lex("a / b; c(\"d\"); e / f;").masked).toContain("e / f;");
  });

  it.each(['if (ok) /"/.test(s); y();', 'while (ok) /"/.test(s); y();', 'for (const a of b) /"/.test(s); y();', 'with (o) /"/.test(s); y();', 'export default /"/; y();'])(
    "[RELEASE-010] a slash after the parenthesis of if, while, for or with, or after default, opens a regex: %j",
    (source) => {
      expect(lex(source).masked).toContain("y();");
    },
  );

  it.each(['const q = (a) / 2; const s = "a"; y();', 'const q = f(x) / 2 / 3; y();'])("[RELEASE-010] a slash after a parenthesis that closes a call or an expression is a division: %j", (source) => {
    expect(lex(source).masked).toContain("y();");
    expect(lex(source).masked).toContain(" / 2");
  });

  it.each(["const n = a.length! / 2; y(); const k = 1 / 2;", "const n = (a)! / 2; y(); const k = 1 / 2;", "const n = a[0]! / 2; y(); const k = 1 / 2;"])(
    "[RELEASE-010] a slash after a postfix non-null assertion is a division: %j",
    (source) => {
      expect(lex(source).masked).toContain("y();");
    },
  );

  it("[RELEASE-010] a slash after a prefix `!` opens a regex", () => {
    expect(lex('if (!/"/.test(s)) y();').masked).toContain("y();");
    expect(lex('const b = !/"/.test(s); y();').masked).toContain("y();");
    expect(lex('function f() { return !/"/.test(s); } y();').masked).toContain("y();");
  });
});
