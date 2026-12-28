// SPDX-License-Identifier: Apache-2.0
// Name resolution for static scans (GUARD-049): which declaration of a name a use at a given offset sees, by JavaScript's
// scoping. A scan that asks what a name holds asks it of that declaration, so a same-named binding in another scope,
// or one that shadows it, does not answer for the use.

/** The index after the bracket closing the one at `open`. */
export function closing(masked, open) {
  let depth = 0;
  for (let i = open; i < masked.length; i++) {
    if ("([{".includes(masked[i])) depth++;
    else if (")]}".includes(masked[i]) && --depth === 0) return i + 1;
  }
  return masked.length;
}

/** The first position at or after `from` that is not white space. */
function skipSpace(masked, from) {
  const space = /\s*/y;
  space.lastIndex = from;
  return space.exec(masked)[0].length + from;
}

/** The index after the word at `from`, or `from` when none starts there. */
function wordEnd(masked, from) {
  const word = /[$\w\p{ID_Continue}]+/uy;
  word.lastIndex = from;
  return word.exec(masked) === null ? from : word.lastIndex;
}

/** How many words and other characters `before` returns: enough for a class member's modifiers and what comes before them. */
const TOKENS = 5;

/** The last words and other characters before `at`, with each run of white space as one line break or space. */
function before(masked, at) {
  let out = "";
  let i = at;
  for (let n = 0; n < TOKENS && i > 0; n++) {
    let end = i;
    let line = false;
    while (i > 0 && /\s/.test(masked[i - 1]))
      line = masked[--i] === "\n" || line;
    if (i < end) out = (line ? "\n" : " ") + out;
    end = i;
    while (i > 0 && /[\w$]/.test(masked[i - 1])) i--;
    if (i === end) i--;
    out = masked.slice(Math.max(i, 0), end) + out;
  }
  return out;
}

/** Words before a type that leave a type still to come: `keyof T`, `new () => T`, `asserts x is T`, `<const T>`. */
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
  "const",
]);
/** Words that start a statement, which a `case f(a):` may come before, and are no type. */
const STATEMENT = new Set([
  "return",
  "throw",
  "try",
  "do",
  "yield",
  "let",
  "var",
]);
/** Words between two types: `x is T`, `A extends B ? C : D`. */
const TYPE_INFIX = new Set(["is", "extends"]);

/** The index after the `>` closing the type arguments or parameters opened by the `<` at `open`. */
function angleEnd(masked, open, close) {
  let depth = 0;
  for (let i = open; i < masked.length; i++) {
    const c = masked[i];
    if ("([{".includes(c)) i = close(i) - 1;
    else if (c === "=" && masked[i + 1] === ">") i++;
    else if (c === "<") depth++;
    else if (c === ">" && --depth === 0) return i + 1;
    else if (";)]}".includes(c)) return i;
  }
  return masked.length;
}

/** The index after the partner of the bracket or type list opened at `open`. */
const partner = (masked) => (open) =>
  masked[open] === "<"
    ? angleEnd(masked, open, (i) => closing(masked, i))
    : closing(masked, open);

/**
 * The end of the type annotation starting at `start` (just after its `:`): the type, through brackets, type arguments
 * and function types at any depth, up to what follows it, such as a body's `=>` or `{`, `=`, `,` or `;`. A
 * parenthesis followed by `=>` is a function type only if `fits` accepts where the type would then end: in a return
 * type, `(string | null) => body` is a parenthesised type and an arrow function's body. `conditions` counts the
 * `extends` before it whose `:` is still to come: only after one can a `?` and that `:` belong to the type.
 */
