// SPDX-License-Identifier: Apache-2.0
// A tokenizer for the static scans of the code (GUARD-010): one left-to-right pass that knows comments, strings, template
// literals and regex literals, so none of them is read as code.

/** One argument of a call: its text in `stripped` (trimmed), its text in `masked` (trimmed) and where it starts in both. */
export interface Arg {
  text: string;
  masked: string;
  start: number;
}

/** The source twice, each the length of the source with its line structure kept. */
export interface Lexed {
  /** Comments blanked; literals as written. */
  stripped: string;
  /** Comments blanked, and the contents of strings, template text and regex literals too (the delimiters stay). Code inside `${…}` stays. */
  masked: string;
}

const KEYWORDS_BEFORE_REGEX = new Set([
  "return",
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
  "default",
]);
const KEYWORDS_BEFORE_PAREN = new Set(["if", "while", "for", "with"]);
const CHARS_BEFORE_REGEX = "(,=:[!&|?{};+-*%<>~^";

const blank = (c: string): string => (c === "\n" || c === "\r" ? c : " ");

/** The word that ends at `end` in `code`, and whether a `.` precedes it. */
function wordBefore(
  code: string[],
  end: number,
): { word: string; member: boolean } {
  let start = end;
  while (start > 0 && /[\w$]/.test(code[start - 1]!)) start--;
  let before = start;
  while (before > 0 && /\s/.test(code[before - 1]!)) before--;
  return {
    word: code.slice(start, end).join(""),
    member: code[before - 1] === ".",
  };
}

/** True if a `/` after `code` (the masked text so far) opens a regex literal, not a division. `closedStatementParen` is true when the last `)` closed the parenthesis of `if`, `while`, `for` or `with`. */
function regexAllowed(code: string[], closedStatementParen: boolean): boolean {
  let end = code.length;
  while (end > 0 && /\s/.test(code[end - 1]!)) end--;
  if (end === 0) return true;
  const c = code[end - 1]!;
  if (c === ")") return closedStatementParen;
  if (c === "!") {
    // A postfix non-null assertion (`a.length! / 2`) ends an expression; a prefix `!` starts one.
    let before = end - 1;
    while (before > 0 && /\s/.test(code[before - 1]!)) before--;
    const p = code[before - 1];
    if (p === ")" || p === "]") return false;
    if (p !== undefined && /[\w$]/.test(p))
      return KEYWORDS_BEFORE_REGEX.has(wordBefore(code, before).word);
  }
  if ((c === "+" || c === "-") && code[end - 2] === c) return false;
  if (CHARS_BEFORE_REGEX.includes(c)) return true;
  if (!/[\w$]/.test(c)) return false;
  return KEYWORDS_BEFORE_REGEX.has(wordBefore(code, end).word);
}

