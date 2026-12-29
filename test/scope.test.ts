// SPDX-License-Identifier: Apache-2.0
// Tests for name resolution (GUARD-049).
import { describe, expect, it } from "vitest";
import {
  arrowEnd,
  closing,
  expressionEnd,
  functionHead,
  initializerStart,
  resolve,
  statementEnd,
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
const LONG = "T".repeat(300);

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
    [`(a):${GAP}() ${GAP}=> void${GAP}{}`, { type: [3, 614], body: 914 }],
    [`(a): ${LONG} => a`, { type: [3, 305], body: 308 }],
    ["(a) + 1", undefined],
    ["(a): string;", undefined],
    ["(a): return {}", undefined],
    ["(): A<B> => c", { type: [2, 8], body: 11 }],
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
    ["x: é = 1", 7],
    ["x: (T), a = 1", undefined],
    [`x${GAP}= 1`, 303],
    [`x =${GAP}\n1`, 304],
    [`x:${GAP}T${GAP}= 1`, 605],
    ["x;", undefined],
    ["x == 1", undefined],
    ["x => 1", undefined],
  ])("[GUARD-049] finds the initializer of %j", (source, expected) => {
    expect(initializerStart(source, 1)).toBe(expected);
  });

  it.each([
    ["a)", 0, 1],
    ["a]", 0, 1],
    ["a}", 0, 1],
    ["e=\nf", 2, 2],
  ])(
    "[GUARD-049] finds the end of the expression in %j from %i",
    (source, start, expected) => {
      expect(expressionEnd(source, start)).toBe(expected);
    },
  );
});

describe("bodies and statements [GUARD-049]", () => {
  // The body starts after the first `=>`.
  it.each([
    ["(a) => a, b", " a"],
    ["(a) => { a }\n(b)", " { a }"],
    ["(a) =>\n  a\nb", "\n  a"],
    ["c ? (a) => 2 : a", " 2 "],
    ["c ? (a) => 2\n  : a", " 2\n  "],
    ["c ? (a) => { a } : a", " { a }"],
    ["c ? d ? (a) => 1 : a : a", " 1 "],
    ["c ? d ? 1 : (a) => 2 : a", " 2 "],
    ["c ? (a) => (a ? 1 : 2) : a", " (a ? 1 : 2) "],
    ["c ? (a) => a ? 1 : 2 : a", " a ? 1 : 2 "],
    ["c ? (a) => a ?? b?.c : a", " a ?? b?.c "],
    ["c ? (a) => (b): T => b : a", " (b): T => b "],
    ["c ? (a): T => (b): Map<K, V> => b : a", " (b): Map<K, V> => b "],
    ["c ? 1 : (a) => a, b", " a"],
    ["(a) => new Map<K, V>(a), b", " new Map<K, V>(a)"],
    ["(a) => `\n${a}\n`, b", " `\n${a}\n`"],
    ["c ? (a) => class implements I, J {} : a", " class implements I, J {} "],
    [
      "c ? (a) => b ? class implements I, J {} : 1 : a",
      " b ? class implements I, J {} : 1 ",
    ],
    // After a parenthesised return type, a class or function is the body.
    [
      "(a) => (b): (A | B) => class { c = a }",
      " (b): (A | B) => class { c = a }",
    ],
    [
      "(a) => (b): (A | B) => function () { a }",
      " (b): (A | B) => function () { a }",
    ],
    ["(a) => (b): `a${`b`}` => a, c", " (b): `a${`b`}` => a"],
  ])("[GUARD-049] ends the arrow function's body in %j", (source, body) => {
    const from = source.indexOf("=>") + 2;
    expect(source.slice(from, arrowEnd(lex(source), from))).toBe(body);
  });

  it.each([
    "{ a; }",
    ";",
    "a;",
    "a",
    "a, b;",
    "a\n  , b;",
    "a,\n  b",
    "a\n;",
    "f<K, V>(a), b;",
    "return",
    "return a;",
    "if (a) b;",
    "if (a)\n  b;",
    "if (a) { b }",
    "if (a) b;\nelse c;",
    "if (a) b\nelse c",
    "if (a) { b } else { c }",
    "if (a) b; else if (c) d; else e;",
    "if (a) if (b) c; else d; else e;",
    "if (a) for (const b of c) if (d) e; else f; else g;",
    "for (;;) a;",
    "for (const a of b) for (const c of a) c;",
    "for await (const a of b) { a }",
    "while (a) b;",
    "while (a)\n  b;",
    "with (a)\n  b;",
    "for await (const a of b)\n  a;",
    "elsewhile (a)",
    "iffy (a)",
    "with (a) b;",
    "do a; while (b);",
    "do a\nwhile (b)",
    "do { a } while (b);",
    "do do a; while (b); while (c);",
    "do if (a) b; else c; while (d);",
    "if (a) do b; while (c); else d;",
    "switch (a) { case b: c; }",
    "try { a } catch { b }",
    "try { a } catch (b) { c } finally { d }",
    "try { a } finally { b }",
    "a: for (;;) b;",
    "a:\nb: { c }",
    "a ? b : c;",
    "/a/.test(b);",
  ])("[GUARD-049] ends the statement %j before the next one", (statement) => {
    for (const lead of ["", " ", "\n  "])
      for (const next of ["\nnext;", "\n{ next }", " }", ""]) {
        const source = lead + statement + next;
        // An expression runs up to the bracket that ends it, the space before it included.
        expect(
          source.slice(0, statementEnd(lex(source), 0)).replace(/ $/, ""),
        ).toBe(lead + statement);
      }
  });

  it.each([
    "{ a }",
    "a: { b }",
    "if (a) { b }",
    "switch (a) { case b: c; }",
    "try { a } catch (b) { c }",
    "try { a } catch { b } finally { c }",
  ])("[GUARD-049] ends the statement %j at its block", (statement) => {
    expect(statementEnd(lex(`${statement}\n(next)`), 0)).toBe(statement.length);
  });

  it.each(["A<B<C>>", "A<() => void>", "<T=[]>() => void"])(
    "[GUARD-049] finds the initializer after the type %j",
    (type) => {
      const source = `: ${type} = 1`;
      expect(initializerStart(source, 0)).toBe(source.length - 1);
    },
  );

  it("[GUARD-049] gives an unfinished statement a place to end", () => {
    for (const source of [
      "",
      "if",
      "if (a)",
      "if (a) b; else",
      "do",
      "do a;",
      "do a; b",
      "for",
      "switch (a)",
      "try",
      "try { a",
      "try { a } catch",
      "a:",
      "a,",
    ]) {
      const end = statementEnd(lex(source), 0);
      expect(end).toBeGreaterThanOrEqual(0);
      expect(end).toBeLessThanOrEqual(source.length);
    }
  });

  it("[GUARD-049] finds an end in time linear in the statement's length", () => {
    const n = 50_000;
    const start = performance.now();
    for (const statement of [
      "if (a) b; else ".repeat(n) + "c;",
      "if (a) ".repeat(n) + "c;",
      "do ".repeat(n) + "a;" + " while (b);".repeat(n),
      "a: ".repeat(n) + "b;",
      "a, ".repeat(n) + "b;",
      "for (;;) ".repeat(n) + "b;",
    ])
      expect(statementEnd(lex(`${statement}\nnext`), 0)).toBe(statement.length);
    const arrows = "a => ".repeat(n) + "a";
    expect(arrowEnd(lex(`${arrows}, b`), 4)).toBe(arrows.length);
    expect(performance.now() - start).toBeLessThan(5_000);
  });
});

