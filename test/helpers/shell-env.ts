// SPDX-License-Identifier: Apache-2.0
// The environment a shell script reads: each `$NAME` other than `$_`, `${NAME…}`, `${#NAME}`, `${!NAME}`, name
// inside `(( ))` or `$(( ))` and `NAME+=` outside comments, single quotes, `$'…'` and escaped characters, unless
// the script has already assigned that name where the read occurs.

/** A name, with an optional array subscript, followed by `=` or `+=`; sticky, so it matches only at `lastIndex`. */
const ASSIGNMENT = /([A-Za-z_]\w*)(?:\[[^\]\n]*\])?\+?=/y;
/** A reserved word or `{` that a command can follow on the same line. */
const KEYWORD = /(?:^|[\s;&|(])(?:if|then|elif|else|while|until|do|time|\{|!)(?=[ \t])/;
/** A `case` pattern up to its `)`, after `in` or after the `;;`, `;&` or `;;&` that ends the arm before it. */
const CASE_ARM = /(?:(?<!\S)in|;;&?|;&)\s*\(?[^()\n;]*\)/;
/** Where a command that starts with an assignment begins. */
const COMMAND_START = new RegExp(
  `(?:^|[;&|(]|${KEYWORD.source}|${CASE_ARM.source})[ \\t]*(?=${ASSIGNMENT.source})`,
  "gm",
);

/**
 * The script's text with comments replaced by `#`, single-quoted and `$'…'` text and escaped characters by `.`
 * (newlines kept in comments and quotes), and, when `blankDouble` is set, double-quoted text too, so every index still
 * points at the same character of the source. A `$( )` inside double quotes starts a new quoting context, so its own
 * quotes nest.
 */
function blanked(source: string, blankDouble: boolean): string {
  let out = "";
  /** The open contexts, innermost last: `"` for double quotes, `(` for a `$( )` or `( )` inside the script. */
  const stack: string[] = [];
  const fill = (text: string, by = ".") => text.replace(/[^\n]/g, by);
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!;
    const double = stack.at(-1) === '"';
    const hide = blankDouble && stack.includes('"');
    if (c === "\\") {
      out += ".".repeat(Math.min(2, source.length - i));
      i++;
    } else if (double && c === "$" && source[i + 1] === "(") {
      stack.push("(");
      out += hide ? ".." : "$(";
      i++;
    } else if (double && c === '"') {
      stack.pop();
      out += blankDouble ? "." : c;
    } else if (double) out += hide ? "." : c;
    else if (c === "'" || (c === "$" && source[i + 1] === "'")) {
      // In `$'…'` a backslash escapes the next character, a quote included.
      let end = c === "$" ? i + 2 : i + 1;
      while (end < source.length && source[end] !== "'") end += c === "$" && source[end] === "\\" ? 2 : 1;
      const stop = Math.min(end + 1, source.length);
      out += fill(source.slice(i, stop));
      i = stop - 1;
    } else if (c === '"') {
      stack.push('"');
      out += blankDouble ? "." : c;
    } else if (c === "#" && (i === 0 || /[\s;&|(]/.test(source[i - 1]!))) {
      const end = source.indexOf("\n", i);
      const stop = end === -1 ? source.length : end;
      out += fill(source.slice(i, stop), "#");
      i = stop - 1;
    } else {
      if (c === "(") stack.push("(");
      else if (c === ")" && stack.at(-1) === "(") stack.pop();
      out += hide ? "." : c;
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

/**
 * Each name the script assigns, with the earliest index from which the assignment is in effect. An assignment counts
 * only as a whole command (`NAME=value`, several in a row, which a comment may follow, also as a `case` arm's first
 * command) or under a declaring builtin or `for`; one followed by a command word sets the variable for that command
 * alone, and a `NAME=` that is an argument sets nothing.
 */
function assignments(text: string): Map<string, number> {
  const from = new Map<string, number>();
  const add = (name: string, at: number) => {
    if ((from.get(name) ?? Infinity) > at) from.set(name, at);
  };
  const blank = (i: number) => {
    while (text[i] === " " || text[i] === "\t") i++;
    return i;
  };
  for (const m of text.matchAll(COMMAND_START)) {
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
    if (i >= text.length || /[\n;&|)#]/.test(text[i]!)) for (const { name, end } of names) add(name, end);
  }
  for (const m of text.matchAll(/(?:^|[\s;&|(])for\s+([A-Za-z_]\w*)/gm)) add(m[1]!, m.index + m[0].length);
  for (const m of text.matchAll(/(?:^|[\s;&|(])(?:local|export|readonly|declare|typeset|read)(?=[ \t])/gm)) {
    let i = m.index + m[0].length;
    for (;;) {
      i = blank(i);
      if (i >= text.length || /[\n;&|)<>]/.test(text[i]!)) break;
      const end = wordEnd(text, i);
      const name = /^([A-Za-z_]\w*)(?:\[[^\]\n]*\])?(?:\+?=|$)/.exec(text.slice(i, end));
      if (name) add(name[1]!, end);
      i = end === i ? i + 1 : end;
    }
  }
  return from;
}

/**
 * Each read of a variable, as its name and index: expansions and arithmetic in `text` (double-quoted text kept), and
 * each `NAME+=` in `code` (double-quoted text blanked), which reads the value it appends to.
 */
function reads(text: string, code: string): { name: string; at: number }[] {
  const out = [...text.matchAll(/\$(?:\{[#!]?([A-Za-z_]\w*)|([A-Za-z_]\w*))/g)].map((m) => ({
    name: (m[1] ?? m[2])!,
    at: m.index,
  }));
  for (const m of code.matchAll(/(?<![^\s;&|(])([A-Za-z_]\w*)(?:\[[^\]\n]*\])?\+=/g))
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
    for (const n of body.matchAll(/(?<![\w$#!{])[A-Za-z_]\w*/g)) out.push({ name: n[0], at: start + n.index });
  }
  return out;
}

/** The names a shell script reads from its environment, sorted and without duplicates. */
export function shellScriptEnvReads(source: string): string[] {
  const code = blanked(source, true);
  const assigned = assignments(code);
  const names = reads(blanked(source, false), code)
    .filter(({ name, at }) => name !== "_" && (assigned.get(name) ?? Infinity) > at)
    .map(({ name }) => name);
  return [...new Set(names)].sort();
}
