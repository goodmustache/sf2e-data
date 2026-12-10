// SPDX-License-Identifier: Apache-2.0
// The environment a shell script reads: each `$NAME`, `${NAME…}`, `${#NAME}`, `${!NAME}`, name inside `(( ))` or
// `$(( ))` and `NAME+=`, for a name other than `_`, outside comments, single quotes, `$'…'`, escaped characters and the
// bodies of here-documents with a quoted delimiter, unless an assignment of that name is in effect where the read
// occurs. An assignment is in effect from where it happens to the end of the innermost `( )` or `$( )` around it, of
// its pipeline element when the pipeline has two or more, and of its list item when that runs with `&`, whichever is
// first; one under `local`, `declare` or `typeset` without `-g` in a function body only to the end of that body. An
// unquoted here-document's body reads like double-quoted text.

/** A name, with an optional array subscript, followed by `=` or `+=`; sticky, so it matches only at `lastIndex`. */
const ASSIGNMENT = /([A-Za-z_]\w*)(?:\[[^\]\n]*\])?\+?=/y;
/**
 * Where a command can start, past any blanks: the start of the text, after a newline, `;`, `&` (not the `&` of `<&`
 * or `>&`), `|` or `(`, or after a reserved word or `{` that a command can follow on the same line. In the scanned text
 * a `case` pattern's `)` is a `;`, so an arm's first command starts after it.
 */