describe("resolve [GUARD-049]", () => {
  // The use is in the body.
  it.each([
    "f((a) => new Map<K, V>(@a));",
    "f((a) => `\n${@a}`);",
    "f((a) => `\n${b}\n` + @a);",
    "f((a) => b\n  (@a));",
    "f((a) => b as Record<K, V>[] + @a);",
    "f(c ? (a) => b ? 1 : @a : 2);",
    "f(c ? (a) => (b): T => @a : 2);",
    "for (const a of b)\n  if (c)\n    @a;",
    "for (const a of b) if (c) d; else @a;",
    "for (const a of b) if (c) d; else if (e) f;\n  else @a;",
    "for (const a of b) c, @a;",
    "for (const a of b) c<K, V>(d), @a;",
    "for (const a of b) do c; while (@a);",
    "for (const a of b) try { c } catch { d } finally { @a }",
    "for (const a of b) c: @a;",
    "for (const a of b) for (const d of e) while (f) @a;",
    "for (const a of b) switch (c) { default: @a }",
  ])("[GUARD-049] sees the name of the body in %j", (source) => {
    expect(seen(`let a = 1;\n${source}`, "a")?.kind).toMatch(
      /^(?:parameter|const)$/,
    );
  });

  // The use is just after it.
  it.each([
    "f(c ? (a) => 2 : @a);",
    "f(c ? a => 2 : @a);",
    "f(c ? (a) => (b): T => b : @a);",
    "f(c ? d ? (a) => 1 : @a : 2);",
    "f(c ? d ? 1 : (a) => 2 : @a);",
    "f((a) => a < b, c > @a);",
    "f((a) => b, c >= @a);",
    "f = (a) => { g(a) }\n(@a)",
    "f = (a) => { g(a) }\n[@a]",
    "f = (a) => `\n${a}`\n@a",
    "for (const a of b) c, d;\n@a",
    "for (const a of b) if (c) d;\n@a",
    "for (const a of b) if (c) d; else e;\n@a",
    "for (const a of b) if (c) { d } else { e }\n@a",
    "for (const a of b) do c; while (d)\n@a",
    "for (const a of b) try { c } catch { d }\n@a",
    "for (const a of b) c: d;\n@a",
    "for (const a of b) for (const d of e) f;\n@a",
    "for (const a of b) switch (c) { default: d }\n@a",
    "for (const a of b);\n@a",
  ])("[GUARD-049] sees past the body in %j", (source) => {
    expect(seen(`let a = 1;\n${source}`, "a")?.kind).toBe("let");
  });

  it.each([
    "new Map<K, V>()",
    "new Map<K, V>([\n  [k, v],\n])",
    "{} as Record<K, V>",
    "`p\n${q}\nr`",
    "`p\n${`s\n${q}`}\n${r}`.t",
    "(b): Map<K, V> => b",
    "class extends B<K, V> {}",
    "p\n  [q]",
    "b < c",
  ])("[GUARD-049] gives the whole initializer %j", (init) => {
    for (const after of [";", ", b = 2;", "\nnext;"])
      expect(seen(`const a = ${init}${after}\n@a`, "a")?.init).toBe(init);
  });

  it("[GUARD-049] tells comparisons from type arguments in elements and conditionals", () => {
    const outer = "const a = 1;\n";
    expect(
      seen(`${outer}function f(b = c < d, a = e, g = h > i) { @a }`, "a")?.kind,
    ).toBe("parameter");
    expect(seen(`${outer}function f(b = c < d, a > e) { @a }`, "a")?.kind).toBe(
      "parameter",
    );
    expect(seen(`${outer}{ let x = p < q, a > r; @a }`, "a")?.kind).toBe("let");
  });

  it("[GUARD-049] takes the innermost declaration, and its initializer's text", () => {
    const source = 'const a = "out"; { const a = "in"; @a; }';
    expect(seen(source, "a")).toMatchObject({ kind: "const", init: '"in"' });
    expect(seen('const a = "out"; { const a = "in"; } @a', "a")?.init).toBe(
      '"out"',
    );
  });

  it("[GUARD-049] gives no initializer for a pattern's name or a later declarator", () => {
    for (const source of ["const [a = 1] = o;", "const b = 1, a = 2;"])
      expect(seen(`${source}@a`, "a")).toEqual({
        kind: "const",
        scope: [0, source.length + 1],
      });
  });

  it("[GUARD-049] sees a parameter named as a modifier", () => {
    expect(seen("function f(public = 1) { @public }", "public")?.kind).toBe(
      "parameter",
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
    ["const a = y++ \nz;\n@a", { kind: "const", init: "y++" }],
    ["const a: p<d<[]>> = {};\n@a", { kind: "const", init: "{}" }],
    ["p.as\nconst a = 1; @a", { kind: "const" }],
    ["pas\nconst a = 1; @a", { kind: "const" }],
    ["class C { constructor(public a) { @a } }", { kind: "parameter" }],
    ["class C { constructor(protected a) { @a } }", { kind: "parameter" }],
    ["class C { constructor(override a) { @a } }", { kind: "parameter" }],
    ["function f(... a) { @a }", { kind: "parameter" }],
    ["function f(b = p < q < r, a) { c >> @a; }", { kind: "parameter" }],
    ["o = { class() { l: a => @a } }", { kind: "parameter" }],
    ["p.interface\n{ f(a => @a) }", { kind: "parameter" }],
    ["class C { m() { l: a => @a } }", { kind: "parameter" }],
    ["class C { p = c ? q : a => @a; }", { kind: "parameter" }],
    ["let type\nfoo\n;(a) => @a", { kind: "parameter" }],
    ["p.catch(e)\n{ var a = 1; }\n@a", { kind: "var" }],
    ["p.static\n{ var a = 1; }\n@a", { kind: "var" }],
    ["pstatic\n{ var a = 1; }\n@a", { kind: "var" }],
    ["function f(a): asserts a is T { @a }", { kind: "parameter" }],
    ["function f(a): a is T { @a }", { kind: "parameter" }],
    ["class C { notif(a) { @a } }", { kind: "parameter" }],
    ["interface\nb = { f: a => @a, g: (a) => 1 };", { kind: "parameter" }],
    ["interface\nb: { f((a) => @a) }", { kind: "parameter" }],
    ["interface\nb;\n{ f((a) => @a) }", { kind: "parameter" }],
    ["{ interface\nb }\n{ f((a) => @a) }", { kind: "parameter" }],
    ["if (interface in b) { f((a) => @a) }", { kind: "parameter" }],
    ["p[interface in b]\n{ f((a) => @a) }", { kind: "parameter" }],
    ["function f(b?, c = (a): T => @a) {}", { kind: "parameter" }],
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
    "if(a){}@a",
    "if(@a){}t;",
    "switch (a) { default: @a }",
    "while (a) { @a }",
    "with (a) { @a }",
    "p.if(a)\n{ @a }",
    "$a => @a;",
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
    "function f(b: new <T, a = T>(x: T) => a) { @a }",
    "function f(b?: new <T, a = T>(x: T) => a) { @a }",
    "const f = (): a => @a;",
    "x = c ? a => { } : @a;",
    "p.for(function a() {}) || @a;",
    "type F<T> = (a: T) => typeof @a;",
    "x = class { p: (a: T) => typeof @a; };",
    "class C<T = D> { p: (a: T) => typeof @a; }",
    "class C { #p: (a: T) => typeof @a; }",
    "class C { p!: (a: T) => typeof @a; }",
    "class C { b = 1\n p: (a: T) => typeof @a; }",
    "class C { b = 1 \n p: (a: T) => typeof @a; }",
    "class C { m() {} p: (a: T) => typeof @a; }",
    "class C { x = 1; public static override readonly p: (a: T) => typeof @a; }",
    "class C { x = 1; private declare p: (a: T) => typeof @a; }",
    "class C { x = 1; protected abstract p: (a: T) => typeof @a; }",
    "class C { x = 1; static accessor p: (a: T) => typeof @a; }",
    "class C extends f({}) { p: (a: T) => typeof @a; }",
    "class C extends b[{ c: 1 }.c] { p: (a: T) => typeof @a; }",
    "function f(b = class<T = A, a = B> {}) { @a }",
    "function f(b = class C<T = A, a = B> {}) { @a }",
    "function f(b = class p$q$r$s$t<T = A, a = B> {}) { @a }",
    "function f(b = function<T = A, a = B>() {}) { @a }",
    "function f(b = function g<T = A, a = B>() {}) { @a }",
    "function f(b = function*<T = A, a = B>() {}) { @a }",
    "function f(b = function *<T = A, a = B>() {}) { @a }",
    "function f(b = function* g<T = A, a = B>() {}) { @a }",
    "function f(b = async<T = A, a = B>() => 1) { @a }",
    "class C { n = i++\n  p: (a: T) => void = () => { @a } }",
    "class C { n = i--\n  p: (a: T) => void = () => { @a } }",
    "class C { xcatch(e) { var a = 1; } }\n@a",
    "const h = c ? f(@a) : (X) ? class extends p { } : q;",
    "const h = c ? f<K, V>(a, @a) : (b) => 1;",
    "const h = c?(n) => g(@a):() => 1;",
    "const h = c?.5 * f(@a):() => 1;",
    "class C extends mixin(a) { m() { @a } }",
    "class C extends (a) { m() { @a } }",
    "const C = class extends mixin(a)<T> { m() { @a } };",
    "class C { catch(e) { var a = 2; } }\n@a",
    "switch (x) { case f(@a): b => 1; }",
    "switch (x) { case f(@a): var { b } = o; }",
    "switch (x) { case f(@a): let { b } = o; }",
    "switch (x) { case f(@a): const { b } = o; }",
    "{ let aπ = 2, πa = 3; @a }",
    "{ let a𝑥 = 2, 𝑥a = 3; @a }",
    "function f(aé) { @a }",
    "πa => @a;",
    "𝑥a => @a;",
    "$a => @a;",
    "function mycatch(b) { var a = 2; } @a",
    "const h = c ? (@a): (n) => e?.5:1;",
  ])("[GUARD-049] sees the outer constant in %j", (source) => {
    expect(seen(`const a = 1;\n${source}`, "a")?.kind).toBe("const");
  });

  // What stands before the arrow or the body looks like a type's end, or like a statement's word.
  it.each([
    "const h = c ? f() : d ? a => @a : b;",
    "const h = c ? f() : d ? (a) => @a : b;",
    "const h = c ? new Map<K, V>(p) : a => @a;",
    "const h = c ? f<K, V>(p) : (a) => @a;",
    "const h = c ? (a): T => @a + f<K, V>(p) : q;",
    "const h = c?(n):a => @a;",
    "const h = c ? f(p) : a => (b): U => @a;",
    "const h = c ? o[k](p)(q) : a => (b): U => @a;",
    "const h = c ? (p): T => (q) : a => @a;",
    "const h = c ? async (a): T => (b): U => @a : q;",
    "do (a): T => @a; while (c)",
    "if (c) p; else (a): T => @a;",
    "throw (a): T => @a;",
    "const h = c ? d ? o[k](p): a => @a : 2 : 3;",
    "const h = c ? d ? f (p): a => @a : 2 : 3;",
    "const h = c ? d ? $(p): a => @a : 2 : 3;",
    "const h = d ?? (a): T => @a;",
    "const h = d?.p + (a): T => @a;",
    "const h = c ? (p) : d ? (a) => @a : 1;",
    "export default (a): T => @a;",
    "function f() { return (a): T => @a; }",
    "function* f() { yield (a): T => @a; }",
    "for (const f of (a): T => @a) {}",
    "for (const f in (a): T => @a) {}",
    "const h = c ? d ? k in (p): a => @a : 2 : 3;",
    "const h = c ? d ? of(p): a => @a : 2 : 3;",
    "const h = c?(n):a=>{ @a };",
    "const h = c?.5 * f(p):a => @a;",
    "const h = c?.f(p) ? q : a => @a;",
    "class C { m?(a): T { @a } }",
    "class C { l?() { } m(a): T { @a } }",
    "class C { p = c ?\n  d : a => @a; }",
    "class C { p = c && c ||\n  d ? q :\n  d ? r : a => @a; }",
    "class C { p = c ? d ? 1 :\n  q : (a) => @a; }",
    "class C { p = c ? q =\n  q : (a) => @a; }",
    "class C { p = c ? 1 +\n  q : (a) => @a; }",
    "class C { p = c ? 1 -\n  q : (a) => @a; }",
    "class C { p = c ? 1 *\n  q : (a) => @a; }",
    "class C { p = c ? 1 %\n  q : (a) => @a; }",
    "class C { p = c ? 1 &\n  q : (a) => @a; }",
    "class C { p = c ? 1 ^\n  q : (a) => @a; }",
    "class C { p = c ? 1 |\n  q : (a) => @a; }",
    "class C { p = c ? 1 <\n  q : (a) => @a; }",
    "class C { if(a) { @a } }",
    "class C { static for(a) { @a } }",
    "function f(a): T extends U ? V : W { @a }",
    "function f(a): T extends (b: X) => Y ? V : W { @a }",
    "function f(a): T extends U ? (b: X) => Y : W { @a }",
    "function f(a): T extends U ? V extends X ? 1 : 2 : W { @a }",
  ])("[GUARD-049] sees the parameter in %j", (source) => {
    expect(seen(`const a = 1;\n${source}`, "a")?.kind).toBe("parameter");
  });

  it("[GUARD-049] scopes a `var` to a method named as a statement", () => {
    for (const name of ["catch", "if"])
      expect(
        seen(`const a = 1; class C { ${name}(e) { var a = 2; @a } }`, "a"),
      ).toMatchObject({ kind: "var", init: "2" });
  });

  // White space on both sides of each word that declares a name.
  it.each([
    [`const${GAP}a${GAP}=${GAP}1;\n@a`, "const"],
    [`const b = 1${GAP},${GAP}a = 2;\n@a`, "const"],
    [`const {${GAP}k${GAP}:${GAP}a${GAP}} = o;\n@a`, "const"],
    [`const [${GAP}...${GAP}a${GAP}] = o;\n@a`, "const"],
    [`import${GAP}a${GAP}from "a";\n@a`, "import"],
    [`import${GAP}*${GAP}as${GAP}a${GAP}from "a";\n@a`, "import"],
    [`import${GAP}{${GAP}x${GAP}as${GAP}a${GAP}}${GAP}from "a";\n@a`, "import"],
    [`function${GAP}*${GAP}a${GAP}() {}\n@a`, "declaration"],
    [`class${GAP}a${GAP}{}\n@a`, "declaration"],
    [`const f = a${GAP}=>${GAP}@a;`, "parameter"],
    [`const f = (${GAP}a${GAP})${GAP}=>${GAP}@a;`, "parameter"],
    [`try {} catch${GAP}(${GAP}a${GAP})${GAP}{ @a }`, "parameter"],
    [
      `class C { constructor(${GAP}private${GAP}readonly${GAP}a: T) { @a } }`,
      "parameter",
    ],
    [`for${GAP}(const a of b) { @a }`, "const"],
    [`for${GAP}await${GAP}(const a of b) { @a }`, "const"],
  ])(
    "[GUARD-049] sees the declaration across the gaps in %j",
    (source, kind) => {
      expect(seen(source, "a")?.kind).toBe(kind);
    },
  );

  it("[GUARD-049] scopes across gaps after a control keyword and an arrow", () => {
    expect(seen(`const a = 1; if${GAP}(a) { @a }`, "a")?.kind).toBe("const");
    expect(
      seen(`const a = 1; const f = () =>${GAP}{ var a = 2; }; @a`, "a")?.init,
    ).toBe("1");
    expect(
      seen(`const a = 1; try {} catch${GAP}(e) { var a = 2; } @a`, "a"),
    ).toBeUndefined();
    expect(
      seen(`const a = 1; class C { b${GAP}?${GAP}: (a: T) => typeof @a }`, "a")
        ?.kind,
    ).toBe("const");
  });

  it.each([
    'import { a } from "m";',
    'import { a, b } from "m";',
    'import { b, a, } from "m";',
    'import { x as a } from "m";',
    'import { "x-y" as a } from "m";',
    'import { type a } from "m";',
    'import { type x as a } from "m";',
    'import type { a } from "m";',
    'import type a from "m";',
    'import d, { a } from "m";',
    'import a, { b } from "m";',
    'import d, * as a from "m";',
    'import type * as a from "m";',
    'import a = require("m");',
    'function f() {}\nimport { a } from "m";',
    `import { ${"b, ".repeat(200)} a } from "m";`,
    'import { b } from "m"\nimport { a } from "n"\n',
    "import a from 'm';",
  ])("[GUARD-049] sees the import in %j", (source) => {
    expect(seen(`${source}\n@a`, "a")).toEqual({
      kind: "import",
      scope: [0, source.length + 2],
    });
  });

  it("[GUARD-049] sees an import named as a word of the statement", () => {
    for (const [source, name] of [
      ['import type from "m";', "type"],
      ['import type, { b } from "m";', "type"],
      ['import type , { b } from "m";', "type"],
      ["import type = N.b;", "type"],
      ['import { type } from "m";', "type"],
      ['import { type as as } from "m";', "as"],
      ['import from from "m";', "from"],
      ['import source a from "m";', "a"],
      ['import source from "m";', "source"],
      ['import defer * as a from "m";', "a"],
      ['import defer from "m";', "defer"],
    ] as const)
      expect(seen(`${source}\n@${name}`, name)?.kind).toBe("import");
  });

  it.each([
    "{ b = 1, a }",
    "[b = 1, a]",
    "[, a]",
    "{ b: [c], a }",
    "{ b = f(1), a }",
    '{ b = "x", a }',
    '{ "k-y": a }',
    "{ 'k': a }",
    "{ 1.5: a }",
    "{ [k(1)]: a }",
    "{ a = 1 }",
    "{ k: a = 1 }",
    "{ k: { a } }",
    "{ k: { a } = {} }",
    "{ k: [{ j: [a] }] }",
    "{ b = {}, ...a }",
    "[[b], ...[a]]",
    "{ b = new Map<K, V>(), a }",
    "{ b = p < q, a }",
    "{ b = p < q, a = r > s }",
    "{ b = x ? y : z, a }",
    "{ a,b: c }",
    "{a}",
    "{a=x?y:z}",
  ])("[GUARD-049] sees the name the pattern %j binds", (pattern) => {
    const outer = "const a = 1;\n";
    for (const source of [
      `function f(${pattern}) { @a }`,
      `const f = (z, ${pattern}: T = {}) => @a;`,
      `function f(z = new Map<K, V>(), ${pattern}) { @a }`,
    ])
      expect(seen(outer + source, "a")?.kind).toBe("parameter");
    for (const source of [
      `let ${pattern} = o; @a`,
      `let z = 1, ${pattern} = o; @a`,
      `for (let ${pattern} of o) { @a }`,
      `let ${pattern}: { a: T } = o; @a`,
    ])
      expect(seen(`${outer}{ ${source} }`, "a")?.kind).toBe("let");
  });

  it.each([
    "{ a: b }",
    '{ a: b = "x" }',
    "{ a: { b } }",
    "{ [a]: b }",
    "{ [k[a]]: b }",
    "{ b = a }",
    "{ b = a, c }",
    "{ b = x ? y : a }",
    "{ b = x ? a : y }",
    "{ b = [a] }",
    "{ b = { a } }",
    "{ b = { k: a }, c }",
    "{ b = { ...a } }",
    "[b = a]",
    "[b = x ? y : a]",
    "[b = f(y, a)]",
    "[b = f<K, a, V>()]",
  ])(
    "[GUARD-049] sees past the pattern %j, which does not bind it",
    (pattern) => {
      const outer = "const a = 1;\n";
      expect(seen(`${outer}function f(${pattern}) { @a }`, "a")?.kind).toBe(
        "const",
      );
      expect(seen(`${outer}{ let ${pattern} = o; @a }`, "a")?.kind).toBe(
        "const",
      );
    },
  );

  // Each declares `a` after a comma of a declaration list.
  it.each([
    "let x = p < q, a = 2;",
    "let x = p < q, a = r > s;",
    "let x = p < q, a = r > (s);",
    "let x = p << q, a = r >> s;",
    "let x = 1 << q, a = r > s >> 1;",
    "let x = 1 << q, a = r > (s) >> 1;",
    "let x = f<<T>(p: T) => U, V>(), a = 2;",
    "let x = p <= q, a = r >= s;",
    "let x = p < q, a: Map<K, V> = r;",
    "let x: Map<K, V>, a;",
    "let x!: Map<K, V>, a;",
    "let x: Map<K, V> = new Map<K, V>(), a = 2;",
    "let x = <K, V = K>(k: K) => k, a = 2;",
    "let x = async <const K, V = K>(k: K) => k, a = 2;",
    "let x = function g<K, V = K>(k: K) {}, a = 2;",
    "let x = class<K, V = K> {}, a = 2;",
    "let x = {} as Record<K, V>, a = 2;",
    "let x = f<K, V,>(), a = 2;",
    "let x = 1\n  , a = 2;",
    "let x = p\n  / q, a = 2;",
    "let x = p\n  !== q, a = 2;",
    "let { x } = o, [a] = p;",
    "let é = 1, a = 2;",
    "if (x) {} let x = 1, a = 2;",
    "let x =\n  foo,\n  a = 2;",
    "let x: T =\n  foo,\n  a = 2;",
    "let x = // why\n  foo,\n  a = 2;",
    "let x =\r\n  foo,\r\n  a = 2;",
    "let { x } =\n  foo, a = 2;",
    "let x = `p\n${q} r\n`, a = 2;",
    "let x = `p\n${`s\n${q}`}\n${r}`, a = 2;",
    "let x = t`p\n${q} r\n`.u, a = 2;",
    "let x = function g()\n{}, a = 2;",
    "let x = function* g(k): { v: T }\n{}, a = 2;",
    "let x = class B\n{}, a = 2;",
    "let x = class\n  extends B {}, a = 2;",
    "let x = p as\n  T, a = 2;",
    "let x = delete\n  p.q, a = 2;",
    "let x = 'p\\\nq', a = 2;",
    "let x = p\n  .in, a = 2;",
    "let x = p\n  in q, a = 2;",
    "let x = p\n  + q, a = 2;",
    "let x = p\n  `q`, a = 2;",
    "let x = p\n  (q), a = 2;",
    "let x = !\n  p, a = 2;",
    "let x = () =>\n{}, a = 2;",
    "let x = /p/\n  .q, a = 2;",
    "let x, a",
    "let x: A<() => B, C>, a;",
    "let x = p.function*q<r, a = 2>1;",
    "let x = p.class<q, a = 2>1;",
    "let x = pclass<q, a = 2>1;",
    "let x = (p) < q, a = 2 > 1;",
    "let x = {} < q, a = 2 > 1;",
    "let x = p < q < (r >> s), a = 2;",
    "let x = class C<T = A,> {}, a = 2;",
    "let x = class implements I, J {}, a = 2;",
    "let x = p\n  [q], a = 2;",
    "let x = p\n  < q, a = 2;",
    "let x = p\n  > q, a = 2;",
    "let x = p\n  = q, a = 2;",
    "let x = p\n  * q, a = 2;",
    "let x = p\n  % q, a = 2;",
    "let x = p\n  & q, a = 2;",
    "let x = p\n  | q, a = 2;",
    "let x = p\n  ^ q, a = 2;",
    "let x = p\n  - q, a = 2;",
    "let x = p\n  ? q\n  : r, a = 2;",
    "let x = p\n  instanceof q, a = 2;",
    "let x: typeof b = p, a = 2;",
    "let x: keyof T = p, a = 2;",
    "let x: new () => T = p, a = 2;",
    "let x: abstract new () => T = p, a = 2;",
    "let x: readonly T[] = p, a = 2;",
    "let x: unique symbol = p, a = 2;",
    'let x: import("m").T = p, a = 2;',
    "let x: A extends infer U ? U : B = p, a = 2;",
    "let x = await\n  p, a = 2;",
    "let x = new\n  P, a = 2;",
    "let x = void\n  p, a = 2;",
    "let x = typeof\n  p, a = 2;",
    "let x = p in\n  q, a = 2;",
    "let x = p instanceof\n  Q, a = 2;",
    "let x = p satisfies\n  T, a = 2;",
    "let x = p as keyof\n  T, a = 2;",
    "let x = p as T extends\n  U ? V : W, a = 2;",
    "let x = (p): p is\n  T => q, a = 2;",
    "let x = c ? p : q < r, a = 2 > 1;",
    "let x = this.#class, a = 2;",
    "let x = this.#function, a = 2;",
  ])("[GUARD-049] sees the name after a comma in %j", (list) => {
    expect(seen(`const a = 1; { ${list}\n@a }`, "a")?.kind).toBe("let");
  });

  // None declares `a`: it stands in a type, an expression or another statement.
  it.each([
    "let m: Map<string, a>;",
    "let m: Map<string, a, T> = f();",
    "let m = new Map<string, a>();",
    "let m = new Map<string, a, T>();",
    "let p = {} as Record<P, a>;",
    "let g = (f: F): ReadonlyMap<A, a> => {};",
    "let g = (f: F): a => {};",
    "let g = (f: F): f is a => {};",
    "let o = <K extends string, a>(key: K) => {};",
    "let o = <K = string, a = K>(key: K) => {};",
    "let r: Readonly<Record<F, readonly a[]>> = {};",
    "let r = f<A,\n a,\n B>();",
    "let r = f<(x: T, y: U) => V, a, { k: W }>();",
    "let x = class p$q$r$s$t<T = A, a = B> {};",
    "let x = class<T = A, a = B> {};",
    "let x = class implements I, a {};",
    "let x = function<T, a = B>() {};",
    "let x = function*<T, a = B>() {};",
    "let x = function *<T, a = B>() {};",
    "let x = function* g<T, a = B>() {};",
    "let x = async<T, a = B>(p: T) => p;",
    "let x = async <const T, a>(p: T) => p;",
    "let x = c ? <T, a = B>() => p : q;",
    "let x = c ? p : <T, a = B>() => q;",
    "let x = () => <T, a = B>() => p;",
    "let x = <T = A , a>(p: T) => p;",
    "let x = p < q < r; y = s >> t, a = 2;",
    "p = $const\na = 1;",
    "lets = 1, a = 2;",
    "let = p, a;",
    "p.var[a] = 1;",
    "p.class\na = 1;",
    "class C { import\n a; }",
    "class C { import\n a\n 'b'; }",
    "let x = 1\ng, a = 2;",
    "let x = p.in\ng, a = 2;",
    "let x = p.\n  in\ng, a = 2;",
    "let x = p\nas, a = 2;",
    "let x = p!\ng, a = 2;",
    "let x = p++\ng, a = 2;",
    "let x = p\n++g, a = 2;",
    "let x = p\n--g, a = 2;",
    "let x = p\n!g, a = 2;",
    "let x = /p/\ng, a = 2;",
    "let x = `p`\ng, a = 2;",
    "let x = 'p'\ng, a = 2;",
    "let x = p\n{ g }\ng, a = 2;",
    "let x = function g() {}\ng, a = 2;",
    "let x = p\ninner, a = 2;",
    'let x = "p"\ng, a = 2;',
    "let x = [p]\ng, a = 2;",
    "let x = é\ng, a = 2;",
    "let x = p--\ng, a = 2;",
    "{ let x = 1 }\ng, a = 2;",
    "for (var x = p in q) g, a = 2;",
    "for await (a of p) { f(a) }",
    "switch (x) { case f(a): return { v: 1 }; }",
    "let x = f(1, a);",
    "for (let x of p, a) {}",
    "f(x as const, a);",
    "x as const\na;",
    "function f<const T, a>() {}",
    "function f<T, const a>() {}",
    "join(import.meta.dirname, a);",
    "import.meta.a;",
    "import(a);",
    'import("x"), a;',
    'import { a as b } from "m";',
    'import { type a as b } from "m";',
    'import { b } from "m" with { a: "json" };',
    'import b from "m" with { a: "json" };',
    'import "m"; a, b;',
    "export { a };",
    "export { a, b };",
    'export { a } from "m";',
  ])("[GUARD-049] sees the outer declaration past %j", (source) => {
    // Without `;`, some statements would join the one after them.
    const text = `const a = 1;\n{ ${source}\n@a }`;
    expect(seen(text, "a")).toMatchObject({ kind: "const", init: "1" });
  });

  it.each([
    "return {",
    "throw {",
    "try {",
    "do {",
    "yield {",
    "class K {",
    "function h() {",
  ])(
    "[GUARD-049] reads a case's call before %j as no function",
    (statement) => {
      const source = `const a = 1; function* g() { switch (x) { case f(a): ${statement} v: @a } } }`;
      expect(seen(source, "a")?.kind).toBe("const");
    },
  );

  it("[GUARD-049] sees the name after a decorated class", () => {
    const source = "const a = 1; { let x = @d\n  class {}, a = 2; a }";
    expect(resolve(lex(source), "a", source.lastIndexOf("a"))?.kind).toBe(
      "let",
    );
  });

  it("[GUARD-049] sees no name for the phase of an import", () => {
    for (const phase of ["type", "source", "defer"])
      expect(
        seen(`import ${phase} * as a from "m";\n@${phase}`, phase),
      ).toBeUndefined();
    for (const clause of ["{ b }", " from"])
      expect(
        seen(`import type${clause} from "m";\n@type`, "type"),
      ).toBeUndefined();
  });

  it("[GUARD-049] scopes a `var` to a static block, and past a `for await` block", () => {
    const outer = "const a = 1;\n";
    expect(
      seen(`${outer}class C { static { var a = 2; } }\n@a`, "a")?.kind,
    ).toBe("const");
    expect(
      seen(`${outer}class C { static { var a = 2; @a } }`, "a")?.kind,
    ).toBe("var");
    expect(
      seen(
        `${outer}async () => { for await (const b of p) { var a = 2; } @a }`,
        "a",
      )?.kind,
    ).toBe("var");
  });

  it("[GUARD-049] resolves in time linear in the length of a gap or a list", () => {
    const wide = " \n".repeat(100_000);
    const names = Array.from({ length: 20_000 }, (_, i) => `n${i}`);
    const start = performance.now();
    for (const source of [
      `const${wide}a${wide}=${wide}1${wide}+ 2;\n@a`,
      `class C { b${wide}c${wide}: T; }\nconst a = 1;\n@a`,
      `const f = (${wide}{${wide}k${wide}:${wide}a${wide}}${wide}) =>${wide}@a;`,
      `import {${wide}x${wide}as${wide}a${wide}}${wide}from "m";\n@a`,
    ])
      expect(seen(source, "a")).toBeDefined();
    for (const list of [
      `const ${names.join(" = 1, ")} = 1;`,
      `const { ${names.join(", ")} } = o;`,
      `import { ${names.join(", ")} } from "m";`,
    ]) {
      const lexed = lex(`${list}\n`);
      for (const name of names.filter((_, i) => i % 100 === 0))
        expect(resolve(lexed, name, list.length)).toBeDefined();
    }
    expect(performance.now() - start).toBeLessThan(10_000);
  });

  it("[GUARD-049] resolves in time linear in the number of `<`", () => {
    const start = performance.now();
    for (const operand of ["x < ", "f(x) < ", "x < (y) => "])
      expect(
        seen(`let b = ${operand.repeat(50_000)}y, a = 2;\n@a`, "a")?.kind,
      ).toBe("let");
    for (const operand of ["x < ", "f(x) < ", "x < y > (z) < "]) {
      const source = `${operand.repeat(20_000)}y`;
      expect(expressionEnd(`${source}, a`, 0)).toBe(source.length);
    }
    expect(performance.now() - start).toBeLessThan(5_000);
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
