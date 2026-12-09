// SPDX-License-Identifier: Apache-2.0
// Name resolution for the static scans: which declaration of a name a use at a given offset sees, by JavaScript's
// scoping. A scan that asks what a name holds asks it of that declaration, so a same-named binding in another scope,
// or one that shadows it, does not answer for the use.
import { escapeRegExp } from "../../scripts/cli.mjs";
import type { Lexed } from "./source.ts";

type Keyword = "const" | "let" | "var";
type Kind = Keyword | "parameter" | "import" | "declaration";

/** A declaration of a name: its kind, the range it is visible in, and, for `const name = …` (or `let`, `var`), its initializer. */
export interface Binding {
  kind: Kind;
  scope: [number, number];
  init?: string;
}

/** The index after the bracket closing the one at `open`. */
export function closing(masked: string, open: number): number {
  let depth = 0;
  for (let i = open; i < masked.length; i++) {
    if ("([{".includes(masked[i]!)) depth++;
    else if (")]}".includes(masked[i]!) && --depth === 0) return i + 1;
  }
  return masked.length;
}

/** The end of the expression starting at `start`: the first `;`, `,` or line break outside brackets. */
export function expressionEnd(masked: string, start: number): number {
  let depth = 0;
  for (let i = start; i < masked.length; i++) {
    const c = masked[i]!;
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) {
      if (depth === 0) return i;
      depth--;
    } else if (depth === 0 && (c === ";" || c === "," || c === "\n")) return i;
  }
  return masked.length;
}

/** How far the backward and forward looks at a name's context reach. */
const WINDOW = 256;
const CONTROL = /(?<![\w$.])(?:if|for|while|switch|with)\s*$/;
const DECLARATION = /^\s*(?:export\s+)?(const|let|var)\b/;
/** After a parameter list, an optional return type (object-literal types one level deep), then the body: `=>` or `{`. */
const PARAMETERS_END =
  /^\s*(?::\s*(?:[^=;{}()\s]|\{[^{}]*\})(?:[^=;{}()]|\{[^{}]*\})*)?(=>|(?=\{))/;
/** Before a `{`, the parameter list's `)` and an optional return type. */
const PARAMETERS_CLOSE = /\)\s*(?::\s*(?:[^=;{}()\s]|\{[^{}]*\})(?:[^=;{}()]|\{[^{}]*\})*)?$/;

/** The bracket structure of a source, computed once: each bracket's partner, and each position's innermost open bracket and statement start. */
class Structure {
  readonly masked: string;
  readonly stripped: string;
  /** For an open bracket, the index after its partner. */
  private readonly close: Int32Array;
  /** For a close bracket, its partner. */
  private readonly open: Int32Array;
  /** For each position, the innermost open bracket before it and still open, or -1. */
  private readonly inner: Int32Array;
  /** For each position, the start of its statement: just after the `;` or open bracket before it at its own depth. */
  private readonly statement: Int32Array;
  private readonly parameters = new Map<number, [number, number] | undefined>();
  readonly declarations = new Map<string, Binding[]>();

  constructor({ masked, stripped }: Lexed) {
    this.masked = masked;
    this.stripped = stripped;
    const n = masked.length;
    this.close = new Int32Array(n).fill(n);
    this.open = new Int32Array(n).fill(-1);
    this.inner = new Int32Array(n + 1);
    this.statement = new Int32Array(n + 1);
    const stack: number[] = [];
    const starts: number[] = [0];
    for (let i = 0; i <= n; i++) {
      this.inner[i] = stack.at(-1) ?? -1;
      this.statement[i] = starts.at(-1)!;
      const c = masked[i];
      if (c === undefined) break;
      if ("([{".includes(c)) {
        stack.push(i);
        starts.push(i + 1);
      } else if (")]}".includes(c)) {
        const o = stack.pop();
        if (o !== undefined) {
          this.close[o] = i + 1;
          this.open[i] = o;
        }
        if (starts.length > 1) starts.pop();
      } else if (c === ";") starts[starts.length - 1] = i + 1;
    }
  }

  before(at: number): string {
    return this.masked.slice(Math.max(0, at - WINDOW), at);
  }

  after(at: number): string {
    return this.masked.slice(at, at + WINDOW);
  }

  closing(open: number): number {
    return this.close[open]!;
  }