const COMMAND_STARTS =
  /(?<=^|(?<![<>])[\n;&|(]|(?<![^\s;&|(])(?:if|then|elif|else|while|until|do|time|\{|!)[ \t])[ \t]*/g;
/** A text that ends where a command can start, by the same rule as {@link COMMAND_STARTS}. */
const ENDS_AT_COMMAND_START =
  /(?<=^|(?<![<>])[\n;&|(]|(?<![^\s;&|(])(?:if|then|elif|else|while|until|do|time|\{|!)[ \t])[ \t]*$/;
/** A builtin or reserved word whose arguments can assign, at a command start; sticky. */
const ASSIGNING_COMMAND =
  /(local|export|readonly|declare|typeset|read|for)(?=[ \t])/y;
/** A word that opens or closes a compound command, at a command start; sticky. */
const COMPOUND_WORD =
  /(if|while|until|for|select|case|\{|fi|done|esac|\})(?=[\s;&|()]|$)/y;
/** The word that closes each compound command's opening word. */
const CLOSER: Record<string, string> = {
  if: "fi",
  while: "done",
  until: "done",
  for: "done",
  select: "done",
  case: "esac",
  "{": "}",
};
/** A function definition up to the `{` that opens its body: `name() {`, `function name {` or `function name() {`. */
const FUNCTION =
  /(?:^|[\s;&|(])(?:function[ \t]+[A-Za-z_][\w-]*(?:[ \t]*\([ \t]*\))?|[A-Za-z_][\w-]*[ \t]*\([ \t]*\))\s*\{/gm;

/** A here-document that a line announced: its body follows that line and ends at the line equal to `delimiter`. */
interface Heredoc {
  delimiter: string;
  /** `<<-`: leading tabs are stripped from each line, the delimiter line's included. */
  stripTabs: boolean;
  /** The delimiter word has a quote or backslash, so nothing in the body is expanded. */
  quoted: boolean;
}

/**
 * The here-document operator (`<<WORD` or `<<-WORD`, not `<<<`) at `at`, with the length of the operator, or null.
 * The delimiter is the word with its quotes and backslashes removed.
 */
function heredocAt(
  source: string,
  at: number,
): { heredoc: Heredoc; length: number } | null {
  if (source[at - 1] === "<" || source[at + 2] === "<") return null;
  let i = at + 2;
  const stripTabs = source[i] === "-";
  if (stripTabs) i++;
  const length = i - at;
  while (source[i] === " " || source[i] === "\t") i++;
  let delimiter = "";
  let quoted = false;
  while (i < source.length && !/[\s;&|<>()]/.test(source[i]!)) {
    const c = source[i]!;
    if (c === "'" || c === '"') {
      const close = source.indexOf(c, i + 1);
      const stop = close === -1 ? source.length : close;
      delimiter += source.slice(i + 1, stop);
      quoted = true;
      i = stop + 1;
    } else if (c === "\\") {
      delimiter += source[i + 1] ?? "";
      quoted = true;
      i += 2;
    } else {
      delimiter += c;
      i++;
    }
  }
  return delimiter === "" && !quoted
    ? null
    : { heredoc: { delimiter, stripTabs, quoted }, length };
}

/**
 * The script's text with comments replaced by `#`, single-quoted and `$'…'` text and escaped characters by `.`
 * (newlines kept in comments and quotes), and, when `blankDouble` is set, double-quoted text and here-document bodies
 * too, so every index still points at the same character of the source. A `$( )` inside double quotes or an unquoted
 * here-document starts a new quoting context, so its own quotes nest. A here-document's body reads like double-quoted
 * text, where `'`, `"` and `#` are plain characters; a quoted delimiter's body and every delimiter line are blanked.
 * `(( ))` arithmetic does not open a subshell context, and `<<` inside arithmetic is a shift. In a `case WORD in …
 * esac` that starts at a command start, each pattern (after `in`, or after the `;;`, `;&` or `;;&` that ends the arm
 * before it) runs to its `)`, which becomes `;`, and a `(` that opens it becomes a blank, so the text's parens are those
 * of subshells and arithmetic.
 */
function blanked(source: string, blankDouble: boolean): string {
  let out = "";
  /** `out` with nothing hidden, for finding command starts inside hidden text. */
  let shown = "";
  /**
   * The open contexts, innermost last: `"`, `(` for a `$( )` or `( )`, `((` for arithmetic, a here-document, or a
   * `case`: `case` before its `in`, `case-pattern` in a pattern, `case-body` in an arm's commands.
   */
  const stack: (string | Heredoc)[] = [];
  /** Here-documents announced on the current line, whose bodies start after it. */
  const pending: Heredoc[] = [];
  const fill = (text: string, by = ".") => text.replace(/[^\n]/g, by);
  const put = (text: string, hide = false) => {
    out += hide ? ".".repeat(text.length) : text;
    shown += text;
  };
  /** Opens a `$( )` or `$(( ))` at `i`, returning the number of characters it takes. */
  const substitution = (i: number, hide: boolean) => {
    const length = source[i + 2] === "(" ? 3 : 2;
    stack.push(length === 3 ? "((" : "(");
    put(source.slice(i, i + length), hide);
    return length;
  };
  /** Follows a `case`'s structure through the word `word`, which starts where `shown` ends. */
  const caseWord = (word: string) => {
    const top = stack.at(-1);
    if (top === "case" && word === "in")
      stack[stack.length - 1] = "case-pattern";
    else if (
      word === "esac" &&
      (top === "case-pattern" ||
        (top === "case-body" && ENDS_AT_COMMAND_START.test(shown)))
    )
      stack.pop();
    else if (
      word === "case" &&
      top !== "case" &&
      top !== "case-pattern" &&
      ENDS_AT_COMMAND_START.test(shown)
    )
      stack.push("case");
  };
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!;
    const top = stack.at(-1);
    const double = top === '"';
    const hide =
      blankDouble && stack.some((s) => s === '"' || typeof s === "object");
    if (typeof top === "object") {
      const end = source.indexOf("\n", i);
      const stop = end === -1 ? source.length : end;
      if (i === 0 || source[i - 1] === "\n") {
        const line = source.slice(i, stop);
        if (
          (top.stripTabs ? line.replace(/^\t+/, "") : line) === top.delimiter
        ) {
          stack.pop();
          put(fill(line));
          i = stop - 1;
          continue;
        }
        if (top.quoted || blankDouble) {
          put(fill(source.slice(i, Math.min(stop + 1, source.length))));
          i = stop;
          continue;
        }
      }
      if (c === "\\") {
        put(source[i + 1] === "\n" || i + 1 >= source.length ? "." : "..");
        if (source[i + 1] !== "\n") i++;
      } else if (c === "$" && source[i + 1] === "(")
        i += substitution(i, hide) - 1;
      else put(c);
    } else if (c === "\\") {
      put(".".repeat(Math.min(2, source.length - i)));
      i++;
    } else if (double && c === "$" && source[i + 1] === "(")
      i += substitution(i, hide) - 1;
    else if (double && c === '"') {
      stack.pop();
      put(blankDouble ? "." : c);
    } else if (double) put(c, hide);
    else if (c === "'" || (c === "$" && source[i + 1] === "'")) {
      // In `$'…'` a backslash escapes the next character, a quote included.
      let end = c === "$" ? i + 2 : i + 1;
      while (end < source.length && source[end] !== "'")
        end += c === "$" && source[end] === "\\" ? 2 : 1;
      const stop = Math.min(end + 1, source.length);
      put(fill(source.slice(i, stop)));
      i = stop - 1;
    } else if (c === '"') {
      stack.push('"');
      put(blankDouble ? "." : c);
    } else if (c === "#" && (i === 0 || /[\s;&|(]/.test(source[i - 1]!))) {
      const end = source.indexOf("\n", i);
      const stop = end === -1 ? source.length : end;
      put(fill(source.slice(i, stop), "#"));
      i = stop - 1;
    } else {
      const operator =
        c === "<" && source[i + 1] === "<" && !stack.includes("((")
          ? heredocAt(source, i)
          : null;
      if (operator) {
        pending.push(operator.heredoc);
        put(source.slice(i, i + operator.length), hide);
        i += operator.length - 1;
        continue;
      }
      if (
        /[A-Za-z_]/.test(c) &&
        (i === 0 || /[\s;&|()]/.test(source[i - 1]!))
      ) {
        const word = /[A-Za-z_]\w*/y;
        word.lastIndex = i;
        const w = word.exec(source)![0];
        if (
          i + w.length === source.length ||
          /[\s;&|()]/.test(source[i + w.length]!)
        )
          caseWord(w);
      }
      let text = c;
      if (top === "case-pattern" && c === "(" && source[i - 1] !== "$")
        text = " ";
      else if (top === "case-pattern" && c === ")") {
        stack[stack.length - 1] = "case-body";
        text = ";";
      } else if (
        top === "case-body" &&
        c === ";" &&
        /[;&]/.test(source[i + 1] ?? "")
      ) {
        stack[stack.length - 1] = "case-pattern";
      } else if (c === "(") {
        if (source[i + 1] === "(") text = "((";
        stack.push(text);
      } else if (c === ")") {
        if (top === "((" && source[i + 1] === ")") {
          stack.pop();
          text = "))";
        } else if (top === "(") stack.pop();
      }
      put(text, hide);
      i += text.length - 1;
      const next = c === "\n" ? pending.shift() : undefined;
      if (next) stack.push(next);
    }
  }
  return out;
}

/** The index just past the shell word that starts at `start`, following `$( )`, `${ }` and `( )` nesting. */
function wordEnd(text: string, start: number): number {
  let depth = 0;
  let i = start;
  for (; i < text.length; i++) {
    const c = text[i]!;
    if (c === "(" || (c === "{" && (depth > 0 || text[i - 1] === "$"))) depth++;
    else if ((c === ")" || c === "}") && depth > 0) depth--;
    else if (depth === 0 && /[\s;&|)]/.test(c)) break;
  }
  return i;
}

/** Each `( )`, `$( )` or `<( )` as the indexes of its parens; `(( ))`, `$(( ))` and parens inside them are skipped. */
function subshells(text: string): [number, number][] {
  const spans: [number, number][] = [];
  const open: { at: number; kind: "subshell" | "arithmetic" | "group" }[] = [];
  for (let i = 0; i < text.length; i++) {
    const top = open.at(-1);
    if (text[i] === "(") {
      if (text[i + 1] === "(") {
        open.push({ at: i, kind: "arithmetic" });
        i++;
      } else
        open.push({
          at: i,
          kind: open.some((o) => o.kind === "arithmetic")
            ? "group"
            : "subshell",
        });
    } else if (text[i] === ")" && top !== undefined) {
      if (top.kind !== "arithmetic") {
        open.pop();
        if (top.kind === "subshell") spans.push([top.at, i]);
      } else if (text[i + 1] === ")") {
        open.pop();
        i++;
      }
    }
  }
  return spans;
}

/** Each function body as the indexes of its braces. */
function functionBodies(text: string): [number, number][] {
  const spans: [number, number][] = [];
  for (const m of text.matchAll(FUNCTION)) {
    const open = m.index + m[0].length - 1;
    let depth = 0;
    let i = open;
    for (; i < text.length; i++) {
      if (text[i] === "{") depth++;
      else if (text[i] === "}" && --depth === 0) break;
    }
    spans.push([open, i]);
  }
  return spans;
}

/** The index of the `close` that matches the `open` at `at`, or the last index if there is none. */
function matching(
  text: string,
  at: number,
  open: string,
  close: string,
): number {
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    if (text[i] === open) depth++;
    else if (text[i] === close && --depth === 0) return i;
  }
  return text.length - 1;
}

/**
 * The spans `[start, end]` of the commands that run in a subshell of their own: each element of a pipeline of two or
 * more (joined by `|` or `|&`, not `||`), from its start to the `|` after it or the end of the pipeline, and each item
 * of a command list that ends in `&` (not `&&`, nor the `&` of a redirection `<&`, `>&` or `&>`), from its start to
 * that `&`. A compound command (`( )`, `$( )`, `{ }`, `if … fi`, `while`, `until`, `for` or `select … done`, `case …
 * esac`) is one element of the pipeline around it and has pipelines and lists of its own. `(( ))`, `$(( ))`, `${ }`
 * and `[[ ]]` are skipped, so their operators separate nothing, and a newline separates commands only after one has
 * started.
 */
function backgroundSpans(text: string): [number, number][] {
  const starts = new Set(
    [...text.matchAll(COMMAND_STARTS)].map((m) => m.index + m[0].length),
  );
  const spans: [number, number][] = [];
  interface Frame {
    /** What closes the compound command: `)`, a reserved word or `}`, or nothing for the script. */
    closer: string;
    /** Where the current list item starts. */
    item: number;
    /** Where the current pipeline element starts. */
    element: number;
    /** The current pipeline's elements before `element`. */
    piped: [number, number][];
    /** Whether a command has started since the last separator. */
    content: boolean;
  }
  const frames: Frame[] = [
    { closer: "", item: 0, element: 0, piped: [], content: false },
  ];
  const open = (closer: string, at: number) =>
    frames.push({ closer, item: at, element: at, piped: [], content: false });
  const endPipeline = (frame: Frame, at: number) => {
    if (frame.piped.length > 0) spans.push(...frame.piped, [frame.element, at]);
    frame.piped = [];
  };
  const close = (at: number) => {
    endPipeline(frames.pop()!, at);
    frames.at(-1)!.content = true;
  };
  for (let i = 0; i < text.length; i++) {
    const frame = frames.at(-1)!;
    const c = text[i]!;
    const next = text[i + 1];
    if (c === "$" && next === "{") {
      i = matching(text, i + 1, "{", "}");
      frame.content = true;
    } else if (
      (c === "(" && next === "(") ||
      (c === "$" && next === "(" && text[i + 2] === "(")
    ) {
      i = matching(text, c === "$" ? i + 1 : i, "(", ")");
      if (text[i + 1] === ")") i++;
      frame.content = true;
    } else if (c === "[" && next === "[" && starts.has(i)) {
      const end = text.indexOf("]]", i);
      i = end === -1 ? text.length : end + 1;
      frame.content = true;
    } else if (c === "(") {
      frame.content = true;
      open(")", i + 1);
    } else if (c === ")") {
      if (frame.closer === ")") close(i);
    } else if (c === "|" && next === "|") {
      endPipeline(frame, i);
      frame.element = i + 2;
      frame.content = false;
      i++;
    } else if (c === "|" && text[i - 1] !== ">") {
      frame.piped.push([frame.element, i]);
      if (next === "&") i++;
      frame.element = i + 1;
      frame.content = false;
    } else if (c === "&" && next === "&") {
      endPipeline(frame, i);
      frame.element = i + 2;
      frame.content = false;
      i++;
    } else if (c === "&" && next !== ">" && !/[<>]/.test(text[i - 1] ?? "")) {
      endPipeline(frame, i);
      spans.push([frame.item, i]);
      frame.item = frame.element = i + 1;
      frame.content = false;
    } else if (c === ";" || (c === "\n" && frame.content)) {
      const terminator = /;;?&?/y;
      terminator.lastIndex = i;
      const length = c === ";" ? terminator.exec(text)![0].length : 1;
      endPipeline(frame, i);
      frame.item = frame.element = i + length;
      frame.content = false;
      i += length - 1;
    } else if (/\S/.test(c)) {
      COMPOUND_WORD.lastIndex = i;
      const word = starts.has(i) ? COMPOUND_WORD.exec(text)?.[1] : undefined;
      const functionBody =
        c === "{" && /\)\s*$/.test(text.slice(Math.max(0, i - 64), i));
      if (word !== undefined && word === frame.closer)
        close(i + word.length - 1);
      else if (word !== undefined && word in CLOSER) {
        frame.content = true;
        open(CLOSER[word]!, i + word.length);
      } else if (functionBody) {
        frame.content = true;
        open("}", i + 1);
      } else frame.content = true;
      if (word !== undefined) i += word.length - 1;
    }
  }
  while (frames.length > 0) endPipeline(frames.pop()!, text.length);
  return spans;
}

/**
 * Each name the script assigns, with the ranges `[from, to)` of indexes where an assignment is in effect: from the end
 * of the assigning word to whichever comes first of the closing paren of the innermost `( )` or `$( )` around it, the
 * end of its pipeline element or `&` list item ({@link backgroundSpans}) and the end of the script, or, under `local`,
 * `declare` or `typeset` without `-g` in a function body, to that body's `}` if sooner. An assignment counts only as a
 * whole command (`NAME=value`, several in a row, which a comment may follow, also as a `case` arm's first command), as
 * a `NAME=` or `NAME+=` word under `local`, `export`, `readonly`, `declare` or `typeset`, or as a name after `read` or
 * `for`, where that word is the command's first after any `NAME=value` prefixes; one followed by a command word sets
 * the variable for that command alone, a `NAME=` that is an argument sets nothing, and a bare name under a declaring
 * builtin keeps its value.
 */
function assignments(
  text: string,
): Map<string, { from: number; to: number }[]> {
  const scopes = [...subshells(text), ...backgroundSpans(text)];
  const bodies = functionBodies(text);
  const ranges = new Map<string, { from: number; to: number }[]>();
  const add = (name: string, from: number, functionLocal = false) => {
    let to = text.length;
    for (const [open, close] of functionLocal ? [...scopes, ...bodies] : scopes)
      if (open < from && from <= close && close < to) to = close;
    ranges.set(name, [...(ranges.get(name) ?? []), { from, to }]);
  };
  const blank = (i: number) => {
    while (text[i] === " " || text[i] === "\t") i++;
    return i;
  };
  /** The arguments of `builtin`, from `i`: each `NAME=` (or, for `read`, each name) assigns. */
  const builtinArguments = (builtin: string, i: number) => {
    const word =
      builtin === "read"
        ? /^([A-Za-z_]\w*)(?:\[[^\]\n]*\])?(?:\+?=|$)/
        : /^([A-Za-z_]\w*)(?:\[[^\]\n]*\])?\+?=/;
    const names: { name: string; end: number }[] = [];
    let global = false;
    for (;;) {
      i = blank(i);
      if (i >= text.length || /[\n;&|)<>]/.test(text[i]!)) break;
      const end = wordEnd(text, i);
      const arg = text.slice(i, end);
      if (arg.startsWith("-") && arg.includes("g")) global = true;
      const name = word.exec(arg);
      if (name) names.push({ name: name[1]!, end });
      i = end === i ? i + 1 : end;
    }
    const functionLocal =
      builtin === "local" ||
      ((builtin === "declare" || builtin === "typeset") && !global);
    for (const { name, end } of names) add(name, end, functionLocal);
  };
  for (const m of text.matchAll(COMMAND_STARTS)) {
    const names: { name: string; end: number }[] = [];
    let i = m.index + m[0].length;
    for (;;) {
      ASSIGNMENT.lastIndex = i;
      const a = ASSIGNMENT.exec(text);
      if (a === null) break;
      const end = wordEnd(text, i + a[0].length);
      names.push({ name: a[1]!, end });
      i = blank(end);
    }
    if (i >= text.length || /[\n;&|)#]/.test(text[i]!)) {
      for (const { name, end } of names) add(name, end);
      continue;
    }
    ASSIGNING_COMMAND.lastIndex = i;
    const command = ASSIGNING_COMMAND.exec(text)?.[1];
    if (command === "for") {
      const variable = /\s+([A-Za-z_]\w*)/y;
      variable.lastIndex = i + command.length;
      const v = variable.exec(text);
      if (v) add(v[1]!, variable.lastIndex);
    } else if (command !== undefined)
      builtinArguments(command, i + command.length);
  }
  return ranges;
}

/**
 * Each read of a variable, as its name and index: expansions and arithmetic in `text` (double-quoted text kept), and
 * each `NAME+=` in `code` (double-quoted text blanked), which reads the value it appends to.
 */
function reads(text: string, code: string): { name: string; at: number }[] {
  const out = [
    ...text.matchAll(/\$(?:\{[#!]?([A-Za-z_]\w*)|([A-Za-z_]\w*))/g),
  ].map((m) => ({
    name: (m[1] ?? m[2])!,
    at: m.index,
  }));
  for (const m of code.matchAll(
    /(?<![^\s;&|(])([A-Za-z_]\w*)(?:\[[^\]\n]*\])?\+=/g,
  ))
    out.push({ name: m[1]!, at: m.index });
  // `(( ))` counts only outside double quotes; `$(( ))` counts anywhere.
  for (const m of text.matchAll(/\$?\(\(/g)) {
    if (m[0] === "((" && code[m.index] !== "(") continue;
    const start = m.index + m[0].length;
    let depth = 2;
    let i = start;
    for (; i < text.length && depth > 0; i++) {
      if (text[i] === "(") depth++;
      else if (text[i] === ")") depth--;
    }
    const body = text.slice(start, i);
    for (const n of body.matchAll(/(?<![\w$#!{])[A-Za-z_]\w*/g))
      out.push({ name: n[0], at: start + n.index });
  }
  return out;
}

/** The names a shell script reads from its environment, sorted and without duplicates. */
export function shellScriptEnvReads(source: string): string[] {
  const code = blanked(source, true);
  const assigned = assignments(code);
  const names = reads(blanked(source, false), code)
    .filter(
      ({ name, at }) =>
        name !== "_" &&
        !(assigned.get(name) ?? []).some(
          ({ from, to }) => from <= at && at < to,
        ),
    )
    .map(({ name }) => name);
  return [...new Set(names)].sort();
}
