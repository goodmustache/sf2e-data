#!/usr/bin/env bun
// SPDX-License-Identifier: Apache-2.0
// PreToolUse hook (Bash), early feedback for the GUARD requirements in docs/spec.md: blocks a git command that would add a
// source PDF or raw extraction output, force an add, or skip the pre-commit hook (GUARD-004); and a git command that makes
// commits or moves a branch while the git hooks in guard-git/githooks/ that refuse them may not run: core.hooksPath isn't
// guard-git/githooks, the command sets config or a program (-c, --config-env, --exec-path=) or a variable outside an
// allowlist (GUARD-005), or guard-git/ or the scripts the githooks run differ from HEAD (GUARD-006), in the repository the
// command runs in (after the input's `cd`s and `git -C`) or in any of its worktrees (GUARD-007). Best-effort: a shell can
// still disable a local hook, so the host CI's per-commit repo-guard is the gate.
// Exit code 2 blocks the tool call; stderr is shown to Claude.
import { spawnSync } from "node:child_process";
import { lstatSync, realpathSync, statSync } from "node:fs";
import { posix } from "node:path";

// The environment of the git commands the hook runs, built by name.
const GIT_ENV = {
  ...(process.env.PATH === undefined ? {} : { PATH: process.env.PATH }),
  ...(process.env.HOME === undefined ? {} : { HOME: process.env.HOME }),
};

// The log helpers of ./log.mjs and the forbidden-path rule of ./forbidden.mjs, beside this file. If either can't be loaded,
// check() throws, so a git command is blocked (GUARD-009); until log.mjs loads, errors are quoted by a copy of its
// escapeForLog.
let errorForLog = (e) => JSON.stringify(String(e?.message ?? e)).split("#").join("\\u0023").split("\u2028").join("\\u2028").split("\u2029").join("\\u2029").split("\u007f").join("\\u007f");
let escapeForLog;
let forbidden;
let importError;
try {
  ({ errorForLog, escapeForLog } = await import("./log.mjs"));
  ({ forbidden } = await import("./forbidden.mjs"));
} catch (error) {
  importError = error;
}