/** Blanks comments, and the contents of string, template and regex literals, in one pass. */
export function lex(source: string): Lexed {
  const n = source.length;
  const stripped: string[] = [];
  const masked: string[] = [];
  /** For each open `${`, the depth of the braces opened in it since. */
  const braces: number[] = [];
  /** For each open `(`, whether it follows `if`, `while`, `for` or `with`. */
  const parens: boolean[] = [];
  let closedStatementParen = false;
  // Both walk UTF-16 code units, not code points, so each output keeps the source's offsets past a surrogate pair.
  const emit = (text: string, literal: boolean): void => {
    for (const c of text.split("")) {
      stripped.push(c);
      masked.push(literal ? blank(c) : c);
    }
  };
  const comment = (text: string): void => {
    for (const c of text.split("")) {
      stripped.push(blank(c));
      masked.push(blank(c));
    }
  };
  /** Template text from `i`, up to and including the closing backtick or the `${`; returns the next index. */
  const templateText = (from: number): number => {
    let i = from;
    while (i < n) {
      const c = source[i]!;
      if (c === "\\") {
        emit(source.slice(i, i + 2), true);
        i += 2;
      } else if (c === "`") {
        emit(c, false);
        return i + 1;
      } else if (c === "$" && source[i + 1] === "{") {
        emit("${", false);
        braces.push(0);
        return i + 2;
      } else {
        emit(c, true);
        i++;
      }
    }
    return n;
  };
  for (let i = 0; i < n;) {
    const c = source[i]!;
    const d = source[i + 1];
    if (c === "/" && d === "/") {
      const end = source.indexOf("\n", i);
      const stop = end === -1 ? n : end;
      comment(source.slice(i, stop));
      i = stop;
    } else if (c === "/" && d === "*") {
      const end = source.indexOf("*/", i + 2);
      const stop = end === -1 ? n : end + 2;
      comment(source.slice(i, stop));
      i = stop;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && source[j] !== c && source[j] !== "\n")
        j += source[j] === "\\" ? 2 : 1;
      const stop = source[j] === c ? j + 1 : Math.min(j, n);
      emit(source[i]!, false);
      emit(source.slice(i + 1, stop - (source[j] === c ? 1 : 0)), true);
      if (source[j] === c) emit(c, false);
      i = stop;
    } else if (c === "`") {
      emit(c, false);
      i = templateText(i + 1);
    } else if (c === "/" && regexAllowed(masked, closedStatementParen)) {
      let j = i + 1;
      let inClass = false;
      for (
        ;
        j < n && source[j] !== "\n" && (inClass || source[j] !== "/");
        j++
      ) {
        if (source[j] === "\\") j++;
        else if (source[j] === "[") inClass = true;
        else if (source[j] === "]") inClass = false;
      }
      if (source[j] === "/") {
        emit(c, false);
        emit(source.slice(i + 1, j), true);
        emit("/", false);
        i = j + 1;
      } else {
        emit(c, false);
        i++;
      }
    } else if (
      c === "}" &&
      braces.length > 0 &&
      braces[braces.length - 1] === 0
    ) {
      braces.pop();
      emit(c, false);
      i = templateText(i + 1);
    } else {
      if (c === "(") {
        let end = masked.length;
        while (end > 0 && /\s/.test(masked[end - 1]!)) end--;
        const { word, member } = wordBefore(masked, end);
        parens.push(!member && KEYWORDS_BEFORE_PAREN.has(word));
      } else if (c === ")") closedStatementParen = parens.pop() ?? false;
      if (braces.length > 0 && c === "{") braces[braces.length - 1]!++;
      else if (braces.length > 0 && c === "}") braces[braces.length - 1]!--;
      emit(c, false);
      i++;
    }
  }
  return { stripped: stripped.join(""), masked: masked.join("") };
}

/** The arguments of the call whose `(` is at `open`, split at top-level commas; the rest of the text if the call is unbalanced. */
export function callArgs(lexed: Lexed, open: number): Arg[] {
  const { stripped, masked } = lexed;
  const args: Arg[] = [];
  let depth = 0;
  let start = open + 1;
  const push = (end: number): void => {
    const raw = masked.slice(start, end);
    const lead = raw.length - raw.trimStart().length;
    if (raw.trim() !== "")
      args.push({
        text: stripped.slice(start + lead, end).trimEnd(),
        masked: raw.trim(),
        start: start + lead,
      });
  };
  for (let i = open; i < masked.length; i++) {
    const c = masked[i]!;
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c) && --depth === 0) {
      push(i);
      return args;
    } else if (c === "," && depth === 1) {
      push(i);
      start = i + 1;
    }
  }
  push(masked.length);
  return args;
}

/** Splits `text` (masked) into the parts between top-level commas, as [start, end) pairs. */
export function splitTop(text: string): Array<[number, number]> {
  const parts: Array<[number, number]> = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    else if (c === "," && depth === 0) {
      parts.push([start, i]);
      start = i + 1;
    }
  }
  parts.push([start, text.length]);
  return parts;
}