  statementStart(at: number): number {
    return this.statement[at]!;
  }

  /** The open brackets around `at`, innermost first. */
  enclosing(at: number): number[] {
    const out: number[] = [];
    for (let o = this.inner[at]!; o !== -1; o = this.inner[o]!) out.push(o);
    return out;
  }

  /** The end of the body of the function whose head ends at `from` (just after its parameters or `=>`). */
  bodyEnd(from: number): number {
    const start = from + (/^\s*/.exec(this.after(from))?.[0].length ?? 0);
    return this.masked[start] === "{" ? this.closing(start) : expressionEnd(this.masked, start);
  }

  /**
   * The scope of the parameters in the parenthesis at `open`, when it is a parameter list (of a function, an arrow
   * function, a method or a `catch` clause): from the parenthesis to the end of the body. Undefined otherwise.
   */
  parameterScope(open: number): [number, number] | undefined {
    if (this.parameters.has(open)) return this.parameters.get(open);
    let scope: [number, number] | undefined;
    if (!CONTROL.test(this.before(open))) {
      const close = this.closing(open);
      const head = PARAMETERS_END.exec(this.after(close));
      if (head !== null) scope = [open, this.bodyEnd(close + head[0].length)];
    }
    this.parameters.set(open, scope);
    return scope;
  }

  /** Whether the `{` at `open` is a function's body. */
  isFunctionBody(open: number): boolean {
    const before = this.before(open);
    if (/=>\s*$/.test(before)) return true;
    const head = PARAMETERS_CLOSE.exec(before);
    if (head === null) return false;
    const paren = this.open[open - before.length + head.index]!;
    return (
      paren !== -1 &&
      !/(?<![\w$.])catch\s*$/.test(this.before(paren)) &&
      this.parameterScope(paren) !== undefined
    );
  }

  /** The scope of a block-scoped declaration whose innermost open bracket is `inner`: its block, its `for` statement, or the file. */
  blockScope(inner: number | undefined): [number, number] {
    if (inner === undefined) return [0, this.masked.length];
    if (this.masked[inner] === "(" && /(?<![\w$.])for\s*(?:await\s*)?$/.test(this.before(inner)))
      return [inner, this.bodyEnd(this.closing(inner))];
    return [inner, this.closing(inner)];
  }
}

const structures = new WeakMap<Lexed, Structure>();
function structure(lexed: Lexed): Structure {
  let s = structures.get(lexed);
  if (s === undefined) structures.set(lexed, (s = new Structure(lexed)));
  return s;
}

/** The keyword of the declaration list a name at `at` (after a comma) belongs to, if its statement is one. */
function listKeyword(s: Structure, at: number): Keyword | undefined {
  const m = DECLARATION.exec(s.masked.slice(s.statementStart(at), at));
  return m?.[1] as Keyword | undefined;
}

/**
 * The declaration of the name at `at` when it is a declared name: right after `const`/`let`/`var`, after a comma of a
 * declaration list, or at a binding position of a destructuring pattern on the left of one. Its keyword, and where its
 * declarator starts: the name, or the outermost pattern holding it, whose enclosing bracket gives the scope. Undefined
 * otherwise.
 */
