// SPDX-License-Identifier: Apache-2.0
// A tokenizer for static scans of code (GUARD-048): one left-to-right pass that knows comments, strings, template
// literals and regex literals, so none of them is read as code.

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
  "break",
  "continue",
  "debugger",
]);
const KEYWORDS_BEFORE_PAREN = new Set(["if", "while", "for", "with"]);
// The `#` is a hashbang's: `#!/usr/bin/env` masks as `#!/   /bin/env`.
const CHARS_BEFORE_REGEX = "(,=:[&|?{};+-*%<>~^#";

const blank = (c) => (c === "\n" || c === "\r" ? c : " ");

/** The end of the code before `end`, without the white space there. */
function trimmedEnd(code, end) {
  let at = end;
  while (at > 0 && /\s/.test(code[at - 1])) at--;
  return at;
}

/** How many code units the name character that ends at `end` in `code` takes; 0 when none does. */
function nameCharBefore(code, end) {
  const c = code[end - 1];
  if (c === undefined) return 0;
  if (c < "\x80") return /[\w$]/.test(c) ? 1 : 0;
  if (/\p{ID_Continue}/u.test(c)) return 1;
  // Two code units, as a letter may take both.
  return /^\p{ID_Continue}$/u.test(code[end - 2] + c) ? 2 : 0;
}

/** The word that ends at `end` in `code`, the end of the code `before` it, and whether it is a `member`: a name after `.` or `#`, but not after `...`. */
function wordBefore(code, end) {
  let start = end;
  for (let n; (n = nameCharBefore(code, start)) > 0;) start -= n;
  const before = trimmedEnd(code, start);
  const p = code[before - 1];
  return {
    word: code.slice(start, end).join(""),
    before,
    member: p === "#" || (p === "." && !endsInSpread(code, before)),
  };
}

const endsInSpread = (code, end) =>
  code.slice(Math.max(0, end - 3), end).join("") === "...";

/** True if the word that ends at `end` in `code` is a keyword that a value follows, not a property so named. */
function keywordBeforeRegex(code, end) {
  const { word, member } = wordBefore(code, end);
  return !member && KEYWORDS_BEFORE_REGEX.has(word);
}

/** True if a `(` after `code` opens the parenthesis of `if`, `while`, `for`, `for await` or `with`. */
function opensStatementParen(code) {
  let found = wordBefore(code, trimmedEnd(code, code.length));
  if (found.word === "await") found = wordBefore(code, found.before);
  return !found.member && KEYWORDS_BEFORE_PAREN.has(found.word);
}

/** True if a `/` after `code` (the masked text so far) opens a regex literal, not a division. `closedStatementParen` is true when the last `)` closed the parenthesis of `if`, `while`, `for` or `with`; `regexEnd` is where the last regex literal's closing `/` ends. */
function regexAllowed(code, closedStatementParen, regexEnd) {
  let end = trimmedEnd(code, code.length);
  // A postfix `!` (`a.length! / 2`) follows a value on its line; any other `!` starts one. So a `!` on the same line as the code before it changes nothing.
  while (code[end - 1] === "!") {
    const before = trimmedEnd(code, end - 1);
    if (code.slice(before, end).some((c) => c === "\n" || c === "\r"))
      return true;
    end = before;
  }
  if (end === 0) return true;
  const c = code[end - 1];
  if (c === ")") return closedStatementParen;
  if (c === "/") return end !== regexEnd;
  if (c === ".") return endsInSpread(code, end);
  if ((c === "+" || c === "-") && code[end - 2] === c) return false;
  if (CHARS_BEFORE_REGEX.includes(c)) return true;
  return keywordBeforeRegex(code, end);
}

/** Blanks comments, and the contents of string, template and regex literals, in one pass. */
export function lex(source) {
  const n = source.length;
  const stripped = [];
  const masked = [];
  /** For each open `${`, the depth of the braces opened in it since. */
  const braces = [];
  /** For each open `(`, whether it follows `if`, `while`, `for` or `with`. */
  const parens = [];
  let closedStatementParen = false;
  let regexEnd = -1;
  // Both walk UTF-16 code units, not code points, so each output keeps the source's offsets past a surrogate pair.
  const emit = (text, literal) => {
    for (const c of text.split("")) {
      stripped.push(c);
      masked.push(literal ? blank(c) : c);
    }
  };
  const comment = (text) => {
    for (const c of text.split("")) {
      stripped.push(blank(c));
      masked.push(blank(c));
    }
  };
  /** Template text from `i`, up to and including the closing backtick or the `${`; returns the next index. */
  const templateText = (from) => {
    let i = from;
    while (i < n) {
      const c = source[i];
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
    const c = source[i];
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
      emit(source[i], false);
      emit(source.slice(i + 1, stop - (source[j] === c ? 1 : 0)), true);
      if (source[j] === c) emit(c, false);
      i = stop;
    } else if (c === "`") {
      emit(c, false);
      i = templateText(i + 1);
    } else if (
      c === "/" &&
      regexAllowed(masked, closedStatementParen, regexEnd)
    ) {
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
        regexEnd = i;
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
      if (c === "(") parens.push(opensStatementParen(masked));
      else if (c === ")") closedStatementParen = parens.pop() ?? false;
      if (braces.length > 0 && c === "{") braces[braces.length - 1]++;
      else if (braces.length > 0 && c === "}") braces[braces.length - 1]--;
      emit(c, false);
      i++;
    }
  }
  return { stripped: stripped.join(""), masked: masked.join("") };
}

/** The arguments of the call whose `(` is at `open`, split at top-level commas; the rest of the text if the call is unbalanced. */
export function callArgs(lexed, open) {
  const { stripped, masked } = lexed;
  const args = [];
  let depth = 0;
  let start = open + 1;
  const push = (end) => {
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
    const c = masked[i];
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
export function splitTop(text) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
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
