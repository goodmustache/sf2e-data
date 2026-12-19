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
import {
  closeSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { posix } from "node:path";

// The environment of the git commands the hook runs, built by name.
const GIT_ENV = {
  ...(process.env.PATH === undefined ? {} : { PATH: process.env.PATH }),
  ...(process.env.HOME === undefined ? {} : { HOME: process.env.HOME }),
};

// The log helpers of ./log.mjs and the forbidden-path rule of ./forbidden.mjs, beside this file. If either can't be loaded,
// check() throws, so a git command is blocked (GUARD-009); until log.mjs loads, errors are quoted by a copy of its
// escapeForLog.
let errorForLog = (e) =>
  JSON.stringify(String(e?.message ?? e))
    .split("#")
    .join("\\u0023")
    .split("\u2028")
    .join("\\u2028")
    .split("\u2029")
    .join("\\u2029")
    .split("\u007f")
    .join("\\u007f");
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
const SKIPPED =
  /^\$(?:\{[^}]*\}|(?:[A-Za-z_]|\P{ASCII})(?:\w|\P{ASCII})*(?:\[[^\]]*\])*(?::g?[a-zA-Z&])*|\d|[*#?$!@-])/u;
const ONE_WORD =
  /^\$([A-Za-z_]\w*(?!\w|\P{ASCII}|\[[^\]]*@)|\d|[*#?$!-](?!\[)|\{(?!@|!|\(|\$|"|[^}#]*\[@\]|[^}]*:\^))/u;
const spreadsAt = (text) =>
  !ONE_WORD.test(text) && /^\$(\P{ASCII}|[\w@*#?$!{-])/u.test(text);

/**
 * Splits shell text into words (quotes and backslash escapes removed) and operators: `;` for anything that ends a
 * command (`;`, `&&`, `||`, `|`, `&`, a newline), `(` and `)` for a subshell or a command substitution (`$(`, a
 * backtick, a process substitution `<(` or `>(`; a bare `(`, which is not a substitution, has `subshell: true`), and `>`
 * for a redirection (`>`, `>>`, `>&`, `>|`, `<`, `<&`, `<<<`, `&>`; `{ input: true }` when it only reads), whose target is the
 * next word. A word has `quoted: true` when it holds a quote or a backslash, `glob: true` when it holds an unquoted `*`, `?` or `[…]`, `expands: true` when it starts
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
  // Whether a brace list closed in the word (expandBraces), and whether it holds a zsh form that splits, globs or spreads its value (`${=x}`, `${(kv)x}`), which only a `for` list reads (inForList).
  let listed = false;
  let zsh = false;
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
    // A `$` before a line continuation, and a zsh `$[…]` that holds a `'` (no quote there) or doesn't close, are not read.
    // zsh's `$=`, `$~`, `$^`, `${=…}`, `${~…}`, `${^…}` and `${(flags)…}`, quoted or not, are read only in a `for` list (inForList).
    if (
      /[~=^]/.test(next) ||
      (next === "{" && /[~=^(]/.test(text[at + 2] ?? ""))
    )
      zsh = true;
    if (
      (next === "\\" && text[at + 2] === "\n") ||
      (next === "[" && brackets(text.slice(at + 2), 1) !== 0)
    )
      unparsable = true;
    // Any other `$` can start an expansion, unless whitespace, a closing `"` or the end follows it.
    if (next === "" || /\s/.test(next) || (quoted === '"' && next === '"'))
      return;
    param = true;
    if (spreadsAt(text.slice(at))) spreads = true;
  };
  // Whether the word being read is an item of a `for` or `select` list, after its `in`: a value, not a name or a command.
  const inForList = () => {
    let start = tokens.length;
    while (start > 0 && tokens[start - 1].word !== undefined) start--;
    const words = tokens.slice(start).map((t) => t.word);
    let k = 0;
    while (k < words.length && RESERVED.has(words[k]) && words[k] !== "coproc")
      k++;
    return (
      (words[k] === "for" || words[k] === "select") &&
      words.indexOf("in", k + 1) !== -1
    );
  };
  const end = () => {
    const flags = {
      ...(!plain && { quoted: true }),
      ...(glob && { glob }),
      ...(expands && { expands }),
      ...(splits && { splits }),
      ...(param && { param }),
      ...(spreads && { spreads }),
    };
    // A case pattern's `)` in a substitution or backtick would close it here, and the rest would be read as its word (see
    // the end of tokenize).
    if (word === "case" && !literal && stack.some((s) => !s.subshell))
      cases.push(tokens.length);
    // A brace list of plain literal text is the words it expands to; any other, and one that builds git out of parts that
    // don't hold it, is not read.
    let words = [word];
    if (listed) {
      const expanded =
        !heredoc && plain && !expands && !splits && !param
          ? expandBraces(word)
          : undefined;
      if (
        expanded === undefined ||
        (!/git/i.test(word) && expanded.some((w) => /git/i.test(w)))
      )
        unparsable = true;
      else words = expanded.filter((w) => w !== "");
    }
    if (zsh && !inForList()) unparsable = true;
    if (listed && words.length > 0)
      for (const w of words) tokens.push({ word: w, lit: w, ...flags });
    else if (word !== "" || literal)
      tokens.push({
        word,
        lit: lits,
        ...(tail && { tail }),
        ...(gitSub && { gitSub }),
        ...(nameOpen && { nameOpen }),
        ...flags,
      });
    else if (inWord)
      tokens.push({ word, empty: true, ...(gitSub && { gitSub }) });
    word = lits = "";
    tail = gitSub = eq = nameOpen = false;
    inWord = literal = false;
    plain = true;
    brace =
      list =
      listed =
      zsh =
      glob =
      bracket =
      expands =
      splits =
      param =
      spreads =
        false;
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
      stack.push({
        close,
        quoted,
        subshell,
        arith,
        pending,
        at: pos,
        mark: tokens.length,
        word,
        lits,
        tail,
        gitSub,
        eq,
        nameOpen,
        literal,
        brace,
        list,
        listed,
        zsh,
        glob,
        bracket,
        expands,
        splits,
        param,
        spreads,
      });
      word = lits = "";
      tail = gitSub = eq = nameOpen = false;
      inWord = literal = false;
      plain = true;
      brace =
        list =
        listed =
        zsh =
        glob =
        bracket =
        expands =
        splits =
        param =
        spreads =
          false;
    }
    quoted = false;
    tokens.push({
      op: "(",
      ...(subshell && { subshell }),
      ...(arith && { arith }),
    });
  };
  const closes = (c) => stack.length > 0 && stack.at(-1).close === c;
  // The shell removes a backslash before `$`, a backtick or a backslash, and before `"` in a backtick in double quotes,
  // from a backtick's text before it reads it (`\$X` expands there), so such a backslash or a heredoc in a backtick, at
  // any depth, is not read.
  const inBackticks = () => stack.some((s) => s.close === "`");
  const removedInBackticks = (next) =>
    inBackticks() &&
    (/[$`\\]/.test(next ?? "") ||
      (next === '"' && stack.some((s) => s.close === "`" && s.quoted === '"')));
  const close = () => {
    end();
    const outer = stack.pop();
    // bash 3.2 reads no body for a heredoc started in a substitution that closes first, and runs those lines instead.
    if (!outer.subshell && heredocs.length > outer.pending) unparsable = true;
    quoted = outer.quoted;
    tokens.push({ op: ")" });
    if (!outer.subshell) {
      ({
        word,
        lits,
        tail,
        gitSub,
        eq,
        nameOpen,
        literal,
        brace,
        list,
        listed,
        zsh,
        glob,
        bracket,
        expands,
        splits,
        param,
        spreads,
      } = outer);
      tail = true;
      if (!eq) nameOpen = true;
      // A word of the substitution that mentions git, other than as a command's name, can be part of a git name.
      if (
        tokens.some(
          (t, k) =>
            k > outer.mark &&
            t.word !== undefined &&
            /git/i.test(t.word) &&
            tokens[k - 1].op !== ";" &&
            tokens[k - 1].op !== "(",
        )
      )
        gitSub = true;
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
      else if (
        c === "\\" &&
        i + 1 < text.length &&
        '"\\$`\n'.includes(text[i + 1])
      ) {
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
      if (inBackticks() && /\\[$`\\"]/.test(text.slice(i + 1, stop)))
        unparsable = true;
      // In arithmetic or an array subscript a `'` is no quote: bash and zsh expand what it holds before they fail.
      if (
        stack.at(-1)?.arith ||
        (/^[A-Za-z_]\w*\[/.test(word) && brackets(word, 0) !== 0)
      )
        unparsable = true;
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
      if (
        heredocs.length > 0 &&
        stack.some((s) => !s.subshell && s.pending > 0)
      )
        unparsable = true;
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
            tokens.push(
              (depth === 0 && t.word !== undefined) ||
                (t.op === "(" && depth === 1)
                ? { ...t, body: true }
                : t,
            );
          }
        }
        i = body.end;
      }
    } else if (c === "&" && text[i + 1] === ">") {
      // `&>>` appends; zsh's `&>!` and `&>>!` are `&>` and `&>>`.
      const append = text[i + 2] === ">";
      op(">", append ? { append } : undefined);
      i += append ? 2 : 1;
      if (text[i + 1] === "!") i++;
    } else if (c === ";" || c === "&" || c === "|")
      op(";", c === "|" ? { pipe: true } : undefined);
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
      const append =
        c === ">" &&
        text[i + 1] === ">" &&
        text[i + 2] !== "&" &&
        text[i + 2] !== "|";
      tokens.push(
        c === "<"
          ? { op: ">", input: true, ...(here && { here }) }
          : { op: ">", ...(append && { append }) },
      );
      // `>&`, `<&`, `>|`, `>>` and `<<<` are one operator.
      if (append || text[i + 1] === "&" || (c === ">" && text[i + 1] === "|"))
        i++;
      else if (here) i += 2;
      // zsh's `>!` and `>>!` are `>` and `>>`.
      if (c === ">" && text[i + 1] === "!") i++;
    } else if (c === "(" && !inWord) {
      // `((` where a word can start is arithmetic.
      const arith = text[i + 1] === "(";
      if (arith) i++;
      open(")", true, arith);
    } else if (c === "(") {
      if (plain && /^[A-Za-z_]\w*(\[[^\]]*\])?\+?=$/.test(word))
        open(")", true);
      else if ("?*+@!".includes(text[i - 1]) || !definesFunction(text, i + 1))
        unparsable = true;
      else open(")", true);
    } else if (c === "`") (closes("`") ? close : () => open("`"))();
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
      const body = close === -1 ? "" : text.slice(i + 2, close);
      // zsh's `${~…}`, `${=…}` and `${^…}` turn on globbing, word splitting or brace-style expansion of the value, and
      // `${(flags)…}` changes it (`e` evaluates it): a `for` list reads them (inForList).
      const flagged = /^\([A-Za-df-z@%:,.]*\)/.exec(body)?.[0] ?? "";
      if (close === -1 || /[\s'"`$\\{();&|<>]/.test(body.slice(flagged.length)))
        unparsable = true;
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
      if (c === "$" && (text[i + 1] === "'" || text[i + 1] === '"'))
        unparsable = true;
      // zsh's `$~name`, `$=name` and `$^name`.
      else if (c === "$" && /[~=^]/.test(text[i + 1] ?? ""))
        splits = zsh = true;
      else if (c === "$" && /[\w@*#?!$-]|\P{ASCII}/u.test(text[i + 1] ?? ""))
        splits = true;
      else if (
        (c === "=" || c === "~") &&
        !inWord &&
        /^[\w[]/.test(text[i + 1] ?? "")
      )
        expands = true;
      else if (c === "{") brace = true;
      else if (brace && (c === "," || (c === "." && text[i + 1] === ".")))
        list = true;
      else if (c === "}") {
        if (list) listed = true;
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
      else if (
        t.word !== undefined &&
        depth === 0 &&
        !t.body &&
        ++words === 2
      ) {
        if (t.word === "in" || t.word === "{") unparsable = true;
        break;
      }
    }
  }
  if (quoted === '"' || stack.length > 0 || heredocs.length > 0)
    unparsable = true;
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
  if (i === start || text[i] === "(" || /[$`]/.test(delimiter))
    unparsable = true;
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
      if (quoted || stop === text.length || trailingBackslashes(line) % 2 === 0)
        break;
      line = line.slice(0, -1);
    }
    if ((tabs ? line.replace(/^\t+/, "") : line) === delimiter)
      return { text: text.slice(start, lineStart), end: stop - 1 };
  }
  return undefined;
}

/** True if the text from `from`, after a `(` that ends a word, is a function definition's `)`: blanks, `)`, then no word. */
function definesFunction(text, from) {
  let i = from;
  while (text[i] === " " || text[i] === "\t") i++;
  return (
    text[i] === ")" &&
    (i + 1 === text.length || " \t\n{(;&|".includes(text[i + 1]))
  );
}

const ASSIGNMENT = /^[A-Za-z_]\w*(\[[^\]]*\])?\+?=/;
// Commands and zsh precommand modifiers that run the rest of their words as a command, with their options: short flags,
// short options that take a value (the rest of the word or the next word), long flags, and long options that take a
// value (after `=` or the next word). env's `-` is `-i`. Any other option leaves the command unread; so does env's
// `-S`, which splits its value into words.
const WRAPPERS = new Map([
  [
    "env",
    {
      flags: "0iv",
      values: "uCPa",
      long: [
        "--ignore-environment",
        "--null",
        "--debug",
        "--list-signal-handling",
        "--block-signal",
        "--default-signal",
        "--ignore-signal",
      ],
      longValues: ["--unset", "--chdir", "--argv0"],
      dash: true,
    },
  ],
  [
    "time",
    {
      flags: "alhpvq",
      values: "of",
      long: ["--append", "--portability", "--verbose", "--quiet"],
      longValues: ["--output", "--format"],
    },
  ],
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
const KEEPS_HOOKS =
  /^(GIT_(AUTHOR|COMMITTER)_(NAME|EMAIL|DATE)|GIT_EDITOR|GIT_SEQUENCE_EDITOR|EDITOR|VISUAL|LANG|LC_[A-Z]+|TZ)$/;
// Commands that set or unset the variables their words name, for the rest of the shell.
const DECLARES = new Set([
  "export",
  "declare",
  "typeset",
  "readonly",
  "local",
  "integer",
  "float",
  "private",
  "unset",
]);
// Loops that set the variable their first word names (`for ((…))` is read as arithmetic).
const LOOPS = new Set(["for", "select", "foreach"]);
// The words that close a loop or a compound command, which run nothing.
const LOOP_ENDS = new Set([
  "done",
  "end",
  "fi",
  "esac",
  "}",
  "break",
  "continue",
]);
// A name that starts with a lowercase letter or `_` and has no subscript is a shell variable, not one of the environment that
// git, the hooks' sh and bun read (those are uppercase), unless zsh ties it to an uppercase one (`path` is `PATH`).
const PLAIN_NAME = /^[a-z_][A-Za-z0-9_]*$/;
const TIED = new Set([
  "path",
  "cdpath",
  "fpath",
  "manpath",
  "mailpath",
  "module_path",
  "psvar",
  "watch",
  "fignore",
  "histchars",
]);
// Commands that set variables their words or input name, whatever they are.
const ASSIGNS = new Set(["zparseopts", "zmodload"]);
// Commands that set the variables their non-option words name, with the options that take a value: an array name (`a`,
// `A`), another word or, for mapfile and readarray, a callback (`C`) that runs a command.
const NAMES = new Map([
  ["read", { values: "adinNptuA", arrays: "aA" }],
  ["mapfile", { values: "dnOsuCc", arrays: "" }],
  ["readarray", { values: "dnOsuCc", arrays: "" }],
  ["vared", { values: "prMmiI", arrays: "" }],
  ["getln", { values: "", arrays: "" }],
]);
// An arithmetic assignment, increment or decrement; and a `${…}`, `$[…]` or zsh subscript `$name[…]` that holds one or
// a `=` default.
const ARITH_ASSIGNS = /(?<![=!<>])=(?!=)|\+\+|--/;
const EXPANSION_ASSIGNS =
  /\$\{[^}]*?(=|\+\+|--)|\$(\P{ASCII}|[\w@*#?$!+-])*\[[^\]]*?(=|\+\+|--)/u;
// `test` and `[[` operators that read their operands as arithmetic, and those that read strings.
const ARITH_TESTS = new Set(["-eq", "-ne", "-lt", "-le", "-gt", "-ge"]);
const STRING_TESTS = new Set(["=", "==", "!=", "=~"]);

/** Whether setting or unsetting the variable that the assignment or name `word` names can turn off the hooks. */
function changesVariable(word) {
  return changesName(word.replace(/\+?=[\s\S]*$/, ""));
}

/** Whether `name` is not a plain name or one that keeps the hooks (KEEPS_HOOKS). */
function changesName(name) {
  return !KEEPS_HOOKS.test(name) && !(PLAIN_NAME.test(name) && !TIED.has(name));
}

/**
 * Whether the arithmetic `text` assigns, increments or decrements anything but plain names: an assignment operator or
 * `++` or `--` on a plain name is skipped, so one left over (a subscript, a name given by `$`) counts.
 */
function arithmeticChanges(text) {
  let changes = false;
  const skip = (name) => {
    if (changesName(name)) changes = true;
    return " ";
  };
  const rest = text
    .replace(
      /(?<![\w$])([A-Za-z_]\w*)\s*(?:\+\+|--|(?:\*\*|<<|>>|[-+*/%&^|])?=(?!=))/g,
      (_, name) => skip(name),
    )
    .replace(/(?:\+\+|--)\s*(?<![\w$])([A-Za-z_]\w*)(?![\w[])/g, (_, name) =>
      skip(name),
    );
  return changes || ARITH_ASSIGNS.test(rest);
}

/**
 * Whether `read` or another NAMES command with arguments `args` (tokens) sets a variable that is not a plain name, or can
 * set none that it names (`read` with no name sets `REPLY`). An option's value counts when it can be a name.
 */
function namesChange(name, args, gaps) {
  if (gaps.length > 0) return true;
  const { values, arrays } = NAMES.get(name);
  const unknown = (t) =>
    t.splits || t.spreads || t.dynamic || t.param || t.nameOpen === true;
  const names = [];
  for (let i = 0; i < args.length; i++) {
    const word = args[i].word;
    if (word === "--") {
      names.push(...args.slice(i + 1));
      break;
    }
    if (word.length < 2 || word[0] !== "-") {
      names.push(args[i]);
      continue;
    }
    for (let j = 1; j < word.length; j++) {
      if (!values.includes(word[j])) continue;
      if (word[j] === "C") return true;
      const value =
        j < word.length - 1 ? { word: word.slice(j + 1) } : args[++i];
      if (value === undefined) return true;
      if (
        arrays.includes(word[j]) ||
        unknown(value) ||
        /^[A-Za-z_]\w*(\[|$)/.test(value.word)
      )
        names.push(value);
      break;
    }
  }
  return (
    names.length === 0 || names.some((t) => unknown(t) || changesName(t.word))
  );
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
  if (DECLARES.has(name)) {
    // A name that is exported (`-x`) or made a reference to another variable (`-n`) can be, or set, any variable.
    if (name === "export" || args.some((t) => /^-[A-Za-z]*[xn]/.test(t.word))) {
      return (
        gaps.length > 0 ||
        args.some(
          (t) =>
            !t.word.startsWith("-") &&
            !t.word.startsWith("+") &&
            (!KEEPS_HOOKS.test(t.word.replace(/\+?=[\s\S]*$/, "")) ||
              t.nameOpen === true),
        )
      );
    }
    return (
      gaps.length > 0 ||
      args.some(
        (t) => !t.word.startsWith("-") && !t.word.startsWith("+") && names(t),
      )
    );
  }
  if (LOOPS.has(name)) {
    // zsh takes every word before `in`, `(`, `do` or `{` as a loop variable (`for f PATH in …`); a `(` starts a command of
    // its own, so the words end there.
    // A `do` that is the first word is a name (`for do PATH in …`): it ends the names only after one.
    const end = args.findIndex(
      (t, k) => t.word === "in" || (t.word === "do" && k > 0) || t.word === "{",
    );
    const loopNames = end === -1 ? args : args.slice(0, end);
    if (gaps.some((g) => g <= loopNames.length)) return true;
    return loopNames.some((t) => t.nameOpen === true || changesName(t.word));
  }
  if (name === "printf" || name === "print" || name === "set") {
    // The options end at the first word that is known and isn't one (or at `--`); a word that can be an option or
    // several words before it can be `-v` or `-A`.
    for (const [k, t] of args.entries()) {
      if (gaps.includes(k) || unknown(t)) return true;
      if (name === "set" ? /^[-+]\w*A/.test(t.word) : /^-\w*v/.test(t.word))
        return true;
      if (t.word === "--" || !/^[-+]/.test(t.word)) return false;
    }
    return gaps.length > 0;
  }
  if (NAMES.has(name)) return namesChange(name, args, gaps);
  if (name === "getopts")
    return (
      gaps.length > 0 ||
      args.length < 2 ||
      unknown(args[1]) ||
      args[1].nameOpen === true ||
      changesName(args[1].word)
    );
  if (name === "let")
    return (
      gaps.length > 0 ||
      args.length === 0 ||
      args.some(
        (t) => unknown(t) || /[$`]/.test(t.word) || arithmeticChanges(t.word),
      )
    );
  if (ASSIGNS.has(name)) return true;
  const words = args.map((t) => t.word);
  return (
    words.some((a) => ARITH_TESTS.has(a)) &&
    words.some((a) => !STRING_TESTS.has(a) && ARITH_ASSIGNS.test(a))
  );
}
// Commands that only read the files they name, when readsOnly.
const READS = new Set([
  "cat",
  "less",
  "head",
  "tail",
  "ls",
  "grep",
  "rg",
  "wc",
  "diff",
  "stat",
  "file",
  "jq",
  "bat",
  "sed",
]);
// Commands that change nothing in a directory, so one run from inside a protected path is not a change of it: the READS
// when readsOnly, the shell's directory and test builtins, and these git subcommands (`add`, `stage` and `commit` change
// no file in the work tree; a commit has its own rules).
const HARMLESS = new Set([
  ...READS,
  "cd",
  "chdir",
  "pushd",
  "popd",
  "pwd",
  "echo",
  "true",
  "false",
  ":",
  "test",
  "[",
  "[[",
]);
// git subcommands that only read and name a path without changing it, besides HARMLESS_GIT.
const READS_ONLY_GIT = new Set([
  "check-ignore",
  "check-attr",
  "diff-files",
  "diff-index",
  "diff-tree",
  "describe",
  "whatchanged",
  "annotate",
]);

/**
 * True if the git command `invocation` (gitInvocation's result) names a .gitignore as a path and may change it: not one
 * that only reads or stages, `reset` without `--hard`, `--merge` or `--keep` and `restore --staged` without `--worktree`,
 * which change only the index, nor a word that is an option's message or file (`-m`, `--message`, `-F`, `--file`; not for
 * `checkout`, `restore` and `switch`, where `-m` is `--merge`).
 */
function changesGitignore({ subcommand, args }) {
  const sub = subcommand?.toLowerCase();
  if (HARMLESS_GIT.has(sub) || READS_ONLY_GIT.has(sub)) return false;
  // `-m` is `--merge` for checkout, restore and switch, and `-F` and `--file` take no value there.
  const takesValue = !["checkout", "restore", "switch"].includes(sub);
  const paths = args.filter(
    (a, k) =>
      GITIGNORE.test(a) &&
      !(
        takesValue && ["-m", "--message", "-F", "--file"].includes(args[k - 1])
      ),
  );
  if (paths.length === 0) return false;
  const end = args.indexOf("--");
  const options = end === -1 ? args : args.slice(0, end);
  const has = (long, short) =>
    options.some(
      (a) =>
        isOption(a, long) ||
        (short !== undefined && /^-[a-zA-Z]+$/.test(a) && a.includes(short)),
    );
  if (sub === "reset") return has("--hard") || has("--merge") || has("--keep");
  if (sub === "restore") return !has("--staged", "S") || has("--worktree", "W");
  return true;
}
const HARMLESS_GIT = new Set([
  "status",
  "log",
  "diff",
  "show",
  "add",
  "stage",
  "commit",
  "ls-files",
  "ls-tree",
  "blame",
  "rev-parse",
  "shortlog",
  "cat-file",
  "grep",
]);

/**
 * True if the command `name` with arguments `args` (tokens) only reads (READS): nothing is `assigned` before it
 * (`LESSOPEN` makes less run a command, `RIPGREP_CONFIG_PATH` gives rg options), and it isn't rg with `--pre`, which runs
 * a command, or with a word that can expand to `--pre`: one that holds a parameter expansion or a substitution, wherever
 * in it they are (`--pre$X`, `"$X"--pre`, `"$P"`). A READS command that isn't readsOnly runs a command, so it counts as
 * a change (checkCommand) wherever it runs, whatever it names.
 */
function readsOnly(name, args, assigned) {
  if (!READS.has(name) || assigned) return false;
  if (name === "sed") return readsSed(args);
  // `bat --pager` runs a command, as `rg --pre` does.
  if (name === "bat")
    return !args.some(
      (t) => isOption(t.word, "--pager") || t.dynamic || t.param,
    );
  // Any word, even after `--`: an option can take `--` as its value (`rg -e -- --pre cmd`).
  return (
    name !== "rg" ||
    !args.some(
      (t) =>
        t.word === "--pre" ||
        t.word.startsWith("--pre=") ||
        t.dynamic ||
        t.param,
    )
  );
}

// sed's options that only choose how it reads and prints, and its scripts that only print or delete lines: an address
// (a number, `$` or a `/…/` of plain text) or a range of two, then one of p, d, q, Q or =.
const SED_OPTIONS =
  /^(-[nsErzu]+|--(quiet|silent|regexp-extended|separate|null-data|unbuffered|posix|sandbox))$/;
const SED_SCRIPT =
  /^(?:(?:\d+|\$|\/[^/\\;{}]*\/)(?:,(?:\d+|\$|\/[^/\\;{}]*\/))?!?)?[pdqQ=]$/;

/**
 * True if `sed` with arguments `args` (tokens) only reads: options that only choose how it reads and prints (no `-i`,
 * `--in-place`, `-e` or `-f`), and one literal script that only prints or deletes lines (SED_SCRIPT), so none of sed's
 * `w`, `W` or `e` commands or `s///w` and `s///e` flags can run. A script the hook can't read this way counts as a write.
 */
function readsSed(args) {
  let script;
  let options = true;
  for (const t of args) {
    if (t.splits || t.spreads) return false;
    if (options && t.word === "--") options = false;
    else if (options && t.word.startsWith("-") && t.word !== "-") {
      if (t.dynamic || t.param || !SED_OPTIONS.test(t.word)) return false;
    } else if (script === undefined) {
      if (t.dynamic || t.param || t.glob || !SED_SCRIPT.test(t.word))
        return false;
      script = t.word;
    }
  }
  return script !== undefined;
}

// The files of the hook and the githooks that are scripts, which bun, node, sh and bash run by their name.
const SCRIPT_FILES = new Set([
  "guard-git.mjs",
  "forbidden.mjs",
  "log.mjs",
  "pre-commit",
  "reference-transaction",
  "repo-guard.mjs",
  "cli.mjs",
]);

/** The token of the script that bun, node, sh or bash (`name`) runs when it is one of SCRIPT_FILES, with nothing `assigned` before it; else undefined. */
function guardScript(tokens, name, assigned) {
  if (assigned || !["bun", "node", "sh", "bash"].includes(name))
    return undefined;
  const operands = tokens.slice(
    name === "bun" && tokens[1]?.word === "run" ? 2 : 1,
  );
  const first = operands.findIndex((t) => !t.word.startsWith("-"));
  const script = operands[first];
  // An option before the script that takes a string to run: that string is not a file.
  const shell = name === "sh" || name === "bash";
  const runsString = (w) =>
    w.startsWith("--")
      ? !shell && (w === "--eval" || w === "--print")
      : (shell ? /^-[a-zA-Z]*c/ : /^-[a-zA-Z]*[ep]/).test(w);
  if (
    script === undefined ||
    /\s/.test(script.word) ||
    operands.slice(0, first).some((t) => runsString(t.word)) ||
    script.dynamic ||
    script.param ||
    script.glob ||
    script.splits ||
    script.spreads
  )
    return undefined;
  return SCRIPT_FILES.has(posix.basename(script.word)) ? script : undefined;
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
const RESERVED = new Set([
  "!",
  "{",
  "if",
  "then",
  "elif",
  "else",
  "do",
  "while",
  "until",
  "coproc",
]);
// Words after which a command can start with no `;` before it: `if [[ … ]] then cmd`, and zsh's short forms (`if [[ … ]]
// cmd`, `while true { cmd }`, `{ … } always { cmd }`, `function a b { cmd }`).
const STARTS = new Set([...RESERVED, "]]"]);
// git's global options that take the next word as their value.
const SEPARATE = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
  "--attr-source",
]);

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
  return pathspec.startsWith(":")
    ? pathspec.slice(1).replace(/^[/!^]*:?/, "")
    : pathspec;
}

/** Why `paths` are blocked, when any of them is a source PDF or raw extraction output, or undefined. An excluding pathspec (`:!`, `:^`, `:(exclude)`) adds nothing. */
function forbiddenPaths(paths) {
  const excludes = (p) =>
    /^:[/!^]*[!^]/.test(p) || /^:\((?:[^)]*,)?exclude[,)]/.test(p);
  // A directory named raw, in any case, is forbidden too: forbidden.mjs's rule is for the files in it.
  const bad = paths.filter(
    (p) =>
      !excludes(p) && (forbidden(pathOf(p)) || /(^|\/)raw$/i.test(pathOf(p))),
  );
  if (bad.length)
    return `source PDFs / raw extraction output must never be committed: ${bad.map((p) => escapeForLog(p)).join(", ")}`;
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
  if (options.some(forces))
    return "`git add --force` is not allowed (it bypasses the PDF/raw ignore rules).";
  if (options.some((o) => isOption(o, "--pathspec-from-file")))
    return READS_PATHS;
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
  return forbiddenPaths(
    args
      .filter((a, i) => (i > end ? true : !a.startsWith("-")))
      .map((a) => a.split(",").at(-1)),
  );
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

/** True unless `git config`'s `args` only read: `get`, `list`, `--get…`, `--list`, or one name with options that only choose a scope, a file, a type or a default. */
// git config options that take the next word as their value.
const CONFIG_VALUES = new Set([
  "--file",
  "-f",
  "--blob",
  "--type",
  "--default",
  "--comment",
  "--value",
  "--url",
]);
// Options that only pick what git config reads or how it shows it, without a value of their own.
const CONFIG_READS = new Set([
  "--global",
  "--system",
  "--local",
  "--worktree",
  "--includes",
  "--no-includes",
  "--show-origin",
  "--show-scope",
  "--null",
  "-z",
  "--name-only",
  "--bool",
  "--int",
  "--bool-or-int",
  "--path",
  "--expiry-date",
  "--fixed-value",
]);
// The options that take a value, in their `--name=value` form.
const CONFIG_VALUE_FORMS = /^--(file|blob|type|default|url)=/;
// A cluster of -z and -l with an l, which lists.
const CONFIG_LISTS = /^-[zl]*l[zl]*$/;
function writesConfig(tokens) {
  const args = tokens.map((t) => t.word);
  // git config reads options up to its first word that isn't one, or `--`; a read option after that is a name or a value
  // (`git config core.x --get-x` sets core.x).
  let k = 0;
  for (
    ;
    k < tokens.length &&
    !tokens[k].splits &&
    !tokens[k].spreads &&
    !tokens[k].dynamic &&
    !tokens[k].param;
    k++
  ) {
    if (args[k] === "--" || !args[k].startsWith("-") || args[k] === "-") break;
    if (
      args[k].startsWith("--get") ||
      args[k] === "--list" ||
      CONFIG_LISTS.test(args[k])
    )
      return false;
    if (CONFIG_VALUES.has(args[k])) k++;
  }
  if (
    k < tokens.length &&
    (args[k] === "get" || args[k] === "list") &&
    !tokens[k].splits &&
    !tokens[k].spreads
  )
    return false;
  // A word that can be several words, none or any option may write.
  if (tokens.some((t) => t.splits || t.spreads || t.dynamic || t.param))
    return true;
  // Count the names and values: the words from the first that isn't an option (or `--`) on, all of which are names or
  // values, and, before it, none. An option before it that is not a read may write.
  let words = 0;
  for (let j = 0; j < args.length; j++) {
    const a = args[j];
    if (j >= k) {
      words += a === "--" && j === k ? args.length - j - 1 : args.length - j;
      break;
    }
    if (CONFIG_VALUES.has(a)) j++;
    else if (!CONFIG_READS.has(a) && !CONFIG_VALUE_FORMS.test(a)) return true;
  }
  return words > 1;
}

// Config keys a write of which changes nothing the hooks check or runs: an identity, the editor (as GUARD-005 accepts
// EDITOR), and settings of git's own behavior. No key here runs a command other than the editor.
const SAFE_CONFIG_KEYS =
  /^(user\.[a-z][a-z0-9-]*|core\.(editor|autocrlf|filemode|ignorecase|quotepath)|init\.defaultbranch|pull\.(rebase|ff)|push\.(default|autosetupremote)|color\.ui|commit\.gpgsign|tag\.gpgsign)$/;
// Options of a `git config` write that don't change which key it writes or which command it runs.
const CONFIG_WRITES = new Set([
  ...CONFIG_READS,
  "--add",
  "--replace-all",
  "--unset",
  "--unset-all",
]);
// A config file that holds code the hooks run.
const HOOK_FILE =
  /guard-git|githooks|repo-guard|cli\.mjs|log\.mjs|forbidden\.mjs|pre-commit|reference-transaction/i;

/**
 * True if `git config`'s `tokens` write only a safe key (SAFE_CONFIG_KEYS), with a literal key and value: one key, at
 * most two more words, no option other than a scope, a file (not one of the hooks' files), a type or an add or unset.
 */
function setsSafeConfigKey(tokens) {
  if (
    tokens.some(
      (t) =>
        t.splits || t.spreads || t.dynamic || t.param || t.glob || t.expands,
    )
  )
    return false;
  const args = tokens.map((t) => t.word);
  const positional = [];
  for (let j = 0; j < args.length; j++) {
    const a = args[j];
    // Options end at the first name, or at `--`: every word from there on is a name or a value.
    if (a === "--") {
      positional.push(...args.slice(j + 1));
      break;
    }
    if (!a.startsWith("-") || a === "-") {
      positional.push(...args.slice(j));
      break;
    }
    if (a === "--file" || a === "-f") {
      if (args[++j] === undefined || HOOK_FILE.test(args[j])) return false;
    } else if (a === "--type") j++;
    else if (a.startsWith("--file=")) {
      if (HOOK_FILE.test(a)) return false;
    } else if (!CONFIG_WRITES.has(a) && !a.startsWith("--type=")) return false;
  }
  // `git config set <key> <value>` and `unset <key>` name the action first.
  if (positional[0] === "set" || positional[0] === "unset") positional.shift();
  return (
    positional.length >= 1 &&
    positional.length <= 3 &&
    SAFE_CONFIG_KEYS.test(positional[0].toLowerCase())
  );
}

// A `-c` key that runs no command: `sequence.editor` and the SAFE_CONFIG_KEYS.
const isSafeCKey = (key) =>
  key === "sequence.editor" || SAFE_CONFIG_KEYS.test(key);

/**
 * True if git's global options in `tokens` (the words after `git`, up to and including the subcommand's index `at`) have
 * a `-c`, `--config-env` or `--exec-path=` other than a `-c` with a literal safe key (isSafeCKey) and a literal value.
 */
function configuresGit(tokens, at) {
  for (let j = 0; j <= at && j < tokens.length; j++) {
    const word = tokens[j].word;
    if (word.startsWith("--config-env") || word.startsWith("--exec-path="))
      return true;
    if (!word.startsWith("-c")) continue;
    const pair = word === "-c" ? tokens[++j] : tokens[j];
    if (pair === undefined) return true;
    const text = word === "-c" ? pair.word : pair.word.slice(2);
    if (
      pair.splits ||
      pair.spreads ||
      pair.dynamic ||
      pair.param ||
      pair.glob ||
      pair.expands ||
      !isSafeCKey(text.split("=", 1)[0].toLowerCase())
    )
      return true;
  }
  return false;
}

const SKIPS = "the pre-commit hook that refuses PDFs and raw/ output";
const HOOKS =
  "the git hooks in guard-git/githooks/ that refuse PDFs and raw/ output";
const NO_VERIFY = `\`git commit --no-verify\` and \`-n\` are not allowed: they skip ${SKIPS}.`;
const UNPARSABLE =
  "this command has a quote or a substitution that is not closed, or a form the hook can't read (`$'…'`, `$\"…\"`, a brace expansion, a glob in an option or a command name, a zsh `=`, `~` or `$=` expansion, or a wrapper option it doesn't know), so a command that contains git is blocked.";
const READS_PATHS =
  "`git add --pathspec-from-file`, `git update-index --index-info` and `git update-index --add --stdin` are not allowed: the hook can't check the paths they read.";
const ARGS =
  "`git commit` is not allowed with an unquoted substitution, or a word that came out of one with nothing in it, among its arguments, and a quoted variable or substitution that is not the value of an option: the hook can't tell whether the words it makes include `--no-verify` or `-n`. Quote the substitution as an option's value (`-m \"$(…)\"`).";
const HOOKS_PATH = /hookspath/i;
// An assignment of the pager that shows git's output to a program that only shows it, or to none.
const PAGER_ASSIGNMENT = /^(GIT_PAGER|PAGER)=(cat|less)?$/;
// An assignment of git's config through the environment that names core.hooksPath.
const CONFIG_ENV_HOOKS_PATH = /^GIT_CONFIG_(KEY_\d+|PARAMETERS)=.*hookspath/i;
// A word that names a .gitignore: a rule there can un-ignore a PDF or raw/ output.
const GITIGNORE = /(^|\/)\.gitignore$/i;
// A word that names a git config file or .git/.
const CONFIG_FILE = /gitconfig|(^|\/)\.git(\/|$)|git\/config$/i;
const MENTIONS_HOOKS_PATH = `a command that sets core.hooksPath is not allowed: ${HOOKS} depend on it.`;
// git subcommands that make commits or move a branch (GUARD-005); subtree runs commit-tree and merge.
const MOVES = new Set([
  "am",
  "branch",
  "checkout",
  "cherry-pick",
  "commit",
  "fast-import",
  "merge",
  "pull",
  "rebase",
  "reset",
  "revert",
  "stash",
  "subtree",
  "switch",
  "update-ref",
]);
const CONFIG = `\`git -c\`, \`--config-env\` and \`--exec-path=\` are not allowed on a git command that makes commits or moves a branch: they can turn off ${HOOKS}.`;
const KEEPS =
  "GIT_AUTHOR_NAME, GIT_AUTHOR_EMAIL, GIT_AUTHOR_DATE, GIT_COMMITTER_NAME, GIT_COMMITTER_EMAIL, GIT_COMMITTER_DATE, GIT_EDITOR, GIT_SEQUENCE_EDITOR, EDITOR, VISUAL, LANG, LC_* and TZ";
const ENVIRONMENT = `setting, unsetting or clearing a variable other than ${KEEPS} is not allowed on a git command that makes commits or moves a branch: git and the hooks' sh and bun read others that can turn off ${HOOKS}.`;
const HASH_OBJECT = `\`git hash-object -t\` with a type other than blob or tree is not allowed: it can make a commit that skips ${SKIPS}.`;
const GIT_WRITE = `a redirection into .git/ is not allowed: it can move a branch without ${HOOKS}.`;
const SAME_INPUT = `a git command that makes commits or moves a branch is not allowed after a command in the same input that can change what the hooks check or runs a command they don't check: one that writes git config; runs git with -c, --config-env, --exec-path, --git-dir, --work-tree or --bare, or with a variable, a substitution or a glob before its subcommand; runs git add or update-index with --chmod; sets, unsets or clears a variable other than ${KEEPS}; runs rg with --pre; names .git, guard-git, a git config file or a script the hooks run, or a glob that can match one; writes a .gitignore; runs \`source\` or \`.\`; or runs from inside .git or guard-git: ${HOOKS} are checked before the input runs. Run that command on its own first.`;
const SPLIT_ADD =
  " A word that is several words or none, such as an unquoted `$(...)`, keeps `git add` from being checked: quote it, or pass the names through `xargs git add`.";
// A path in .git/.
const IN_GIT_DIR = /(^|\/)\.git(\/|$)/i;
// Words that name .git, guard-git or a file in it that the hook or the githooks load (guard-git.mjs, forbidden.mjs, log.mjs,
// pre-commit, reference-transaction), a git config file or a script the githooks run; and the names a glob is matched with.
// .git and guard-git count at the end of a word or before a `/`, and the files and git/config at the end of a word, wherever
// the word starts, so an option with its value attached (-C.git, -Cguard-git, -tlog.mjs) counts and guard-git-seed or
// x.git-seed doesn't; a name that only ends like one (foo.git/) counts too.
const NAMES_HOOKS = [
  /guard-git(\/|$)/i,
  /githooks(\/|$)/i,
  /guard-git\.mjs/i,
  /(forbidden|log)\.mjs$/i,
  /(pre-commit|reference-transaction)$/i,
  /\.git(\/|$)/i,
  /gitconfig/i,
  /git\/config$/i,
  /repo-guard|cli\.mjs/i,
];
const HOOK_NAMES = [
  ".git",
  "guard-git",
  "githooks",
  "guard-git.mjs",
  "forbidden.mjs",
  "log.mjs",
  "pre-commit",
  "reference-transaction",
  ".gitconfig",
  "repo-guard.mjs",
  "cli.mjs",
];
// guard-git/ (this hook, the githooks and the modules they load) and the scripts the githooks run, which must match HEAD (GUARD-006).
const GUARDED = ["guard-git", "scripts/repo-guard.mjs", "scripts/cli.mjs"];
// Short options of `git commit` whose value is the rest of the word.
const SHORT_VALUES = "mFcCtSu";
const NO_HOOKS = `HEAD does not have guard-git/githooks/pre-commit and guard-git/githooks/reference-transaction as executable files, so ${HOOKS} would not run.`;
const WHERE = `a git command that makes commits or moves a branch is not allowed where the hook can't tell which directory it runs in (after \`cd -\`, a \`pushd\` or \`popd\` the hook can't follow, a \`cd\` or \`git -C\` to a directory that doesn't exist yet or comes from a variable, a substitution or CDPATH, or a \`cd\` after it or in an input with a loop or a function): ${HOOKS} are checked in that directory's repository. Run the \`cd\` on its own first.`;
const SHIFTS = `a git command is not allowed when a word up to its subcommand comes from a variable, a substitution or a glob that can be several words or none, or is the subcommand itself: the hook can't tell which subcommand and options run, or where. Write git's options and subcommand out, and quote a variable that is an option's value (\`git -C "$D" status\`).`;
const NEW_REPO = `a git command that makes commits or moves a branch is not allowed after \`git init\`, \`git clone\`, \`git submodule\` or \`git worktree\` in the same input: ${HOOKS} are checked in the repositories that exist before the input runs. Run that command on its own first.`;
const GIT_DIR = `\`git --git-dir\`, \`--work-tree\` and \`--bare\` are not allowed on a git command that makes commits or moves a branch: they can run it where ${HOOKS} don't run.`;
// git's global options that point it at another repository or work tree.
const OTHER_REPOSITORY = new Set(["--git-dir", "--work-tree", "--bare"]);
// git subcommands that make a repository or a worktree (`git worktree list` only reads).
const MAKES_REPOSITORY = new Set(["init", "clone", "submodule", "worktree"]);
// Words that run commands more than once, or later where they are called: after them a `cd` can come before any command.
const REPEATS = new Set([
  "for",
  "select",
  "while",
  "until",
  "repeat",
  "foreach",
  "function",
]);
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

// The options of `git commit` that read the next word as their value when it isn't attached.
const SEPARATE_VALUES = new Set([
  "--message",
  "--file",
  "--reuse-message",
  "--reedit-message",
  "--fixup",
  "--squash",
  "--author",
  "--date",
  "--cleanup",
  "--template",
  "--trailer",
]);

/** True if the `git commit` words `args` hold an option that skips the hooks, not counting a word that is the value of an option before it (`-m -n`). */
function commitSkipsHooks(args, gap) {
  for (let k = 0; k < args.length; k++) {
    if (skipsHooks(args[k])) return true;
    const arg = args[k];
    if (
      !gap &&
      (arg.startsWith("--")
        ? SEPARATE_VALUES.has(arg)
        : arg.startsWith("-") &&
          /^-[a-zA-Z]*[mFcCt]$/.test(arg) &&
          ![...arg.slice(1, -1)].some((c) => SHORT_VALUES.includes(c)))
    )
      k++;
  }
  return false;
}

/** What went wrong with a git child process, for a log line: its spawn error or its exit status and escaped stderr. */
function failure(r) {
  return r.error
    ? escapeForLog(r.error.message)
    : `git exited ${r.status ?? r.signal}: ${escapeForLog(r.stderr.trim())}`;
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
  const r = spawnSync("git", ["rev-parse", "--git-dir"], {
    cwd: dir,
    env: GIT_ENV,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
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
  const git = (args) =>
    spawnSync("git", args, {
      cwd: dir,
      env: GIT_ENV,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  const top = git(["rev-parse", "--show-toplevel"]);
  if (top.error || top.status !== 0)
    return `could not find the work tree of ${escapeForLog(dir)} (${failure(top)}), so ${HOOKS} may not run.`;
  const list = git(["worktree", "list", "--porcelain", "-z"]);
  if (list.error || list.status !== 0)
    return `could not list the worktrees of ${escapeForLog(dir)} (${failure(list)}), so ${HOOKS} may not run.`;
  const toplevel = top.stdout.replace(/\n$/, "");
  // Each worktree is a "worktree <path>" field and its attributes, NUL-terminated, and ends with an empty field. The one
  // the command runs in is checked first, so its own problem is reported as it is; git lists it again.
  const worktrees = [{ path: toplevel }];
  let current;
  for (const field of list.stdout.split("\0")) {
    if (field.startsWith("worktree ")) {
      current = { path: field.slice("worktree ".length) };
      worktrees.push(current);
    } else if (
      current !== undefined &&
      (field === "bare" ||
        field === "prunable" ||
        field.startsWith("prunable "))
    ) {
      current[field.split(" ", 1)[0]] = true;
    }
  }
  for (const worktree of worktrees) {
    const at = escapeForLog(worktree.path);
    if (worktree.bare)
      return `the worktree ${at} is a bare repository, so ${HOOKS} may not run there.`;
    if (worktree.prunable || !isDirectory(worktree.path)) {
      return `the worktree ${at} is missing, so the hook can't check ${HOOKS} there. Remove it with \`git worktree remove\` or \`git worktree prune\` first.`;
    }
    const problem =
      hooksPathProblem(worktree.path) ?? worktreeProblem(worktree.path);
    if (problem !== undefined)
      return worktree.path === toplevel
        ? problem
        : `in the worktree ${at}, ${problem}`;
  }
  return undefined;
}

/** Why core.hooksPath, as git reads it in `dir`, keeps the hooks from running, or undefined when it is `guard-git/githooks`. */
function hooksPathProblem(dir) {
  const fix = `so ${HOOKS} would not run. Run scripts/setup-claude.sh first.`;
  const r = spawnSync("git", ["config", "--get", "core.hooksPath"], {
    cwd: dir,
    env: GIT_ENV,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (r.error) return `could not read core.hooksPath (${failure(r)}), ${fix}`;
  if (r.status === 1 && r.stdout === "")
    return `core.hooksPath is not set, ${fix}`;
  if (r.status !== 0)
    return `could not read core.hooksPath (${failure(r)}), ${fix}`;
  const value = r.stdout.replace(/\n$/, "");
  if (value !== "guard-git/githooks")
    return `core.hooksPath is ${escapeForLog(value)}, not "guard-git/githooks", ${fix}`;
  return undefined;
}

/** The message that the files in GUARDED differ from HEAD, naming the first few `paths` that do. */
function differs(files, paths, asCommitted) {
  const shown = paths.slice(0, 5).map((p) => escapeForLog(p));
  const more =
    paths.length > shown.length
      ? ` and ${paths.length - shown.length} more`
      : "";
  return `${files} differ from HEAD (${shown.join(", ")}${more}), ${asCommitted} Ask the user to run this command.`;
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
  const flags = spawnSync(
    "git",
    ["-c", "core.fsmonitor=false", "ls-files", "-v", "-z", "--", ...GUARDED],
    {
      cwd: dir,
      env: { ...GIT_ENV, GIT_NO_REPLACE_OBJECTS: "1" },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  if (flags.error)
    return `could not compare ${files} with HEAD (${failure(flags)}), ${asCommitted}`;
  if (flags.status !== 0)
    return `could not compare ${files} with HEAD (${failure(flags)}), ${asCommitted}`;
  // A lowercase tag is assume-unchanged and S is skip-worktree: status doesn't look at those files.
  if (flags.stdout.split("\0").some((entry) => /^[a-zS] /.test(entry))) {
    return `${files} include a file that git is told not to check for changes (assume-unchanged or skip-worktree), ${asCommitted} Ask the user to run this command.`;
  }
  const d = spawnSync(
    "git",
    [
      "-c",
      "core.fsmonitor=false",
      "status",
      "--porcelain",
      "-z",
      "--ignored",
      "--untracked-files=all",
      "--",
      ...GUARDED,
    ],
    {
      cwd: dir,
      env: { ...GIT_ENV, GIT_NO_REPLACE_OBJECTS: "1" },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  if (d.error)
    return `could not compare ${files} with HEAD (${failure(d)}), ${asCommitted}`;
  if (d.status !== 0)
    return `could not compare ${files} with HEAD (${failure(d)}), ${asCommitted}`;
  // Each entry is "<XY> <path>", and a rename or copy is followed by its source.
  const differing = [];
  const listed = d.stdout.split("\0").filter((entry) => entry !== "");
  for (let k = 0; k < listed.length; k++) {
    differing.push(listed[k].slice(3));
    if (/[RC]/.test(listed[k].slice(0, 2))) k++;
  }
  if (differing.length > 0) return differs(files, differing, asCommitted);
  // status trusts a file's cached size and times, which an edit can keep, so hash each file HEAD has and compare.
  // --no-filters runs no clean filter from .gitattributes; a file that only a filter makes equal counts as changed.
  const git = (args, input) =>
    spawnSync("git", args, {
      cwd: dir,
      env: { ...GIT_ENV, GIT_NO_REPLACE_OBJECTS: "1" },
      encoding: "utf8",
      input,
      stdio: ["pipe", "pipe", "pipe"],
    });
  const tree = git(["ls-tree", "-r", "-z", "HEAD", "--", ...GUARDED]);
  if (tree.error || tree.status !== 0)
    return `could not compare ${files} with HEAD (${failure(tree)}), ${asCommitted}`;
  // Each entry is "<mode> <type> <id>\t<path>". A submodule, a path with a newline or a failed hash-object differs.
  const entries = tree.stdout.split("\0").filter((entry) => entry !== "");
  const modes = new Map(
    entries.map((entry) => [
      entry.slice(entry.indexOf("\t") + 1),
      entry.split(" ", 1)[0],
    ]),
  );
  if (
    modes.get("guard-git/githooks/pre-commit") !== "100755" ||
    modes.get("guard-git/githooks/reference-transaction") !== "100755"
  )
    return NO_HOOKS;
  // status and hash-object honor core.fileMode and core.symlinks, so a file's type and executable bit are read here.
  for (const [path, mode] of modes) {
    const stat = lstatSync(posix.join(dir, path));
    const same =
      mode === "120000"
        ? stat.isSymbolicLink()
        : stat.isFile() &&
          (mode === "100755"
            ? (stat.mode & 0o100) !== 0
            : mode === "100644" && (stat.mode & 0o100) === 0);
    if (!same) return differs(files, [path], asCommitted);
  }
  const paths = entries
    .map((entry) => `${entry.slice(entry.indexOf("\t") + 1)}\n`)
    .join("");
  const hashes = git(["hash-object", "--no-filters", "--stdin-paths"], paths);
  const ids = entries
    .map((entry) => `${entry.split("\t")[0].split(" ")[2]}\n`)
    .join("");
  if (hashes.stdout !== ids) {
    const got = hashes.stdout.split("\n");
    const path = entries
      .map((entry) => entry.slice(entry.indexOf("\t") + 1))
      .filter((_, k) => got[k] !== ids.split("\n")[k]);
    return differs(files, path.length > 0 ? path : GUARDED, asCommitted);
  }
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
    if (pattern[p] === "*")
      return match(p + 1, t) || (t < text.length && match(p, t + 1));
    if (t === text.length) return false;
    if (pattern[p] === "?") return match(p + 1, t + 1);
    const close = pattern[p] === "[" ? pattern.indexOf("]", p + 2) : -1;
    if (close !== -1) return match(close + 1, t + 1);
    return pattern[p] === text[t] && match(p + 1, t + 1);
  };
  return match(0, 0);
}

// The directories that hold a protected file: the top level's .git and guard-git, githooks inside guard-git, and scripts.
const HOOK_DIRECTORIES = [".git", "guard-git", "githooks", "scripts"];

/**
 * True if the directory `prefix` (the segments before a glob's segment, in a word that is `absolute` or not) can hold a
 * protected file: it is empty or only `.`, holds a `..`, starts with `~` or is absolute (the hook doesn't resolve them),
 * or its first directory can match one of HOOK_DIRECTORIES.
 */
function prefixHoldsHooks(prefix, absolute) {
  if (absolute || prefix.some((s) => s === ".." || s.startsWith("~")))
    return true;
  const first = prefix.find((s) => s !== "." && s !== "");
  return (
    first === undefined ||
    HOOK_DIRECTORIES.some((name) => globMatches(first, name))
  );
}

/**
 * True if `token` names .git, guard-git, a git config file or a script the hooks run, or is a glob (counted when
 * `globs`) with a segment that can match one, in a directory that can hold it (prefixHoldsHooks).
 */
function namesHooks(token, globs = true) {
  if (NAMES_HOOKS.some((name) => name.test(token.word))) return true;
  if (!globs || token.glob !== true) return false;
  const segments = token.word.split("/");
  return segments.some(
    (segment, k) =>
      /[*?[]/.test(segment) &&
      HOOK_NAMES.some((name) => globMatches(segment, name)) &&
      prefixHoldsHooks(segments.slice(0, k), token.word.startsWith("/")),
  );
}

/** True if `token` contains git, is a zsh `=` or `~` expansion, or is a glob whose base name can match git or `git-<sub>`. */
function mayBeGit(token) {
  if (/git/i.test(token.word ?? "") || token.expands === true) return true;
  if (token.glob !== true) return false;
  const name = posix.basename(token.word);
  return (
    globMatches(name, "git") ||
    [
      "add",
      "stage",
      "mv",
      "config",
      "update-index",
      "hash-object",
      "commit-tree",
      ...MOVES,
    ].some((sub) => globMatches(name, `git-${sub}`))
  );
}

/**
 * Why one simple command, `tokens`, is blocked, or undefined. `state` follows the input's directories (changeDirectory,
 * whereProblem), `state.git` says whether the input contains git or a word that can expand to it, and `state.changed` whether an earlier command in the input
 * can change what the hooks check; a command that can sets it, and a git command with a variable outside the allowlist
 * set, unset or cleared before it can (checkGit).
 */
function checkCommand(tokens, state) {
  const words = tokens.map((t) => t.word);
  if (words.some((w) => CONFIG_ENV_HOOKS_PATH.test(w)))
    return MENTIONS_HOOKS_PATH;
  let i = 0;
  let setsEnvironment = false;
  // Whether a pager that only shows output (PAGER_ASSIGNMENT) is set for the command.
  let pager = false;
  // Whether anything is set, unset or cleared for the command, whatever the variable (readsOnly).
  let assigned = false;
  // The directories env's -C and --chdir move the command to, as tokens (whereProblem).
  const chdirs = [];
  let first = -1;
  for (;;) {
    for (; i < words.length && ASSIGNMENT.test(words[i]); i++) {
      assigned = true;
      if (!changesVariable(words[i])) continue;
      if (
        PAGER_ASSIGNMENT.test(words[i]) &&
        !tokens[i].dynamic &&
        !tokens[i].param &&
        !tokens[i].splits &&
        !tokens[i].spreads
      )
        pager = true;
      else setsEnvironment = true;
    }
    // Wrappers, their options and values, and the name start after the leading assignments (shiftsName).
    if (first === -1) first = i;
    if (
      words[i] === "function" ||
      words[i] === "repeat" ||
      (words[i] === "coproc" && words[i + 2] === "{")
    ) {
      // The function's or the coprocess's name, or zsh's `repeat` count.
      i += 2;
      continue;
    }
    if (RESERVED.has(words[i])) {
      i++;
      continue;
    }
    const spec =
      i < words.length
        ? WRAPPERS.get(posix.basename(words[i]).toLowerCase())
        : undefined;
    if (spec !== undefined) {
      // env's `-i`, `-` and `-u`, and exec's `-c`, clear or unset variables; no other wrapper has these options.
      i = skipOptions(spec, words, i + 1, (o, value, at) => {
        if (spec === WRAPPERS.get("env") && (o === "C" || o === "--chdir"))
          chdirs.push({ ...(tokens[at] ?? {}), word: value ?? "" });
        if (o === "i" || o === "-" || o === "--ignore-environment" || o === "c")
          setsEnvironment = assigned = true;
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
    const lower =
      i < words.length ? posix.basename(words[i]).toLowerCase() : "";
    const sub =
      lower === "git"
        ? gitInvocation(words.slice(i + 1)).subcommand?.toLowerCase()
        : undefined;
    if (
      (READS.has(lower) && readsOnly(lower, tokens.slice(i + 1), assigned)) ||
      lower === "echo" ||
      sub === "commit" ||
      sub === "tag"
    )
      state.passed = [state.passed, tokens.input]
        .filter((x) => x !== undefined && x !== "")
        .join("\n");
    else if (
      tokens.input
        .replace(/['"\\]/g, "")
        .split(/[\s;&|()<>`$]+/)
        .some(
          (w) =>
            w !== "" &&
            namesHooks({ word: w, glob: w.includes("/") && /[*?[]/.test(w) }),
        )
    )
      state.changed = true;
  }
  if (i >= words.length) {
    // Assignments alone set variables for the rest of the shell.
    if (setsEnvironment || pager) state.changed = true;
    return undefined;
  }
  if (tokens[i].glob || tokens[i].expands)
    return state.git ? UNPARSABLE : undefined;
  if (shiftsName(tokens, first, i, state)) return SHIFTS;
  // A `[[ … ]]` ends at its `]]`.
  const close = words[i] === "[[" ? words.indexOf("]]", i + 1) : -1;
  // Builtins such as cd match only in lower case; a case-insensitive disk runs any other command in any case.
  const name = posix.basename(words[i]);
  const lower = name.toLowerCase();
  state.stepped = false;
  // A pager of cat or less, or none, only changes how a git command that makes no commit shows its output.
  if (
    pager &&
    !(
      lower === "git" &&
      !makesCommits(
        resolveAlias(
          gitInvocation(words.slice(i + 1)).subcommand?.toLowerCase(),
          words.slice(i + 1),
          state,
        ).subcommand,
      )
    )
  )
    setsEnvironment = true;
  // A command other than git that names a config file and core.hooksPath, in its words, its input or the pipe before it, and may write the file.
  if (
    lower !== "git" &&
    !(READS.has(lower) && readsOnly(lower, tokens.slice(i + 1), assigned)) &&
    words.some((w) => CONFIG_FILE.test(w)) &&
    (state.mentions === true || HOOKS_PATH.test(tokens.input ?? ""))
  )
    return MENTIONS_HOOKS_PATH;
  // A command other than git, echo, printf and the readers that names a .gitignore may rewrite it.
  if (
    lower !== "git" &&
    lower !== "echo" &&
    lower !== "printf" &&
    !(READS.has(lower) && readsOnly(lower, tokens.slice(i + 1), assigned)) &&
    words.some((w) => GITIGNORE.test(w))
  )
    state.changed = true;
  // A git subcommand that names one counts unless it only reads or stages.
  if (lower === "git" && changesGitignore(gitInvocation(words.slice(i + 1))))
    state.changed = true;
  // `source` and `.` run a file in the shell, which can set anything.
  if ((words[i] === "source" || words[i] === ".") && words.length > i + 1)
    state.changed = true;
  state.dropped = tokens.dropped.map((p) => p - i);
  const moves = changeDirectory(
    Object.assign(tokens.slice(i), {
      dropped: state.dropped.filter((p) => p > 0),
    }),
    name,
    state,
  );
  if (moves !== undefined) return moves;
  const blocked = checkGit(
    tokens.slice(i),
    lower,
    setsEnvironment,
    state,
    chdirs,
  );
  if (blocked !== undefined) return blocked;
  if (READS.has(lower) && readsOnly(lower, tokens.slice(i + 1), assigned))
    state.passed = [state.passed, words.slice(i + 1).join(" ")]
      .filter((x) => x !== undefined && x !== "")
      .join("\n");
  // The words after a loop's `in` are values: a glob there counts only if a later command may write (the loop's body).
  const listAt = LOOPS.has(lower)
    ? words.findIndex((w, k) => k > i + 1 && w === "in")
    : -1;
  const inList = (k) => listAt !== -1 && k > listAt;
  const nothing = changesNothing(tokens.slice(i), lower, assigned);
  if (
    globsInLoop(state, words) &&
    !nothing &&
    !tokens.arithmetic &&
    !LOOP_ENDS.has(words[i])
  )
    state.changed = true;
  if (listAt !== -1 && tokens.some((t, k) => inList(k) && namesHooks(t)))
    markGlobList(state);
  if (
    setsVariable(
      name,
      tokens.slice(i + 1),
      tokens.dropped.map((p) => p - i - 1).filter((p) => p >= 0),
    ) ||
    (READS.has(lower)
      ? !readsOnly(lower, tokens.slice(i + 1), assigned)
      : !quietGit(tokens.slice(i), lower) &&
        (close === -1 ? tokens : tokens.slice(0, close + 1)).some(
          (token, k) =>
            token !== guardScript(tokens.slice(i), lower, assigned) &&
            namesHooks(token, !nothing && !inList(k)),
        ))
  ) {
    state.changed = true;
  }
  // From inside a protected path, any command that may write, name nothing the hook reads: `rm -rf .`, `find . -delete`.
  // env's -C can move it to a directory the hook can't read or a protected one.
  if (
    !state.stepped &&
    !changesNothing(tokens.slice(i), lower, assigned) &&
    (inProtectedPath(state) || movedToProtected(chdirs, state))
  )
    state.changed = true;
  // The words after the next word in STARTS are read as a command too; a word in STARTS that is only an argument can
  // block a command that does not run.
  const next = words.findIndex(
    (w, j) => j > Math.max(i, close) && STARTS.has(words[j - 1]),
  );
  if (next === -1) return undefined;
  const rest = tokens.slice(next);
  rest.dropped = tokens.dropped.map((p) => p - next);
  rest.droppedGit = tokens.droppedGit.map((p) => p - next);
  rest.input = "";
  return checkCommand(rest, state);
}

// Names a word that holds a variable or a substitution can be part of: git and git-<sub>.
const GIT_NAMES = [
  "git",
  ...[
    "add",
    "stage",
    "mv",
    "config",
    "update-index",
    "hash-object",
    "commit-tree",
    ...MOVES,
  ].map((sub) => `git-${sub}`),
];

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
    return (
      t.gitSub === true ||
      (base !== "" &&
        (/^g?i?t?$/.test(base) ||
          (base.length >= 2 && GIT_NAMES.some((n) => n.includes(base)))))
    );
  };
  // Run as git: its base name, or a git-<sub> found by name or under git's exec path.
  const named = (t) =>
    /^git$/i.test(posix.basename(t.word)) ||
    /^git-[\w-]+$/i.test(posix.basename(t.word));
  if (varies(tokens[i]) && partOfGit(tokens[i])) return true;
  // A word that was only a substitution that mentions git, before the name.
  if (tokens.droppedGit.some((p) => p <= i)) return true;
  if (!state.git) return false;
  const shifty = tokens
    .slice(first, i + 1)
    .findIndex((t, k) =>
      first + k === i ? varies(t) : t.splits || t.spreads || t.glob,
    );
  if (shifty === -1) return false;
  return tokens.some(
    (t, k) =>
      (k >= first + shifty && named(t)) ||
      (k > first + shifty && varies(t) && partOfGit(t)),
  );
}

/** True if env's -C moves a command, from any directory the shell can be in, to one the hook can't read or a protected one. */
function movedToProtected(chdirs, state) {
  if (chdirs.length === 0) return false;
  return [state.primary, ...state.dirs].some((from) => {
    let dir = from;
    for (const c of chdirs)
      dir = dir === undefined ? undefined : directoryOf(c, dir);
    return dir === undefined || isProtectedDirectory(dir);
  });
}

// Words that change nothing themselves: the words of a loop's header and a case, and the command du.
const QUIET_WORDS = new Set(["case", "esac", "for", "select", "foreach", "du"]);

/** True if a loop whose list holds a glob is open: a later command in it that may write counts the glob. */
function globsInLoop(state, words) {
  return state.loops.some(
    (l) =>
      l.glob &&
      (l.after === undefined ||
        l.after.some((v) => words.some((w) => readsVariable(w, v)))),
  );
}

/** True if the word `w` reads the variable `name`: `$name` or `${name…}`. */
function readsVariable(w, name) {
  for (const prefix of ["$", "${"]) {
    for (
      let at = w.indexOf(prefix + name);
      at !== -1;
      at = w.indexOf(prefix + name, at + 1)
    ) {
      if (!/\w/.test(w[at + prefix.length + name.length] ?? "")) return true;
    }
  }
  return false;
}

/** The innermost loop's list holds a glob (a loop that isn't tracked, such as one after `time`, gets an entry of its own). */
function markGlobList(state) {
  if (state.loops.length === 0) state.loops.push({ glob: true, vars: [] });
  else if (state.loops.at(-1).after !== undefined)
    state.loops.push({ glob: true, vars: [] });
  else state.loops.at(-1).glob = true;
}

/**
 * Opens the loop that the command `tokens` starts, and returns what to run after the command: closing the loop at its
 * `done` or `end`, or at the `}` that ends the `{ … }` body of a zsh loop.
 */
function trackLoops(tokens, state) {
  const words = tokens.map((t) => t.word);
  const first = words.find(
    (w) =>
      !ASSIGNMENT.test(w) && !["do", "then", "else", "{", "time"].includes(w),
  );
  if (LOOPS.has(first) || first === "while" || first === "until")
    state.loops.push({
      glob: false,
      vars: LOOPS.has(first)
        ? words
            .slice(words.indexOf(first) + 1)
            .filter((w) => /^[A-Za-z_]\w*$/.test(w))
            .slice(0, 1)
        : [],
    });
  // A variable set in a loop over a glob can hold a value the glob made, used after the loop.
  const lead = words.find(
    (w) => !["do", "then", "else", "{", "time"].includes(w),
  );
  if (lead !== undefined && ASSIGNMENT.test(lead))
    for (const l of state.loops) if (l.glob) l.assigned = true;
  return () => {
    const loop = state.loops.at(-1);
    if (loop === undefined) return;
    if (words[0] === "done" || words[0] === "end") closeLoop(state);
    else if (loop.fresh === true && words[0] === "{") {
      loop.fresh = false;
      loop.braces = 0;
    }
    if (loop.braces !== undefined && state.loops.at(-1) === loop) {
      loop.braces +=
        tokens.filter((t) => t.word === "{" && t.quoted !== true).length -
        tokens.filter((t) => t.word === "}" && t.quoted !== true).length;
      if (loop.braces <= 0) closeLoop(state);
    }
  };
}

/** Closes the innermost loop still open (one that leaves its glob after it isn't); one over a glob that set a variable leaves its glob for the rest of the input. */
function closeLoop(state) {
  const at = state.loops.findLastIndex((l) => l.after === undefined);
  if (at === -1) return;
  const [loop] = state.loops.splice(at, 1);
  if (loop.glob && loop.assigned === true) state.loops.unshift({ glob: true });
  else if (loop.glob && loop.vars.length > 0)
    state.loops.unshift({ glob: true, after: loop.vars });
}

/**
 * True if the command `tokens`, whose base name is `name`, only reads or moves the shell (HARMLESS, HARMLESS_GIT): a
 * READS command only when readsOnly, with `assigned` saying whether anything is set or unset before it.
 */
function changesNothing(tokens, name, assigned) {
  if (
    QUIET_WORDS.has(name) ||
    (name === "printf" && !tokens.some((t) => t.word === "-v"))
  )
    return true;
  if (
    (HARMLESS.has(name) && !READS.has(name)) ||
    readsOnly(name, tokens.slice(1), assigned)
  )
    return true;
  if (name.toLowerCase() === "git") {
    const { subcommand, at } = gitInvocation(
      tokens.slice(1).map((t) => t.word),
    );
    if (subcommand?.toLowerCase() === "config")
      return readsOrSetsSafeKey(tokens.slice(at + 2));
    return HARMLESS_GIT.has(subcommand?.toLowerCase());
  }
  if (name.toLowerCase() === "git-config")
    return readsOrSetsSafeKey(tokens.slice(1));
  return (
    name.toLowerCase().startsWith("git-") &&
    HARMLESS_GIT.has(name.slice(4).toLowerCase())
  );
}

/** True if the command `tokens` is a `git config` that only reads or writes a safe key: the config files and keys it names don't count. */
function quietGit(tokens, name) {
  const lower = name.toLowerCase();
  if (lower === "git-config") return readsOrSetsSafeKey(tokens.slice(1));
  if (lower !== "git")
    return (
      lower.startsWith("git-") &&
      quietSubcommand(lower.slice(4), tokens.slice(1))
    );
  const { subcommand, at } = gitInvocation(tokens.slice(1).map((t) => t.word));
  if (subcommand === undefined) return false;
  if (subcommand.toLowerCase() === "config")
    return readsOrSetsSafeKey(tokens.slice(at + 2));
  return quietSubcommand(subcommand.toLowerCase(), tokens.slice(at + 2));
}

/** True if the git subcommand `sub` with arguments `args` is one of HARMLESS_GIT and doesn't write a file (`--output`, or a prefix of it, of diff, log and show; `-O` or `--open-files-in-pager` of grep, which runs a command). */
function quietSubcommand(sub, args) {
  return (
    HARMLESS_GIT.has(sub) &&
    !args.some(
      (t) =>
        isOption(t.word, "--output") ||
        (sub === "grep" &&
          (/^-[a-zA-Z]*O/.test(t.word) ||
            isOption(t.word, "--open-files-in-pager"))),
    )
  );
}

/** True if `git config`'s `args` only read, or write only a safe key. */
function readsOrSetsSafeKey(args) {
  return !writesConfig(args) || setsSafeConfigKey(args);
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
  return (
    state.lost || [state.primary, ...state.dirs].some(isProtectedDirectory)
  );
}

/**
 * The directory `token`, a directory argument of cd or `git -C`, names from `from` (`~` is HOME), or undefined when the
 * hook can't tell: it comes from a variable or a substitution, or is a glob, `-`, `+N` or `~name`.
 */
function directoryOf(token, from) {
  const word = token.word;
  if (
    token.dynamic ||
    token.glob ||
    token.expands ||
    token.param ||
    /^[-+]/.test(word)
  )
    return undefined;
  if (word === "~" || word.startsWith("~/"))
    return process.env.HOME === undefined
      ? undefined
      : posix.resolve(process.env.HOME, `.${word.slice(1)}`);
  if (word.startsWith("~")) return undefined;
  return posix.resolve(from, word);
}

/** True if the `tokens` of a substitution are `git rev-parse --show-toplevel` and nothing else. */
function isToplevel(tokens) {
  const words = ["git", "rev-parse", "--show-toplevel"];
  return (
    tokens.length === words.length &&
    tokens.every(
      (t, k) =>
        t.word === words[k] &&
        !t.param &&
        !t.dynamic &&
        !t.splits &&
        !t.spreads &&
        !t.glob,
    )
  );
}

/** The top of the work tree `dir` is in, or undefined when it is in none. */
function toplevelOf(dir) {
  const r = spawnSync("git", ["rev-parse", "--show-toplevel"], {
    cwd: dir,
    env: GIT_ENV,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  const top = r.status === 0 ? r.stdout.trim() : "";
  return top === "" ? undefined : top;
}

/**
 * Follows a command that changes the shell's directory (GUARD-007): cd and chdir to one directory, which must exist, a directory
 * alone (zsh's AUTO_CD); `state.lost` is set when the hook can't tell where it goes (pushd, popd, CDPATH, see
 * directoryOf). Each directory the shell can be in is kept in `state.dirs`, since a cd can fail; `state.primary` is
 * the one where every cd succeeds. Returns WHERE for a cd after a command that makes commits or moves a branch.
 */
function changeDirectory(tokens, name, state) {
  const auto =
    tokens.length === 1 &&
    !tokens[0].dynamic &&
    !tokens[0].param &&
    isDirectory(posix.resolve(state.primary, tokens[0].word));
  if (!["cd", "chdir", "pushd", "popd"].includes(name) && !auto)
    return undefined;
  if (state.moved) return WHERE;
  state.cd = true;
  state.stepped = true;
  const pushing = name === "pushd";
  if (name === "popd") {
    const back = tokens.length === 1 ? state.stack.pop() : undefined;
    if (back === undefined) state.lost = true;
    else Object.assign(state, back);
    return undefined;
  }
  // An unquoted substitution is dropped from the words, since it can be any number of them.
  if (
    tokens.dropped?.length > 0 ||
    tokens.some((t) => t.dynamic && t.toplevel !== true)
  ) {
    state.lost = true;
    return undefined;
  }
  let i = auto ? 0 : 1;
  while (i < tokens.length && !pushing && CD_OPTIONS.test(tokens[i].word)) i++;
  if (tokens[i]?.word === "--") i++;
  const args = tokens.slice(i);
  // `pushd` alone swaps the top two directories of its stack, which the hook doesn't follow.
  if (pushing && args.length === 0) {
    state.lost = true;
    return undefined;
  }
  const arg = args[0] ?? { word: "~" };
  if (arg.toplevel === true && arg.word === "" && args.length === 1) {
    const to = toplevelOf(state.primary);
    if (to === undefined || !isDirectory(to)) {
      state.lost = true;
      return undefined;
    }
    if (pushing) state.stack.push({ primary: state.primary, dirs: state.dirs });
    state.dirs = [...new Set(state.dirs.map((d) => toplevelOf(d) ?? d))];
    state.primary = to;
    return undefined;
  }
  // CDPATH (zsh's cdpath) is searched for a relative directory that doesn't start with `.` or `..`.
  const searched =
    state.cdpath &&
    !arg.word.startsWith("/") &&
    !arg.word.startsWith("~") &&
    !/^\.\.?(\/|$)/.test(arg.word);
  const to =
    args.length > 1 || searched ? undefined : directoryOf(arg, state.primary);
  if (to === undefined || !isDirectory(to)) {
    state.lost = true;
    return undefined;
  }
  if (pushing) state.stack.push({ primary: state.primary, dirs: state.dirs });
  state.dirs = [
    ...new Set([...state.dirs, ...state.dirs.map((d) => directoryOf(arg, d))]),
  ];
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
    const to =
      tokens[k] === undefined ? undefined : directoryOf(tokens[k], primary);
    if (to === undefined || !isDirectory(to)) return WHERE;
    dirs = dirs.map((d) => directoryOf(tokens[k], d));
    primary = to;
  }
  state.moved = true;
  for (const dir of [primary, ...dirs.toReversed()]) {
    if (dir !== state.start && (!isDirectory(dir) || outsideRepository(dir)))
      continue;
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
    if ((t.dynamic || t.param) && !(k <= at && /^-[^$]*=/.test(t.word)))
      return true;
    if (k <= at && SEPARATE.has(t.word) && k + 1 < tokens.length) {
      k++;
      if (tokens[k].splits || tokens[k].glob || tokens[k].spreads) return true;
    }
  }
  return false;
}

// Subcommands git runs itself, which an alias can't replace.
const BUILTINS = new Set([
  ...MOVES,
  ...HARMLESS_GIT,
  "mv",
  "config",
  "update-index",
  "hash-object",
  "commit-tree",
]);
// What an alias that runs a shell command, or one the hook can't follow, stands for: it may make commits.
const SHELL_ALIAS = "!";

/** True if the git subcommand `sub` makes commits or moves a branch (MOVES), or is a SHELL_ALIAS. */
function makesCommits(sub) {
  return MOVES.has(sub) || sub === SHELL_ALIAS;
}

/**
 * The git command a subcommand `sub` runs when it is an alias: the first word of `alias.<sub>` (from a `-c` among
 * `options`, else from the git config of a directory the shell can be in), followed through other aliases; SHELL_ALIAS for
 * an alias that starts with `!` or an option, or that goes round. `sub` itself when it isn't an alias.
 */
function resolveAlias(sub, options, state) {
  const seen = new Set();
  let current = sub;
  let extra = [];
  while (current !== undefined && !BUILTINS.has(current)) {
    if (seen.has(current)) return { subcommand: SHELL_ALIAS, extra };
    seen.add(current);
    const value = aliasValue(current, options, state);
    if (value === undefined) return { subcommand: current, extra };
    const [first, ...rest] = aliasWords(value);
    if (first === undefined || first.startsWith("!") || first.startsWith("-"))
      return { subcommand: SHELL_ALIAS, extra, shell: value };
    extra = [...rest, ...extra];
    current = first.toLowerCase();
  }
  return { subcommand: current, extra };
}

/** The words of an alias value, split as git splits them: on blanks, with single quotes, double quotes and backslashes. */
function aliasWords(value) {
  const out = [];
  let word;
  let quote = "";
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (quote !== "") {
      if (c === quote) quote = "";
      else if (c === "\\" && quote === '"' && i + 1 < value.length)
        word += value[++i];
      else word += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      word ??= "";
    } else if (c === "\\" && i + 1 < value.length)
      word = (word ?? "") + value[++i];
    else if (/\s/.test(c)) {
      if (word !== undefined) out.push(word);
      word = undefined;
    } else word = (word ?? "") + c;
  }
  if (word !== undefined) out.push(word);
  return out;
}

// Git commands that are not aliases and don't skip the commit checks, whose options a shell alias's text can hold.
const PLAIN_GIT = new Set([
  "push",
  "pull",
  "fetch",
  "clone",
  "init",
  "checkout",
  "switch",
  "branch",
  "tag",
  "stash",
  "remote",
  "clean",
  "reset",
  "restore",
  "rm",
  "apply",
  "describe",
  "reflog",
  "gc",
  "prune",
  "worktree",
  "submodule",
  "bisect",
  "archive",
  "bundle",
  "difftool",
  "mergetool",
  "notes",
  "ls-remote",
  "show-branch",
  "range-diff",
  "whatchanged",
  "count-objects",
  "fsck",
  "maintenance",
  "sparse-checkout",
  "version",
  "help",
]);

/**
 * The message for a shell alias whose text `value` skips the checks, or undefined: `hooksPath` anywhere; `-f` or
 * `--force` in a command (read as the shell reads words, split on `&&`, `||`, `;`, `|` and a newline) that runs `git add`
 * or `git stage`; `-n` or `--no-verify` in a command that runs `git commit`, or a git command that is not one of git's
 * own and no alias, or in a command that isn't git, naming `commit`. A git command that is an alias is judged as the
 * command it runs; `options` are the git options of the command that runs the alias, and `seen` the shell aliases already read.
 */
function shellAliasProblem(value, options, state, seen = new Set()) {
  if (/hookspath/i.test(value)) return MENTIONS_HOOKS_PATH;
  if (seen.has(value)) return undefined;
  seen.add(value);
  const text = value.replace(/^!/, "");
  const tokens = tokenize(text);
  // A text the tokenizer can't read is split on its operators and blanks.
  const parts = tokens.some((t) => t.unparsable)
    ? text.split(/&&|\|\||[;|\n]/).map((p) => p.trim().split(/\s+/))
    : shellParts(tokens);
  for (const words of parts) {
    if (words.length === 0) continue;
    const problem = shellPartProblem(words, options, state, seen);
    if (problem !== undefined) return problem;
  }
  return undefined;
}

/**
 * The commands of a shell alias's `tokens`, as lists of words: a new one starts at each operator but `>`, except that the
 * words after a substitution's `)` return to the command it was part of (`git commit -m "$(date)" -n`); what is
 * inside `(` … `)` is a command of its own.
 */
function shellParts(tokens) {
  const parts = [[]];
  const outer = [];
  let current = parts[0];
  for (const t of tokens) {
    if (t.op === undefined) {
      if (t.word !== undefined) current.push(t.word);
    } else if (t.op === "(") {
      outer.push(current);
      current = [];
      parts.push(current);
    } else if (t.op === ")" && outer.length > 0) current = outer.pop();
    else if (t.op !== ">") {
      current = [];
      parts.push(current);
    }
  }
  return parts;
}

/** The message for one command `words` of a shell alias's text that skips the checks, or undefined (shellAliasProblem). */
function shellPartProblem(words, options, state, seen) {
  const isGit = posix.basename(words[0]).toLowerCase() === "git";
  let sub;
  let args = words.slice(1);
  if (isGit) {
    const invocation = gitInvocation(args);
    sub = invocation.subcommand?.toLowerCase();
    args = invocation.args;
    if (sub !== undefined && !BUILTINS.has(sub) && !PLAIN_GIT.has(sub)) {
      // A subcommand that is none of git's own is an alias, as outside the shell alias; only one that can't be found is taken for a commit.
      const resolved = resolveAlias(
        sub,
        [...options, ...invocation.options],
        state,
      );
      if (resolved.shell !== undefined)
        return shellAliasProblem(resolved.shell, options, state, seen);
      if (resolved.subcommand !== SHELL_ALIAS) {
        sub = resolved.subcommand;
        args = [...resolved.extra, ...args];
      }
    }
  }
  const end = args.indexOf("--");
  const given = end === -1 ? args : args.slice(0, end);
  const joined = words.join(" ");
  const adds = isGit
    ? sub === "add" || sub === "stage"
    : /\b(add|stage)\b/.test(joined);
  const commits = isGit
    ? (sub !== undefined &&
        !adds &&
        !BUILTINS.has(sub) &&
        !PLAIN_GIT.has(sub)) ||
      sub === "commit"
    : /\bcommit\b/.test(joined);
  if (adds && given.some(forces))
    return "`git add --force` is not allowed (it bypasses the PDF/raw ignore rules).";
  if (
    commits &&
    (isGit ? commitSkipsHooks(given, false) : given.some(skipsHooks))
  )
    return NO_VERIFY;
  return undefined;
}

/** The value of `alias.<sub>`: the last `-c alias.<sub>=…` of the git `options` words, else the config of the directories the shell can be in; undefined if none. */
function aliasValue(sub, options, state) {
  let value;
  for (const w of options) {
    const m = /^(?:-c)?alias\.([^=]+)=(.*)$/is.exec(w);
    if (m !== null && m[1].toLowerCase() === sub) value = m[2];
  }
  if (value !== undefined) return value;
  // Each `-C` moves git to a directory relative to the one before.
  const moves = [];
  for (let k = 0; k < options.length; k++) {
    if (options[k] === "-C" && options[k + 1] !== undefined)
      moves.push(options[++k]);
    else if (options[k] === "-c") k++;
  }
  for (const dir of new Set(
    [state.primary, ...state.dirs].map((d) =>
      moves.reduce((at, m) => posix.resolve(at, m), d),
    ),
  )) {
    if (!isDirectory(dir)) continue;
    const r = spawnSync("git", ["config", "--get", `alias.${sub}`], {
      cwd: dir,
      env: GIT_ENV,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    if (r.status === 0) return r.stdout.trim();
  }
  return undefined;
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
  else if (name.toLowerCase().startsWith("git-"))
    invocation = {
      options: [],
      subcommand: name.slice(4),
      at: -1,
      args: words.slice(1),
    };
  else return undefined;
  if (tokens.some((t) => t.expands) || tokens[invocation.at + 1]?.glob)
    return UNPARSABLE;
  // `git-$X`: the subcommand comes from a variable or a substitution (cut from the word, so the name ends at `git-`).
  if (
    invocation.at === -1 &&
    (tokens[0].splits ||
      invocation.subcommand === "" ||
      invocation.subcommand.includes("$"))
  )
    return SHIFTS;
  const { options } = invocation;
  // git's global options, and their values, that name core.hooksPath: `-c core.hooksPath=…`, `--config-env=core.hooksPath=…`.
  if (words.slice(1, invocation.at + 1).some((w) => HOOKS_PATH.test(w)))
    return MENTIONS_HOOKS_PATH;
  // A case-insensitive disk runs `git SUBTREE` as git-subtree. An alias is the command it runs.
  const resolved =
    name.toLowerCase() === "git"
      ? resolveAlias(
          invocation.subcommand?.toLowerCase(),
          words.slice(1, invocation.at + 1),
          state,
        )
      : { subcommand: invocation.subcommand?.toLowerCase(), extra: [] };
  const { subcommand } = resolved;
  if (resolved.shell !== undefined) {
    const problem = shellAliasProblem(
      resolved.shell,
      words.slice(1, invocation.at + 1),
      state,
    );
    if (problem !== undefined) return problem;
  }
  // The alias's own words come before the command's.
  const args = [...resolved.extra, ...invocation.args];
  // update-index reads options after a `--` that `--cacheinfo <mode> <object> <path>` takes as its path.
  const end = subcommand === "update-index" ? -1 : args.indexOf("--");
  if (
    (subcommand === "add" ||
      subcommand === "stage" ||
      subcommand === "update-index") &&
    chmods(end === -1 ? args : args.slice(0, end))
  )
    state.changed = true;
  // git puts the exec path first on the PATH its hooks run with.
  const configures =
    options.some(
      (o) =>
        o.startsWith("-c") ||
        o.startsWith("--config-env") ||
        o.startsWith("--exec-path="),
    ) && configuresGit(tokens.slice(1), invocation.at);
  // A word up to the subcommand that the hook can't read. A substitution is cut from its word, so a word that holds one
  // counts wherever it is.
  const unreadable =
    tokens
      .slice(1, invocation.at + 2)
      .some((t) => t.dynamic || t.glob || t.param) ||
    chdirs.some((c) => directoryOf(c, state.primary) === undefined);
  const runsUnchecked =
    setsEnvironment ||
    configures ||
    unreadable ||
    options.some((o) => OTHER_REPOSITORY.has(o.split("=", 1)[0]));
  if (runsUnchecked && !makesCommits(subcommand)) state.changed = true;
  // A dropped word is any number of words, which these rules can't count.
  const gap = state.dropped.some((p) => p >= invocation.at + 2);
  const argTokens = [
    ...resolved.extra.map((word) => ({ word })),
    ...tokens.slice(tokens.length - invocation.args.length),
  ];
  if (
    (gap || argTokens.some((t) => t.splits || t.spreads)) &&
    ["add", "stage", "update-index", "mv", "hash-object", "config"].includes(
      subcommand,
    )
  ) {
    state.changed = true;
    if (subcommand === "add" || subcommand === "stage") state.splitAdd = true;
  }
  if (subcommand === "add" || subcommand === "stage") return checkAdd(args);
  if (subcommand === "update-index") return checkUpdateIndex(args);
  if (subcommand === "mv")
    return forbiddenPaths(args.filter((a) => !a.startsWith("-")));
  if (subcommand === "hash-object")
    return hashesCommit(args) ? HASH_OBJECT : undefined;
  if (subcommand === "commit-tree")
    return `\`git commit-tree\` is not allowed: it skips ${SKIPS}.`;
  if (
    subcommand === "config" &&
    argTokens.some((t) => HOOKS_PATH.test(t.word)) &&
    (writesConfig(argTokens) ||
      argTokens.some((t) => /hookspath=/i.test(t.word)))
  )
    return MENTIONS_HOOKS_PATH;
  if (
    subcommand === "config" &&
    writesConfig(argTokens) &&
    !setsSafeConfigKey(argTokens)
  )
    state.changed = true;
  if (
    MAKES_REPOSITORY.has(subcommand) &&
    !(subcommand === "worktree" && args[0]?.toLowerCase() === "list")
  )
    state.repository = true;
  // A word up to the subcommand that can shift git's words (shifts) can hold the real subcommand and its options, so the
  // hook can't tell what runs or where.
  if (!makesCommits(subcommand))
    return shifts(tokens, invocation.at) ? SHIFTS : undefined;
  // A command that makes commits or moves a branch gets its own message first.
  if (subcommand === "commit") {
    const end = args.indexOf("--");
    if (commitSkipsHooks(end === -1 ? args : args.slice(0, end), gap))
      return NO_VERIFY;
    if (gap || hasUncountedArgs(argTokens, end)) return ARGS;
  }
  if (configures) return CONFIG;
  if (setsEnvironment) return ENVIRONMENT;
  if (options.some((o) => OTHER_REPOSITORY.has(o.split("=", 1)[0])))
    return GIT_DIR;
  if (unreadable) return WHERE;
  if (state.changed)
    return state.splitAdd ? SAME_INPUT + SPLIT_ADD : SAME_INPUT;
  if (state.repository) return NEW_REPO;
  return whereProblem(tokens, invocation.at, state, chdirs);
}

/**
 * True if the arguments `tokens` of `git commit`, up to `end` (the index of `--`, or -1), have a word that can be
 * several words or none, or a variable or a substitution that is not the value of an option: it can make `-n` or `--no-verify`.
 */
function hasUncountedArgs(tokens, end) {
  const takesValue = (a) =>
    /^-[a-zA-Z]*[mFcCtS]$/.test(a) ||
    [
      "--message",
      "--file",
      "--author",
      "--date",
      "--template",
      "--reuse-message",
      "--reedit-message",
      "--squash",
      "--trailer",
      "--pathspec-from-file",
    ].some((o) => !a.includes("=") && isOption(a, o));
  // An option with its value attached: `--message="$m"`, `-m"$m"`.
  const holdsValue = (w) =>
    w.startsWith("--") ? w.includes("=") : /^-[a-mo-zA-Z]*[mFcCtS]/.test(w);
  let value = false;
  for (const t of end === -1 ? tokens : tokens.slice(0, end)) {
    if (
      t.splits ||
      t.spreads ||
      ((t.dynamic || t.param) && !value && !holdsValue(t.word))
    )
      return true;
    value = !value && takesValue(t.word);
  }
  return false;
}

const ANSI_C = {
  n: "\n",
  t: "\t",
  r: "\r",
  a: "\x07",
  b: "\b",
  e: "\x1b",
  E: "\x1b",
  f: "\f",
  v: "\v",
  "\\": "\\",
  "'": "'",
  '"': '"',
  "?": "?",
};

/** The text of a `$'…'` body as the shell reads it: escapes (`\xHH`, octal, `\u`, `\U`, `\n`) decoded. */
function decodeAnsiC(body) {
  return body.replace(
    /\\(x[0-9a-fA-F]{1,2}|u[0-9a-fA-F]{1,4}|U[0-9a-fA-F]{1,8}|[0-7]{1,3}|.)/gs,
    (_, e) => {
      if (/^[xuU]/.test(e) && e.length > 1)
        return String.fromCodePoint(Number.parseInt(e.slice(1), 16));
      if (/^[0-7]/.test(e)) return String.fromCharCode(Number.parseInt(e, 8));
      return ANSI_C[e] ?? e;
    },
  );
}

/**
 * The words of `n..m` or `a..z` sequences in `word` as comma lists (`{1..3}` is `{1,2,3}`; a zero-padded end pads, a step
 * is the third part), or undefined when one doesn't read or has a cap or more items.
 */
function sequences(word, cap) {
  let bad = false;
  const text = word.replace(
    /\{(-?\d+|[A-Za-z])\.\.(-?\d+|[A-Za-z])(?:\.\.(-?\d+))?\}/g,
    (m, a, b, s) => {
      const numeric = /\d/.test(a);
      if (numeric !== /\d/.test(b)) {
        bad = true;
        return m;
      }
      const from = numeric ? Number(a) : a.charCodeAt(0);
      const to = numeric ? Number(b) : b.charCodeAt(0);
      const step = Math.abs(Number(s ?? 1)) || 1;
      if (Math.abs(to - from) / step >= cap) {
        // A numeric sequence only makes numbers, so its first stands for it; a letter one is never this long.
        if (!numeric) bad = true;
        return numeric ? String(from) : m;
      }
      const width =
        numeric && (/^-?0\d/.test(a) || /^-?0\d/.test(b))
          ? Math.max(a.length, b.length)
          : 0;
      const items = [];
      for (
        let n = from;
        from <= to ? n <= to : n >= to;
        n += from <= to ? step : -step
      ) {
        items.push(
          numeric
            ? (n < 0 ? "-" : "") +
                String(Math.abs(n)).padStart(
                  n < 0 ? Math.max(width - 1, 0) : width,
                  "0",
                )
            : String.fromCharCode(n),
        );
      }
      return items.length === 1 ? items[0] : `{${items.join(",")}}`;
    },
  );
  return bad || /\{[^{},]*\.\.[^{},]*\}/.test(text) ? undefined : text;
}

/** The words `word` of plain literal text expands to by brace expansion, or undefined when it can't be read or has `cap` or more. */
function expandBraces(word, cap = 256) {
  const text = sequences(word, cap);
  if (text === undefined) return undefined;
  const out = braces(text, cap);
  return out.length >= cap ? undefined : out;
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
          for (const part of parts)
            walk(w.slice(0, open) + part + w.slice(i + 1));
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
  const decoded = command
    .replace(/\$'((?:[^'\\]|\\.)*)'/gs, (_, body) => decodeAnsiC(body))
    .replace(/['"\\]/g, "");
  return decoded
    .split(/\s+/)
    .some((word) => braces(word).some((w) => /git/i.test(w)));
}

/** Why `command` is blocked, or undefined when it may run. `projectDir` is the directory the command starts in. */
export function check(
  command,
  projectDir = process.env.CLAUDE_PROJECT_DIR || process.cwd(),
) {
  if (importError !== undefined) throw importError;
  const tokens = tokenize(command);
  const start = posix.resolve(projectDir);
  const state = {
    git: /git/i.test(command) || tokens.some(mayBeGit) || buildsGit(command),
    changed: false,
    splitAdd: false,
    // Where the shell can be: see changeDirectory and whereProblem.
    start,
    primary: start,
    dirs: [start],
    stack: [],
    lost: false,
    cd: false,
    stepped: false,
    moved: false,
    repository: false,
    cdpath: /cdpath/i.test(command),
    // The loops the command is in, innermost last; one whose list holds a glob has glob set (GUARD-005).
    loops: [],
    // A loop or a function can run a cd after a git command.
    repeats: tokens.some(
      (t, k) =>
        REPEATS.has(t.word) ||
        (t.op === "(" &&
          t.subshell === true &&
          tokens[k - 1]?.word !== undefined),
    ),
  };
  // Why the command `c` is blocked: its redirections open before it runs, and a redirection into .git/ is blocked.
  const finish = (c) => {
    const writes = c.targets.filter((t) => !t.input);
    // A write into a git config file whose command or input names core.hooksPath.
    if (
      writes.some((t) => CONFIG_FILE.test(t.word)) &&
      [...c.tokens.map((t) => t.word), ...c.inputs, carry?.text ?? ""].some(
        (x) => HOOKS_PATH.test(x),
      )
    )
      return MENTIONS_HOOKS_PATH;
    const ignores = writes.filter((t) => GITIGNORE.test(t.word));
    if (
      writes.some(namesHooks) ||
      (ignores.length > 0 &&
        !(
          ignores.every((t) => t.append) &&
          addsRules(c, carry) &&
          ignores.every((t) => endsClean(state, t.word, c))
        )) ||
      (writes.length > 0 && inProtectedPath(state))
    )
      state.changed = true;
    // The word a substitution is in is dynamic: the hook can't tell what it is. A word made only of unquoted
    // substitutions is dropped, so the word after it is marked, and marked as split too.
    const at = (marks, k) =>
      marks !== undefined &&
      marks.some((d) => Math.min(d, c.tokens.length - 1) === k);
    const tokens = c.tokens.map((t, k) => ({
      ...t,
      ...(at(c.dynamic, k) && { dynamic: true }),
      ...(at(c.toplevel, k) && { toplevel: true }),
      ...(at(c.dropped, k) && { splits: true }),
    }));
    // Where the dropped words were, those that mention git, and the text of the heredocs and the pipe that feed the command.
    tokens.dropped = c.dropped ?? [];
    tokens.droppedGit = c.droppedGit ?? [];
    tokens.arithmetic = outer.some((o) => o.arith);
    tokens.input = [...c.inputs, carry?.text]
      .filter((x) => x !== undefined && x !== "")
      .join("\n");
    groups = Math.max(
      0,
      groups +
        c.tokens.filter((t) => t.word === "{").length -
        c.tokens.filter((t) => t.word === "}").length,
    );
    if (c.tokens.some((t) => HOOKS_PATH.test(t.word))) state.mentions = true;
    // A write after a glob in a loop's list may write what the glob names.
    if (
      globsInLoop(
        state,
        writes.map((t) => t.word),
      ) &&
      writes.some((t) => t.word !== "/dev/null" && !/^[0-9-]+$/.test(t.word))
    )
      state.changed = true;
    const loop = trackLoops(tokens, state);
    const blocked = checkCommand(tokens, state);
    loop();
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
  const all = [...tokens, { op: ";" }];
  for (const [idx, t] of all.entries()) {
    if (t.unparsable) return state.git ? UNPARSABLE : undefined;
    if (t.word !== undefined) {
      // Arithmetic and `${…}` can set variables for the rest of the shell. The words of arithmetic are read together when it
      // ends, since an operator can be a word of its own; a word of a substitution in it counts alone.
      if (outer.at(-1)?.arith === true) outer.at(-1).words.push(t.word);
      else if (outer.some((o) => o.arith) && ARITH_ASSIGNS.test(t.word))
        state.changed = true;
      if (
        (t.param || outer.some((o) => o.arith)) &&
        EXPANSION_ASSIGNS.test(t.word.replaceAll("${=", "${"))
      )
        state.changed = true; // `${=x}` splits x, it assigns nothing
      if (target !== undefined) {
        current.targets.push({
          ...t,
          input: target.input === true,
          append: target.append === true,
        });
        if (target.here) current.inputs.push(t.word);
      } else if (t.empty) {
        (current.dropped ??= []).push(current.tokens.length);
        if (t.gitSub) (current.droppedGit ??= []).push(current.tokens.length);
      } else if (!t.body) current.tokens.push(t);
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
      // zsh's `for f (…) body`: the words in the parentheses are the loop's list.
      const list =
        !t.arith &&
        target === undefined &&
        current.tokens.length > 0 &&
        LOOPS.has(current.tokens[0].word) &&
        !current.tokens.some((x) => x.word === "in");
      if (t.subshell) {
        // The words before a subshell are a command of their own.
        const blocked = finish(current);
        if (blocked !== undefined) return blocked;
        current = { tokens: [], targets: [], inputs: [] };
      }
      const mark =
        !t.subshell && target === undefined && !t.body && !list
          ? current.tokens.length
          : undefined;
      if (mark !== undefined) (current.dynamic ??= []).push(mark);
      outer.push({
        current,
        subshell: t.subshell === true,
        arith: t.arith === true,
        target,
        words: [],
        at: idx,
        mark,
        list,
      });
      current = { tokens: [], targets: [], inputs: [] };
      target = undefined;
      continue;
    }
    // The list of a zsh loop is values: a glob in it counts only if the body, which starts a command of its own, may write.
    if (t.op === ")" && outer.at(-1)?.list === true) {
      if (current.tokens.some((x) => namesHooks(x))) markGlobList(state);
      const loop = state.loops.at(-1);
      if (loop !== undefined) loop.fresh = true;
      outer.pop();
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
      state.mentions = false;
      if (
        carry !== undefined &&
        outer.length <= carry.depth &&
        groups <= carry.groups
      )
        carry = undefined;
      if (outer.length === 0 && groups === 0) state.passed = undefined;
    }
    const back = t.op === ")" ? outer.pop() : undefined;
    // `"$(git rev-parse --show-toplevel)"` alone as a word: the top of the repository of the directory it runs in.
    if (back?.mark !== undefined && isToplevel(all.slice(back.at + 1, idx)))
      (back.current.toplevel ??= []).push(back.mark);
    if (back?.arith === true && arithmeticChanges(back.words.join(" ")))
      state.changed = true;
    // A command starts after a subshell, a function's `()` or a case pattern's `)`; a substitution in a redirection's
    // target leaves the target to read.
    current =
      back === undefined || back.subshell
        ? { tokens: [], targets: [], inputs: [] }
        : back.current;
    target = back !== undefined && !back.subshell ? back.target : undefined;
  }
  return undefined;
}

/**
 * True if the command `c` (its tokens, inputs and the heredoc text of a pipe, `carry`) is `echo` or `printf` with literal
 * words, or `cat` with only a heredoc or a here-string, and no `!`: written to a .gitignore by an append, it can only
 * ignore more.
 */
function addsRules(c, carry) {
  if (carry?.text !== undefined && carry.text !== "") return false;
  if (c.dynamic?.length > 0 || c.dropped?.length > 0) return false;
  const [name, ...args] = c.tokens;
  const literal = (t) =>
    t.word !== undefined &&
    !/[!`$]/.test(t.word) &&
    !t.param &&
    !t.splits &&
    !t.spreads &&
    !t.expands &&
    !t.glob &&
    !t.dynamic;
  if (
    name === undefined ||
    !literal(name) ||
    !args.every(literal) ||
    !c.inputs.every((x) => !/[!`$]/.test(x))
  )
    return false;
  const base = name.word;
  // An escape in the text can write a `!` (`\x21`, `\041`); only `\n` is read.
  if (
    (base === "echo" || base === "printf") &&
    args.some((t) => /\\/.test(t.word.replaceAll("\\n", "")))
  )
    return false;
  return (
    base === "echo" ||
    base === "printf" ||
    (base === "cat" && args.length === 0 && c.inputs.length > 0)
  );
}

/**
 * True if an append of `c` to the file `target` can't join the file's last line: the text starts with a newline or is empty, or each
 * file the shell can be in has none at `target`, or one that is empty or ends with one.
 */
function endsClean(state, target, c) {
  const first =
    c.tokens.slice(1).find((t) => !/^-[eEn]+$/.test(t.word))?.word ??
    c.inputs[0] ??
    "";
  if (/^(\\n|\n)/.test(first)) return true;
  // `echo` with no text adds only its own newline, and `printf` with none adds nothing.
  if (
    (c.tokens[0].word === "echo" || c.tokens[0].word === "printf") &&
    c.tokens.slice(1).every((t) => t.word === "" || /^-[eEn]+$/.test(t.word))
  )
    return true;
  if (state.lost) return false;
  return state.dirs.every((dir) => {
    try {
      const file = posix.resolve(dir, target);
      if (statSync(file).size === 0) return true;
      const fd = openSync(file, "r");
      try {
        const last = Buffer.alloc(1);
        readSync(fd, last, 0, 1, statSync(file).size - 1);
        return last[0] === 10;
      } finally {
        closeSync(fd);
      }
    } catch (error) {
      return error.code === "ENOENT";
    }
  });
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
    if (typeof command !== "string")
      throw new Error("tool_input.command is not a string");
    // The command runs in the input's cwd, the shell's directory after the commands before it.
    const cwd = parsed?.cwd;
    return typeof cwd === "string"
      ? verdict(command, (c) => checker(c, cwd))
      : verdict(command, checker);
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