function declaringKeyword(
  s: Structure,
  at: number,
  name: string,
): { keyword: Keyword; declarator: number } | undefined {
  const before = s.before(at);
  const direct = /(?<![\w$.])(const|let|var)\s+$/.exec(before);
  if (direct !== null) return { keyword: direct[1] as Keyword, declarator: at };
  if (/^\s*:/.test(s.after(at + name.length)) || !/[[{,:]\s*$/.test(before)) return undefined;
  if (/,\s*$/.test(before)) {
    const keyword = listKeyword(s, at);
    if (keyword !== undefined) return { keyword, declarator: at };
  }
  // Walk out through the patterns holding the name, each at a binding position of the one around it.
  for (let o = s.statementStart(at) - 1; o >= 0 && "{[".includes(s.masked[o]!);) {
    const lead = s.before(o);
    const keyword = /(?<![\w$.])(const|let|var)\s*$/.exec(lead);
    if (keyword !== null) return { keyword: keyword[1] as Keyword, declarator: o };
    if (/,\s*$/.test(lead)) {
      const listed = listKeyword(s, o);
      if (listed !== undefined) return { keyword: listed, declarator: o };
    }
    if (!/[[{,:]\s*$/.test(lead)) return undefined;
    o = s.statementStart(o) - 1;
  }
  return undefined;
}

/**
 * The scope of the parameter `name` at `at`, when it is a parameter's name (or a name in a parameter's destructuring
 * pattern) of the parameter list around it. Undefined otherwise.
 */
function parameterAt(
  s: Structure,
  at: number,
  name: string,
  around: number[],
): [number, number] | undefined {
  const index = around.findIndex((o) => s.masked[o] === "(");
  if (index === -1) return undefined;
  const paren = around[index]!;
  const scope = s.parameterScope(paren);
  if (scope === undefined) return undefined;
  // The parameter's own text before the name, or before its outermost pattern: empty but for a rest's `...`.
  const outer = index === 0 ? at : around[index - 1]!;
  const own = s.masked.slice(s.statementStart(outer), outer).split(",").at(-1) ?? "";
  if (!/^\s*(?:\.\.\.)?\s*$/.test(own)) return undefined;
  if (index === 0) return scope;
  // Inside a pattern: binding positions only, not a key (`{ key: name }` binds name) or a default value.
  if (/^\s*:/.test(s.after(at + name.length))) return undefined;
  return /^[\s{[\w$,:.]*$/.test(s.masked.slice(outer, at)) ? scope : undefined;
}

/** Every declaration of `name` in `lexed`. */
export function declarationsOf(lexed: Lexed, name: string): Binding[] {
  const s = structure(lexed);
  const cached = s.declarations.get(name);
  if (cached !== undefined) return cached;
  const { masked, stripped } = s;
  const out: Binding[] = [];
  for (const m of masked.matchAll(new RegExp(`(?<![\\w$.])${escapeRegExp(name)}(?![\\w$])`, "g"))) {
    const at = m.index;
    const before = s.before(at);
    const after = s.after(at + name.length);
    const around = s.enclosing(at);

    const declared = declaringKeyword(s, at, name);
    if (declared !== undefined) {
      const kind = declared.keyword;
      // A destructured name is scoped like its declaration, by the brackets around the outermost pattern.
      const outside = declared.declarator === at ? around : s.enclosing(declared.declarator);
      let scope = s.blockScope(outside[0]);
      if (kind === "var") {
        const fn = outside.find((o) => masked[o] === "{" && s.isFunctionBody(o));
        scope = fn === undefined ? [0, masked.length] : [fn, s.closing(fn)];
      }
      const assigned = /^\s*(?::[^=;\n]+)?=(?![=>])\s*/.exec(after);
      if (/(?<![\w$.])(?:const|let|var)\s+$/.test(before) && assigned !== null) {
        const start = at + name.length + assigned[0].length;
        out.push({ kind, scope, init: stripped.slice(start, expressionEnd(masked, start)).trim() });
      } else out.push({ kind, scope });
    } else if (
      /^\s*import\b/.test(masked.slice(s.statementStart(at), at)) &&
      !/^\s*as\b/.test(after)
    ) {
      out.push({ kind: "import", scope: [0, masked.length] });
    } else if (/(?<![\w$.])(?:function\s*\*?|class)\s*$/.test(before)) {
      out.push({ kind: "declaration", scope: s.blockScope(around[0]) });
    } else if (/^\s*=>/.test(after)) {
      out.push({
        kind: "parameter",
        scope: [at, s.bodyEnd(at + name.length + after.indexOf("=>") + 2)],
      });
    } else {
      const scope = parameterAt(s, at, name, around);
      if (scope !== undefined) out.push({ kind: "parameter", scope });
    }
  }
  s.declarations.set(name, out);
  return out;
}

/**
 * The declaration of `name` that a use at `at` sees: the innermost one whose scope holds `at`. Undefined when none
 * does, or when two share the innermost scope.
 */
export function resolve(lexed: Lexed, name: string, at: number): Binding | undefined {
  const visible = declarationsOf(lexed, name)
    .filter(({ scope: [a, b] }) => a <= at && at < b)
    .sort((x, y) => x.scope[1] - x.scope[0] - (y.scope[1] - y.scope[0]));
  const [first, second] = visible;
  if (first === undefined) return undefined;
  if (
    second !== undefined &&
    second.scope[0] === first.scope[0] &&
    second.scope[1] === first.scope[1]
  )
    return undefined;
  return first;
}
