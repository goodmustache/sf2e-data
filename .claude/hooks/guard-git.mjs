#!/usr/bin/env bun
// PreToolUse hook (Bash), early feedback for DATA-022: blocks a git command that would add a source PDF or raw
// extraction output, force an add, or skip the pre-commit hook; and a git command that makes commits or moves a branch
// while the git hooks in .githooks/ that refuse them may not run: core.hooksPath isn't .githooks, the command sets
// config (-c, --config-env) or GIT_*, PATH or BUN_* (BUN_OPTIONS and BUN_INSPECT_PRELOAD, among others, make Bun run other code
// ahead of the hooks' guard), or the hooks or the scripts they run differ from HEAD. Best-effort: a shell can still disable a
// local hook, so CI's per-commit repo-guard (DATA-006) is the gate.
// Exit code 2 blocks the tool call; stderr is shown to Claude.
import { spawnSync } from "node:child_process";
import { posix } from "node:path";

// repo-guard's forbidden-path rule. If repo-guard can't be loaded, check() throws, so a git command is blocked.
let forbidden;
let importError;
try {
  ({ forbidden } = await import("../../scripts/repo-guard.mjs"));
} catch (error) {
  importError = error;
}

/**
 * Splits shell text into words (quotes and backslash escapes removed) and operators: `;` for anything that ends a
 * command (`;`, `&&`, `||`, `|`, `&`, a newline), `(` and `)` for a subshell or a command substitution (`$(`, a
 * backtick), and `>` for a redirection, whose target is the next word. Each character is read once.
 */
export function tokenize(text) {
  const tokens = [];
  // Where each open `(`, `$(` or backtick returns to, and what closes it.
  const stack = [];
  let word = "";
  let inWord = false;
  let quoted = false;
  const end = () => {
    if (inWord) tokens.push({ word });
    word = "";
    inWord = false;
  };
  const op = (value) => {
    end();
    tokens.push({ op: value });
  };
  const open = (close) => {
    stack.push({ close, quoted });
    quoted = false;
    op("(");
  };
  const closes = (c) => stack.length > 0 && stack.at(-1).close === c;
  const close = () => {
    end();
    quoted = stack.pop().quoted;
    tokens.push({ op: ")" });
    // Back inside double quotes, the substitution sits in the middle of a word.
    inWord = quoted;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') quoted = false;
      else if (c === "\\" && i + 1 < text.length && '"\\$`\n'.includes(text[i + 1])) {
        if (text[++i] !== "\n") word += text[i];
      } else if (c === "$" && text[i + 1] === "(") {
        i++;
        open(")");
      } else if (c === "`") open("`");
      else word += c;
      continue;
    }
    if (c === "\\") {
      if (i + 1 < text.length && text[++i] !== "\n") {
        word += text[i];
        inWord = true;
      }
    } else if (c === "'") {
      const close = text.indexOf("'", i + 1);
      const stop = close === -1 ? text.length : close;
      word += text.slice(i + 1, stop);
      inWord = true;
      i = stop;
    } else if (c === '"') {
      quoted = true;
      inWord = true;
    } else if (c === "#" && !inWord) {
      while (i + 1 < text.length && text[i + 1] !== "\n") i++;
    } else if (c === " " || c === "\t") end();
    else if (c === "\n" || c === ";" || c === "&" || c === "|") op(";");
    else if (c === "<" || c === ">") op(">");
    // `$(` reads as a word `$` and then `(`.
    else if (c === "(") open(")");
    else if (c === "`") (closes("`") ? close : () => open("`"))();
    else if (c === ")") {
      if (closes(")")) close();
      else op(";");
    } else {
      word += c;
      inWord = true;
    }
  }
  end();
  return tokens;
}

const ASSIGNMENT = /^[A-Za-z_]\w*=/;
// Commands that run the rest of their words as a command.
const WRAPPERS = new Set(["env", "command", "exec", "nohup", "time"]);
// git's global options that take the next word as their value.
const SEPARATE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--config-env"]);

