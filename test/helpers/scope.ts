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

/** Words before a type that leave a type still to come: `keyof T`, `new () => T`, `asserts x is T`. */
const TYPE_PREFIX = new Set([
  "keyof",
  "typeof",
  "infer",
  "readonly",
  "unique",
  "new",
  "abstract",
  "asserts",
  "import",
]);
/** Words between two types: `x is T`, `A extends B ? C : D`. */
const TYPE_INFIX = new Set(["is", "extends"]);

/** The index after the `>` closing the type arguments or parameters opened by the `<` at `open`. */
function angleEnd(
  masked: string,
  open: number,
  close: (open: number) => number,
): number {
  let depth = 0;
  for (let i = open; i < masked.length; i++) {
    const c = masked[i]!;
    if ("([{".includes(c)) i = close(i) - 1;
    else if (c === "=" && masked[i + 1] === ">") i++;
    else if (c === "<") depth++;
    else if (c === ">" && --depth === 0) return i + 1;
    else if (";)]}".includes(c)) return i;
  }
  return masked.length;
}

/**
 * The end of the type annotation starting at `start` (just after its `:`): the type, through brackets, type arguments
 * and function types at any depth, up to what follows it, such as a body's `=>` or `{`, `=`, `,` or `;`. A
 * parenthesis followed by `=>` is a function type only if `fits` accepts where the type would then end: in a return
 * type, `(string | null) => body` is a parenthesised type and an arrow function's body.
 */
export function typeEnd(
  masked: string,
  start: number,
  close: (open: number) => number = (open) => closing(masked, open),
  fits: (end: number) => boolean = () => true,
): number {
  let i = start;
  let end = start;
  // Whether a type is still to come: at the start, and after an operator or a prefix word.
  let operand = true;
  for (;;) {
    while (i < masked.length && /\s/.test(masked[i]!)) i++;
    const c = masked[i];
    if (c === undefined) return end;
    if (c === "(") {
      if (!operand) return end;
      i = close(i);
      const arrow = /^\s*=>/.exec(masked.slice(i, i + WINDOW));
      // A function type's return type takes the rest of the type.
      const returned =
        arrow === null ? -1 : typeEnd(masked, i + arrow[0].length, close, fits);
      if (returned !== -1 && fits(returned)) return returned;
      [operand, end] = [false, i];
    } else if (c === "{" || c === "[") {
      if (c === "{" && !operand) return end;
      [i, operand] = [close(i), false];
      end = i;
    } else if (c === "<") {
      i = angleEnd(masked, i, close);
      if (!operand) end = i;
    } else if (c === '"' || c === "'" || c === "`") {
      if (!operand) return end;
      const q = masked.indexOf(c, i + 1);
      [i, operand] = [q === -1 ? masked.length : q + 1, false];
      end = i;
    } else if (/[\w$]/.test(c)) {
      const word = /^[\w$]+/.exec(masked.slice(i, i + WINDOW))![0];
      if (!operand) {
        if (!TYPE_INFIX.has(word)) return end;
        operand = true;
      } else if (!TYPE_PREFIX.has(word)) operand = false;
      i += word.length;
      if (!operand) end = i;
    } else if (
      "|&".includes(c) ||
      (c === "-" && operand) ||
      ("?:.".includes(c) && !operand)
    ) {
      [i, operand] = [i + 1, true];
    } else return end;
  }
}

/** The first position at or after `from` that is not white space. */
function skipSpace(masked: string, from: number): number {
  return (
    from + (/^\s*/.exec(masked.slice(from, from + WINDOW))?.[0].length ?? 0)
  );
}

/**
 * After a parameter list closing just before `close`: the range of its optional return type (empty when it has none),
 * and where its function's body starts: just after its `=>`, or at its `{`. Undefined when no body follows.
 */
export function functionHead(
  masked: string,
  close: number,
  closeAt: (open: number) => number = (open) => closing(masked, open),
): { type: [number, number]; body: number } | undefined {
  const colon = skipSpace(masked, close);
  const fits = (end: number): boolean =>
    /^\s*(?:=>|\{)/.test(masked.slice(end, end + WINDOW));
  const end =
    masked[colon] === ":" ? typeEnd(masked, colon + 1, closeAt, fits) : colon;
  const i = skipSpace(masked, end);
  const body = masked.startsWith("=>", i)
    ? i + 2
    : masked[i] === "{"
      ? i
      : undefined;
  return body === undefined ? undefined : { type: [colon, end], body };
}

/** Where the initializer of a name declared just before `from` starts: past an optional type and the `=`. Undefined when it has none. */
export function initializerStart(
  masked: string,
  from: number,
  closeAt: (open: number) => number = (open) => closing(masked, open),
): number | undefined {
  let eq = skipSpace(masked, from);
  if (masked[eq] === ":")
    eq = skipSpace(masked, typeEnd(masked, eq + 1, closeAt));
  if (masked[eq] !== "=" || masked[eq + 1] === "=" || masked[eq + 1] === ">")
    return undefined;
  return skipSpace(masked, eq + 1);
}

/**
 * The end of the expression starting at `start`: the first `;`, `,` or line break outside brackets that completes it.
 * A line break doesn't complete an expression a formatter wrapped: one whose line ends in an operator, or whose next line
 * starts with one.
 */
export function expressionEnd(masked: string, start: number): number {
  let depth = 0;
  for (let i = start; i < masked.length; i++) {
    const c = masked[i]!;
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) {
      if (depth === 0) return i;
      depth--;
    } else if (depth === 0 && (c === ";" || c === ",")) return i;
    else if (depth === 0 && c === "\n" && !continues(masked, start, i))
      return i;
  }
  return masked.length;
}