// A `$` in double quotes is one word only in these forms: an ASCII name (`$name`, or `$name[…]` without `@` in the
// subscript), a digit, a special parameter (`$*`, `$#`, `$?`, `$-`, `$$`, `$!`) with no subscript after it, and a
// `${…}` that doesn't start with `@`, `!`, a zsh flag group `(…)` (zsh's flags are open-ended), a nested `$` or `"`, and
// holds no `[@]` or zip `:^`. Anything else, such as `$@`, zsh's `$é[@]` (a non-ASCII name) or `$*[@]`, can be zero or
// several words (spreads). A transformation such as `${x@Q}`, or a count `${#name[@]}`, is one word. `${!}`, the last
// background job's PID, and a flag that joins (`${(j: :)a}`) count as spreading: they err toward blocking. A `$` before
// any other ASCII character is no expansion.
// A parameter expansion's text as zsh reads it, after the `$`: `${…}`, a name (ASCII or not) with its subscripts and modifiers, a
// digit or a special parameter.
const SKIPPED = /^\$(?:\{[^}]*\}|(?:[A-Za-z_]|\P{ASCII})(?:\w|\P{ASCII})*(?:\[[^\]]*\])*(?::g?[a-zA-Z&])*|\d|[*#?$!@-])/u;
const ONE_WORD = /^\$([A-Za-z_]\w*(?!\w|\P{ASCII}|\[[^\]]*@)|\d|[*#?$!-](?!\[)|\{(?!@|!|\(|\$|"|[^}#]*\[@\]|[^}]*:\^))/u;
const spreadsAt = (text) => !ONE_WORD.test(text) && /^\$(\P{ASCII}|[\w@*#?$!{-])/u.test(text);

/**
 * Splits shell text into words (quotes and backslash escapes removed) and operators: `;` for anything that ends a
 * command (`;`, `&&`, `||`, `|`, `&`, a newline), `(` and `)` for a subshell or a command substitution (`$(`, a
 * backtick, a process substitution `<(` or `>(`; a bare `(`, which is not a substitution, has `subshell: true`), and `>`
 * for a redirection (`>`, `>>`, `>&`, `>|`, `<`, `<&`, `<<<`, `&>`; `{ input: true }` when it only reads), whose target is the
 * next word. A word has `glob: true` when it holds an unquoted `*`, `?` or `[…]`, `expands: true` when it starts
 * with an unquoted zsh `=cmd`, `~name` or `~[…]`, and `splits: true` when it holds an unquoted parameter expansion or
 * substitution, which word splitting can make several words or none. A word has `param: true` when it holds a `$` that
 * can start an expansion: any `$` unquoted, in double quotes or in an unquoted heredoc's body, other than one before
 * whitespace, a closing `"` or the end, and
 * `spreads: true` when one can spread (spreadsAt). An unquoted word of
 * digits or `{name}` that ends where `<` or `>` starts is the redirection's fd, not a word. A substitution is part of
 * its word and adds no text to it; a word made only of substitutions is `{ word: "", empty: true }`, which bash drops
 * when it expands to nothing. `#` starts a comment only at the start of a word. A heredoc's body is skipped; the body of
 * one whose delimiter is unquoted adds its tokens as `tokenize(body, true)` reads them: one word, with the
 * tokens of each substitution in it. In arithmetic (`$((…))`, or `((…))` where a word can start) only quotes,
 * substitutions and `(`, `)` are read; `<`, `>`, operators and `#` are characters. A quote, substitution or backtick
 * that is not closed, backticks nested in backticks, a backslash or a heredoc in backticks, a heredoc that can't be read (see heredocWord, heredocBody, and one
 * started in a substitution that closes before its body), a single `)` that ends arithmetic, and the unquoted forms that
 * change a word in ways the hook does not read (an ANSI-C `$'…'` or locale `$"…"` quote, a `${…}` holding a space,
 * quote, `$`, backtick, backslash, `{`, `(`, `)` or operator, zsh's `$=`, `$~`, `$^`, `${=…}`, `${~…}` and `${^…}`, a brace expansion `{a,b}` or `{a..b}`, a glob `*`, `?` or
 * `[` in a word that starts with `-`, and a `(` inside a word that is not an array assignment's `NAME=(` or a function
 * definition's `name()`: an extglob or a zsh glob qualifier) add an `{ unparsable: true }` token (GUARD-008).
 */
export function tokenize(text, heredoc = false) {
  const tokens = [];
  // The heredocs whose bodies start after the next newline.
  const heredocs = [];
  let unparsable = false;
  // Where each open `(`, `$(`, `$((`, `((` or backtick returns to, and what closes it; in arithmetic, each `(`.
  const stack = [];
  let word = "";
  // Whether a word has started, whether it holds a quote (so it stays when empty), and whether it holds only unquoted
  // characters (so it can be an fd). An unquoted heredoc's body is one word.
  let inWord = heredoc;
  let literal = heredoc;
  let plain = true;
  // `"` inside double quotes, `<<` in the body of a heredoc whose delimiter is unquoted (where `"` is a character), or
  // false.
  let quoted = heredoc ? "<<" : false;
  // An unquoted `{` in the current word, and whether a `,` or `..` followed it.
  let brace = false;
  let list = false;
  // Whether the current word has an unquoted glob (`*`, `?`, or `[` closed by `]`), an unquoted `[`, and an unquoted
  // `=` or `~` at its start that zsh expands (`=cmd`, `~name`, `~[…]`; `~/` only names the home directory).
  let glob = false;
  let bracket = false;
  let expands = false;
  // Whether the current word has an unquoted parameter expansion or substitution, which word splitting can make several
  // words or none.
  let splits = false;
  // Whether the current word has a `$` that can start an expansion (see expansion; a `$` in single quotes or after a
  // backslash is a character), and whether one is an `@` expansion, which is zero or several words even when quoted.
  let param = false;
  let spreads = false;
  // The word's literal text (outside expansions, quotes removed), whether an expansion or a substitution is in its last
  // path segment, and whether one there mentions git. `pos` is the index being read, and `expEnd` where the parameter
  // expansion that started before it ends.
  let lits = "";
  let tail = false;
  let gitSub = false;
  // Whether a `=` is in the word's literal text, and whether an expansion or substitution comes before it (or the word has
  // none): it can be part of the name an assignment sets.
  let eq = false;
  let nameOpen = false;
  // Where each unquoted `case` in a substitution or backtick is in `tokens`.
  const cases = [];
  let pos = 0;
  let expEnd = 0;
  // Adds a character or characters to the word as literal text.
  const put = (s) => {
    word += s;
    if (pos < expEnd) return;
    lits += s;
    if (s.includes("=")) eq = true;
    if (s.includes("/")) tail = gitSub = false;
  };
  // Notes the parameter expansion that starts at the `$` at `at`: its text is no literal text.
  const skip = (at) => {
    const m = SKIPPED.exec(text.slice(at));
    if (m === null) return;
    expEnd = at + m[0].length;
    tail = true;
    if (!eq) nameOpen = true;
  };
  // The depth of `[` left open in s after `depth` already open, or -1 once a `'` comes while one is open: in a
  // subscript or zsh's `$[…]` a `'` is no quote, and bash and zsh expand what it holds before they fail.
  const brackets = (s, depth) => {
    for (const ch of s) {
      if (depth > 0 && ch === "'") return -1;
      if (ch === "[") depth++;
      else if (ch === "]" && depth > 0 && --depth === 0) return 0;
    }
    return depth;
  };
  const expansion = (at) => {
    const next = text[at + 1] ?? "";
    // A `$` before a line continuation, zsh's `$=`, `$~`, `$^`, `${=…}`, `${~…}` and `${^…}`, quoted or not, and a zsh
    // `$[…]` that holds a `'` (no quote there) or doesn't close, are not read.
    if ((next === "\\" && text[at + 2] === "\n") || (next === "[" && brackets(text.slice(at + 2), 1) !== 0) || /[~=^]/.test(next) || (next === "{" && /[~=^]/.test(text[at + 2] ?? ""))) unparsable = true;
    // Any other `$` can start an expansion, unless whitespace, a closing `"` or the end follows it.
    if (next === "" || /\s/.test(next) || (quoted === '"' && next === '"')) return;
    param = true;
    if (spreadsAt(text.slice(at))) spreads = true;
  };
  const end = () => {
    const flags = { ...(glob && { glob }), ...(expands && { expands }), ...(splits && { splits }), ...(param && { param }), ...(spreads && { spreads }) };
    // A case pattern's `)` in a substitution or backtick would close it here, and the rest would be read as its word (see
    // the end of tokenize).
    if (word === "case" && !literal && stack.some((s) => !s.subshell)) cases.push(tokens.length);
    if (word !== "" || literal) tokens.push({ word, lit: lits, ...(tail && { tail }), ...(gitSub && { gitSub }), ...(nameOpen && { nameOpen }), ...flags });
    else if (inWord) tokens.push({ word, empty: true, ...(gitSub && { gitSub }) });
    word = lits = "";
    tail = gitSub = eq = nameOpen = false;
    inWord = literal = false;
    plain = true;
    brace = list = glob = bracket = expands = splits = param = spreads = false;
  };
  const op = (value, extra) => {
    end();
    tokens.push({ op: value, ...extra });
  };
  // Ends the word before a redirection; an unquoted all-digit or `{name}` word is the redirection's fd.
  const fd = () => {
    if (plain && /^(\d+|\{[A-Za-z_]\w*\})$/.test(word)) {
      word = "";
      inWord = false;
    }
    end();
  };
  const open = (close, subshell = false, arith = false) => {
    const pending = heredocs.length;
    if (subshell) {
      end();
      stack.push({ close, quoted, subshell, arith, pending });
    } else {
      // A substitution sits in its word, which goes on after it.
      stack.push({ close, quoted, subshell, arith, pending, at: pos, mark: tokens.length, word, lits, tail, gitSub, eq, nameOpen, literal, brace, list, glob, bracket, expands, splits, param, spreads });
      word = lits = "";
      tail = gitSub = eq = nameOpen = false;
      inWord = literal = false;
      plain = true;
      brace = list = glob = bracket = expands = splits = param = spreads = false;
    }
    quoted = false;
    tokens.push({ op: "(", ...(subshell && { subshell }), ...(arith && { arith }) });
  };
  const closes = (c) => stack.length > 0 && stack.at(-1).close === c;
  // The shell removes a backslash before `$`, a backtick or a backslash, and before `"` in a backtick in double quotes,
  // from a backtick's text before it reads it (`\$X` expands there), so such a backslash or a heredoc in a backtick, at
  // any depth, is not read.
  const inBackticks = () => stack.some((s) => s.close === "`");
  const removedInBackticks = (next) =>
    inBackticks() && (/[$`\\]/.test(next ?? "") || (next === '"' && stack.some((s) => s.close === "`" && s.quoted === '"')));
  const close = () => {
    end();
    const outer = stack.pop();
    // bash 3.2 reads no body for a heredoc started in a substitution that closes first, and runs those lines instead.
    if (!outer.subshell && heredocs.length > outer.pending) unparsable = true;
    quoted = outer.quoted;
    tokens.push({ op: ")" });
    if (!outer.subshell) {
      ({ word, lits, tail, gitSub, eq, nameOpen, literal, brace, list, glob, bracket, expands, splits, param, spreads } = outer);
      tail = true;
      if (!eq) nameOpen = true;
      // A word of the substitution that mentions git, other than as a command's name, can be part of a git name.
      if (tokens.some((t, k) => k > outer.mark && t.word !== undefined && /git/i.test(t.word) && tokens[k - 1].op !== ";" && tokens[k - 1].op !== "(")) gitSub = true;
      inWord = true;
      plain = false;
      if (outer.quoted === false) splits = true;
    }
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    pos = i;
    if (c === "\\" && removedInBackticks(text[i + 1])) unparsable = true;
    if (quoted) {
      if (c === '"' && quoted === '"') quoted = false;
      else if (c === "\\" && i + 1 < text.length && '"\\$`\n'.includes(text[i + 1])) {
        if (text[++i] !== "\n") put(text[i]);
      } else if (c === "$" && text[i + 1] === "(") {
        const arith = text[i + 2] === "(";
        i += arith ? 2 : 1;
        open(")", false, arith);
      } else if (c === "`") open("`");
      else {
        if (c === "$") {
          expansion(i);
          skip(i);
        }
        put(c);
      }
      continue;
    }
    if (stack.length > 0 && stack.at(-1).arith && !"\\'\"$`".includes(c)) {
      if (c === "(") stack.push({ close: ")", arith: true, group: true });
      else if (c === ")") {
        if (stack.at(-1).group) stack.pop();
        else {
          // bash reads `$((… )` or `((… )` as subshells instead.
          if (text[i + 1] === ")") i++;
          else unparsable = true;
          close();
        }
      } else if (c === " " || c === "\t" || c === "\n") end();
      else {
        put(c);
        inWord = true;
      }
      continue;
    }
    if (c === "\\") {
      if (i + 1 < text.length && text[++i] !== "\n") {
        if (text[i] === "`" && closes("`")) unparsable = true;
        put(text[i]);
        inWord = true;
        plain = false;
      }
    } else if (c === "'") {
      const close = text.indexOf("'", i + 1);
      if (close === -1) unparsable = true;
      const stop = close === -1 ? text.length : close;
      put(text.slice(i + 1, stop));
      if (inBackticks() && /\\[$`\\"]/.test(text.slice(i + 1, stop))) unparsable = true;
      // In arithmetic or an array subscript a `'` is no quote: bash and zsh expand what it holds before they fail.
      if (stack.at(-1)?.arith || (/^[A-Za-z_]\w*\[/.test(word) && brackets(word, 0) !== 0)) unparsable = true;
      inWord = literal = true;
      plain = false;
      i = stop;
    } else if (c === '"') {
      quoted = '"';
      inWord = literal = true;
      plain = false;
    } else if (c === "#" && !inWord) {
      while (i + 1 < text.length && text[i + 1] !== "\n") i++;
    } else if (c === " " || c === "\t") end();
    else if (c === "\n") {
      op(";");
      // A heredoc started before a substitution takes its body from after the substitution closes.
      if (heredocs.length > 0 && stack.some((s) => !s.subshell && s.pending > 0)) unparsable = true;
      for (const here of heredocs.splice(0)) {
        const body = heredocBody(text, i, here);
        here.token.text = body?.text ?? "";
        if (body === undefined) {
          unparsable = true;
          i = text.length;
          break;
        }
        // An unquoted body's text is no command: only its substitutions run (its words are marked `body`).
        let depth = 0;
        if (!here.quoted) {
          for (const t of tokenize(body.text, true)) {
            if (t.op === "(") depth++;
            else if (t.op === ")") depth--;
            tokens.push((depth === 0 && t.word !== undefined) || (t.op === "(" && depth === 1) ? { ...t, body: true } : t);
          }
        }
        i = body.end;
      }
    } else if (c === "&" && text[i + 1] === ">") {
      op(">");
      i += text[i + 2] === ">" ? 2 : 1;
    } else if (c === ";" || c === "&" || c === "|") op(";", c === "|" ? { pipe: true } : undefined);
    else if ((c === "<" || c === ">") && text[i + 1] === "(") {
      // A process substitution, part of a word.
      i++;
      open(")");
    } else if (c === "<" && text[i + 1] === "<" && text[i + 2] !== "<") {
      fd();
      if (inBackticks()) unparsable = true;
      const here = heredocWord(text, i + 2);
      if (here.unparsable) unparsable = true;
      else {
        // The command takes the heredoc as input; its text is set when the body is read.
        here.token = { heredoc: true, text: "" };
        tokens.push(here.token);
        heredocs.push(here);
      }
      i = here.end - 1;
    } else if (c === "<" || c === ">") {
      fd();
      end();
      // A redirection that only reads (`<`, `<&`, `<<<`) is marked; in `<>`, which also writes, the `>` adds a second one.
      const here = c === "<" && text[i + 1] === "<";
      tokens.push(c === "<" ? { op: ">", input: true, ...(here && { here }) } : { op: ">" });
      // `>&`, `<&`, `>|` and `<<<` are one operator.
      if (text[i + 1] === "&" || (c === ">" && text[i + 1] === "|")) i++;
      else if (here) i += 2;
    } else if (c === "(" && !inWord) {
      // `((` where a word can start is arithmetic.
      const arith = text[i + 1] === "(";
      if (arith) i++;
      open(")", true, arith);
    } else if (c === "(") {
      if (plain && /^[A-Za-z_]\w*(\[[^\]]*\])?\+?=$/.test(word)) open(")", true);
      else if ("?*+@!".includes(text[i - 1]) || !definesFunction(text, i + 1)) unparsable = true;
      else open(")", true);
    }
    else if (c === "`") (closes("`") ? close : () => open("`"))();
    else if (c === ")") {
      if (closes(")")) close();
      else op(";");
    } else if (c === "$" && text[i + 1] === "(") {
      const arith = text[i + 2] === "(";
      i += arith ? 2 : 1;
      open(")", false, arith);
    } else if (c === "$" && text[i + 1] === "{") {
      // A parameter expansion is read whole, and only when nothing in it changes how the word splits.
      const close = text.indexOf("}", i + 2);
      if (close === -1 || /[\s'"`$\\{();&|<>]/.test(text.slice(i + 2, close))) unparsable = true;
      // zsh's `${~…}`, `${=…}` and `${^…}` turn on globbing, word splitting or brace-style expansion of the value.
      else if (/[~=^]/.test(text[i + 2])) unparsable = true;
      const stop = close === -1 ? text.length - 1 : close;
      expansion(i);
      skip(i);
      word += text.slice(i, stop + 1);
      inWord = splits = true;
      i = stop;
    } else {
      if (c === "$") {
        expansion(i);
        skip(i);
      }
      if (c === "$" && (text[i + 1] === "'" || text[i + 1] === '"')) unparsable = true;
      // zsh's `$~name`, `$=name` and `$^name`.
      else if (c === "$" && /[~=^]/.test(text[i + 1] ?? "")) unparsable = true;
      else if (c === "$" && /[\w@*#?!$-]|\P{ASCII}/u.test(text[i + 1] ?? "")) splits = true;
      else if ((c === "=" || c === "~") && !inWord && /^[\w[]/.test(text[i + 1] ?? "")) expands = true;
      else if (c === "{") brace = true;
      else if (brace && (c === "," || (c === "." && text[i + 1] === "."))) list = true;
      else if (c === "}") {
        if (list) unparsable = true;
        brace = list = false;
      } else if ("*?[".includes(c) && word.startsWith("-")) unparsable = true;
      if (c === "*" || c === "?" || (c === "]" && bracket)) glob = true;
      else if (c === "[") bracket = true;
      put(c);
      inWord = true;
    }
  }
  end();
  // A `case` whose second word after it is `in` (or zsh's `{`) is a case statement, wherever it stands.
  for (const at of cases) {
    let depth = 0;
    let words = 0;
    for (let k = at + 1; k < tokens.length && depth >= 0; k++) {
      const t = tokens[k];
      if (t.op === "(") depth++;
      else if (t.op === ")") depth--;
      else if (t.op === ";" && depth === 0) break;
      else if (t.word !== undefined && depth === 0 && !t.body && ++words === 2) {
        if (t.word === "in" || t.word === "{") unparsable = true;
        break;
      }
    }
  }
  if (quoted === '"' || stack.length > 0 || heredocs.length > 0) unparsable = true;
  if (unparsable) tokens.push({ unparsable: true });
  return tokens;
}

/**
 * Where a heredoc started by `<<` at `from` ends its delimiter word: the delimiter after quote removal, whether it is
 * quoted (so the body isn't expanded), whether `<<-` strips tabs. It is unparsable when there is no word, or the word
 * holds a `$`, a backtick or a quote that is not closed, or runs into a `(`.
 */
function heredocWord(text, from) {
  let i = from;
  const tabs = text[i] === "-";
  if (tabs) i++;
  while (text[i] === " " || text[i] === "\t") i++;
  const start = i;
  let delimiter = "";
  let quoted = false;
  let unparsable = false;
  for (; i < text.length && !" \t\n;&|<>()".includes(text[i]); i++) {
    if (text[i] === "'" || text[i] === '"') {
      quoted = true;
      const close = text.indexOf(text[i], i + 1);
      if (close === -1) unparsable = true;
      const stop = close === -1 ? text.length : close;
      delimiter += text.slice(i + 1, stop);
      i = stop;
    } else if (text[i] === "\\") {
      quoted = true;
      if (i + 1 < text.length) delimiter += text[++i];
    } else delimiter += text[i];
  }
  if (i === start || text[i] === "(" || /[$`]/.test(delimiter)) unparsable = true;
  return { delimiter, tabs, quoted, end: i, unparsable };
}

/** How many backslashes `line` ends with. */
function trailingBackslashes(line) {
  let n = 0;
  while (n < line.length && line[line.length - 1 - n] === "\\") n++;
  return n;
}

/**
 * The body of the heredoc `here` (from heredocWord) that starts after the newline at `newline`, and the index before the
 * newline that ends its delimiter line; undefined when no line is the delimiter. A line is the delimiter when it is
 * exactly that, after `<<-` strips its leading tabs; in a heredoc whose delimiter is unquoted, a line that ends in an
 * unescaped backslash is first joined to the next, as bash does.
 */
function heredocBody(text, newline, { delimiter, tabs, quoted }) {
  const start = newline + 1;
  let from = start;
  while (from < text.length) {
    const lineStart = from;
    let line = "";
    let stop;
    for (;;) {
      stop = text.indexOf("\n", from);
      if (stop === -1) stop = text.length;
      line += text.slice(from, stop);
      from = stop + 1;
      if (quoted || stop === text.length || trailingBackslashes(line) % 2 === 0) break;
      line = line.slice(0, -1);
    }
    if ((tabs ? line.replace(/^\t+/, "") : line) === delimiter) return { text: text.slice(start, lineStart), end: stop - 1 };
  }
  return undefined;
}

/** True if the text from `from`, after a `(` that ends a word, is a function definition's `)`: blanks, `)`, then no word. */
function definesFunction(text, from) {
  let i = from;
  while (text[i] === " " || text[i] === "\t") i++;
  return text[i] === ")" && (i + 1 === text.length || " \t\n{(;&|".includes(text[i + 1]));
}

const ASSIGNMENT = /^[A-Za-z_]\w*(\[[^\]]*\])?\+?=/;
// Commands and zsh precommand modifiers that run the rest of their words as a command, with their options: short flags,
// short options that take a value (the rest of the word or the next word), long flags, and long options that take a
// value (after `=` or the next word). env's `-` is `-i`. Any other option leaves the command unread; so does env's
// `-S`, which splits its value into words.
const WRAPPERS = new Map([
  ["env", { flags: "0iv", values: "uCPa", long: ["--ignore-environment", "--null", "--debug", "--list-signal-handling", "--block-signal", "--default-signal", "--ignore-signal"], longValues: ["--unset", "--chdir", "--argv0"], dash: true }],
  ["time", { flags: "alhpvq", values: "of", long: ["--append", "--portability", "--verbose", "--quiet"], longValues: ["--output", "--format"] }],
  ["command", { flags: "pvV" }],
  ["exec", { flags: "cl", values: "a" }],
  ["builtin", {}],
  ["nohup", {}],
  ["noglob", {}],
  ["nocorrect", {}],
  ["-", {}],
]);
// Variables git and the hooks' sh and bun read that can't turn off the hooks; a git command that makes commits or moves
// a branch may set or unset only these.
const KEEPS_HOOKS = /^(GIT_(AUTHOR|COMMITTER)_(NAME|EMAIL|DATE)|GIT_EDITOR|GIT_SEQUENCE_EDITOR|EDITOR|VISUAL|LANG|LC_[A-Z]+|TZ)$/;
// Commands that set or unset the variables their words name, for the rest of the shell.
const DECLARES = new Set(["export", "declare", "typeset", "readonly", "local", "integer", "float", "private", "unset"]);
// Loops that set the variable their first word names (`for ((…))` is read as arithmetic).
const LOOPS = new Set(["for", "select", "foreach"]);
// A loop variable that is a lowercase name sets a shell variable, not one of the environment that git and the hooks read,
// unless it is one zsh ties to an uppercase one (`path` is PATH).
const PLAIN_LOOP_VARIABLE = /^[a-z][a-z0-9_]*$/;
const TIED = new Set(["path", "cdpath", "fpath", "manpath", "mailpath", "module_path", "psvar", "watch", "fignore", "histchars"]);
// Commands that set variables their words or input name.
const ASSIGNS = new Set(["read", "getopts", "mapfile", "readarray", "vared", "let", "getln", "zparseopts", "zmodload"]);
// An arithmetic assignment, increment or decrement; and a `${…}`, `$[…]` or zsh subscript `$name[…]` that holds one or
// a `=` default.
const ARITH_ASSIGNS = /(?<![=!<>])=(?!=)|\+\+|--/;
const EXPANSION_ASSIGNS = /\$\{[^}]*?(=|\+\+|--)|\$(\P{ASCII}|[\w@*#?$!+-])*\[[^\]]*?(=|\+\+|--)/u;
// `test` and `[[` operators that read their operands as arithmetic, and those that read strings.
const ARITH_TESTS = new Set(["-eq", "-ne", "-lt", "-le", "-gt", "-ge"]);
const STRING_TESTS = new Set(["=", "==", "!=", "=~"]);

/** Whether setting or unsetting the variable that the assignment or name `word` names can turn off the hooks. */
function changesVariable(word) {
  return !KEEPS_HOOKS.test(word.replace(/\+?=[\s\S]*$/, ""));
}

/**
 * Whether the command `name` with arguments `args` (tokens) sets or unsets a variable that can turn off the hooks.
 * `gaps` are the positions in `args` before which a word made only of unquoted substitutions, which is any number of
 * words, was dropped. A word that can be any name (a variable, a substitution, a split word or a zsh `$name` with
 * something after it) counts as one that changes a variable.
 */
function setsVariable(name, args, gaps = []) {
  const unknown = (t) => t.splits || t.spreads || t.dynamic || t.param;
  const names = (t) => changesVariable(t.word) || t.nameOpen === true;
  if (DECLARES.has(name)) return gaps.length > 0 || args.some((t) => !t.word.startsWith("-") && !t.word.startsWith("+") && names(t));
  if (LOOPS.has(name)) return gaps.includes(0) || (args.length > 0 && (args[0].nameOpen === true || (changesVariable(args[0].word) && !PLAIN_LOOP_VARIABLE.test(args[0].word) || TIED.has(args[0].word))));
  if (name === "printf" || name === "print" || name === "set") {
    // The options end at the first word that is known and isn't one (or at `--`); a word that can be an option or
    // several words before it can be `-v` or `-A`.
    for (const [k, t] of args.entries()) {
      if (gaps.includes(k) || unknown(t)) return true;
      if (name === "set" ? /^[-+]\w*A/.test(t.word) : /^-\w*v/.test(t.word)) return true;
      if (t.word === "--" || !/^[-+]/.test(t.word)) return false;
    }
    return gaps.length > 0;
  }
  if (ASSIGNS.has(name)) return true;
  const words = args.map((t) => t.word);
  return words.some((a) => ARITH_TESTS.has(a)) && words.some((a) => !STRING_TESTS.has(a) && ARITH_ASSIGNS.test(a));
}
// Commands that only read the files they name, when readsOnly.
const READS = new Set(["cat", "less", "head", "tail", "ls", "grep", "rg", "wc", "diff", "stat", "file"]);
// Commands that change nothing in a directory, so one run from inside a protected path is not a change of it: the READS
// when readsOnly, the shell's directory and test builtins, and these git subcommands (`add`, `stage` and `commit` change
// no file in the work tree; a commit has its own rules).
const HARMLESS = new Set([...READS, "cd", "chdir", "pushd", "popd", "pwd", "echo", "true", "false", ":", "test", "[", "[["]);
const HARMLESS_GIT = new Set(["status", "log", "diff", "show", "add", "stage", "commit"]);

/**
 * True if the command `name` with arguments `args` (tokens) only reads (READS): nothing is `assigned` before it
 * (`LESSOPEN` makes less run a command, `RIPGREP_CONFIG_PATH` gives rg options), and it isn't rg with `--pre`, which runs
 * a command, or with a word that can expand to `--pre`: one that holds a parameter expansion or a substitution, wherever
 * in it they are (`--pre$X`, `"$X"--pre`, `"$P"`). A READS command that isn't readsOnly runs a command, so it counts as
 * a change (checkCommand) wherever it runs, whatever it names.
 */
function readsOnly(name, args, assigned) {
  if (!READS.has(name) || assigned) return false;
  // Any word, even after `--`: an option can take `--` as its value (`rg -e -- --pre cmd`).
  return name !== "rg" || !args.some((t) => t.word === "--pre" || t.word.startsWith("--pre=") || t.dynamic || t.param);
}
// A path segment that is, or is in, a protected path (GUARD-006's guard-git/ and scripts, and .git/) of the host or one of its worktrees.
const PROTECTED_SEGMENT = /(^|\/)(guard-git|githooks|\.git)(\/|$)/i;

/**
 * The index of the command after a wrapper's options in `words` from `i`, or -1 when an option isn't in `spec`. Each
 * option's letter or long name goes to `option`, with its value and the index of the word that holds the value.
 */
function skipOptions(spec, words, i, option) {
  for (; i < words.length && words[i].startsWith("-"); i++) {
    const word = words[i];
    if (word === "--") return i + 1;
    if (word === "-") {
      if (!spec.dash) return -1;
      option("-");
      continue;
    }
    if (word.startsWith("--")) {
      const name = word.split("=", 1)[0];
      if (spec.long?.includes(name)) {
        option(name);
        continue;
      }
      if (!spec.longValues?.includes(name)) return -1;
      if (word.includes("=")) option(name, word.slice(name.length + 1), i);
      else option(name, words[++i], i);
      continue;
    }
    for (let j = 1; j < word.length; j++) {
      if (spec.values?.includes(word[j])) {
        if (j === word.length - 1) option(word[j], words[++i], i);
        else option(word[j], word.slice(j + 1), i);
        break;
      }
      if (!spec.flags?.includes(word[j])) return -1;
      option(word[j]);
    }
  }
  return i;
}
// Shell reserved words and grouping tokens that can come before a command (bash allows none after `}`, `fi` or `done`).
const RESERVED = new Set(["!", "{", "if", "then", "elif", "else", "do", "while", "until", "coproc"]);
// Words after which a command can start with no `;` before it: `if [[ … ]] then cmd`, and zsh's short forms (`if [[ … ]]
// cmd`, `while true { cmd }`, `{ … } always { cmd }`, `function a b { cmd }`).
const STARTS = new Set([...RESERVED, "]]"]);
// git's global options that take the next word as their value.
const SEPARATE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--config-env", "--attr-source"]);

/** git's global options, subcommand (and its index) and the subcommand's arguments in `words`, which start after `git`. */
function gitInvocation(words) {
  const options = [];
  let i = 0;
  for (; i < words.length && words[i].startsWith("-"); i++) {
    options.push(words[i]);
    if (SEPARATE.has(words[i])) i++;
  }
  return { options, subcommand: words[i], at: i, args: words.slice(i + 1) };
}

/** True if `arg` is the long option `name` or a prefix of it that git could accept (`--` and at least one letter). */
function isOption(arg, name) {
  const given = arg.split("=", 1)[0];
  return given.length >= 3 && name.startsWith(given);
}

/** A pathspec without its magic (`:(top)`, `:/`, `:!`, `:^`), which git applies before it matches the path. */
function pathOf(pathspec) {
  if (pathspec.startsWith(":(")) {
    const close = pathspec.indexOf(")");
    return close === -1 ? pathspec : pathspec.slice(close + 1);
  }
  return pathspec.startsWith(":") ? pathspec.slice(1).replace(/^[/!^]*:?/, "") : pathspec;
}

/** Why `paths` are blocked, when any of them is a source PDF or raw extraction output, or undefined. An excluding pathspec (`:!`, `:^`, `:(exclude)`) adds nothing. */
function forbiddenPaths(paths) {
  const excludes = (p) => /^:[/!^]*[!^]/.test(p) || /^:\((?:[^)]*,)?exclude[,)]/.test(p);
  // A directory named raw, in any case, is forbidden too: forbidden.mjs's rule is for the files in it.
  const bad = paths.filter((p) => !excludes(p) && (forbidden(pathOf(p)) || /(^|\/)raw$/i.test(pathOf(p))));
  if (bad.length) return `source PDFs / raw extraction output must never be committed: ${bad.map((p) => escapeForLog(p)).join(", ")}`;
  return undefined;
}

/** True if a `git add` argument is `--force` or a prefix git accepts (`--f` on), or a short cluster holding `f`. */
function forces(arg) {
  if (arg.startsWith("--")) {
    const name = arg.split("=", 1)[0];
    return name.length >= 3 && "--force".startsWith(name);
  }
  return arg.length > 1 && arg.startsWith("-") && arg.includes("f");
}

/** Why `git add`'s `args` are blocked, or undefined. */
function checkAdd(args) {
  const end = args.indexOf("--");
  const options = end === -1 ? args : args.slice(0, end);
  if (options.some(forces)) return "`git add --force` is not allowed (it bypasses the PDF/raw ignore rules).";
  if (options.some((o) => isOption(o, "--pathspec-from-file"))) return READS_PATHS;
  return forbiddenPaths(args.filter((a, i) => i !== end));
}

/** Why `git update-index`'s `args` are blocked, or undefined. Paths it adds are checked like `git add`'s. */
function checkUpdateIndex(args) {
  const end = args.indexOf("--");
  const options = end === -1 ? args : args.slice(0, end);
  if (options.some((o) => isOption(o, "--index-info"))) return READS_PATHS;
  if (!options.some((o) => isOption(o, "--add"))) return undefined;
  if (options.some((o) => isOption(o, "--stdin"))) return READS_PATHS;
  // A `--cacheinfo <mode>,<object>,<path>` value ends in its path.
  return forbiddenPaths(args.filter((a, i) => i > end ? true : !a.startsWith("-")).map((a) => a.split(",").at(-1)));
}

/** True if `git hash-object`'s `args` set a type (`-t`, in a cluster after `-w`, its value attached or next) that isn't blob or tree. */
function hashesCommit(args) {
  return args.some((a, i) => {
    const type = /^-w*t(.*)$/.exec(a);
    if (type === null) return false;
    const value = type[1] === "" ? args[i + 1] : type[1];
    return value !== "blob" && value !== "tree";
  });
}

/**
 * True if `git add`, `stage` or `update-index`'s options `args` have `--chmod` (or a prefix git accepts): it can stage a
 * hook not executable without naming it.
 */
function chmods(args) {
  return args.some((o) => isOption(o, "--chmod"));
}

/** True unless `git config`'s `args` only read: `get`, `list`, `--get…`, `--list`, or one name with options that only choose a file or format. */
function writesConfig(tokens) {
  const args = tokens.map((t) => t.word);
  if (args[0] === "get" || args[0] === "list") return false;
  if (args.some((a) => a.startsWith("--get") || a === "--list" || a === "-l")) return false;
  // A word that can be several words, none or any option may write.
  if (tokens.some((t) => t.splits || t.spreads || t.dynamic || t.param)) return true;
  const reads = ["--global", "--system", "--local", "--worktree", "--includes", "--no-includes", "--show-origin", "--show-scope", "--null", "-z", "--name-only", "--bool", "--int", "--path"];
  return args.some((a) => a.startsWith("-") && !reads.includes(a)) || args.filter((a) => !a.startsWith("-")).length > 1;
}

const SKIPS = "the pre-commit hook that refuses PDFs and raw/ output";
const HOOKS = "the git hooks in guard-git/githooks/ that refuse PDFs and raw/ output";
const NO_VERIFY = `\`git commit --no-verify\` and \`-n\` are not allowed: they skip ${SKIPS}.`;
const UNPARSABLE =
  "this command has a quote or a substitution that is not closed, or a form the hook can't read (`$'…'`, `$\"…\"`, a brace expansion, a glob in an option or a command name, a zsh `=`, `~` or `$=` expansion, or a wrapper option it doesn't know), so a command that contains git is blocked.";
const READS_PATHS =
  "`git add --pathspec-from-file`, `git update-index --index-info` and `git update-index --add --stdin` are not allowed: the hook can't check the paths they read.";
const ARGS =
  "`git commit` is not allowed with an unquoted substitution, or a word that came out of one with nothing in it, among its arguments, and a quoted variable or substitution that is not the value of an option: the hook can't tell whether the words it makes include `--no-verify` or `-n`. Quote the substitution as an option's value (`-m \"$(…)\"`).";
const HOOKS_PATH = /hookspath/i;
const MENTIONS_HOOKS_PATH = `a command that mentions core.hooksPath is not allowed: ${HOOKS} depend on it.`;
// git subcommands that make commits or move a branch (GUARD-005); subtree runs commit-tree and merge.
const MOVES = new Set(["am", "branch", "checkout", "cherry-pick", "commit", "fast-import", "merge", "pull", "rebase", "reset", "revert", "stash", "subtree", "switch", "update-ref"]);
const CONFIG = `\`git -c\`, \`--config-env\` and \`--exec-path=\` are not allowed on a git command that makes commits or moves a branch: they can turn off ${HOOKS}.`;
const KEEPS =
  "GIT_AUTHOR_NAME, GIT_AUTHOR_EMAIL, GIT_AUTHOR_DATE, GIT_COMMITTER_NAME, GIT_COMMITTER_EMAIL, GIT_COMMITTER_DATE, GIT_EDITOR, GIT_SEQUENCE_EDITOR, EDITOR, VISUAL, LANG, LC_* and TZ";
const ENVIRONMENT = `setting, unsetting or clearing a variable other than ${KEEPS} is not allowed on a git command that makes commits or moves a branch: git and the hooks' sh and bun read others that can turn off ${HOOKS}.`;
const HASH_OBJECT = `\`git hash-object -t\` with a type other than blob or tree is not allowed: it can make a commit that skips ${SKIPS}.`;
const GIT_WRITE = `a redirection into .git/ is not allowed: it can move a branch without ${HOOKS}.`;
const SAME_INPUT = `a git command that makes commits or moves a branch is not allowed after a command in the same input that can change what the hooks check or runs a command they don't check: one that writes git config; runs git with -c, --config-env, --exec-path, --git-dir, --work-tree or --bare, or with a variable, a substitution or a glob before its subcommand; runs git add or update-index with --chmod; sets, unsets or clears a variable other than ${KEEPS}; runs rg with --pre; or names .git, guard-git, a git config file or a script the hooks run: ${HOOKS} are checked before the input runs. Run that command on its own first.`;
// A path in .git/.
const IN_GIT_DIR = /(^|\/)\.git(\/|$)/i;
// Words that name .git, guard-git or a file in it that the hook or the githooks load (guard-git.mjs, forbidden.mjs, log.mjs,
// pre-commit, reference-transaction), a git config file or a script the githooks run; and the names a glob is matched with.
// .git and guard-git count at the end of a word or before a `/`, and the files and git/config at the end of a word, wherever
// the word starts, so an option with its value attached (-C.git, -Cguard-git, -tlog.mjs) counts and guard-git-seed or
// x.git-seed doesn't; a name that only ends like one (foo.git/) counts too.
const NAMES_HOOKS = [/guard-git(\/|$)/i, /githooks(\/|$)/i, /guard-git\.mjs/i, /(forbidden|log)\.mjs$/i, /(pre-commit|reference-transaction)$/i, /\.git(\/|$)/i, /gitconfig/i, /git\/config$/i, /repo-guard|cli\.mjs/i];
const HOOK_NAMES = [".git", "guard-git", "githooks", "guard-git.mjs", "forbidden.mjs", "log.mjs", "pre-commit", "reference-transaction", ".gitconfig", "repo-guard.mjs", "cli.mjs"];
// guard-git/ (this hook, the githooks and the modules they load) and the scripts the githooks run, which must match HEAD (GUARD-006).
const GUARDED = ["guard-git", "scripts/repo-guard.mjs", "scripts/cli.mjs"];
// Short options of `git commit` whose value is the rest of the word.
const SHORT_VALUES = "mFcCtSu";
const NO_HOOKS = `HEAD does not have guard-git/githooks/pre-commit and guard-git/githooks/reference-transaction as executable files, so ${HOOKS} would not run.`;
const WHERE = `a git command that makes commits or moves a branch is not allowed where the hook can't tell which directory it runs in (after \`cd -\`, \`pushd\` or \`popd\`, a \`cd\` or \`git -C\` to a directory that doesn't exist yet or comes from a variable, a substitution or CDPATH, or a \`cd\` after it or in an input with a loop or a function): ${HOOKS} are checked in that directory's repository. Run the \`cd\` on its own first.`;
const SHIFTS = `a git command is not allowed when a word up to its subcommand comes from a variable, a substitution or a glob that can be several words or none, or is the subcommand itself: the hook can't tell which subcommand and options run, or where. Write git's options and subcommand out, and quote a variable that is an option's value (\`git -C "$D" status\`).`;
const NEW_REPO = `a git command that makes commits or moves a branch is not allowed after \`git init\`, \`git clone\`, \`git submodule\` or \`git worktree\` in the same input: ${HOOKS} are checked in the repositories that exist before the input runs. Run that command on its own first.`;
const GIT_DIR = `\`git --git-dir\`, \`--work-tree\` and \`--bare\` are not allowed on a git command that makes commits or moves a branch: they can run it where ${HOOKS} don't run.`;
// git's global options that point it at another repository or work tree.
const OTHER_REPOSITORY = new Set(["--git-dir", "--work-tree", "--bare"]);
// git subcommands that make a repository or a worktree (`git worktree list` only reads).
const MAKES_REPOSITORY = new Set(["init", "clone", "submodule", "worktree"]);
// Words that run commands more than once, or later where they are called: after them a `cd` can come before any command.
const REPEATS = new Set(["for", "select", "while", "until", "repeat", "foreach", "function"]);
// cd's options, which don't change the directory it goes to.
const CD_OPTIONS = /^-[LPeqs@]+$/;

/** True if a `git commit` argument is `--no-verify`, a prefix git accepts (`--no-v` on), or a short cluster holding `n`. */
function skipsHooks(arg) {
  if (arg.startsWith("--")) {
    const name = arg.split("=", 1)[0];
    return name.length >= 6 && "--no-verify".startsWith(name);
  }
  if (!arg.startsWith("-")) return false;
  for (const c of arg.slice(1)) {
    if (c === "n") return true;
    if (SHORT_VALUES.includes(c)) return false;
  }
  return false;
}

/** What went wrong with a git child process, for a log line: its spawn error or its exit status and escaped stderr. */
function failure(r) {
  return r.error ? escapeForLog(r.error.message) : `git exited ${r.status ?? r.signal}: ${escapeForLog(r.stderr.trim())}`;
}

/** True if `path` is a directory. */
function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** True if git finds no repository in or above `dir`, where a git command fails. */
function outsideRepository(dir) {
  const r = spawnSync("git", ["rev-parse", "--git-dir"], { cwd: dir, env: GIT_ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return r.status === 128 && /not a git repository/i.test(r.stderr);
}

/**
 * Why a command that makes commits or moves a branch in `dir` is blocked (GUARD-006): core.hooksPath there isn't `guard-git/githooks`, `dir`
 * is not in a work tree, a worktree of its repository is missing or bare, or in any worktree core.hooksPath isn't
 * `guard-git/githooks` or the hooks would not run as HEAD has them (see worktreeProblem). Git runs the hooks of the worktree a
 * branch moves in, and a branch checked out in another worktree can move from here.
 */
function hooksProblem(dir) {
  const why = hooksPathProblem(dir);
  if (why !== undefined) return why;
  const git = (args) => spawnSync("git", args, { cwd: dir, env: GIT_ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const top = git(["rev-parse", "--show-toplevel"]);
  if (top.error || top.status !== 0) return `could not find the work tree of ${escapeForLog(dir)} (${failure(top)}), so ${HOOKS} may not run.`;
  const list = git(["worktree", "list", "--porcelain", "-z"]);
  if (list.error || list.status !== 0) return `could not list the worktrees of ${escapeForLog(dir)} (${failure(list)}), so ${HOOKS} may not run.`;
  const toplevel = top.stdout.replace(/\n$/, "");
  // Each worktree is a "worktree <path>" field and its attributes, NUL-terminated, and ends with an empty field. The one
  // the command runs in is checked first, so its own problem is reported as it is; git lists it again.
  const worktrees = [{ path: toplevel }];
  let current;
  for (const field of list.stdout.split("\0")) {
    if (field.startsWith("worktree ")) {
      current = { path: field.slice("worktree ".length) };
      worktrees.push(current);
    } else if (current !== undefined && (field === "bare" || field === "prunable" || field.startsWith("prunable "))) {
      current[field.split(" ", 1)[0]] = true;
    }
  }
  for (const worktree of worktrees) {
    const at = escapeForLog(worktree.path);
    if (worktree.bare) return `the worktree ${at} is a bare repository, so ${HOOKS} may not run there.`;
    if (worktree.prunable || !isDirectory(worktree.path)) {
      return `the worktree ${at} is missing, so the hook can't check ${HOOKS} there. Remove it with \`git worktree remove\` or \`git worktree prune\` first.`;
    }
    const problem = hooksPathProblem(worktree.path) ?? worktreeProblem(worktree.path);
    if (problem !== undefined) return worktree.path === toplevel ? problem : `in the worktree ${at}, ${problem}`;
  }
  return undefined;
}

/** Why core.hooksPath, as git reads it in `dir`, keeps the hooks from running, or undefined when it is `guard-git/githooks`. */
function hooksPathProblem(dir) {
  const fix = `so ${HOOKS} would not run. Run scripts/setup-claude.sh first.`;
  const r = spawnSync("git", ["config", "--get", "core.hooksPath"], { cwd: dir, env: GIT_ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (r.error) return `could not read core.hooksPath (${failure(r)}), ${fix}`;
  if (r.status === 1 && r.stdout === "") return `core.hooksPath is not set, ${fix}`;
  if (r.status !== 0) return `could not read core.hooksPath (${failure(r)}), ${fix}`;
  const value = r.stdout.replace(/\n$/, "");
  if (value !== "guard-git/githooks") return `core.hooksPath is ${escapeForLog(value)}, not "guard-git/githooks", ${fix}`;
  return undefined;
}

/**
 * Why the hooks may not run as HEAD has them in the worktree `dir`: HEAD lacks an executable pre-commit or
 * reference-transaction hook, or the files in GUARDED differ from HEAD there in content, type or executable bit, or git
 * can't compare them.
 */
function worktreeProblem(dir) {
  const files = GUARDED.join(", ");
  const asCommitted = `so ${HOOKS} may not run as committed.`;
  // Staged, unstaged, untracked and ignored changes all count: git runs any executable file in guard-git/githooks/. Replace
  // refs are off, so HEAD is the commit itself, not a replacement that matches the changes.
  // core.fsmonitor is off because its hook can report an edited file as unchanged.
  const flags = spawnSync("git", ["-c", "core.fsmonitor=false", "ls-files", "-v", "-z", "--", ...GUARDED], {
    cwd: dir,
    env: { ...GIT_ENV, GIT_NO_REPLACE_OBJECTS: "1" },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (flags.error) return `could not compare ${files} with HEAD (${failure(flags)}), ${asCommitted}`;
  if (flags.status !== 0) return `could not compare ${files} with HEAD (${failure(flags)}), ${asCommitted}`;
  // A lowercase tag is assume-unchanged and S is skip-worktree: status doesn't look at those files.
  if (flags.stdout.split("\0").some((entry) => /^[a-zS] /.test(entry))) {
    return `${files} include a file that git is told not to check for changes (assume-unchanged or skip-worktree), ${asCommitted} Ask the user to run this command.`;
  }
  const d = spawnSync("git", ["-c", "core.fsmonitor=false", "status", "--porcelain", "--ignored", "--untracked-files=all", "--", ...GUARDED], {
    cwd: dir,
    env: { ...GIT_ENV, GIT_NO_REPLACE_OBJECTS: "1" },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (d.error) return `could not compare ${files} with HEAD (${failure(d)}), ${asCommitted}`;
  if (d.status !== 0) return `could not compare ${files} with HEAD (${failure(d)}), ${asCommitted}`;
  if (d.stdout !== "") return `${files} differ from HEAD, ${asCommitted} Ask the user to run this command.`;
  // status trusts a file's cached size and times, which an edit can keep, so hash each file HEAD has and compare.
  // --no-filters runs no clean filter from .gitattributes; a file that only a filter makes equal counts as changed.
  const git = (args, input) =>
    spawnSync("git", args, { cwd: dir, env: { ...GIT_ENV, GIT_NO_REPLACE_OBJECTS: "1" }, encoding: "utf8", input, stdio: ["pipe", "pipe", "pipe"] });
  const tree = git(["ls-tree", "-r", "-z", "HEAD", "--", ...GUARDED]);
  if (tree.error || tree.status !== 0) return `could not compare ${files} with HEAD (${failure(tree)}), ${asCommitted}`;
  // Each entry is "<mode> <type> <id>\t<path>". A submodule, a path with a newline or a failed hash-object differs.
  const entries = tree.stdout.split("\0").filter((entry) => entry !== "");
  const modes = new Map(entries.map((entry) => [entry.slice(entry.indexOf("\t") + 1), entry.split(" ", 1)[0]]));
  if (modes.get("guard-git/githooks/pre-commit") !== "100755" || modes.get("guard-git/githooks/reference-transaction") !== "100755") return NO_HOOKS;
  // status and hash-object honor core.fileMode and core.symlinks, so a file's type and executable bit are read here.
  for (const [path, mode] of modes) {
    const stat = lstatSync(posix.join(dir, path));
    const same = mode === "120000" ? stat.isSymbolicLink() : stat.isFile() && (mode === "100755" ? (stat.mode & 0o100) !== 0 : mode === "100644" && (stat.mode & 0o100) === 0);
    if (!same) return `${files} differ from HEAD, ${asCommitted} Ask the user to run this command.`;
  }
  const paths = entries.map((entry) => `${entry.slice(entry.indexOf("\t") + 1)}\n`).join("");
  const hashes = git(["hash-object", "--no-filters", "--stdin-paths"], paths);
  const ids = entries.map((entry) => `${entry.split("\t")[0].split(" ")[2]}\n`).join("");
  if (hashes.stdout !== ids) return `${files} differ from HEAD, ${asCommitted} Ask the user to run this command.`;
  return undefined;
}

/**
 * True if a glob `segment` of a path can match `name`, in any case: `*` matches any text, `?` and a `[…]` class any
 * one character, and a leading `.` only a `.`.
 */
function globMatches(segment, name) {
  if (name.startsWith(".") && !segment.startsWith(".")) return false;
  const pattern = segment.toLowerCase();
  const text = name.toLowerCase();
  const match = (p, t) => {
    if (p === pattern.length) return t === text.length;
    if (pattern[p] === "*") return match(p + 1, t) || (t < text.length && match(p, t + 1));
    if (t === text.length) return false;
    if (pattern[p] === "?") return match(p + 1, t + 1);
    const close = pattern[p] === "[" ? pattern.indexOf("]", p + 2) : -1;
    if (close !== -1) return match(close + 1, t + 1);
    return pattern[p] === text[t] && match(p + 1, t + 1);
  };
  return match(0, 0);
}

/** True if `token` names .git, guard-git, a git config file or a script the hooks run, or is a glob that can match one. */
function namesHooks(token) {
  if (NAMES_HOOKS.some((name) => name.test(token.word))) return true;
  return token.glob === true && token.word.split("/").some((segment) => HOOK_NAMES.some((name) => globMatches(segment, name)));
}

/** True if `token` contains git, is a zsh `=` or `~` expansion, or is a glob whose base name can match git or `git-<sub>`. */
function mayBeGit(token) {
  if (/git/i.test(token.word ?? "") || token.expands === true) return true;
  if (token.glob !== true) return false;
  const name = posix.basename(token.word);
  return globMatches(name, "git") || ["add", "stage", "mv", "config", "update-index", "hash-object", "commit-tree", ...MOVES].some((sub) => globMatches(name, `git-${sub}`));
}

/**
 * Why one simple command, `tokens`, is blocked, or undefined. `state` follows the input's directories (changeDirectory,
 * whereProblem), `state.git` says whether the input contains git or a word that can expand to it, and `state.changed` whether an earlier command in the input
 * can change what the hooks check; a command that can sets it, and a git command with a variable outside the allowlist
 * set, unset or cleared before it can (checkGit).
 */
function checkCommand(tokens, state) {
  const words = tokens.map((t) => t.word);
  let i = 0;
  let setsEnvironment = false;
  // Whether anything is set, unset or cleared for the command, whatever the variable (readsOnly).
  let assigned = false;
  // The directories env's -C and --chdir move the command to, as tokens (whereProblem).
  const chdirs = [];
  let first = -1;
  for (;;) {
    for (; i < words.length && ASSIGNMENT.test(words[i]); i++) {
      assigned = true;
      setsEnvironment ||= changesVariable(words[i]);
    }
    // Wrappers, their options and values, and the name start after the leading assignments (shiftsName).
    if (first === -1) first = i;
    if (words[i] === "function" || words[i] === "repeat" || (words[i] === "coproc" && words[i + 2] === "{")) {
      // The function's or the coprocess's name, or zsh's `repeat` count.
      i += 2;
      continue;
    }
    if (RESERVED.has(words[i])) {
      i++;
      continue;
    }
    const spec = i < words.length ? WRAPPERS.get(posix.basename(words[i]).toLowerCase()) : undefined;
    if (spec !== undefined) {
      // env's `-i`, `-` and `-u`, and exec's `-c`, clear or unset variables; no other wrapper has these options.
      i = skipOptions(spec, words, i + 1, (o, value, at) => {
        if (spec === WRAPPERS.get("env") && (o === "C" || o === "--chdir")) chdirs.push({ ...(tokens[at] ?? {}), word: value ?? "" });
        if (o === "i" || o === "-" || o === "--ignore-environment" || o === "c") setsEnvironment = assigned = true;
        else if (o === "u" || o === "--unset") {
          assigned = true;
          setsEnvironment ||= value === undefined || changesVariable(value);
        }
      });
      if (i === -1) return state.git ? UNPARSABLE : undefined;
      continue;
    }
    break;
  }
  // A heredoc's text, and what a pipe carries to this command, is its input (GUARD-008): unless the command only reads or
  // makes a commit message, input that names .git, guard-git or a script the hooks run can be run or used as paths.
  if (tokens.input !== undefined && tokens.input !== "") {
    const lower = i < words.length ? posix.basename(words[i]).toLowerCase() : "";
    const sub = lower === "git" ? gitInvocation(words.slice(i + 1)).subcommand?.toLowerCase() : undefined;
    if (READS.has(lower) || lower === "echo" || sub === "commit" || sub === "tag") state.passed = [state.passed, tokens.input].filter((x) => x !== undefined && x !== "").join("\n");
    else if (tokens.input.replace(/['"\\]/g, "").split(/[\s;&|()<>`$]+/).some((w) => w !== "" && namesHooks({ word: w, glob: w.includes("/") && /[*?[]/.test(w) }))) state.changed = true;
  }
  if (i >= words.length) {
    // Assignments alone set variables for the rest of the shell.
    if (setsEnvironment) state.changed = true;
    return undefined;
  }
  if (tokens[i].glob || tokens[i].expands) return state.git ? UNPARSABLE : undefined;
  if (shiftsName(tokens, first, i, state)) return SHIFTS;
  // A `[[ … ]]` ends at its `]]`.
  const close = words[i] === "[[" ? words.indexOf("]]", i + 1) : -1;
  // Builtins such as cd match only in lower case; a case-insensitive disk runs any other command in any case.
  const name = posix.basename(words[i]);
  const lower = name.toLowerCase();
  state.stepped = false;
  const moves = changeDirectory(tokens.slice(i), name, state);
  if (moves !== undefined) return moves;
  state.dropped = tokens.dropped.map((p) => p - i);
  const blocked = checkGit(tokens.slice(i), lower, setsEnvironment, state, chdirs);
  if (blocked !== undefined) return blocked;
  if (READS.has(lower) && readsOnly(lower, tokens.slice(i + 1), assigned)) state.passed = [state.passed, words.slice(i + 1).join(" ")].filter((x) => x !== undefined && x !== "").join("\n");
  if (
    setsVariable(name, tokens.slice(i + 1), tokens.dropped.map((p) => p - i - 1).filter((p) => p >= 0)) ||
    (READS.has(lower) ? !readsOnly(lower, tokens.slice(i + 1), assigned) : (close === -1 ? tokens : tokens.slice(0, close + 1)).some(namesHooks))
  ) {
    state.changed = true;
  }
  // From inside a protected path, any command that may write, name nothing the hook reads: `rm -rf .`, `find . -delete`.
  // env's -C can move it to a directory the hook can't read or a protected one.
  if (!state.stepped && !changesNothing(tokens.slice(i), lower, assigned) && (inProtectedPath(state) || movedToProtected(chdirs, state))) state.changed = true;
  // The words after the next word in STARTS are read as a command too; a word in STARTS that is only an argument can
  // block a command that does not run.
  const next = words.findIndex((w, j) => j > Math.max(i, close) && STARTS.has(words[j - 1]));
  if (next === -1) return undefined;
  const rest = tokens.slice(next);
  rest.dropped = tokens.dropped.map((p) => p - next);
  rest.droppedGit = tokens.droppedGit.map((p) => p - next);
  rest.input = "";
  return checkCommand(rest, state);
}

// Names a word that holds a variable or a substitution can be part of: git and git-<sub>.
const GIT_NAMES = ["git", ...["add", "stage", "mv", "config", "update-index", "hash-object", "commit-tree", ...MOVES].map((sub) => `git-${sub}`)];

/**
 * True if the words that start a command, from `first` (after its assignments) through its name at `i`, can run a git
 * command the hook doesn't see (GUARD-007): the name holds a variable or a substitution and its literal text can be
 * part of a git name (`"$X"git`, `g"$(echo i)"t`, `git-co"$(…)"it`), or, in an input that contains git, a wrapper's
 * option or value that can be nothing, several words or `env A=1` (unquoted, `"$@"` or a glob), or a name from a
 * variable or a substitution, comes before a word that can be git: a git name, which a dropped substitution before it
 * marks as split, or a later variable or substitution whose literal text can be part of one.
 */
function shiftsName(tokens, first, i, state) {
  const varies = (t) => t.param || t.dynamic || t.splits || t.spreads;
  // A word's literal text, as the tokenizer read it, is a git name or part of one: `git` or `git-<sub>` after any
  // directory, or, when the variable or substitution is in the last path segment, part of `git` or of `git-<sub>`, or a
  // substitution or variable that mentions git.
  const partOfGit = (t) => {
    const base = posix.basename(t.lit ?? "").toLowerCase();
    if (/^git(-|$)/.test(base)) return true;
    if (t.tail !== true) return false;
    return t.gitSub === true || (base !== "" && (/^g?i?t?$/.test(base) || (base.length >= 2 && GIT_NAMES.some((n) => n.includes(base)))));
  };
  // Run as git: its base name, or a git-<sub> found by name or under git's exec path.
  const named = (t) => /^git$/i.test(posix.basename(t.word)) || /^git-[\w-]+$/i.test(posix.basename(t.word));
  if (varies(tokens[i]) && partOfGit(tokens[i])) return true;
  // A word that was only a substitution that mentions git, before the name.
  if (tokens.droppedGit.some((p) => p <= i)) return true;
  if (!state.git) return false;
  const shifty = tokens.slice(first, i + 1).findIndex((t, k) => (first + k === i ? varies(t) : t.splits || t.spreads || t.glob));
  if (shifty === -1) return false;
  return tokens.some((t, k) => (k >= first + shifty && named(t)) || (k > first + shifty && varies(t) && partOfGit(t)));
}

/** True if env's -C moves a command, from any directory the shell can be in, to one the hook can't read or a protected one. */
function movedToProtected(chdirs, state) {
  if (chdirs.length === 0) return false;
  return [state.primary, ...state.dirs].some((from) => {
    let dir = from;
    for (const c of chdirs) dir = dir === undefined ? undefined : directoryOf(c, dir);
    return dir === undefined || isProtectedDirectory(dir);
  });
}

/**
 * True if the command `tokens`, whose base name is `name`, only reads or moves the shell (HARMLESS, HARMLESS_GIT): a
 * READS command only when readsOnly, with `assigned` saying whether anything is set or unset before it.
 */
function changesNothing(tokens, name, assigned) {
  if ((HARMLESS.has(name) && !READS.has(name)) || readsOnly(name, tokens.slice(1), assigned)) return true;
  if (name.toLowerCase() === "git") return HARMLESS_GIT.has(gitInvocation(tokens.slice(1).map((t) => t.word)).subcommand?.toLowerCase());
  return name.toLowerCase().startsWith("git-") && HARMLESS_GIT.has(name.slice(4).toLowerCase());
}

/** True if `dir` or its real path is in a protected path (PROTECTED_SEGMENT). */
function isProtectedDirectory(dir) {
  if (PROTECTED_SEGMENT.test(dir)) return true;
  try {
    return PROTECTED_SEGMENT.test(realpathSync(dir));
  } catch {
    return false;
  }
}

/** True if the shell may be in a protected path: the hook can't tell where it is, or any directory it can be in is one. */
function inProtectedPath(state) {
  return state.lost || [state.primary, ...state.dirs].some(isProtectedDirectory);
}

/**
 * The directory `token`, a directory argument of cd or `git -C`, names from `from` (`~` is HOME), or undefined when the
 * hook can't tell: it comes from a variable or a substitution, or is a glob, `-`, `+N` or `~name`.
 */
function directoryOf(token, from) {
  const word = token.word;
  if (token.dynamic || token.glob || token.expands || token.param || /^[-+]/.test(word)) return undefined;
  if (word === "~" || word.startsWith("~/")) return process.env.HOME === undefined ? undefined : posix.resolve(process.env.HOME, `.${word.slice(1)}`);
  if (word.startsWith("~")) return undefined;
  return posix.resolve(from, word);
}

/**
 * Follows a command that changes the shell's directory (GUARD-007): cd and chdir to one directory, which must exist, a directory
 * alone (zsh's AUTO_CD); `state.lost` is set when the hook can't tell where it goes (pushd, popd, CDPATH, see
 * directoryOf). Each directory the shell can be in is kept in `state.dirs`, since a cd can fail; `state.primary` is
 * the one where every cd succeeds. Returns WHERE for a cd after a command that makes commits or moves a branch.
 */
function changeDirectory(tokens, name, state) {
  const auto = tokens.length === 1 && !tokens[0].dynamic && !tokens[0].param && isDirectory(posix.resolve(state.primary, tokens[0].word));
  if (!["cd", "chdir", "pushd", "popd"].includes(name) && !auto) return undefined;
  if (state.moved) return WHERE;
  state.cd = true;
  state.stepped = true;
  if (name === "pushd" || name === "popd" || tokens.some((t) => t.dynamic)) {
    state.lost = true;
    return undefined;
  }
  let i = auto ? 0 : 1;
  while (i < tokens.length && CD_OPTIONS.test(tokens[i].word)) i++;
  if (tokens[i]?.word === "--") i++;
  const args = tokens.slice(i);
  const arg = args[0] ?? { word: "~" };
  // CDPATH (zsh's cdpath) is searched for a relative directory that doesn't start with `.` or `..`.
  const searched = state.cdpath && !arg.word.startsWith("/") && !arg.word.startsWith("~") && !/^\.\.?(\/|$)/.test(arg.word);
  const to = args.length > 1 || searched ? undefined : directoryOf(arg, state.primary);
  if (to === undefined || !isDirectory(to)) {
    state.lost = true;
    return undefined;
  }
  state.dirs = [...new Set([...state.dirs, ...state.dirs.map((d) => directoryOf(arg, d))])];
  state.primary = to;
  return undefined;
}

/**
 * Why a command that makes commits or moves a branch (GUARD-007), `tokens` (git and its words, with the subcommand at `at + 1`), is
 * blocked by where it runs: the hook can't tell the directory, or the hooks would not run in a repository it can run in
 * (from each directory the shell can be in, after `git -C`). A directory other than the input's first that doesn't
 * exist or is in no repository is skipped: a git command there fails.
 */
function whereProblem(tokens, at, state, chdirs = []) {
  if (state.lost || (state.cd && state.repeats)) return WHERE;
  let primary = state.primary;
  let dirs = state.dirs;
  for (const dir of chdirs) {
    const to = directoryOf(dir, primary);
    if (to === undefined || !isDirectory(to)) return WHERE;
    dirs = dirs.map((d) => directoryOf(dir, d));
    primary = to;
  }
  for (let k = 1; k <= at; k++) {
    if (!SEPARATE.has(tokens[k].word)) continue;
    k++;
    if (tokens[k - 1].word !== "-C") continue;
    const to = tokens[k] === undefined ? undefined : directoryOf(tokens[k], primary);
    if (to === undefined || !isDirectory(to)) return WHERE;
    dirs = dirs.map((d) => directoryOf(tokens[k], d));
    primary = to;
  }
  state.moved = true;
  for (const dir of [primary, ...dirs.toReversed()]) {
    if (dir !== state.start && (!isDirectory(dir) || outsideRepository(dir))) continue;
    const why = hooksProblem(dir);
    if (why !== undefined) return why;
  }
  return undefined;
}

/**
 * True if a word of the git command `tokens` up to its subcommand, at `at` after `git`, can shift git's words (SHIFTS): a
 * variable, a substitution or a glob in git's options or subcommand, or in an option's value (the word after a SEPARATE
 * option, or after the `=` of an option) one that is unquoted, a glob or holds an `@` expansion. Any other quoted value is
 * one word.
 */
function shifts(tokens, at) {
  for (let k = 1; k <= at + 1 && k < tokens.length; k++) {
    const t = tokens[k];
    if (t.splits || t.glob || t.spreads) return true;
    // `--git-dir="$G"`: the value attached after `=` stays in the option's word.
    if ((t.dynamic || t.param) && !(k <= at && /^-[^$]*=/.test(t.word))) return true;
    if (k <= at && SEPARATE.has(t.word) && k + 1 < tokens.length) {
      k++;
      if (tokens[k].splits || tokens[k].glob || tokens[k].spreads) return true;
    }
  }
  return false;
}

/**
 * Why the command `tokens`, whose command word's base name is `name`, is blocked when it runs git, or undefined.
 * `setsEnvironment` says whether a variable outside the allowlist is set, unset or cleared for it. A git command that
 * runs with config or a program the hook doesn't check (`-c`, `--config-env`, `--exec-path=`, OTHER_REPOSITORY, such a
 * variable, or a word up to the subcommand that holds a variable, a substitution or a glob) sets `state.changed`,
 * unless it makes commits or moves a branch itself: that one is blocked with its own message (CONFIG, ENVIRONMENT,
 * GIT_DIR, WHERE).
 */
function checkGit(tokens, name, setsEnvironment, state, chdirs = []) {
  const words = tokens.map((t) => t.word);
  let invocation;
  // macOS finds `GIT` on its case-insensitive disk; `git-<sub>` runs the subcommand.
  if (name.toLowerCase() === "git") invocation = gitInvocation(words.slice(1));
  else if (name.toLowerCase().startsWith("git-")) invocation = { options: [], subcommand: name.slice(4), at: -1, args: words.slice(1) };
  else return undefined;
  if (tokens.some((t) => t.expands) || tokens[invocation.at + 1]?.glob) return UNPARSABLE;
  // `git-$X`: the subcommand comes from a variable or a substitution (cut from the word, so the name ends at `git-`).
  if (invocation.at === -1 && (tokens[0].splits || invocation.subcommand === "" || invocation.subcommand.includes("$"))) return SHIFTS;
  const { options, args } = invocation;
  // A case-insensitive disk runs `git SUBTREE` as git-subtree.
  const subcommand = invocation.subcommand?.toLowerCase();
  // update-index reads options after a `--` that `--cacheinfo <mode> <object> <path>` takes as its path.
  const end = subcommand === "update-index" ? -1 : args.indexOf("--");
  if ((subcommand === "add" || subcommand === "stage" || subcommand === "update-index") && chmods(end === -1 ? args : args.slice(0, end))) state.changed = true;
  // git puts the exec path first on the PATH its hooks run with.
  const configures = options.some((o) => o.startsWith("-c") || o.startsWith("--config-env") || o.startsWith("--exec-path="));
  // A word up to the subcommand that the hook can't read. A substitution is cut from its word, so a word that holds one
  // counts wherever it is.
  const unreadable = tokens.slice(1, invocation.at + 2).some((t) => t.dynamic || t.glob || t.param) || chdirs.some((c) => directoryOf(c, state.primary) === undefined);
  const runsUnchecked = setsEnvironment || configures || unreadable || options.some((o) => OTHER_REPOSITORY.has(o.split("=", 1)[0]));
  if (runsUnchecked && !MOVES.has(subcommand)) state.changed = true;
  // A dropped word is any number of words, which these rules can't count.
  const gap = state.dropped.some((p) => p >= invocation.at + 2);
  const argTokens = tokens.slice(tokens.length - args.length);
  if ((gap || argTokens.some((t) => t.splits || t.spreads)) && ["add", "stage", "update-index", "mv", "hash-object", "config"].includes(subcommand)) state.changed = true;
  if (subcommand === "add" || subcommand === "stage") return checkAdd(args);
  if (subcommand === "update-index") return checkUpdateIndex(args);
  if (subcommand === "mv") return forbiddenPaths(args.filter((a) => !a.startsWith("-")));
  if (subcommand === "hash-object") return hashesCommit(args) ? HASH_OBJECT : undefined;
  if (subcommand === "commit-tree") return `\`git commit-tree\` is not allowed: it skips ${SKIPS}.`;
  if (subcommand === "config" && writesConfig(argTokens)) state.changed = true;
  if (MAKES_REPOSITORY.has(subcommand) && !(subcommand === "worktree" && args[0]?.toLowerCase() === "list")) state.repository = true;
  // A word up to the subcommand that can shift git's words (shifts) can hold the real subcommand and its options, so the
  // hook can't tell what runs or where.
  if (!MOVES.has(subcommand)) return shifts(tokens, invocation.at) ? SHIFTS : undefined;
  // A command that makes commits or moves a branch gets its own message first.
  if (subcommand === "commit") {
    const end = args.indexOf("--");
    if ((end === -1 ? args : args.slice(0, end)).some(skipsHooks)) return NO_VERIFY;
    if (gap || hasUncountedArgs(argTokens, end)) return ARGS;
  }
  if (configures) return CONFIG;
  if (setsEnvironment) return ENVIRONMENT;
  if (options.some((o) => OTHER_REPOSITORY.has(o.split("=", 1)[0]))) return GIT_DIR;
  if (unreadable) return WHERE;
  if (state.changed) return SAME_INPUT;
  if (state.repository) return NEW_REPO;
  return whereProblem(tokens, invocation.at, state, chdirs);
}

/**
 * True if the arguments `tokens` of `git commit`, up to `end` (the index of `--`, or -1), have a word that can be
 * several words or none, or a variable or a substitution that is not the value of an option: it can make `-n` or `--no-verify`.
 */
function hasUncountedArgs(tokens, end) {
  const takesValue = (a) => /^-[a-zA-Z]*[mFcCtS]$/.test(a) || ["--message", "--file", "--author", "--date", "--template", "--reuse-message", "--reedit-message", "--squash", "--trailer", "--pathspec-from-file"].some((o) => !a.includes("=") && isOption(a, o));
  // An option with its value attached: `--message="$m"`, `-m"$m"`.
  const holdsValue = (w) => (w.startsWith("--") ? w.includes("=") : /^-[a-mo-zA-Z]*[mFcCtS]/.test(w));
  let value = false;
  for (const t of end === -1 ? tokens : tokens.slice(0, end)) {
    if (t.splits || t.spreads || ((t.dynamic || t.param) && !value && !holdsValue(t.word))) return true;
    value = !value && takesValue(t.word);
  }
  return false;
}

const ANSI_C = { n: "\n", t: "\t", r: "\r", a: "\x07", b: "\b", e: "\x1b", E: "\x1b", f: "\f", v: "\v", "\\": "\\", "'": "'", '"': '"', "?": "?" };

/** The text of a `$'…'` body as the shell reads it: escapes (`\xHH`, octal, `\u`, `\U`, `\n`) decoded. */
function decodeAnsiC(body) {
  return body.replace(/\\(x[0-9a-fA-F]{1,2}|u[0-9a-fA-F]{1,4}|U[0-9a-fA-F]{1,8}|[0-7]{1,3}|.)/gs, (_, e) => {
    if (/^[xuU]/.test(e) && e.length > 1) return String.fromCodePoint(Number.parseInt(e.slice(1), 16));
    if (/^[0-7]/.test(e)) return String.fromCharCode(Number.parseInt(e, 8));
    return ANSI_C[e] ?? e;
  });
}

/** The words `word` expands to by brace expansion (`g{i,}t` is `git` and `gt`), up to a cap. */
function braces(word, cap = 256) {
  const out = [];
  const walk = (w) => {
    if (out.length >= cap) return;
    let depth = 0;
    let open = -1;
    for (let i = 0; i < w.length; i++) {
      if (w[i] === "{") {
        if (depth === 0) open = i;
        depth++;
      } else if (w[i] === "}" && depth > 0 && --depth === 0) {
        const inner = w.slice(open + 1, i);
        const parts = [];
        let level = 0;
        let from = 0;
        for (let k = 0; k <= inner.length; k++) {
          if (k === inner.length || (inner[k] === "," && level === 0)) {
            parts.push(inner.slice(from, k));
            from = k + 1;
          } else if (inner[k] === "{") level++;
          else if (inner[k] === "}") level--;
        }
        if (parts.length > 1) {
          for (const part of parts) walk(w.slice(0, open) + part + w.slice(i + 1));
          return;
        }
      }
    }
    out.push(w);
  };
  walk(word);
  return out;
}

/**
 * True if a word of `command` can build the text `git` that the hook can't read in it: a `$'…'` string that decodes to
 * it, or a brace list that expands to it (`$'\x67it'`, `g{i,}t`). Quotes and backslashes are dropped first.
 */
function buildsGit(command) {
  const decoded = command.replace(/\$'((?:[^'\\]|\\.)*)'/gs, (_, body) => decodeAnsiC(body)).replace(/['"\\]/g, "");
  return decoded.split(/\s+/).some((word) => braces(word).some((w) => /git/i.test(w)));
}

/** Why `command` is blocked, or undefined when it may run. `projectDir` is the directory the command starts in. */
export function check(command, projectDir = process.env.CLAUDE_PROJECT_DIR || process.cwd()) {
  if (importError !== undefined) throw importError;
  if (HOOKS_PATH.test(command)) return MENTIONS_HOOKS_PATH;
  const tokens = tokenize(command);
  const start = posix.resolve(projectDir);
  const state = {
    git: /git/i.test(command) || tokens.some(mayBeGit) || buildsGit(command),
    changed: false,
    // Where the shell can be: see changeDirectory and whereProblem.
    start,
    primary: start,
    dirs: [start],
    lost: false,
    cd: false,
    stepped: false,
    moved: false,
    repository: false,
    cdpath: /cdpath/i.test(command),
    // A loop or a function can run a cd after a git command.
    repeats: tokens.some((t, k) => REPEATS.has(t.word) || (t.op === "(" && t.subshell === true && tokens[k - 1]?.word !== undefined)),
  };
  // Why the command `c` is blocked: its redirections open before it runs, and a redirection into .git/ is blocked.
  const finish = (c) => {
    const writes = c.targets.filter((t) => !t.input);
    if (writes.some(namesHooks) || (writes.length > 0 && inProtectedPath(state))) state.changed = true;
    // The word a substitution is in is dynamic: the hook can't tell what it is. A word made only of unquoted
    // substitutions is dropped, so the word after it is marked, and marked as split too.
    const at = (marks, k) => marks !== undefined && marks.some((d) => Math.min(d, c.tokens.length - 1) === k);
    const tokens = c.tokens.map((t, k) => ({ ...t, ...(at(c.dynamic, k) && { dynamic: true }), ...(at(c.dropped, k) && { splits: true }) }));
    // Where the dropped words were, those that mention git, and the text of the heredocs and the pipe that feed the command.
    tokens.dropped = c.dropped ?? [];
    tokens.droppedGit = c.droppedGit ?? [];
    tokens.input = [...c.inputs, carry?.text].filter((x) => x !== undefined && x !== "").join("\n");
    groups = Math.max(0, groups + c.tokens.filter((t) => t.word === "{").length - c.tokens.filter((t) => t.word === "}").length);
    const blocked = checkCommand(tokens, state);
    if (blocked !== undefined) return blocked;
    return writes.some((t) => IN_GIT_DIR.test(t.word)) ? GIT_WRITE : undefined;
  };
  // The command that each substitution or subshell interrupts, and whether it is a subshell.
  const outer = [];
  let current = { tokens: [], targets: [], inputs: [] };
  // The redirection operator whose target is the next word.
  let target;
  // What a pipe carries into the stage after it, the depth of substitutions and subshells and the open `{` groups it was
  // made at: it lasts until a `;` ends that stage (GUARD-008).
  let carry;
  let groups = 0;
  for (const t of [...tokens, { op: ";" }]) {
    if (t.unparsable) return state.git ? UNPARSABLE : undefined;
    if (t.word !== undefined) {
      if (HOOKS_PATH.test(t.word)) return MENTIONS_HOOKS_PATH;
      // Arithmetic and `${…}` can set variables for the rest of the shell.
      if ((outer.some((o) => o.arith) && ARITH_ASSIGNS.test(t.word)) || ((t.param || outer.some((o) => o.arith)) && EXPANSION_ASSIGNS.test(t.word))) state.changed = true;
      if (target !== undefined) {
        current.targets.push({ ...t, input: target.input === true });
        if (target.here) current.inputs.push(t.word);
      }
      else if (t.empty) {
        (current.dropped ??= []).push(current.tokens.length);
        if (t.gitSub) (current.droppedGit ??= []).push(current.tokens.length);
      }
      else if (!t.body) current.tokens.push(t);
      target = undefined;
      continue;
    }
    if (t.heredoc) {
      current.inputs.push(t.text);
      continue;
    }
    if (t.op === ">") {
      target = t;
      continue;
    }
    if (t.op === "(") {
      if (t.subshell) {
        // The words before a subshell are a command of their own.
        const blocked = finish(current);
        if (blocked !== undefined) return blocked;
        current = { tokens: [], targets: [], inputs: [] };
      }
      if (!t.subshell && target === undefined && !t.body) (current.dynamic ??= []).push(current.tokens.length);
      outer.push({ current, subshell: t.subshell === true, arith: t.arith === true, target });
      current = { tokens: [], targets: [], inputs: [] };
      target = undefined;
      continue;
    }
    const blocked = finish(current);
    if (blocked !== undefined) return blocked;
    // A pipe feeds the next stage what the commands that only read pass on.
    if (t.op === ";" && t.pipe) {
      carry = { text: state.passed, depth: outer.length, groups };
      state.passed = undefined;
    } else if (t.op === ";") {
      if (carry !== undefined && outer.length <= carry.depth && groups <= carry.groups) carry = undefined;
      if (outer.length === 0 && groups === 0) state.passed = undefined;
    }
    const back = t.op === ")" ? outer.pop() : undefined;
    // A command starts after a subshell, a function's `()` or a case pattern's `)`; a substitution in a redirection's
    // target leaves the target to read.
    current = back === undefined || back.subshell ? { tokens: [], targets: [], inputs: [] } : back.current;
    target = back !== undefined && !back.subshell ? back.target : undefined;
  }
  return undefined;
}

/** Why `text` is blocked after an error whose message is `message` (from errorForLog): only when it contains `git` (fail closed). */
function failed(text, message) {
  if (!/git/i.test(text)) return undefined;
  return `guard-git failed, so this git command is blocked: ${message}`;
}

/** `checker`'s verdict on `command`; if it throws (GUARD-009), a command that contains `git` is blocked (fail closed). */
export function verdict(command, checker = check) {
  try {
    return checker(command);
  } catch (error) {
    return failed(command, errorForLog(error));
  }
}

/** The verdict on the hook's JSON `input`. Input that isn't JSON with a string `tool_input.command` fails closed. */
export function decide(input, checker = check) {
  try {
    const parsed = JSON.parse(input);
    const command = parsed?.tool_input?.command;
    if (typeof command !== "string") throw new Error("tool_input.command is not a string");
    // The command runs in the input's cwd, the shell's directory after the commands before it.
    const cwd = parsed?.cwd;
    return typeof cwd === "string" ? verdict(command, (c) => checker(c, cwd)) : verdict(command, checker);
  } catch (error) {
    return failed(input, errorForLog(error));
  }
}

if (import.meta.main) {
  let input = "";
  let blocked;
  try {
    for await (const chunk of process.stdin) input += chunk;
    blocked = decide(input);
  } catch (error) {
    blocked = failed(input, errorForLog(error));
  }
  if (blocked !== undefined) {
    process.stderr.write(`Blocked by guard-git/guard-git.mjs: ${blocked}\n`);
    process.exit(2);
  }
  process.exit(0);
}