/** git's global options, subcommand and the subcommand's arguments in `words`, which start after `git`. */
function gitInvocation(words) {
  const options = [];
  let i = 0;
  for (; i < words.length && words[i].startsWith("-"); i++) {
    options.push(words[i]);
    if (SEPARATE.has(words[i])) i++;
  }
  return { options, subcommand: words[i], args: words.slice(i + 1) };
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
  const bad = args.filter((a, i) => (end === -1 || i !== end) && forbidden(a));
  if (bad.length) return `source PDFs / raw extraction output must never be committed: ${bad.map((p) => JSON.stringify(p)).join(", ")}`;
  return undefined;
}

const SKIPS = "the pre-commit hook that refuses PDFs and raw/ output";
const HOOKS = "the git hooks in .githooks/ that refuse PDFs and raw/ output";
const NO_VERIFY = `\`git commit --no-verify\` and \`-n\` are not allowed: they skip ${SKIPS}.`;
const HOOKS_PATH = /hookspath/i;
const MENTIONS_HOOKS_PATH = `a command that mentions core.hooksPath is not allowed: ${HOOKS} depend on it.`;
// git subcommands that make commits or move a branch.
const MOVES = new Set(["am", "branch", "checkout", "cherry-pick", "commit", "fast-import", "merge", "pull", "rebase", "reset", "revert", "stash", "switch", "update-ref"]);
const CONFIG = `\`git -c\` and \`--config-env\` are not allowed on a git command that makes commits or moves a branch: they can turn off ${HOOKS}.`;
const ENVIRONMENT = `setting GIT_*, PATH or BUN_* is not allowed on a git command that makes commits or moves a branch: it can turn off ${HOOKS}.`;
const SETS_ENVIRONMENT = /^(GIT_\w*|PATH|BUN_\w*)=/;
// The hooks and the scripts they run, which must match HEAD.
const GUARDED = [".githooks", "scripts/repo-guard.mjs", "scripts/cli.mjs"];
// Short options of `git commit` whose value is the rest of the word.
const SHORT_VALUES = "mFcCtSu";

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

/**
 * Why a command that makes commits or moves a branch is blocked: core.hooksPath in `dir` isn't `.githooks`, the files
 * in GUARDED differ from HEAD there, or git can't read either.
 */
