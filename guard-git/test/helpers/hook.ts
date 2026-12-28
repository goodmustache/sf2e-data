// SPDX-License-Identifier: Apache-2.0
// What the hook's tests share: running it, the messages it prints and the repositories it runs in.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { escapeForLog } from "../../log.mjs";
import { testEnv } from "./env.ts";
import { root } from "./repo.ts";
import { tempDir } from "./temp.ts";

export const hook = join(root, "guard-git.mjs");
export const GIT_HOOKS = ["pre-commit", "reference-transaction"];

interface HookModule {
  check: (command: string, projectDir: string) => string | undefined;
  verdict: (
    command: string,
    checker: (command: string) => string | undefined,
  ) => string | undefined;
  decide: (
    input: string,
    checker?: (command: string) => string | undefined,
  ) => string | undefined;
}
export const load = async () => (await import(hook)) as HookModule;

/** Runs the Claude hook on `command` in `cwd`, with `CLAUDE_PROJECT_DIR` set to `project` when given. */
export function spawnHook(
  command: string,
  {
    cwd = import.meta.dirname,
    project,
  }: { cwd?: string; project?: string | undefined } = {},
) {
  return spawnInput(JSON.stringify({ tool_input: { command } }), {
    cwd,
    project,
  });
}

/** Runs the Claude hook (at `script`) with `input` on stdin. */
export function spawnInput(
  input: string,
  {
    cwd = import.meta.dirname,
    project,
    script = hook,
  }: { cwd?: string; project?: string | undefined; script?: string } = {},
) {
  return spawnSync(process.execPath, ["--no-env-file", script], {
    cwd,
    env: testEnv(project === undefined ? {} : { CLAUDE_PROJECT_DIR: project }),
    input,
    encoding: "utf8",
  });
}

/** The CPU time `run` takes on this thread, in ms: unlike wall time, other processes and test files don't add to it. */
export function cpuTime(run: () => void) {
  const before = process.threadCpuUsage();
  run();
  const { user, system } = process.threadCpuUsage(before);
  return (user + system) / 1000;
}

/** What the hook prints for input that isn't JSON with a string command: the parse error quoted, or the plain error. */
export function reported(input: string): string {
  try {
    JSON.parse(input);
  } catch (e) {
    return escapeForLog((e as Error).message);
  }
  return "tool_input.command is not a string";
}

export const blocked = (message: string) => ({
  status: 2,
  stdout: "",
  stderr: `Blocked by guard-git/guard-git.mjs: ${message}\n`,
});
export const allowed = { status: 0, stdout: "", stderr: "" };
export const FORCE =
  "`git add --force` is not allowed (it bypasses the PDF/raw ignore rules).";
export const paths = (...bad: string[]) =>
  `source PDFs / raw extraction output must never be committed: ${bad.map((p) => escapeForLog(p)).join(", ")}`;
const SKIPS = "the pre-commit hook that refuses PDFs and raw/ output";
export const NO_VERIFY = `\`git commit --no-verify\` and \`-n\` are not allowed: they skip ${SKIPS}.`;
export const COMMIT_TREE = `\`git commit-tree\` is not allowed: it skips ${SKIPS}.`;
export const HOOKS =
  "the git hooks in guard-git/githooks/ that refuse PDFs and raw/ output";
export const HOOKS_PATH = `a command that sets core.hooksPath is not allowed: ${HOOKS} depend on it.`;
export const SETUP = `so ${HOOKS} would not run. Run scripts/setup-claude.sh first.`;
export const CONFIG = `\`git -c\`, \`--config-env\` and \`--exec-path=\` are not allowed on a git command that makes commits or moves a branch: they can turn off ${HOOKS}.`;
const KEEPS =
  "GIT_AUTHOR_NAME, GIT_AUTHOR_EMAIL, GIT_AUTHOR_DATE, GIT_COMMITTER_NAME, GIT_COMMITTER_EMAIL, GIT_COMMITTER_DATE, GIT_EDITOR, GIT_SEQUENCE_EDITOR, EDITOR, VISUAL, LANG, LC_* and TZ";