/** The operators that end a line before its expression's remainder, and those that start the remainder's line. */
const TRAILING =
  /(?:=>|[=+\-*/%&|^<>!~?:.]|\bin|\binstanceof|\btypeof|\bawait|\bvoid|\bnew)\s*$/;
const LEADING =
  /^\s*(?:\.(?!\.\.)|\?[.?]?|&&?|\|\|?|\*|%|\^|=|:|\+(?!\+)|-(?!-)|in\b|instanceof\b|as\b|satisfies\b)/;

/** Whether the line break at `at` sits inside an expression that began at `start`. */
function continues(masked: string, start: number, at: number): boolean {
  const before = masked.slice(start, at);
  if (/(?:\+\+|--)\s*$/.test(before)) return false;
  let next = at;
  while (next < masked.length && /\s/.test(masked.charAt(next))) next++;
  return TRAILING.test(before) || LEADING.test(masked.slice(next, next + 64));
}

/** How far the backward and forward looks at a name's context reach. */
const WINDOW = 256;
const CONTROL = /(?<![\w$.])(?:if|for|while|switch|with)\s*$/;
const DECLARATION = /^\s*(?:export\s+)?(const|let|var)\b/;
/** A rest element's `...` just before a name or a pattern, which it binds as a declaration or a parameter would. */
const REST = /\.\.\.\s*$/;
/** The modifiers that may come before a class member's name, at the start of the member. */
const MEMBER_PREFIX =
  /(?:^|[;{}\n])\s*(?:(?:public|private|protected|static|readonly|declare|abstract|override|accessor)\s+)*#?$/;
/** The words before a parameter's name that make it a constructor's parameter property. */
const PARAMETER_PROPERTY =
  /^\s*(?:(?:public|private|protected|readonly|override)\s+)*(?:\.\.\.)?\s*$/;

/** The bracket structure of a source, computed once: each bracket's partner, and each position's innermost open bracket and statement start. */
class Structure {
  readonly masked: string;
  readonly stripped: string;
  /** For an open bracket, the index after its partner. */
  private readonly close: Int32Array;
  /** For each position, the innermost open bracket before it and still open, or -1. */
  private readonly inner: Int32Array;
  /** For each position, the start of its statement: just after the `;` or open bracket before it at its own depth. */
  private readonly statement: Int32Array;
  /** The scope of each parameter list, by its `(`; computed once, on first use. */
  private parameters: Map<number, [number, number]> | undefined;
  /** For each function body's `{`, its parameter list's `(`. */
  private readonly bodies = new Map<number, number>();
  /**
   * Positions inside a type, whose parentheses are no parameter list: a return type, a declaration's or a class
   * property's type, an interface's body, or a type alias's type.
   */
  private types: Uint8Array | undefined;
  readonly declarations = new Map<string, Binding[]>();