function typeEnd(
  masked,
  start,
  close = partner(masked),
  fits = () => true,
  conditions = 0,
) {
  let i = start;
  let end = start;
  // Whether a type is still to come: at the start, and after an operator or a prefix word.
  let operand = true;
  for (;;) {
    i = skipSpace(masked, i);
    const c = masked[i];
    if (c === undefined) return end;
    const word = wordEnd(masked, i);
    if (c === "(") {
      if (!operand) return end;
      i = close(i);
      const arrow = skipSpace(masked, i);
      // A function type's return type takes the rest of the type.
      const returned = masked.startsWith("=>", arrow)
        ? typeEnd(masked, arrow + 2, close, fits, conditions)
        : -1;
      if (returned !== -1 && fits(returned)) return returned;
      [operand, end] = [false, i];
    } else if (c === "{" || c === "[") {
      if (c === "{" && !operand) return end;
      [i, operand] = [close(i), false];
      end = i;
    } else if (c === "<") {
      i = close(i);
      if (!operand) end = i;
    } else if (c === '"' || c === "'" || c === "`") {
      if (!operand) return end;
      const q = masked.indexOf(c, i + 1);
      [i, operand] = [q === -1 ? masked.length : q + 1, false];
      end = i;
    } else if (word > i) {
      const text = masked.slice(i, word);
      if (STATEMENT.has(text)) return end;
      if (!operand) {
        if (!TYPE_INFIX.has(text)) return end;
        if (text === "extends") conditions++;
        operand = true;
      } else if (!TYPE_PREFIX.has(text)) operand = false;
      i = word;
      if (!operand) end = i;
    } else if (
      "|&".includes(c) ||
      (c === "-" && operand) ||
      (c === "." && !operand) ||
      ("?:".includes(c) && !operand && conditions > 0)
    ) {
      if (c === ":") conditions--;
      [i, operand] = [i + 1, true];
    } else return end;
  }
}

/** What stands before a `<` that opens type parameters: what comes before a value, or the start of a function or class. */
const TYPE_PARAMETERS =
  /(?:[=?:>]|(?<![\w$.])(?:async|(?:class|function\s?\*?)(?:\s?[\w$]+)?))\s?$/;

/**
 * The index after the `>` closing the type arguments or parameters that the `<` at `open` starts in an expression, or
 * undefined when that `<` compares or shifts. Only a list of types counts, so `x < y, a = 2 > 1` holds none; a `=` in
 * one is a type parameter's default.
 */
function typeListEnd(masked, open, close) {
  // A `<<` is a shift, unless the second `<` starts a generic function type.
  if (masked[open + 1] === "<") {
    const list = skipSpace(masked, close(open + 1));
    if (
      masked[list] !== "(" ||
      !masked.startsWith("=>", skipSpace(masked, close(list)))
    )
      return undefined;
  }
  const parameters = TYPE_PARAMETERS.test(before(masked, open));
  for (let i = open + 1; ;) {
    const end = typeEnd(masked, i, close);
    let next = skipSpace(masked, end);
    if (parameters && masked[next] === "=")
      next = skipSpace(masked, typeEnd(masked, next + 1, close));
    if (masked[next] === ">") return next + 1;
    if (masked[next] !== ",") return undefined;
    i = next + 1;
  }
}

/** Where a function's body starts when its head ends at `end`: just after its `=>`, or at its `{`. Undefined for none. */
function bodyStart(masked, end) {
  const i = skipSpace(masked, end);
  if (masked.startsWith("=>", i)) return i + 2;
  return masked[i] === "{" ? i : undefined;
}

/**
 * After a parameter list closing just before `close`: the range of its optional return type (empty when it has none),
 * and where its function's body starts: just after its `=>`, or at its `{`. Undefined when no body follows.
 */
export function functionHead(masked, close, closeAt = partner(masked)) {
  const colon = skipSpace(masked, close);
  const fits = (end) => bodyStart(masked, end) !== undefined;
  const end =
    masked[colon] === ":" ? typeEnd(masked, colon + 1, closeAt, fits) : colon;
  const body = bodyStart(masked, end);
  return body === undefined ? undefined : { type: [colon, end], body };
}

