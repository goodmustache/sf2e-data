// SPDX-License-Identifier: Apache-2.0
// Tests for the source tokenizer (GUARD-048) and the end of an expression (GUARD-049).
import { describe, expect, it } from "vitest";
import { expressionEnd } from "../scope.mjs";
import { callArgs, lex, splitTop } from "../source.mjs";
describe("source tokenizer [GUARD-048]", () => {
  it("[GUARD-048] keeps offsets and lines while comments and literal contents are blanked", () => {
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

  it("[GUARD-048] keeps offsets past characters outside the Basic Multilingual Plane", () => {
    const source = 'a("😀", `😀${b}😀`, /😀/u); // 😀\n/* 😀 */ c("d");';
    const { stripped, masked } = lex(source);
    expect(stripped).toBe(
      source.replace(/\/\/.*|\/\*.*?\*\//g, (m) => " ".repeat(m.length)),
    );
    expect(masked).toHaveLength(source.length);
    expect(masked.slice(source.indexOf('c("d")'))).toBe('c(" ");');
  });

  it("[GUARD-048] a line comment that mentions a block comment opener hides nothing after it", () => {
    expect(lex("// workflows/*.yml\ncode();\n").masked).toContain("code();");
  });

  it("[GUARD-048] a quote inside a regex literal or a comment does not start a string", () => {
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
    "[GUARD-048] a slash after the parenthesis of if, while, for or with, or after default, opens a regex %j",
    (source) => {
      expect(lex(source).masked, source).toContain("y();");
    },
  );

  it.each([
    'const q = (a) / 2; const s = "a"; y();',
    "const q = f(x) / 2 / 3; y();",
  ])(
    "[GUARD-048] a slash after the parenthesis of a call or a group is a division %j",
    (source) => {
      expect(lex(source).masked, source).toContain("y();");
      expect(lex(source).masked, source).toContain(" / 2");
    },
  );

  it.each([
    "const n = a.length! / 2; y(); const k = 1 / 2;",
    "const n = (a)! / 2; y(); const k = 1 / 2;",
    "const n = a[0]! / 2; y(); const k = 1 / 2;",
  ])(
    "[GUARD-048] a slash after a postfix non-null assertion is a division %j",
    (source) => {
      expect(lex(source).masked, source).toContain("y();");
    },
  );

  it("[GUARD-048] a slash after a prefix `!` starts a regex", () => {
    expect(lex('if (!/"/.test(s)) y();').masked).toContain("y();");
    expect(lex('const b = !/"/.test(s); y();').masked).toContain("y();");
    expect(lex('function f() { return !/"/.test(s); } y();').masked).toContain(
      "y();",
    );
  });
  it.each([
    "typeof",
    "case",
    "in",
    "of",
    "delete",
    "void",
    "throw",
    "new",
    "else",
    "do",
    "instanceof",
    "yield",
    "await",
    "return",
    "default",
    ..."(,=:[!&|?{};+-*%<>~^".split(""),
  ])("[GUARD-048] a slash after %j opens a regex", (before) => {
    expect(lex(before + ' /"/; y();').masked).toContain("y();");
  });

  it.each([
    'i++ / 2; c("d") / 1;',
    'i-- / 2; c("d") / 1;',
    'x.if(a) / 2; c("d") / 1;',
  ])("[GUARD-048] a slash divides in %j", (source) => {
    expect(lex(source).masked).toBe(source.replace('"d"', '" "'));
  });

  it.each([
    ["x = 'a\ny();", "x = ' \ny();"],
    ["a = /b\ny();", "a = /b\ny();"],
    ["a /* b c", "a       "],
    ["// a\r\ny();", "    \r\ny();"],
    [
      "\u0060\u0024{{ a: 1 }.a}b\u0060; y();",
      "\u0060\u0024{{ a: 1 }.a} \u0060; y();",
    ],
    ['"a\\"b"; y();', '"    "; y();'],
  ])("[GUARD-048] masks %j", (source, expected) => {
    expect(lex(source).masked).toBe(expected);
  });
});

describe("expression end [GUARD-049]", () => {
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
    ["a) + b", "a"],
    ["a--\nnext", "a--"],
    // A line that ends in one of these goes on.
    ...[
      "=>",
      ..."=+-*/%&|^<>!~?:.".split(""),
      "in",
      "instanceof",
      "typeof",
      "await",
      "void",
      "new",
    ].map((end): [string, string] => [`a ${end}\n  b\nnext`, `a ${end}\n  b`]),
    // So does a line before one that starts with one of these.
    ...[...".?:=&|*%^+-".split(""), "in", "instanceof", "as", "satisfies"].map(
      (start): [string, string] => [`a\n  ${start} b\nnext`, `a\n  ${start} b`],
    ),
    ...["!==", "<", ">", "/", "...", "++", "--"].map(
      (start): [string, string] => [`a\n  ${start} b\nnext`, "a"],
    ),
    ["a as\n  T\nnext", "a as"],
    ["delete\n  a\nnext", "delete"],
  ];

  it.each(rows)(
    "[GUARD-049] ends the expression in %j at the right place",
    (source, expected) => {
      expect(source.slice(0, expressionEnd(lex(source).masked, 0))).toBe(
        expected,
      );
    },
  );
});

describe("calls and top-level parts [GUARD-048]", () => {
  it("[GUARD-048] splits a call at its own commas, with each argument's text, mask and offset", () => {
    const source = 'f( a, "b,c" /* d */, g(1, 2), [3, 4], );';
    expect(callArgs(lex(source), 1)).toEqual([
      { text: "a", masked: "a", start: 3 },
      { text: '"b,c"', masked: '"   "', start: 6 },
      { text: "g(1, 2)", masked: "g(1, 2)", start: 21 },
      { text: "[3, 4]", masked: "[3, 4]", start: 30 },
    ]);
  });

  it("[GUARD-048] takes the rest of the source for an unbalanced call", () => {
    expect(callArgs(lex("f(a, b"), 1).map(({ text }) => text)).toEqual([
      "a",
      "b",
    ]);
  });

  it("[GUARD-048] returns the ranges between the commas outside brackets", () => {
    const text = "a, (b, c), {d, e}";
    expect(splitTop(text).map(([a, b]) => text.slice(a, b))).toEqual([
      "a",
      " (b, c)",
      " {d, e}",
    ]);
  });
});