function hooksProblem(dir) {
  const fix = `so ${HOOKS} would not run. Run scripts/setup-claude.sh first.`;
  const r = spawnSync("git", ["config", "--get", "core.hooksPath"], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (r.error) return `could not read core.hooksPath (${JSON.stringify(r.error.message)}), ${fix}`;
  if (r.status === 1 && r.stdout === "") return `core.hooksPath is not set, ${fix}`;
  if (r.status !== 0) return `could not read core.hooksPath (git exited ${r.status ?? r.signal}: ${JSON.stringify(r.stderr.trim())}), ${fix}`;
  const value = r.stdout.replace(/\n$/, "");
  if (value !== ".githooks") return `core.hooksPath is ${JSON.stringify(value)}, not ".githooks", ${fix}`;
  const files = GUARDED.join(", ");
  const asCommitted = `so ${HOOKS} may not run as committed.`;
  // Staged, unstaged, untracked and ignored changes all count: git runs any executable file in .githooks/. Replace
  // refs are off, so HEAD is the commit itself, not a replacement that matches the changes.
  const d = spawnSync("git", ["status", "--porcelain", "--ignored", "--untracked-files=all", "--", ...GUARDED], {
    cwd: dir,
    env: { ...process.env, GIT_NO_REPLACE_OBJECTS: "1" },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (d.error) return `could not compare ${files} with HEAD (${JSON.stringify(d.error.message)}), ${asCommitted}`;
  if (d.status !== 0) return `could not compare ${files} with HEAD (git exited ${d.status ?? d.signal}: ${JSON.stringify(d.stderr.trim())}), ${asCommitted}`;
  if (d.stdout !== "") return `${files} differ from HEAD, ${asCommitted} Ask the user to run this command.`;
  return undefined;
}

/** Why one simple command is blocked, or undefined. `hooks()` says why the hooks block a command that moves a branch. */
function checkCommand(words, hooks) {
  let i = 0;
  let setsEnvironment = false;
  for (;;) {
    for (; i < words.length && ASSIGNMENT.test(words[i]); i++) setsEnvironment ||= SETS_ENVIRONMENT.test(words[i]);
    if (i < words.length && WRAPPERS.has(words[i])) {
      for (i++; i < words.length && words[i].startsWith("-"); i++);
      continue;
    }
    break;
  }
  if (i >= words.length || posix.basename(words[i]) !== "git") return undefined;
  const { options, subcommand, args } = gitInvocation(words.slice(i + 1));
  if (subcommand === "add" || subcommand === "stage") return checkAdd(args);
  if (subcommand === "commit-tree") return `\`git commit-tree\` is not allowed: it skips ${SKIPS}.`;
  if (!MOVES.has(subcommand)) return undefined;
  if (subcommand === "commit") {
    const end = args.indexOf("--");
    if ((end === -1 ? args : args.slice(0, end)).some(skipsHooks)) return NO_VERIFY;
  }
  if (options.some((o) => o.startsWith("-c") || o.startsWith("--config-env"))) return CONFIG;
  if (setsEnvironment) return ENVIRONMENT;
  return hooks();
}

/** Why `command` is blocked, or undefined when it may run. core.hooksPath is read in `projectDir`. */
export function check(command, projectDir = process.env.CLAUDE_PROJECT_DIR || process.cwd()) {
  if (importError !== undefined) throw importError;
  if (HOOKS_PATH.test(command)) return MENTIONS_HOOKS_PATH;
  let problem;
  const hooks = () => (problem ??= { why: hooksProblem(projectDir) }).why;
  let words = [];
  let skip = false;
  for (const t of [...tokenize(command), { op: ";" }]) {
    if (t.word !== undefined) {
      if (HOOKS_PATH.test(t.word)) return MENTIONS_HOOKS_PATH;
      if (skip) skip = false;
      else words.push(t.word);
      continue;
    }
    if (t.op === ">") {
      skip = true;
      continue;
    }
    const blocked = checkCommand(words, hooks);
    words = [];
    if (blocked !== undefined) return blocked;
  }
  return undefined;
}

/** Why `text` is blocked after `error`: only when it contains `git` (fail closed). */
function failed(text, error) {
  if (!/git/i.test(text)) return undefined;
  return `guard-git failed, so this git command is blocked: ${JSON.stringify(error instanceof Error ? error.message : String(error))}`;
}

/** `checker`'s verdict on `command`; if it throws, a command that contains `git` is blocked (fail closed). */
export function verdict(command, checker = check) {
  try {
    return checker(command);
  } catch (error) {
    return failed(command, error);
  }
}

/** The verdict on the hook's JSON `input`. Input that isn't JSON with a string `tool_input.command` fails closed. */
export function decide(input, checker = check) {
  try {
    const command = JSON.parse(input)?.tool_input?.command;
    if (typeof command !== "string") throw new Error("tool_input.command is not a string");
    return verdict(command, checker);
  } catch (error) {
    return failed(input, error);
  }
}

if (import.meta.main) {
  let input = "";
  let blocked;
  try {
    for await (const chunk of process.stdin) input += chunk;
    blocked = decide(input);
  } catch (error) {
    blocked = failed(input, error);
  }
  if (blocked !== undefined) {
    process.stderr.write(`Blocked by .claude/hooks/guard-git.mjs: ${blocked}\n`);
    process.exit(2);
  }
  process.exit(0);
}