/** Where the initializer of a name declared just before `from` starts: past an optional type and the `=`. Undefined when it has none. */
export function initializerStart(masked, from, closeAt = partner(masked)) {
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
 * starts with one. The operators are those of TRAILING and LEADING.
 */
export function expressionEnd(masked, start, close = partner(masked)) {
  for (let i = start; i < masked.length; i++) {
    const c = masked[i];
    if ("([{".includes(c)) i = close(i) - 1;
    else if (")]};,".includes(c)) return i;
    else if (c === "\n") {
      if (!continues(masked, start, i)) return i;
      i = skipSpace(masked, i) - 1;
    }
  }
  return masked.length;
}

/** The operators that end a line before its expression's remainder, and those that start the remainder's line. */
const TRAILING =
  /(?:=>|[=+\-*/%&|^<>!~?:.]|\bin|\binstanceof|\btypeof|\bawait|\bvoid|\bnew)\s*$/;
const LEADING =
  /^\s*(?:\.(?!\.\.)|\?[.?]?|&&?|\|\|?|\*|%|\^|=|:|\+(?!\+)|-(?!-)|in\b|instanceof\b|as\b|satisfies\b)/;

/** Whether the line break at `at`, the first of its run of white space, sits inside an expression that began at `start`. */
function continues(masked, start, at) {
  let end = at;
  while (end > start && /\s/.test(masked[end - 1])) end--;
  // Longer than any operator of TRAILING and the character before it.
  const last = masked.slice(Math.max(start, end - 16), end);
  if (/(?:\+\+|--)$/.test(last)) return false;
  const next = skipSpace(masked, at);
  return TRAILING.test(last) || LEADING.test(masked.slice(next, next + 16));
}

const CONTROL = /(?<![\w$])(?:if|for(?:\s+await)?|while|switch|with)\s*$/;
/**
 * What makes a parenthesis after it a call's: the end of a value, so a name, but not a word that an expression comes
 * after.
 */
const CALLEE =
  /(?:[)\]]|(?<![\w$])(?!(?:async|default|do|else|in|of|return|throw|yield)\s?$)[\w$]+)\s?$/;
/** The words that an arrow function comes after only in the head of a `for`, where no conditional is open. */
const FOR_OPERAND = /(?:in|of)\s?$/;
const CATCH = /(?<![\w$])catch\s*$/;
/**
 * The modifiers that may come before a class member's name, at the start of the member: not after a line that ends in
 * an operator other than `++` or `--`.
 */
const MEMBER_PREFIX =
  /(?:[;{}]|(?<!(?:[?:=*%&|^<]|(?<!\+)\+|(?<!-)-))\n)\s*(?:(?:public|private|protected|static|readonly|declare|abstract|override|accessor)\s+)*#?$/;
/** What may come before a parameter's name or pattern: the modifiers of a constructor's parameter property, and `...`. */
const PARAMETER_PREFIX =
  /\s*(?:(?:public|private|protected|readonly|override)\s+(?=[\w$]))*(?:\.\.\.)?\s*/y;