  constructor({ masked, stripped }: Lexed) {
    this.masked = masked;
    this.stripped = stripped;
    const n = masked.length;
    this.close = new Int32Array(n).fill(n);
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
        if (o !== undefined) this.close[o] = i + 1;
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

  private readonly closeAt = (open: number): number => this.closing(open);

  /** The end of the type annotation starting at `start`. */
  typeEnd(start: number): number {
    return typeEnd(this.masked, start, this.closeAt);
  }

  /** Where the initializer of a name declared just before `from` starts, if it has one. */
  initializerStart(from: number): number | undefined {
    return initializerStart(this.masked, from, this.closeAt);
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
    const start = skipSpace(this.masked, from);
    return this.masked[start] === "{"
      ? this.closing(start)
      : expressionEnd(this.masked, start);
  }

  /**
   * Finds every parameter list, left to right so that a return type is marked before the parentheses inside it are
   * looked at, after marking the other types: the declared types of `const`, `let` and `var` names and of class
   * properties, interface bodies, and type aliases' types.
   */
  private scan(): void {
    if (this.parameters !== undefined) return;
    const { masked } = this;
    this.parameters = new Map();
    this.types = new Uint8Array(masked.length);
    for (const m of masked.matchAll(
      /(?<![\w$.])(?:const|let|var)\s+[\w$]+\s*:/g,
    )) {
      const start = m.index + m[0].length;
      this.types.fill(1, start, this.typeEnd(start));
    }
    // The keyword is followed by a name, a heritage clause or the body; `class` as an object's key is not.
    for (const m of masked.matchAll(
      /(?<![\w$.])(class|interface)\b(?=\s*[\w${])/g,
    )) {
      const body = this.bodyOf(m.index + m[0].length);
      if (body === undefined) continue;
      if (m[1] === "interface") this.types.fill(1, body, this.closing(body));
      else this.markProperties(body);
    }
    for (const m of masked.matchAll(/(?<![\w$.])type\s+[\w$]+\s*/g)) {
      let eq = m.index + m[0].length;
      if (masked[eq] === "<")
        eq = skipSpace(masked, angleEnd(masked, eq, this.closeAt));
      if (
        masked[eq] !== "=" ||
        masked[eq + 1] === "=" ||
        masked[eq + 1] === ">"
      )
        continue;
      this.types.fill(1, eq + 1, this.typeEnd(eq + 1));
    }
    for (
      let open = masked.indexOf("(");
      open !== -1;
      open = masked.indexOf("(", open + 1)
    ) {
      if (this.types[open] === 1 || CONTROL.test(this.before(open))) continue;
      const head = functionHead(masked, this.closing(open), this.closeAt);
      if (head === undefined || this.elseColon(open, head)) continue;
      this.types.fill(1, ...head.type);
      this.parameters.set(open, [open, this.bodyEnd(head.body)]);
      const brace = skipSpace(masked, head.body);
      if (masked[brace] === "{") this.bodies.set(brace, open);
    }
  }

  /**
   * The `{` opening the body of the class or interface whose head starts at `from`, just after its keyword: the first
   * `{` outside the head's brackets and type arguments. Undefined when the head ends first, as an object key does.
   */
  private bodyOf(from: number): number | undefined {
    const { masked } = this;
    for (let i = from; i < masked.length;) {
      const c = masked.charAt(i);
      if (c === "{") return i;
      if (";:=)]}".includes(c)) return undefined;
      i = "([".includes(c)
        ? this.closing(i)
        : c === "<"
          ? angleEnd(masked, i, this.closeAt)
          : i + 1;
    }
    return undefined;
  }

  /**
   * Marks the type of each property declared directly in the class body at `open`: a name after nothing but modifiers
   * since the member's start, then an optional `?` or `!`, and a `:`. A method's parameters, and an initializer's
   * expressions, are not directly in the body.
   */
  private markProperties(open: number): void {
    const { masked } = this;
    const end = this.closing(open);
    for (const m of masked
      .slice(open, end)
      .matchAll(/(?<![\w$#])[\w$]+\s*[?!]?\s*:/g)) {
      const at = open + m.index;
      if (
        this.inner[at] !== open ||
        !MEMBER_PREFIX.test(masked.slice(open, at))
      )
        continue;
      const start = at + m[0].length;
      this.types?.fill(1, start, this.typeEnd(start));
    }
  }

  /**
   * Whether the `:` that `head` reads as the return-type colon after the parenthesis at `open` is a conditional's else
   * instead: the parenthesis is in the true branch of a conditional, and with the `:` taken as a return type, the
   * expression after the body has too few `:` left to close the conditionals open before the parenthesis.
   */
  private elseColon(
    open: number,
    head: { type: [number, number]; body: number },
  ): boolean {
    if (head.type[0] === head.type[1]) return false;
    const pending = this.conditionals(
      this.statementStart(open),
      open,
      false,
    ).open;
    return (
      pending > 0 &&
      this.conditionals(head.body, this.masked.length, true).closed < pending
    );
  }

  /**
   * Walks the expression from `from` to `to` at its own depth, skipping brackets: how many conditionals' `?` are left
   * without their `:`, and how many `:` close conditionals that opened before `from`. A `,` starts a new expression; when
   * `stop` is set, it, a `;` or a closing bracket ends the walk.
   */
  private conditionals(
    from: number,
    to: number,
    stop: boolean,
  ): { open: number; closed: number } {
    const { masked } = this;
    let [open, closed] = [0, 0];
    for (let i = from; i < to; i++) {
      const c = masked[i]!;
      if ("([{".includes(c)) i = this.closing(i) - 1;
      else if (")]};".includes(c) || (c === "," && stop)) break;
      else if (c === ",") open = 0;
      else if (
        c === "?" &&
        masked[i - 1] !== "?" &&
        !/[?.:(=]/.test(masked[i + 1] ?? "")
      )
        open++;
      else if (c === ":")
        [open, closed] = open > 0 ? [open - 1, closed] : [open, closed + 1];
    }
    return { open, closed };
  }

  /**
   * The scope of the parameters in the parenthesis at `open`, when it is a parameter list (of a function, an arrow
   * function, a method or a `catch` clause): from the parenthesis to the end of the body. Undefined otherwise.
   */
  parameterScope(open: number): [number, number] | undefined {
    this.scan();
    return this.parameters!.get(open);
  }

  /** Whether the `{` at `open` is a function's body. */
  isFunctionBody(open: number): boolean {
    this.scan();
    const paren = this.bodies.get(open);
    if (paren !== undefined)
      return !/(?<![\w$.])catch\s*$/.test(this.before(paren));
    return !this.types![open] && /=>\s*$/.test(this.before(open));
  }

  /**
   * The parameter of the list at `paren` whose text holds `at`: where it starts, and whether `at` is in its own text
   * (before its type and default value). Its type is skipped whole, so a comma inside it does not end it.
   */
  parameterOwning(paren: number, at: number): { start: number; own: boolean } {
    const { masked } = this;
    let start = paren + 1;
    let own = true;
    for (let i = start; i < at;) {
      const c = masked[i]!;
      if ("([{".includes(c)) i = this.closing(i);
      else if (c === ",") [i, start, own] = [i + 1, i + 1, true];
      else if (c === ":" && own) [i, own] = [this.typeEnd(i + 1), false];
      else if (c === "=" && masked[i + 1] !== ">") [i, own] = [i + 1, false];
      else i++;
    }
    return { start, own };
  }

  /** The scope of a block-scoped declaration whose innermost open bracket is `inner`: its block, its `for` statement, or the file. */
  blockScope(inner: number | undefined): [number, number] {
    if (inner === undefined) return [0, this.masked.length];
    if (
      this.masked[inner] === "(" &&
      /(?<![\w$.])for\s*(?:await\s*)?$/.test(this.before(inner))
    )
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
  const before = s.before(at).replace(REST, "");
  const direct = /(?<![\w$.])(const|let|var)\s+$/.exec(before);
  if (direct !== null) return { keyword: direct[1] as Keyword, declarator: at };
  if (/^\s*:/.test(s.after(at + name.length)) || !/[[{,:]\s*$/.test(before))
    return undefined;
  if (/,\s*$/.test(before)) {
    const keyword = listKeyword(s, at);
    if (keyword !== undefined) return { keyword, declarator: at };
  }
  // Walk out through the patterns holding the name, each at a binding position of the one around it.
  for (
    let o = s.statementStart(at) - 1;
    o >= 0 && "{[".includes(s.masked[o]!);
  ) {
    const lead = s.before(o).replace(REST, "");
    const keyword = /(?<![\w$.])(const|let|var)\s*$/.exec(lead);
    if (keyword !== null)
      return { keyword: keyword[1] as Keyword, declarator: o };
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
  // The parameter's own text before the name, or before its outermost pattern: empty but for a rest's `...`, or a
  // parameter property's modifiers.
  const outer = index === 0 ? at : around[index - 1]!;
  const { start, own } = s.parameterOwning(paren, outer);
  if (!own || !PARAMETER_PROPERTY.test(s.masked.slice(start, outer)))
    return undefined;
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
  // A name after a member access's `.` is a property, but one after a rest's `...` may be a binding.
  const names = new RegExp(
    `(?<![\\w$])(?<!(?<!\\.\\.)\\.)${escapeRegExp(name)}(?![\\w$])`,
    "g",
  );
  for (const m of masked.matchAll(names)) {
    const at = m.index;
    const before = s.before(at);
    const after = s.after(at + name.length);
    const around = s.enclosing(at);

    const declared = declaringKeyword(s, at, name);
    if (declared !== undefined) {
      const kind = declared.keyword;
      // A destructured name is scoped like its declaration, by the brackets around the outermost pattern.
      const outside =
        declared.declarator === at ? around : s.enclosing(declared.declarator);
      let scope = s.blockScope(outside[0]);
      if (kind === "var") {
        const fn = outside.find(
          (o) => masked[o] === "{" && s.isFunctionBody(o),
        );
        scope = fn === undefined ? [0, masked.length] : [fn, s.closing(fn)];
      }
      const start = s.initializerStart(at + name.length);
      if (
        /(?<![\w$.])(?:const|let|var)\s+$/.test(before) &&
        start !== undefined
      ) {
        out.push({
          kind,
          scope,
          init: stripped.slice(start, expressionEnd(masked, start)).trim(),
        });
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
export function resolve(
  lexed: Lexed,
  name: string,
  at: number,
): Binding | undefined {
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
