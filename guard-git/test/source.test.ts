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
    '[.../"/]; y("d");',
    'f(.../"/.exec(s)); y("d");',
    '[...await /"/]; y("d");',
    'p / /"/; y("d");',
    'p / /* c */ /"/; y("d");',
    'p / !/"/; y("d");',
    '/"/ / /"/; y("d");',
    'for await (const a of b) /"/.test(s); y("d");',
    'for /* c */ await\n(const a of b) /"/.test(s); y("d");',
    'if (ok) !/"/.test(s); y("d");',
    'while (ok) !/"/.test(s); y("d");',
    'for (const a of b) !/"/.test(s); y("d");',
    'for await (const a of b) !/"/.test(s); y("d");',
    'with (o) ! /"/.test(s); y("d");',
    'a\n!/"/.test(s); y("d");',
    'f(a)\r\n  ! /"/.test(s); y("d");',
    'a[0] /* c */\n!!/"/.test(s); y("d");',
    'a = b!\n!/"/.test(s); y("d");',
    'a\r!/"/.test(s); y("d");',
    'while (ok) { break\n/"/.test(s); y("d"); }',
    'while (ok) { continue\n/"/.test(s); y("d"); }',
    'debugger\n/"/.test(s); y("d");',
    'function f() { return\u00a0/"/.test(s); } y("d");',
    'function f() { \u00a0return /"/.test(s); } y("d");',
    'function f() { if (a) b(); else\u00a0return /"/.test(s); } y("d");',
    'a = !!/"/.test(s); y("d");',
  ])(
    "[GUARD-048] the last slashes before the call open a regex in %j",
    (source) => {
      expect(lex(source).masked).toBe(
        source
          .replace("/* c */", "       ")
          .replaceAll('/"/', "/ /")
          .replace('"d"', '" "'),
      );
    },
  );

  it.each([
    'i++ / 2; c("d") / 1;',
    'i-- / 2; c("d") / 1;',
    'x.if(a) / 2; c("d") / 1;',
    'x.if(a)! / 2; c("d") / 1;',
    'this.#if(a) / 2; c("d") / 1;',
    'await (a) / 2; c("d") / 1;',
    'o.for.await (a) / 2; c("d") / 1;',
    'o.for\nawait (a) / 2; c("d") / 1;',
    'o.default / 2; c("d") / 1;',
    'o\n  . default / 2; c("d") / 1;',
    'o?.in / 2; c("d") / 1;',
    '1. / 2; c("d") / 1;',
    '1..in / 2; c("d") / 1;',
    'this.#in / 2; c("d") / 1;',
    'o.default! / 2; c("d") / 1;',
    'this.#in! / 2; c("d") / 1;',
    'o.break / 2; c("d") / 1;',
    'é / 2; c("d") / 1;',
    'é! / 2; c("d") / 1;',
    'éin / 2; c("d") / 1;',
    '\u{1d49c}! / 2; c("d") / 1;',
    '\u{1d49c}in / 2; c("d") / 1;',
    'a\u{1d49c}in! / 2; c("d") / 1;',
    'éif(a) / 2; c("d") / 1;',
    'a!! / 2; c("d") / 1;',
    'a ! ! / 2; c("d") / 1;',
    '" "! / 2; c("d") / 1;',
    "' '! / 2; c(\"d\") / 1;",
    '` `! / 2; c("d") / 1;',
    '/ /! / 2; c("d") / 1;',
    'a!\n/ 2; c("d") / 1;',
    '/ / / 2; c("d") / 1;',
    '/ /\n  / 2; c("d") / 1;',
    '/ /g / 2; c("d") / 1;',
    '/ /.exec(s) / 2; c("d") / 1;',
  ])("[GUARD-048] a slash divides in %j", (source) => {
    expect(lex(source).masked).toBe(source.replace('"d"', '" "'));
  });

  it.each([
    ["#!/usr/bin/env bun\ny();", "#!/   /bin/env bun\ny();"],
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
    ["a\n  as T\nnext", "a"],
    ["a\n  satisfies T\nnext", "a"],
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
      ..."=+-*/%&|^<>~?:.".split(""),
      "as",
      "satisfies",
      "in",
      "instanceof",
      "typeof",
      "await",
      "delete",
      "void",
      "new",
    ].map((end): [string, string] => [`a ${end}\n  b\nnext`, `a ${end}\n  b`]),
    // So does a line before one that starts with one of these.
    ...[...".?:=&|*%^+-/<>([`".split(""), "!=", "!==", "in", "instanceof"].map(
      (start): [string, string] => {
        const close = { "(": ")", "[": "]", "`": "`" }[start] ?? "";
        const text = `a\n  ${start} b${close}`;
        return [`${text}\nnext`, text];
      },
    ),
    ...["...", "++", "--", "!", "as", "satisfies", "inner"].map(
      (start): [string, string] => [`a\n  ${start} b\nnext`, "a"],
    ),
    // A postfix `!` completes a value, a prefix one asks for it.
    ["a!\nnext", "a!"],
    ["!\n  a\nnext", "!\n  a"],
    ["a.delete\nnext", "a.delete"],
    ["...typeof\n  a\nnext", "...typeof\n  a"],
    // Words that are operators only after a value.
    ...["as", "satisfies", "is", "extends"].flatMap(
      (word): [string, string][] => [
        [`a = ${word}\nnext`, `a = ${word}`],
        [`${word}\nnext`, word],
        [`a ${word}\n  b\nnext`, `a ${word}\n  b`],
      ],
    ),
    // Before the first token, only an operator after a value goes on.
    ["\na", ""],
    ["\n(a)", ""],
    ["\n[a]", ""],
    ["\n`a`", ""],
    ["\n/a/", ""],
    ["\n...a", ""],
    ["\n++a", ""],
    // There, `++` and `--` complete it.
    ["++\nnext", "++"],
    ["--\n(a)", "--\n(a)"],
    ['\n  === "a"\nnext', '\n  === "a"'],
    ...[...".?:=&|*%^+-/<>".split(""), "!=", "in", "instanceof"].map(
      (start): [string, string] => [`\n  ${start} b\nnext`, `\n  ${start} b`],
    ),
    ["\n--a", ""],
    ["\nin$ = 2", ""],
    ["\ninner", ""],
    // A `return` and the like take no value from the next line.
    ...["return", "throw", "yield", "break", "continue"].flatMap(
      (word): [string, string][] => [
        [`${word}\n(a)`, word],
        [`${word} b\nnext`, `${word} b`],
      ],
    ),
    // An arrow function's block ends it, a function expression's is a value.
    ["(b) => { g(b) }\n(a)", "(b) => { g(b) }"],
    ["(b) => { g(b) }\n[a]", "(b) => { g(b) }"],
    ["(b) => { g(b) }\n`a`", "(b) => { g(b) }"],
    ["(b) => { g(b) }\n/a/.b", "(b) => { g(b) }"],
    ["c ? (b) => { g(b) }\n  : d\nnext", "c ? (b) => { g(b) }\n  : d"],
    ["function () {}\n(a)", "function () {}\n(a)"],
    ["function f(): T\n{}, a", "function f(): T\n{}"],
    ["class implements I, J {}, a", "class implements I, J {}"],
    // Templates.
    ["`a\n${b}\nc`, d", "`a\n${b}\nc`"],
    ["`a\n${`b\n${c}`}\n`.d\nnext", "`a\n${`b\n${c}`}\n`.d"],
    // Type arguments.
    ["new Map<K, V>(), a", "new Map<K, V>()"],
    ["f<K, V>`b`, a", "f<K, V>`b`"],
    ["f<K, V>\nnext", "f<K, V>"],
    ["f<K, V>.b, a", "f<K, V>.b"],
    ["b as Record<K, V>[], a", "b as Record<K, V>[]"],
    ["(b): Map<K, V> => c, a", "(b): Map<K, V> => c"],
    ["(b): Map<K, V>=> c, a", "(b): Map<K, V>=> c"],
    ["class extends B<K, V> {}, a", "class extends B<K, V> {}"],
    ["(<K, V>b), a", "(<K, V>b)"],
    ["return <K, V = K>(b: K) => b, a", "return <K, V = K>(b: K) => b"],
    ["return /b/\nnext", "return /b/"],
    ["yield /b/\nnext", "yield /b/"],
    ["b || <K, V = K>(c: K) => c, a", "b || <K, V = K>(c: K) => c"],
    ["c ? <K, V>b : d, a", "c ? <K, V>b : d"],
    ...[
      "in",
      "instanceof",
      "as",
      "satisfies",
      "is",
      "extends",
      "implements",
      "of",
      "!=",
      "===",
      "||",
    ].map((after): [string, string] => [
      `b as M<K, V> ${after} c, a`,
      `b as M<K, V> ${after} c`,
    ]),
    // Comparisons.
    ...["d", "é", "1", ".5", "'d'", '"d"', "+d", "-d", "!d", "~d"].map(
      (after): [string, string] => [`a < b, c > ${after}`, "a < b"],
    ),
    ["a < b, c >= d", "a < b"],
    ["a < b, c >> d", "a < b"],
    ["a < b, c > inner", "a < b"],
    ...["|| c", "&& c", "|| c || d", "| -c", "| --c", "| new C"].map(
      (rest): [string, string] => [
        `a < b ${rest} >\n  d\nnext`,
        `a < b ${rest} >\n  d`,
      ],
    ),
    [
      "f<\n  | b\n  | -1\n  | (new () => c)\n>\nnext",
      "f<\n  | b\n  | -1\n  | (new () => c)\n>",
    ],
    ...["class", "function", "new", "return", "keyof"].map(
      (name): [string, string] => [
        `f<typeof a.${name}, K>\nnext`,
        `f<typeof a.${name}, K>`,
      ],
    ),
    // Only a name, or an import, has members in a type.
    ...["b[0].c", "'b'.c", "`b`.c", "b<c>.d"].map((value): [string, string] => [
      `a < ${value} >\n  d\nnext`,
      `a < ${value} >\n  d`,
    ]),
    [
      "f<b.c.d, 1.5, typeof import('b').c>\nnext",
      "f<b.c.d, 1.5, typeof import('b').c>",
    ],
    ["a = x<y, z>as$", "a = x<y"],
    ["a = x<y, z>$b", "a = x<y"],
    // A bracket or `;` ends the search for a `<`'s partner.
    ...[")", "]", "}", ";"].flatMap((end): [string, string][] => [
      [`a < b < c${end} d >> (1)`, "a < b < c"],
      [`function f(): A<b${end} c`, "function f(): A<b"],
    ]),
    ["(b) => (c)\n/ 2", "(b) => (c)\n/ 2"],
    ["`a`\n!b", "`a`"],
    ["a\nin$ = 2", "a"],
    // A regex's flags are part of it.
    ["/a/is\nnext", "/a/is"],
    ["return /a/is\nnext", "return /a/is"],
  ];

  // Masked text, as `lex` gives it once it reads the regex after a division.
  const divisions: [string, string][] = [
    ["i / / /\nnext", "i / / /"],
    ["i / / /g / 2\nnext", "i / / /g / 2"],
    ["f() / / /\nnext", "f() / / /"],
    ["i! / / /\nnext", "i! / / /"],
    ["/ / / 2\nnext", "/ / / 2"],
    ["/ / / / /\nnext", "/ / / / /"],
    ["i = / /\nnext", "i = / /"],
    ["\n/\n/ /\nnext", "\n/\n/ /"],
    ["i\n/\n/ /\nnext", "i\n/\n/ /"],
  ];

  it.each(rows)(
    "[GUARD-049] ends the expression in %j at the right place",
    (source, expected) => {
      expect(source.slice(0, expressionEnd(lex(source).masked, 0))).toBe(
        expected,
      );
    },
  );

  it.each(divisions)(
    "[GUARD-049] tells the divisions from the regexes in the masked text %j",
    (masked, expected) => {
      expect(masked.slice(0, expressionEnd(masked, 0))).toBe(expected);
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