/** What may come before a pattern's element. */
const ELEMENT_PREFIX = /\s*(?:\.\.\.)?\s*/y;
/** What comes before a `const` that starts no declaration: `as const`, or a type parameter's `<const T>`. */
const NO_DECLARATION = /(?:[<,]|(?<![\w$.])as)\s?$/;
/** Words after which a value is still to come, so that no statement ends at a line break there. */
const VALUE_PREFIX = new Set([
  "as",
  "await",
  "delete",
  "extends",
  "in",
  "instanceof",
  "is",
  "keyof",
  "new",
  "satisfies",
  "typeof",
  "void",
]);
/** What starts a line that goes on with the complete value before it, where no statement can end. */
const CONTINUATION =
  /[([`=*/%&|^<>?:.]|!=|\+(?!\+)|-(?!-)|(?:in|instanceof)(?![\w$])/y;
/** A string or regex literal, whose content is masked. */
const LITERAL = /(["'/])\s*\1/y;

/** The index after what the sticky `pattern` matches at `from`, or `from`. */
function skip(pattern, masked, from) {
  pattern.lastIndex = from;
  return pattern.exec(masked) === null ? from : pattern.lastIndex;
}

/** The bracket structure of a source, computed once: each bracket's partner, and each position's innermost open bracket and statement start. */
class Structure {
  masked;
  stripped;
  /** For an open bracket, the index after its partner; for a `<`, its `angleEnd`. */
  close;
  /** For each position, the innermost open bracket before it and still open, or -1. */
  inner;
  /** For each position, the start of its statement: just after the `;` or open bracket before it at its own depth. */
  statement;
  /**
   * The names that `const`, `let`, `var`, parameters and imports declare, by offset: the kind, and a function giving the scope
   * or, for the first three, the declarator (the name, or the outermost pattern holding it) and whether it comes right
   * after its keyword. Computed once, on first use; a scope only when its name is asked for, as finding the end of each
   * of many nested bodies takes quadratic time.
   */
  bound;
  /** For each function body's `{`, its parameter list's `(`. */
  bodies = new Map();
  /** The `{` of each class body. */
  classes = new Set();
  /**
   * Positions inside a type, whose parentheses are no parameter list: a return type, a declaration's or a class
   * property's type, an interface's body, or a type alias's type.
   */
  types;
  declarations = new Map();

  constructor({ masked, stripped }) {
    this.masked = masked;
    this.stripped = stripped;
    const n = masked.length;
    this.close = new Int32Array(n).fill(n);
    this.inner = new Int32Array(n + 1);
    this.statement = new Int32Array(n + 1);
    const stack = [];
    const starts = [0];
    // The `<` still open, and how many of them stand outside each open bracket.
    const angles = [];
    const outer = [0];
    const endAngles = (at) => {
      while (angles.length > outer.at(-1)) this.close[angles.pop()] = at;
    };
    for (let i = 0; i <= n; i++) {
      this.inner[i] = stack.at(-1) ?? -1;
      this.statement[i] = starts.at(-1);
      const c = masked[i];
      if (c === undefined) break;
      if ("([{".includes(c)) {
        stack.push(i);
        starts.push(i + 1);
        outer.push(angles.length);
      } else if (")]}".includes(c)) {
        endAngles(i);
        const o = stack.pop();
        if (o !== undefined) this.close[o] = i + 1;
        if (starts.length > 1) {
          starts.pop();
          outer.pop();
        }
      } else if (c === ";") {
        endAngles(i);
        starts[starts.length - 1] = i + 1;
      } else if (c === "<") angles.push(i);
      else if (
        c === ">" &&
        masked[i - 1] !== "=" &&
        angles.length > outer.at(-1)
      )
        this.close[angles.pop()] = i + 1;
    }
  }

  closing(open) {
    return this.close[open];
  }

  closeAt = (open) => this.closing(open);

  /** The end of the type arguments or parameters that the `<` at `open` starts, if it does. */
  typeListEnd = (open) => typeListEnd(this.masked, open, this.closeAt);

  /** The end of the type annotation starting at `start`. */
  typeEnd(start) {
    return typeEnd(this.masked, start, this.closeAt);
  }

  /** Where the initializer of a name declared just before `from` starts, if it has one. */
  initializerStart(from) {
    return initializerStart(this.masked, from, this.closeAt);
  }

  statementStart(at) {
    return this.statement[at];
  }

  /** The open brackets around `at`, innermost first. */
  enclosing(at) {
    const out = [];
    for (let o = this.inner[at]; o !== -1; o = this.inner[o]) out.push(o);
    return out;
  }

  /** The end of the body of the function whose head ends at `from` (just after its parameters or `=>`). */
  bodyEnd(from) {
    const start = skipSpace(this.masked, from);
    return this.masked[start] === "{"
      ? this.closing(start)
      : expressionEnd(this.masked, start, this.closeAt);
  }

  /**
   * Finds the declared names, and marks the types: those of `const`, `let` and `var` names and of class properties,
   * interface bodies, and type aliases' types. The parameter lists come last, left to right, so that the parentheses
   * inside a type, and those inside a return type, are not taken for one.
   */
  scan() {
    if (this.bound !== undefined) return;
    const { masked } = this;
    this.bound = new Map();
    this.types = new Uint8Array(masked.length);
    for (const { index, 0: keyword } of masked.matchAll(
      /(?<![\w$.])(?:const|let|var|import)(?![\w$])/g,
    )) {
      const from = skipSpace(masked, index + keyword.length);
      if (keyword === "import") this.bindImport(from);
      else if (!NO_DECLARATION.test(before(masked, index)))
        this.bindDeclarators(keyword, from);
    }
    // The keyword is followed by a name, a heritage clause or the body; `class` as an object's key is not.
    for (const m of masked.matchAll(
      /(?<![\w$.])(class|interface)\b(?=\s*[\w${])/g,
    )) {
      const body = this.bodyOf(m.index + m[0].length);
      if (body === undefined) continue;
      if (m[1] === "interface") this.types.fill(1, body, this.closing(body));
      else {
        this.classes.add(body);
        this.markProperties(body);
      }
    }
    for (const m of masked.matchAll(/(?<![\w$.])type\s+[\w$]+\s*/g)) {
      let eq = m.index + m[0].length;
      if (masked[eq] === "<") eq = skipSpace(masked, this.closing(eq));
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
      if (this.types[open] === 1 || this.isControl(open, CONTROL)) continue;
      const head = functionHead(masked, this.closing(open), this.closeAt);
      // A class body after a parenthesis ends a heritage clause.
      if (
        head === undefined ||
        this.classes.has(head.body) ||
        this.elseColon(open, head)
      )
        continue;
      this.types.fill(1, ...head.type);
      this.bindParameters(open, () => [open, this.bodyEnd(head.body)]);
      const brace = skipSpace(masked, head.body);
      if (masked[brace] === "{") this.bodies.set(brace, open);
    }
  }

  /** Whether the `(` at `open` is that of a statement whose keyword `pattern` matches, not of a class's method so named. */
  isControl(open, pattern) {
    return (
      !this.classes.has(this.inner[open]) &&
      pattern.test(before(this.masked, open))
    );
  }

  /** Binds the names of the declaration list whose first declarator is at `from`, after `kind`, and marks their types. */
  bindDeclarators(kind, from) {
    const { masked } = this;
    for (let at = from; ;) {
      const end = this.bind(at, { kind, declarator: at, first: at === from });
      if (end === at) return;
      let next = skipSpace(masked, end);
      if (masked[next] === "!") next = skipSpace(masked, next + 1);
      if (masked[next] === ":") {
        const type = this.typeEnd(next + 1);
        this.types.fill(1, next + 1, type);
        next = skipSpace(masked, type);
      }
      if (masked[next] === "=") next = this.initializerEnd(next + 1);
      if (masked[next] !== ",") return;
      at = skipSpace(masked, next + 1);
    }
  }

  /**
   * The end of the initializer starting at `from`: the `,`, `;` or closing bracket after it, or what follows the line
   * break that ends its statement. A line break does so after a complete value, unless the next line goes on with it.
   */
  initializerEnd(from) {
    const { masked } = this;
    let complete = false;
    // Whether the body of a function or class is still to come.
    let head = false;
    for (let i = from; i < masked.length;) {
      const c = masked[i];
      const space = skipSpace(masked, i);
      const word = wordEnd(masked, i);
      if (space > i) {
        const ends =
          complete &&
          !head &&
          masked.slice(i, space).includes("\n") &&
          skip(CONTINUATION, masked, space) === space;
        i = space;
        if (ends) return i;
      } else if (";)]}".includes(c) || (c === "," && !head)) return i;
      else if ("([{".includes(c)) {
        i = this.closing(i);
        complete = true;
        if (c === "{") head = false;
      } else if (c === "`") {
        i = this.templateEnd(i);
        complete = true;
      } else if (skip(LITERAL, masked, i) > i) {
        i = skip(LITERAL, masked, i);
        complete = true;
      } else if (word > i) {
        const text = masked.slice(i, word);
        if (/[.#]\s?$/.test(before(masked, i))) complete = true;
        else {
          complete = !VALUE_PREFIX.has(text);
          if (text === "function" || text === "class") head = true;
        }
        i = word;
      } else if (c === "<" && this.typeListEnd(i) !== undefined) {
        i = this.typeListEnd(i);
      } else if (c === ":" && head) {
        i = this.typeEnd(i + 1);
      } else if (/^(?:\+\+|--|!)/.test(masked.slice(i, i + 2))) {
        // Before or after a value, neither completes it nor asks for another.
        i += c === "!" ? 1 : 2;
      } else {
        // A decorator's class is still to come.
        if (c === "@") head = true;
        complete = false;
        i++;
      }
    }
    return masked.length;
  }

  /** The index after the template literal at `at`. */
  templateEnd(at) {
    const { masked } = this;
    let i = skipSpace(masked, at + 1);
    while (masked.startsWith("${", i))
      i = skipSpace(masked, this.closing(i + 1));
    return i + 1;
  }

  /** Binds the names of the parameter list at `paren`, whose scope `scope` gives. */
  bindParameters(paren, scope) {
    const { masked } = this;
    const close = this.closing(paren) - 1;
    for (let i = paren + 1; i < close;) {
      const at = skip(PARAMETER_PREFIX, masked, i);
      let next = skipSpace(masked, this.bind(at, { kind: "parameter", scope }));
      if (masked[next] === "?") next = skipSpace(masked, next + 1);
      if (masked[next] === ":") next = this.typeEnd(next + 1);
      i = this.elementEnd(next, close);
    }
  }

  /**
   * Binds the names of the import whose clause starts at `from`, just after its keyword. What has no `from "…"` or `=`
   * after its names, such as `import.meta` or `import(…)`, is no import statement.
   */
  bindImport(from) {
    const { masked } = this;
    const names = [];
    let at = from;
    let next = skipSpace(masked, wordEnd(masked, at));
    // The `type` of `import type a from`, but not of `import type from`; also an import's phase.
    if (
      skip(/type|source|defer/y, masked, at) > at &&
      !/[,=]/.test(masked[next]) &&
      !this.fromClause(next)
    ) {
      at = next;
      next = skipSpace(masked, wordEnd(masked, at));
    }
    if (next > at) {
      names.push(at);
      if (masked[next] === ",") next = skipSpace(masked, next + 1);
    }
    if (masked[next] === "*") {
      const as = skipSpace(masked, next + 1);
      const name = skipSpace(masked, wordEnd(masked, as));
      names.push(name);
      next = wordEnd(masked, name);
    } else if (masked[next] === "{") {
      const end = this.closing(next);
      // The last word before a comma or the brace is the name an element binds.
      let last;
      for (let i = next + 1; i < end; i++) {
        const word = wordEnd(masked, i);
        if (word > i) [last, i] = [i, word - 1];
        else if (",}".includes(masked[i]) && last !== undefined) {
          names.push(last);
          last = undefined;
        }
      }
      next = end;
    }
    next = skipSpace(masked, next);
    if (masked[next] !== "=" && !this.fromClause(next)) return;
    const scope = () => [0, masked.length];
    for (const name of names) this.bound.set(name, { kind: "import", scope });
  }

  /** Whether an import's `from "…"` is at `at`. */
  fromClause(at) {
    const { masked } = this;
    const end = wordEnd(masked, at);
    return (
      masked.slice(at, end) === "from" &&
      /["']/.test(masked[skipSpace(masked, end)] ?? "")
    );
  }

  /** Binds the name at `at`, or the names of the pattern there, as `binding`; the index after it, or `at` for neither. */
  bind(at, binding) {
    const { masked } = this;
    const pattern = (i) => masked[i] === "{" || masked[i] === "[";
    const pending = [at];
    for (let i = pending.pop(); i !== undefined; i = pending.pop()) {
      if (!pattern(i)) {
        if (wordEnd(masked, i) > i) this.bound.set(i, binding);
        continue;
      }
      const close = this.closing(i) - 1;
      for (let element = i + 1; element < close;) {
        let target = skip(ELEMENT_PREFIX, masked, element);
        const colon = skipSpace(masked, this.keyEnd(target));
        if (masked[colon] === ":") target = skipSpace(masked, colon + 1);
        pending.push(target);
        element = this.elementEnd(target, close);
      }
    }
    return pattern(at) ? this.closing(at) : wordEnd(masked, at);
  }

  /** The index after the pattern's key at `at`: a name, a string, a number or a computed key. */
  keyEnd(at) {
    const { masked } = this;
    if (masked[at] === "[") return this.closing(at);
    return skip(/[^:,={}\]]+/y, masked, at);
  }

  /** The index after the comma ending the pattern's element or the parameter that holds `from`, or `end` for the last. */
  elementEnd(from, end) {
    const { masked } = this;
    for (let i = from; i < end;) {
      const c = masked[i];
      if (c === ",") return i + 1;
      if ("([{".includes(c)) i = this.closing(i);
      else i = (c === "<" ? this.typeListEnd(i) : undefined) ?? i + 1;
    }
    return end;
  }

  /**
   * The `{` opening the body of the class or interface whose head starts at `from`, just after its keyword: the first
   * `{` outside the head's brackets and type arguments. Undefined when the head ends first, as an object key does.
   */
  bodyOf(from) {
    const { masked } = this;
    for (let i = from; i < masked.length;) {
      const c = masked.charAt(i);
      if (c === "{") return i;
      if (";:=)]}".includes(c)) return undefined;
      i = "([<".includes(c) ? this.closing(i) : i + 1;
    }
    return undefined;
  }

  /**
   * Marks the type of each property declared directly in the class body at `open`: a name after nothing but modifiers
   * since the member's start, then an optional `?` or `!`, and a `:`. A method's parameters, and an initializer's
   * expressions, are not directly in the body.
   */
  markProperties(open) {
    const { masked } = this;
    const end = this.closing(open);
    for (const m of masked
      .slice(open, end)
      .matchAll(/(?<![\w$])[\w$]+\s*(?:[?!]\s*)?:/g)) {
      const at = open + m.index;
      if (this.inner[at] !== open || !MEMBER_PREFIX.test(before(masked, at)))
        continue;
      const start = at + m[0].length;
      this.types.fill(1, start, this.typeEnd(start));
    }
  }

  /**
   * Whether the `:` that `head` reads as the return-type colon after the parenthesis at `open` is a conditional's else
   * instead: the parenthesis is a call's and an arrow follows, or it is in the true branch of a conditional, and with
   * the `:` taken as a return type, the expression after the body has too few `:` left to close the conditionals open
   * before the parenthesis.
   */
  elseColon(open, head) {
    const { masked } = this;
    if (head.type[0] === head.type[1]) return false;
    const arrow = masked.startsWith("=>", head.body - 2);
    if (arrow && CALLEE.test(before(masked, open))) return true;
    // The `?` of an optional method, not of a conditional with an arrow function.
    if (masked[open - 1] === "?" && !arrow) return false;
    const pending = this.conditionals(
      this.statementStart(open),
      open,
      false,
    ).open;
    if (pending === 0) return false;
    if (arrow && FOR_OPERAND.test(before(masked, open))) return true;
    return this.conditionals(head.body, masked.length, true).closed < pending;
  }

  /**
   * Walks the expression from `from` to `to` at its own depth, skipping brackets, type arguments and the types found:
   * how many conditionals' `?` are left without their `:`, and how many `:` close conditionals that opened before
   * `from`. A `,` starts a new expression; when `stop` is set, it, a `;` or a closing bracket ends the walk.
   */
  conditionals(from, to, stop) {
    const { masked } = this;
    let [open, closed] = [0, 0];
    for (let i = from; i < to; i++) {
      const c = masked[i];
      if (this.types[i] === 1) continue;
      if ("([{".includes(c)) i = this.closing(i) - 1;
      else if (c === "<") i = (this.typeListEnd(i) ?? i + 1) - 1;
      else if (")]};".includes(c) || (c === "," && stop)) break;
      else if (c === ",") open = 0;
      else if (
        c === "?" &&
        masked[i - 1] !== "?" &&
        !/^(?:\?|\.(?!\d))/.test(masked.slice(i + 1, i + 3)) &&
        // An optional method without a return type.
        !(
          masked[i + 1] === "(" &&
          masked[skipSpace(masked, this.closing(i + 1))] === "{"
        )
      )
        open++;
      else if (c === ":")
        [open, closed] = open > 0 ? [open - 1, closed] : [open, closed + 1];
    }
    return { open, closed };
  }

  /** Whether the `{` at `open` is a function's body or a class's static block, which scope a `var`. */
  isFunctionBody(open) {
    this.scan();
    const paren = this.bodies.get(open);
    if (paren !== undefined) return !this.isControl(paren, CATCH);
    return /(?:=>|(?<![\w$.])static)\s*$/.test(before(this.masked, open));
  }

  /** The scope of a block-scoped declaration whose innermost open bracket is `inner`: its block, its `for` statement, or the file. */
  blockScope(inner) {
    if (inner === undefined) return [0, this.masked.length];
    if (
      this.masked[inner] === "(" &&
      /(?<![\w$.])for\s*(?:await\s*)?$/.test(before(this.masked, inner))
    )
      return [inner, this.bodyEnd(this.closing(inner))];
    return [inner, this.closing(inner)];
  }
}

const structures = new WeakMap();
function structure(lexed) {
  let s = structures.get(lexed);
  if (s === undefined) structures.set(lexed, (s = new Structure(lexed)));
  return s;
}

/**
 * The offsets of `name` in `masked` where it stands whole: no character of a name beside it, and no `.` before it unless
 * that `.` ends a `...` (a name after a member access's `.` is a property, but one after a rest's `...` may be a
 * binding). None for the empty name.
 */
function occurrences(masked, name) {
  const found = [];
  if (name === "") return found;
  // Two code units, as a letter may take both.
  const part = (at) =>
    /[$\p{ID_Continue}]$/u.test(masked.slice(Math.max(0, at - 2), at));
  for (let at = masked.indexOf(name); at !== -1;) {
    const member =
      masked[at - 1] === "." &&
      !(masked[at - 2] === "." && masked[at - 3] === ".");
    const whole =
      !member &&
      !part(at) &&
      wordEnd(masked, at + name.length) === at + name.length;
    if (whole) found.push(at);
    at = masked.indexOf(name, at + (whole ? name.length : 1));
  }
  return found;
}

/** Every declaration of `name` in `lexed`. */
function declarationsOf(lexed, name) {
  const s = structure(lexed);
  const cached = s.declarations.get(name);
  if (cached !== undefined) return cached;
  const { masked, stripped } = s;
  const out = [];
  s.scan();
  for (const at of occurrences(masked, name)) {
    const end = at + name.length;
    const arrow = skipSpace(masked, end);
    const binding = s.bound.get(at);
    if (binding?.scope !== undefined) {
      out.push({ kind: binding.kind, scope: binding.scope() });
    } else if (binding !== undefined) {
      const { kind, declarator, first } = binding;
      // A destructured name is scoped like its declaration, by the brackets around the outermost pattern.
      const outside = s.enclosing(declarator);
      let scope = s.blockScope(outside[0]);
      if (kind === "var") {
        const fn = outside.find((o) => s.isFunctionBody(o));
        scope = fn === undefined ? [0, masked.length] : [fn, s.closing(fn)];
      }
      const start =
        first && declarator === at ? s.initializerStart(end) : undefined;
      if (start === undefined) out.push({ kind, scope });
      else
        out.push({
          kind,
          scope,
          init: stripped
            .slice(start, expressionEnd(masked, start, s.closeAt))
            .trim(),
        });
    } else if (
      /(?<![\w$.])(?:function\s*\*?|class)\s*$/.test(before(masked, at))
    ) {
      out.push({
        kind: "declaration",
        scope: s.blockScope(s.enclosing(at)[0]),
      });
    } else if (masked.startsWith("=>", arrow) && s.types[at] === 0) {
      out.push({ kind: "parameter", scope: [at, s.bodyEnd(arrow + 2)] });
    }
  }
  s.declarations.set(name, out);
  return out;
}

/**
 * The declaration of `name` that a use at `at` sees: the innermost one whose scope holds `at`. Undefined when none
 * does, or when two share the innermost scope.
 */
export function resolve(lexed, name, at) {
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
