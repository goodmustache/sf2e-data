// SPDX-License-Identifier: Apache-2.0
// Tests for name resolution (GUARD-049).
import { describe, expect, it } from "vitest";
import {
  closing,
  functionHead,
  initializerStart,
  resolve,
  type Binding,
} from "../scope.mjs";
import { lex } from "../source.mjs";

/** What a use of `name` sees where `@` stands in `source`; the `@` is removed first. */
function seen(source: string, name: string): Binding | undefined {
  const at = source.indexOf("@");
  return resolve(lex(source.slice(0, at) + source.slice(at + 1)), name, at);
}

/** Longer than any window a look around a name has. */
const GAP = " ".repeat(300);

describe("brackets and heads [GUARD-049]", () => {
  it("[GUARD-049] returns the offset after the closing bracket, or the length", () => {
    expect(closing("a(b[c]{d})e", 1)).toBe(10);
    expect(closing("a(b", 1)).toBe(3);
  });

  it.each([
    ["(a) => a", { type: [4, 4], body: 6 }],
    ["(a) { }", { type: [4, 4], body: 4 }],
    ["(a): string => a", { type: [3, 11], body: 14 }],
    ["(a): (string | null) => a", { type: [3, 20], body: 23 }],
    ["(a): () => void {}", { type: [3, 15], body: 16 }],
    [`(a)${GAP}=> a`, { type: [303, 303], body: 305 }],
    ["(a) + 1", undefined],
    ["(a): string;", undefined],
  ])(
    "[GUARD-049] finds the return type and body after the parameters of %j",
    (source, expected) => {
      expect(functionHead(source, closing(source, 0))).toEqual(expected);
    },
  );

  it.each([
    ["x = 1", 4],
    ["x: Array<[a, b]> = 1", 19],
    ["x: () => void = f", 16],
    [`x${GAP}= 1`, 303],
    [`x =${GAP}\n1`, 304],
    [`x:${GAP}T${GAP}= 1`, 605],
    ["x;", undefined],
    ["x == 1", undefined],
    ["x => 1", undefined],
  ])("[GUARD-049] finds the initializer of %j", (source, expected) => {
    expect(initializerStart(source, 1)).toBe(expected);
  });
});

describe("resolve [GUARD-049]", () => {
  it("[GUARD-049] takes the innermost declaration, and its initializer's text", () => {
    const source = 'const a = "out"; { const a = "in"; @a; }';
    expect(seen(source, "a")).toMatchObject({ kind: "const", init: '"in"' });
    expect(seen('const a = "out"; { const a = "in"; } @a', "a")?.init).toBe(
      '"out"',
    );
  });

  it.each([
    ["const a = 1;\n@a", { kind: "const", init: "1" }],
    ["let a: number = f(x, y);\n@a", { kind: "let", init: "f(x, y)" }],
    [`const a =${GAP}\n1;\n@a`, { kind: "const", init: "1" }],
    ["const b = 1, a = 2;\n@a", { kind: "const" }],
    ["const a = 1;\nfunction f(a) { @a }", { kind: "parameter" }],
    ["const f = (a = 1) => @a;", { kind: "parameter" }],
    ["const f = a => @a;", { kind: "parameter" }],
    ["try {} catch (a) { @a }", { kind: "parameter" }],
    ["class C { constructor(private a: T) { @a } }", { kind: "parameter" }],
    ["function f({ k: a }) { @a }", { kind: "parameter" }],
    ["function f(...a) { @a }", { kind: "parameter" }],
    ["const { k: a } = o;\n@a", { kind: "const" }],
    ["const [b, ...a] = o;\n@a", { kind: "const" }],
    ["function f() { if (x) { var a; } @a }", { kind: "var" }],
    ['import a from "a";\n@a', { kind: "import" }],
    ['import * as a from "a";\n@a', { kind: "import" }],
    ["@a; function a() {}", { kind: "declaration" }],
    ["class a {}\n@a", { kind: "declaration" }],
    ["for (const a of b) { @a }", { kind: "const" }],
    ["for await (const a of b) { @a }", { kind: "const" }],
    ["function f() { try {} catch (e) { var a = 1; } @a }", { kind: "var" }],
    ["function f(a, b = @a) {}", { kind: "parameter" }],
  ])("[GUARD-049] sees the declaration in %j", (source, expected) => {
    expect(seen(source, "a")).toMatchObject(expected);
  });

  it.each([
    "@a",
    "{ const a = 1; }\n@a",
    "function f(a) {}\n@a",
    "for (const a of b) {}\n@a",
    "const a = 1; const a = 2;\n@a",
    "const o = { a: 1 };\n@a",
    "const { a: b } = o;\n@a",
    "o.a = 1;\n@a",
    "const a$ = 1, $a = 2;\n@a",
    "function f({ b = a }) { @a }",
    "const { b = a } = o;\n@a",
    "{ function a() {} }\n@a",
    "y => { var a = 1; };\n@a",
  ])("[GUARD-049] sees no single declaration in %j", (source) => {
    expect(seen(source, "a")).toBeUndefined();
  });

  // The parentheses of a type are no parameter list, nor is a conditional's branch.
  it.each([
    "let f: (a: T) => void = g(@a);",
    "class C { f: (a: T) => void = g(@a); }",
    "interface I { f: (a: T) => typeof @a }",
    "type F = (a: T) => typeof @a;",
    "function f(): (a: T) => typeof @a {}",
    "x = c ? (a) : b => @a;",
    "function f(x: Map<K, a>) { @a }",
  ])("[GUARD-049] sees the outer constant in %j", (source) => {
    expect(seen(`const a = 1;\n${source}`, "a")?.kind).toBe("const");
  });

  it("[GUARD-049] matches a name holding `$` whole, and no property of that name", () => {
    const source = "const $a$ = 1; o.$a$ = 2; const $a$b = 3;\n@$a$";
    expect(seen(source, "$a$")).toMatchObject({ kind: "const", init: "1" });
  });

  it("[GUARD-049] binds a name after a rest's `...`, but no property after a `.`", () => {
    expect(seen("const [...aa] = o; x.aa => 1;\n@aa", "aa")?.kind).toBe(
      "const",
    );
    expect(seen("const aa = 1; x.aa => @aa;", "aa")?.kind).toBe("const");
  });

  it("[GUARD-049] finds no declaration of the empty name", () => {
    expect(seen("const a = 1;\n@a", "")).toBeUndefined();
  });
});