export const ENVIRONMENT = `setting, unsetting or clearing a variable other than ${KEEPS} is not allowed on a git command that makes commits or moves a branch: git and the hooks' sh and bun read others that can turn off ${HOOKS}.`;
export const GUARDED = "guard-git, scripts/repo-guard.mjs, scripts/cli.mjs";
export const differ = (...paths: string[]) =>
  `${GUARDED} differ from HEAD (${paths.map((p) => JSON.stringify(p)).join(", ")}), so ${HOOKS} may not run as committed. Ask the user to run this command.`;
export const UNSET = `core.hooksPath is not set, ${SETUP}`;
export const UNPARSABLE =
  "this command has a quote or a substitution that is not closed, or a form the hook can't read (`$'…'`, `$\"…\"`, a brace expansion, a glob in an option or a command name, a zsh `=`, `~` or `$=` expansion, or a wrapper option it doesn't know), so a command that contains git is blocked.";
export const READS_PATHS =
  "`git add --pathspec-from-file`, `git update-index --index-info` and `git update-index --add --stdin` are not allowed: the hook can't check the paths they read.";
export const HASH_OBJECT = `\`git hash-object -t\` with a type other than blob or tree is not allowed: it can make a commit that skips ${SKIPS}.`;
export const GIT_WRITE = `a redirection into .git/ is not allowed: it can move a branch without ${HOOKS}.`;
export const SPLIT_ADD =
  " A word that is several words or none, such as an unquoted `$(...)`, keeps `git add` from being checked: quote it, or pass the names through `xargs git add`.";
export const SAME_INPUT = `a git command that makes commits or moves a branch is not allowed after a command in the same input that can change what the hooks check or runs a command they don't check: one that writes git config; runs git with -c, --config-env, --exec-path, --git-dir, --work-tree or --bare, or with a variable, a substitution or a glob before its subcommand; runs git add or update-index with --chmod; sets, unsets or clears a variable other than ${KEEPS}; runs rg with --pre; names .git, guard-git, a git config file or a script the hooks run, or a glob that can match one; writes a .gitignore; runs \`source\` or \`.\`; or runs from inside .git or guard-git: ${HOOKS} are checked before the input runs. Run that command on its own first.`;
export const SHIFTS = `a git command is not allowed when a word up to its subcommand comes from a variable, a substitution or a glob that can be several words or none, or is the subcommand itself: the hook can't tell which subcommand and options run, or where. Write git's options and subcommand out, and quote a variable that is an option's value (\`git -C "$D" status\`).`;
export const FLAGGED = `${GUARDED} include a file that git is told not to check for changes (assume-unchanged or skip-worktree), so ${HOOKS} may not run as committed. Ask the user to run this command.`;

/** Every spelling of `--force` that `git add` accepts: git takes any unambiguous prefix of a long option. */
export const FORCE_SPELLINGS = ["--f", "--fo", "--for", "--forc", "--force"];

export function git(cwd: string, ...args: string[]): void {
  const result = spawnSync("git", args, {
    cwd,
    env: testEnv(),
    encoding: "utf8",
  });
  if (result.status !== 0)
    throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

/** A new repository, with core.hooksPath set to `hooksPath` when given. */
export function repo(hooksPath?: string): string {
  const dir = tempDir("guard-git-");
  git(dir, "init", "-q");
  if (hooksPath !== undefined) git(dir, "config", "core.hooksPath", hooksPath);
  return dir;
}

export const IDENTITY = ["-c", "user.name=t", "-c", "user.email=t@example.com"];

/** Each hook in guard-git/githooks/, as a stub. */
export const HOOK_STUBS = Object.fromEntries(
  GIT_HOOKS.map((h) => [`guard-git/githooks/${h}`, "#!/bin/sh\n"]),
);

/** A repository with core.hooksPath set to guard-git/githooks and one commit holding executable hook stubs and `files` (the hooks don't run). */
export function hooked(files: Record<string, string> = {}): string {
  const dir = repo("guard-git/githooks");
  for (const [f, text] of Object.entries({ ...HOOK_STUBS, ...files })) {
    mkdirSync(join(dir, dirname(f)), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  for (const h of GIT_HOOKS)
    chmodSync(join(dir, "guard-git", "githooks", h), 0o755);
  git(dir, "add", "-A");
  git(
    dir,
    ...IDENTITY,
    "-c",
    "core.hooksPath=/dev/null",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "x",
  );
  return dir;
}
