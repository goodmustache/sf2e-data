// SPDX-License-Identifier: Apache-2.0
// Tests for the tokenizer behind the scans of docs/specs/release.md (RELEASE-009, RELEASE-010).
import { describe, expect, it } from "vitest";
import { lex } from "./helpers/source.ts";
import { expressionEnd } from "./helpers/scope.ts";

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
    expect(stripped).toBe(
      source.replace(/\/\/.*|\/\*.*?\*\//g, (m) => " ".repeat(m.length)),
    );
    expect(masked).toHaveLength(source.length);
    expect(masked.slice(source.indexOf('c("d")'))).toBe('c(" ");');
  });

  it("[RELEASE-010] a line comment that mentions a block comment opener hides nothing after it", () => {
    expect(lex("// workflows/*.yml\ncode();\n").masked).toContain("code();");
  });

  it("[RELEASE-010] a quote inside a regex literal or a comment does not start a string", () => {
    expect(lex('x.test(/"/); y();').masked).toContain("y();");
    expect(lex("// it's\ny();").masked).toContain("y();");
    expect(lex('a / b; c("d"); e / f;').masked).toContain("e / f;");
  });

  it.each([
    'if (ok) /"/.test(s); y();',
    'while (ok) /"/.test(s); y();',
    'for (const a of b) /"/.test(s); y();',
    'with (o) /"/.test(s); y();',
    'export default /"/; y();',
  ])(
    "[RELEASE-010] a slash after the parenthesis of if, while, for or with, or after default, opens a regex: %j",
    (source) => {
      expect(lex(source).masked).toContain("y();");
    },
  );

  it.each([
    'const q = (a) / 2; const s = "a"; y();',
    "const q = f(x) / 2 / 3; y();",
  ])(
    "[RELEASE-010] a slash after a parenthesis that closes a call or an expression is a division: %j",
    (source) => {
      expect(lex(source).masked).toContain("y();");
      expect(lex(source).masked).toContain(" / 2");
    },
  );

  it.each([
    "const n = a.length! / 2; y(); const k = 1 / 2;",
    "const n = (a)! / 2; y(); const k = 1 / 2;",
    "const n = a[0]! / 2; y(); const k = 1 / 2;",
  ])(
    "[RELEASE-010] a slash after a postfix non-null assertion is a division: %j",
    (source) => {
      expect(lex(source).masked).toContain("y();");
    },
  );

  it("[RELEASE-010] a slash after a prefix `!` opens a regex", () => {
    expect(lex('if (!/"/.test(s)) y();').masked).toContain("y();");
    expect(lex('const b = !/"/.test(s); y();').masked).toContain("y();");
    expect(lex('function f() { return !/"/.test(s); } y();').masked).toContain(
      "y();",
    );
  });
});

describe("expression end [RELEASE-009]", () => {
  // Each row is a source and the text of its first expression: a line break inside a wrapped expression doesn't end it.
  const rows: Array<[string, string]> = [
    ["a in\n  b\nnext", "a in\n  b"],
    ["a\n  in b\nnext", "a\n  in b"],
    ["a instanceof\n  B\nnext", "a instanceof\n  B"],
    ["a\n  instanceof B\nnext", "a\n  instanceof B"],
    ["a >\n  b\nnext", "a >\n  b"],
    ["a\n  as T\nnext", "a\n  as T"],
    ["a\n  satisfies T\nnext", "a\n  satisfies T"],
    ["await\n  f()\nnext", "await\n  f()"],
    ["new\n  Foo()\nnext", "new\n  Foo()"],
    ["typeof\n  a\nnext", "typeof\n  a"],
    ["a.\n  b\nnext", "a.\n  b"],
    ["a\n  .b\nnext", "a\n  .b"],
    ["process\n  .env\nnext", "process\n  .env"],
    ["a ??\n  b\nnext", "a ??\n  b"],
    [
      `a\n  // ${"x".repeat(100)}\n  ? b\nnext`,
      `a\n  // ${"x".repeat(100)}\n  ? b`,
    ],
    ["a\n  ? b\n  : c\nnext", "a\n  ? b\n  : c"],
    ["f(\n  a,\n  b,\n)\nnext", "f(\n  a,\n  b,\n)"],
    ["a\nnext", "a"],
    ["i++\nnext", "i++"],
    ["a, b\nnext", "a"],
    ["a;\nnext", "a"],
  ];

  it.each(rows)(
    "[RELEASE-009] ends the expression in %j at the right place",
    (source, expected) => {
      expect(source.slice(0, expressionEnd(lex(source).masked, 0))).toBe(
        expected,
      );
    },
  );
});
