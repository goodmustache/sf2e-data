// SPDX-License-Identifier: Apache-2.0
// The git hooks and the Claude Code hook that keep source PDFs and raw/ output out of commits (DATA-022).
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { inspectPreload, PLANTED_OPTIONS, plantBunConfig } from "./helpers/bun-stub.ts";
import { testEnv } from "./helpers/env.ts";
import { removeTempDirs, root, tempDir } from "./helpers/workflow.ts";

const hook = join(root, ".claude", "hooks", "guard-git.mjs");
const GIT_HOOKS = ["pre-commit", "reference-transaction"];

interface HookModule {
  check: (command: string, projectDir: string) => string | undefined;
  verdict: (command: string, checker: (command: string) => string | undefined) => string | undefined;
  decide: (input: string, checker?: (command: string) => string | undefined) => string | undefined;
}
const load = async () => (await import(hook)) as HookModule;

/** Runs the Claude hook on `command` in `cwd`, with `CLAUDE_PROJECT_DIR` set to `project` when given. */
function spawnHook(command: string, { cwd = import.meta.dirname, project }: { cwd?: string; project?: string } = {}) {
  return spawnInput(JSON.stringify({ tool_input: { command } }), { cwd, project });
}

/** Runs the Claude hook (at `script`) with `input` on stdin. */
function spawnInput(input: string, { cwd = import.meta.dirname, project, script = hook }: { cwd?: string; project?: string; script?: string } = {}) {
  return spawnSync(process.execPath, ["--no-env-file", script], {
    cwd,
    env: testEnv(project === undefined ? {} : { CLAUDE_PROJECT_DIR: project }),
    input,
    encoding: "utf8",
  });
}

const blocked = (message: string) => ({ status: 2, stdout: "", stderr: `Blocked by .claude/hooks/guard-git.mjs: ${message}\n` });
const allowed = { status: 0, stdout: "", stderr: "" };
const FORCE = "`git add --force` is not allowed (it bypasses the PDF/raw ignore rules).";
const paths = (...bad: string[]) => `source PDFs / raw extraction output must never be committed: ${bad.map((p) => JSON.stringify(p)).join(", ")}`;
const SKIPS = "the pre-commit hook that refuses PDFs and raw/ output";
const NO_VERIFY = `\`git commit --no-verify\` and \`-n\` are not allowed: they skip ${SKIPS}.`;
const COMMIT_TREE = `\`git commit-tree\` is not allowed: it skips ${SKIPS}.`;
const HOOKS = "the git hooks in .githooks/ that refuse PDFs and raw/ output";
const HOOKS_PATH = `a command that mentions core.hooksPath is not allowed: ${HOOKS} depend on it.`;
const SETUP = `so ${HOOKS} would not run. Run scripts/setup-claude.sh first.`;
const CONFIG = `\`git -c\` and \`--config-env\` are not allowed on a git command that makes commits or moves a branch: they can turn off ${HOOKS}.`;
const ENVIRONMENT = `setting GIT_*, PATH or BUN_* is not allowed on a git command that makes commits or moves a branch: it can turn off ${HOOKS}.`;
const GUARDED = ".githooks, scripts/repo-guard.mjs, scripts/cli.mjs";
const DIFFER = `${GUARDED} differ from HEAD, so ${HOOKS} may not run as committed. Ask the user to run this command.`;
const UNSET = `core.hooksPath is not set, ${SETUP}`;

/** Every spelling of `--force` that `git add` accepts: git takes any unambiguous prefix of a long option. */
const FORCE_SPELLINGS = ["--f", "--fo", "--for", "--forc", "--force"];

function git(cwd: string, ...args: string[]): void {
  const result = spawnSync("git", args, { cwd, env: testEnv(), encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

/** A new repository, with core.hooksPath set to `hooksPath` when given. */
function repo(hooksPath?: string): string {
  const dir = tempDir("guard-git-");
  git(dir, "init", "-q");
  if (hooksPath !== undefined) git(dir, "config", "core.hooksPath", hooksPath);
  return dir;
}

const IDENTITY = ["-c", "user.name=t", "-c", "user.email=t@example.com"];

/** A repository with core.hooksPath set to .githooks and one commit holding `files` (the hooks don't run). */
function hooked(files: Record<string, string> = {}): string {
  const dir = repo(".githooks");
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(dir, dirname(f)), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  git(dir, "add", "-A");
  git(dir, ...IDENTITY, "-c", "core.hooksPath=/dev/null", "commit", "-q", "--allow-empty", "-m", "x");
  return dir;
}

/** The working-directory config files whose `paths` can replace the script Bun runs. */
const TSCONFIGS = ["tsconfig.json", "jsconfig.json"] as const;

/**
 * Plants with `plantBunConfig` what Bun would read from the working tree, keeping only `tsconfig` of the cwd configs (a
 * tsconfig.json shadows a jsconfig.json), and a .env that also redirects git. Returns the env that adds BUN_OPTIONS and
 * BUN_INSPECT_PRELOAD, and the preload's record.
 */
function plantBun(dir: string, tsconfig: (typeof TSCONFIGS)[number]) {
  plantBunConfig(dir);
  for (const f of TSCONFIGS) if (f !== tsconfig) rmSync(join(dir, f));
  writeFileSync(join(dir, ".env"), "PLANTED=yes\nGIT_DIR=/nonexistent\n");
  const preload = inspectPreload(tempDir("inspect-preload-"));
  return { env: { BUN_OPTIONS: PLANTED_OPTIONS, ...preload.env }, ran: preload.ran };
}

afterAll(removeTempDirs);

describe("[DATA-022] guard-git hook: git add", () => {
  it.each([
    "git add a.pdf",
    "git add raw/x.json",
    "git -C x add a.pdf",
    "git -C 'a dir' add a.pdf",
    "git -c a=b add a.pdf",
    "git --git-dir=.git add a.pdf",
    "git --git-dir .git --work-tree . add a.pdf",
    "git --no-pager add a.pdf",
    "\\git add a.pdf",
    '"git" add a.pdf',
    "'git' add a.pdf",
    'git "add" a.pdf',
    "cd x && git -C y add a.pdf",
    "git add --force notes.txt",
    "git -C x add -f notes.txt",
    "git --git-dir=.git add --force notes.txt",
  ])("blocks %s", (command) => {
    expect(spawnHook(command).status).toBe(2);
  });

  it.each([
    "git add notes.txt",
    "git -C x add notes.txt",
    "git -c a=b status",
    "git log -- a.pdf",
    "git -C x diff a.pdf",
    "echo git add",
    "gitk add a.pdf",
    "git add notes.txt && ls -f",
  ])("allows %s", (command) => {
    expect(spawnHook(command)).toMatchObject(allowed);
  });

  it.each<[string, string]>([
    // Each row kills a tokenizer or option-walk mutant named beside it.
    ["git add -Af notes.txt", FORCE], // only `-f` alone as a word counts as force
    ["git add -fA .", FORCE], // only a cluster ending in f counts
    ["git stage -f notes.txt", FORCE], // only `add` is checked, not its synonym `stage`
    ["git stage a.pdf", paths("a.pdf")], // the same, for a path
    ["/usr/bin/git add -f notes.txt", FORCE], // only a bare `git` is git
    ["./git add a.pdf", paths("a.pdf")], // the same, for a relative path
    ['git add "-f" notes.txt', FORCE], // words aren't unquoted before the force check
    ["git add '--force' notes.txt", FORCE], // the same, single-quoted
    ["git add --\\force notes.txt", FORCE], // backslash escapes aren't removed
    ['git add "a dir/x.pdf"', paths("a dir/x.pdf")], // a quoted word is split at its space
    ['git add "a\nb.pdf"', paths("a\nb.pdf")], // paths are printed raw, not with JSON.stringify
    ["git add x.pdf;true", paths("x.pdf")], // `;` isn't a word boundary
    ["true;git add x.pdf", paths("x.pdf")], // `;` doesn't start a command
    ["true&&git add -f x", FORCE], // `&&` doesn't start a command
    ["true||git add -f x", FORCE], // `||` doesn't start a command
    ["true|git add -f x", FORCE], // `|` doesn't start a command
    ["sleep 1&git add -f x", FORCE], // `&` doesn't start a command
    ["true\ngit add -f x", FORCE], // a newline doesn't start a command
    ["echo $(git add -f x)", FORCE], // `$(` doesn't start a command
    ["echo `git add -f x`", FORCE], // a backtick doesn't start a command
    ['echo "$(git add -f x)"', FORCE], // `$(` inside double quotes doesn't start a command
    ['echo "`git add -f x`"', FORCE], // a backtick inside double quotes doesn't start a command
    ['echo "a $(cd repo) b" && git add -f x', FORCE], // the closing `)` doesn't return to the double quotes
    ["(git add -f x)", FORCE], // `(` doesn't start a command
    ["g\\it add -f x", FORCE], // a prefilter on the raw text for `git`
    ["git --namespace n add -f x", FORCE], // --namespace's value is read as the subcommand
    ["git --work-tree=. -C x -c a=b --bare add -f x", FORCE], // the option walk stops early
    ["git add raw/x.json notes.txt b.PDF", paths("raw/x.json", "b.PDF")], // only the first forbidden path is reported
  ])("blocks %j", (command, message) => {
    expect(spawnHook(command)).toMatchObject(blocked(message));
  });

  it.each(FORCE_SPELLINGS)("git add accepts %s as --force", (spelling) => {
    // Pins FORCE_SPELLINGS to real git: each one stages an ignored file.
    const dir = repo();
    writeFileSync(join(dir, ".gitignore"), "*.pdf\n");
    writeFileSync(join(dir, "a.pdf"), "");
    git(dir, "add", spelling, "a.pdf");
    expect(spawnSync("git", ["diff", "--cached", "--name-only"], { cwd: dir, env: testEnv(), encoding: "utf8" }).stdout).toBe("a.pdf\n");
  });

  it.each(FORCE_SPELLINGS)("blocks git add %s, which git reads as --force", (spelling) => {
    // Kills matching only `--force` exactly.
    expect(spawnHook(`git add ${spelling} notes.txt`)).toMatchObject(blocked(FORCE));
  });

  it.each([
    "git add -- -f", // a file named -f
    "git add -n notes.txt",
    "git add --no-force notes.txt",
    "git add --dry-run notes.txt",
    'echo "git add a.pdf"', // a quoted word is an argument, not a command
    "echo git add -f x",
    "mygit add -f x",
    "git -c a=b log -- a.pdf",
    "git -C x show -- a.pdf",
  ])("allows %j", (command) => {
    // Kills treating a word inside quotes or after `--` as an option, or any word ending in git as git.
    expect(spawnHook(command)).toMatchObject(allowed);
  });
});

describe("[DATA-022] guard-git hook: git commit", () => {
  it.each<[string, string]>([
    // Each row kills the mutant named beside it.
    ["git commit --no-verify -m x", NO_VERIFY], // --no-verify not checked
    ["git -c a=b commit -m x --no-verify", NO_VERIFY], // only the word after `commit` checked
    ["git commit --no-verif -m x", NO_VERIFY], // --no-verify matched exactly instead of by prefix
    ["git commit --no-v -m x", NO_VERIFY], // the shortest prefix not counted
    ["git commit -n -m x", NO_VERIFY], // -n not checked
    ["git commit -anm x", NO_VERIFY], // -n only counted alone as a word
    ["git commit -am x -n", NO_VERIFY], // the same, after an option's value
    ["git commit-tree HEAD^{tree} -m x", COMMIT_TREE], // commit-tree not checked
    ["git -C x commit-tree HEAD^{tree}", COMMIT_TREE], // the same, after a global option
  ])("blocks %j", (command, message) => {
    expect(spawnHook(command, { project: hooked() })).toMatchObject(blocked(message));
  });

  it.each([
    "git commit -m x",
    "git commit --amend --no-edit",
    "git commit -mnope", // n inside -m's attached value
    "git commit -m x -- -n", // a path named -n
    "git commit --no-status -m x", // not a prefix of --no-verify
  ])("allows %j with core.hooksPath set to .githooks", (command) => {
    expect(spawnHook(command, { project: hooked() })).toMatchObject(allowed);
  });

  it.each([
    "git -c core.hooksPath=/dev/null commit -m x",
    "git config core.hooksPath ''",
    "git config --unset CORE.HOOKSPATH",
    "git config core.hooks''Path x",
    "git config core.hooks\\Path x",
    'git config core.hoo"ksP"ath x',
    "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=x git commit -m x",
    "printf '[core]\\nhookspath = x\\n' >> .git/config",
    "git status; echo hooksPath",
    "git status # core.hooksPath",
  ])("blocks %j, which mentions core.hooksPath", (command) => {
    // Kills matching case-sensitively, matching only the raw text, or matching only the unquoted words (a comment).
    expect(spawnHook(command, { project: hooked() })).toMatchObject(blocked(HOOKS_PATH));
  });

  it("blocks a commit while core.hooksPath is unset, and allows other git commands", () => {
    // Kills dropping the core.hooksPath check, or applying it to every git command.
    const project = repo();
    expect(spawnHook("git commit -m x", { project })).toMatchObject(blocked(UNSET));
    expect(spawnHook("git status && git commit -m x", { project })).toMatchObject(blocked(UNSET));
    expect(spawnHook("git add notes.txt && git status", { project })).toMatchObject(allowed);
  });

  it("blocks a commit while core.hooksPath is something other than .githooks", () => {
    // Kills accepting any value.
    expect(spawnHook("git commit -m x", { project: repo(".git/hooks") })).toMatchObject(
      blocked(`core.hooksPath is ".git/hooks", not ".githooks", ${SETUP}`),
    );
  });

  it("blocks a commit when git can't read core.hooksPath", () => {
    // Kills allowing a commit when git config fails (on a bad config file it exits 128, not 1).
    const broken = repo(".githooks");
    writeFileSync(join(broken, ".git", "config"), "[core\n");
    const result = spawnHook("git commit -m x", { project: broken });
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(/^Blocked by \.claude\/hooks\/guard-git\.mjs: could not read core\.hooksPath \(git exited 128: ".*"\), so the git hooks in \.githooks\//);
    const missing = spawnHook("git commit -m x", { project: join(tempDir("guard-git-"), "missing") });
    expect(missing.status).toBe(2);
    expect(missing.stderr).toMatch(/^Blocked by \.claude\/hooks\/guard-git\.mjs: could not read core\.hooksPath \(".*ENOENT.*"\), so the git hooks in \.githooks\//);
  });

  it("reads core.hooksPath in CLAUDE_PROJECT_DIR, or else the current directory", () => {
    // Kills reading it in the current directory when CLAUDE_PROJECT_DIR is set, or ignoring the current directory.
    const set = hooked();
    const unhooked = repo();
    expect(spawnHook("git commit -m x", { cwd: unhooked, project: set })).toMatchObject(allowed);
    expect(spawnHook("git commit -m x", { cwd: set, project: unhooked })).toMatchObject(blocked(UNSET));
    expect(spawnHook("git commit -m x", { cwd: set })).toMatchObject(allowed);
    expect(spawnHook("git commit -m x", { cwd: unhooked })).toMatchObject(blocked(UNSET));
  });

  it("fails closed: an error inside the hook blocks a command that contains git", async () => {
    // Kills a hook whose error exits 1, which Claude Code doesn't treat as a block.
    const { verdict } = await load();
    const thrower = () => {
      throw new Error("boom");
    };
    expect(verdict("git status", thrower)).toBe('guard-git failed, so this git command is blocked: "boom"');
    expect(verdict("ls", thrower)).toBeUndefined();
    expect(verdict("git status", () => undefined)).toBeUndefined();
  });

  it.each([
    ["200 -c options", "git" + " -c a=b".repeat(200) + " add notes.txt"],
    ["40 -c options and no value", "git" + " -c".repeat(40) + " zzz"],
    ["40 -c options before a forced add", "git" + " -c".repeat(40) + " zzz; git add -f a.pdf"],
    ["50,000 cd commands", "cd a;".repeat(50_000) + " git add -f a.pdf"],
  ])("checks %s in under 1 s", async (_name, command) => {
    // Kills a backtracking scan (a regex with nested repeats over the options took over 60 s for 40) and a path
    // resolved on every cd (50,000 took 19 s).
    const { check } = await load();
    check("git status", import.meta.dirname);
    const start = performance.now();
    check(command, import.meta.dirname);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe("[DATA-022] guard-git hook: git commands that make commits or move a branch", () => {
  const MOVES = ["am", "branch", "checkout", "cherry-pick", "commit", "fast-import", "merge", "pull", "rebase", "reset", "revert", "stash", "switch", "update-ref"];

  it.each(MOVES)("blocks git %s while core.hooksPath is unset", (subcommand) => {
    // Kills dropping a subcommand from the set that needs the hooks.
    expect(spawnHook(`git ${subcommand} x`, { project: repo() })).toMatchObject(blocked(UNSET));
  });

  it.each(["git status", "git log", "git show HEAD", "git diff", "git fetch", "git tag t", "git -c a=b status"])("allows %j while core.hooksPath is unset", (command) => {
    // Kills applying the hooks check to every git command.
    expect(spawnHook(command, { project: repo() })).toMatchObject(allowed);
  });

  it.each<[string, string]>([
    ["git -c a=b commit -m x", CONFIG],
    ["git -c include.path=/tmp/x merge y", CONFIG],
    ["git --config-env=core.x=Y reset --hard", CONFIG], // kills matching only `-c`
    ["git --config-env core.x=Y rebase main", CONFIG], // the same, with a separate value
    ["git -C x -c a=b cherry-pick y", CONFIG], // kills checking only the first option
    ["GIT_CONFIG_COUNT=1 git commit -m x", ENVIRONMENT],
    ["PATH=/tmp/fake:$PATH git commit -m x", ENVIRONMENT], // kills matching only GIT_*
    ["FOO=1 GIT_DIR=x git merge y", ENVIRONMENT], // kills checking only the first assignment
    ["GIT_DIR=x FOO=1 git merge y", ENVIRONMENT], // kills keeping only the last assignment
    ["env GIT_DIR=x git merge y", ENVIRONMENT], // kills skipping assignments after a wrapper
    ["env -i GIT_EXEC_PATH=/tmp git stash", ENVIRONMENT], // the same, after a wrapper's option
    ["BUN_OPTIONS=--preload=./x.mjs git commit -m x", ENVIRONMENT], // kills matching only GIT_* and PATH
    ["env BUN_OPTIONS=x git merge y", ENVIRONMENT],
    ["BUN_INSPECT_PRELOAD=x git commit -m x", ENVIRONMENT], // kills matching BUN_OPTIONS alone
    ["env BUN_INSPECT_PRELOAD=x git commit -m x", ENVIRONMENT],
    ["env BUN_INSPECT=x git merge y", ENVIRONMENT],
  ])("blocks %j", (command, message) => {
    expect(spawnHook(command, { project: hooked() })).toMatchObject(blocked(message));
  });

  it.each(["FOO=1 git commit -m x", "GIT_X=1 git status", "PATH=/x git log", "BUN_OPTIONS=x git status", "BUN_INSPECT_PRELOAD=x git status", "git -c a=b status", "GIT_DIR=x ls; git commit -m x"])(
    "allows %j",
    (command) => {
      // Kills blocking any assignment, or an assignment on a command that doesn't move a branch.
      expect(spawnHook(command, { project: hooked() })).toMatchObject(allowed);
    },
  );

  const files = { ".githooks/pre-commit": "#!/bin/sh\n", "scripts/repo-guard.mjs": "a\n", "scripts/cli.mjs": "b\n", "notes.txt": "c\n" };

  it.each<[string, (dir: string) => void]>([
    ["a hook made not executable", (dir) => chmodSync(join(dir, ".githooks/pre-commit"), 0o644)],
    ["a hook removed", (dir) => rmSync(join(dir, ".githooks/pre-commit"))],
    ["a hook added", (dir) => writeFileSync(join(dir, ".githooks/post-commit"), "")],
    ["a hook added that status.showUntrackedFiles hides", (dir) => (git(dir, "config", "status.showUntrackedFiles", "no"), writeFileSync(join(dir, ".githooks/post-commit"), ""))],
    ["an ignored hook added", (dir) => (writeFileSync(join(dir, ".gitignore"), "post-commit\n"), writeFileSync(join(dir, ".githooks/post-commit"), ""))],
    ["repo-guard edited", (dir) => writeFileSync(join(dir, "scripts/repo-guard.mjs"), "x\n")],
    ["cli.mjs edited", (dir) => writeFileSync(join(dir, "scripts/cli.mjs"), "x\n")],
    ["repo-guard edited and staged", (dir) => (writeFileSync(join(dir, "scripts/repo-guard.mjs"), "x\n"), git(dir, "add", "scripts"))],
    [
      "repo-guard edited and staged, and HEAD replaced by a commit of it",
      (dir) => {
        // Kills reading HEAD through refs/replace, where it would match the edit.
        writeFileSync(join(dir, "scripts/repo-guard.mjs"), "x\n");
        git(dir, "add", "scripts");
        const out = (...args: string[]) => spawnSync("git", args, { cwd: dir, env: testEnv(), encoding: "utf8" }).stdout.trim();
        git(dir, "replace", "HEAD", out(...IDENTITY, "commit-tree", "-m", "r", "-p", "HEAD", out("write-tree")));
      },
    ],
  ])("blocks a commit with %s", (_name, change) => {
    // Kills dropping the comparison with HEAD, a path from it, or comparing with the index instead of HEAD.
    const dir = hooked(files);
    chmodSync(join(dir, ".githooks/pre-commit"), 0o755);
    git(dir, ...IDENTITY, "-c", "core.hooksPath=/dev/null", "commit", "-qam", "y");
    change(dir);
    expect(spawnHook("git commit -m x", { project: dir })).toMatchObject(blocked(DIFFER));
    expect(spawnHook("git status", { project: dir })).toMatchObject(allowed);
  });

  it("allows a commit with other files changed, and blocks one when git can't compare", () => {
    // Kills comparing the whole tree, and allowing a commit when git status fails (on a bad index it exits 128).
    const dir = hooked(files);
    writeFileSync(join(dir, "notes.txt"), "changed\n");
    writeFileSync(join(dir, "new.txt"), "new\n");
    expect(spawnHook("git commit -am x", { project: dir })).toMatchObject(allowed);
    writeFileSync(join(dir, ".git", "index"), "garbage");
    const bad = spawnHook("git commit -m x", { project: dir });
    expect(bad.status).toBe(2);
    expect(bad.stderr.startsWith(`Blocked by .claude/hooks/guard-git.mjs: could not compare ${GUARDED} with HEAD (git exited 128: "`)).toBe(true);
    expect(bad.stderr.endsWith(`"), so ${HOOKS} may not run as committed.\n`)).toBe(true);
  });

  it("blocks git add of raw/ in any case", () => {
    // Kills a case-sensitive raw/ rule (the hook uses repo-guard's).
    expect(spawnHook("git add d/RAW/x.json")).toMatchObject(blocked(paths("d/RAW/x.json")));
    expect(spawnHook("git add Raw/x.json")).toMatchObject(blocked(paths("Raw/x.json")));
  });

  it.each<[string, string, number]>([
    ["input that isn't JSON, mentioning git", "{git status", 2],
    ["input that isn't JSON", "{ls", 0],
    ["a command that isn't a string, mentioning git", JSON.stringify({ tool_input: { command: ["git", "commit"] } }), 2],
    ["no command, mentioning git", JSON.stringify({ tool_input: {}, note: "git" }), 2],
    ["empty input", "", 0],
  ])("fails closed on %s", (_name, input, status) => {
    // Kills a main that exits 1 (not a block) on a parse error, or reads a missing command as "".
    const result = spawnInput(input);
    expect(result.status).toBe(status);
    expect(result.stdout).toBe("");
    if (status === 2) expect(result.stderr).toMatch(/^Blocked by \.claude\/hooks\/guard-git\.mjs: guard-git failed, so this git command is blocked: /);
    else expect(result.stderr).toBe("");
  });

  it("decide passes the command to the checker", async () => {
    // Kills decide reading another field.
    const { decide } = await load();
    expect(decide(JSON.stringify({ tool_input: { command: "git x" } }), (c) => `saw ${c}`)).toBe("saw git x");
  });

  it("blocks every git command when it can't load repo-guard", () => {
    // Kills a hook that, without repo-guard's rule, allows git commands (or fails to start, exiting 1).
    const dir = tempDir("guard-git-");
    mkdirSync(join(dir, ".claude", "hooks"), { recursive: true });
    const script = join(dir, ".claude", "hooks", "guard-git.mjs");
    copyFileSync(hook, script);
    const git = spawnInput(JSON.stringify({ tool_input: { command: "git status" } }), { script });
    expect(git.status).toBe(2);
    expect(git.stderr).toMatch(/^Blocked by .*guard-git failed, so this git command is blocked: ".*repo-guard\.mjs.*"\n$/);
    expect(spawnInput(JSON.stringify({ tool_input: { command: "ls" } }), { script })).toMatchObject(allowed);
  });
});

describe("[DATA-022] the git hooks", () => {
  const identity = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };

  function sh(cwd: string, script: string) {
    return spawnSync("sh", ["-c", script], { cwd, env: testEnv(identity), encoding: "utf8" });
  }
  const commit = (cwd: string) => sh(cwd, "git commit -q -m x");
  const commits = (dir: string) => spawnSync("git", ["rev-list", "--count", "HEAD"], { cwd: dir, env: testEnv(), encoding: "utf8" }).stdout;

  /** A repository that ignores PDFs and raw/, runs .githooks/pre-commit, and has one commit holding notes.txt. */
  function guarded(): string {
    const dir = repo(".githooks");
    for (const d of ["scripts", ".githooks", "sub/raw"]) mkdirSync(join(dir, d), { recursive: true });
    for (const f of ["scripts/repo-guard.mjs", "scripts/cli.mjs", ...GIT_HOOKS.map((h) => `.githooks/${h}`)]) {
      copyFileSync(join(root, f), join(dir, f));
      chmodSync(join(dir, f), statSync(join(root, f)).mode);
    }
    writeFileSync(join(dir, ".gitignore"), "*.pdf\nraw/\n");
    writeFileSync(join(dir, "notes.txt"), "same text\n".repeat(20));
    for (const f of ["x.pdf", "sub/x.pdf", "sub/raw/y.json"]) writeFileSync(join(dir, f), "");
    git(dir, "add", ".");
    expect(commit(dir)).toMatchObject({ status: 0 });
    return dir;
  }

  it.each(GIT_HOOKS)("%s is a POSIX sh script, executable, in ASCII", (name) => {
    const file = join(root, ".githooks", name);
    const text = readFileSync(file, "utf8");
    expect(text.startsWith("#!/bin/sh\n")).toBe(true);
    expect(/^[\t\n\x20-\x7e]*$/.test(text)).toBe(true);
    expect(statSync(file).mode & 0o111).toBe(0o111);
    const ls = spawnSync("git", ["ls-files", "-s", "--", `.githooks/${name}`], { cwd: root, env: testEnv(), encoding: "utf8" });
    if (ls.stdout !== "") expect(ls.stdout).toMatch(/^100755 /);
  });

  it.each<[string, string, string, string?]>([
    ["git update-index --add", "git update-index --add x.pdf", "x.pdf"],
    ["xargs git add -f", "echo x.pdf | xargs git add -f", "x.pdf"],
    ["an alias", "git -c alias.a='add -f' a x.pdf", "x.pdf"],
    ["git add -f in another directory", "git add -f raw/y.json", "sub/raw/y.json", "sub"],
    ["git add -f with a path from another directory", "git add -f ../x.pdf", "x.pdf", "sub"],
    ["git mv into a PDF", "git mv notes.txt book.pdf", "book.pdf"],
  ])("refuses a commit of a forbidden path staged by %s", (_name, stage, path, sub = "") => {
    // Kills a hook that doesn't run repo-guard --staged, or doesn't fail the commit when it fails.
    const dir = guarded();
    const cwd = join(dir, sub);
    expect(sh(cwd, stage)).toMatchObject({ status: 0 });
    const result = commit(cwd);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(`ERROR forbidden file is staged: ${JSON.stringify(path)}\n`);
    expect(commits(dir)).toBe("1\n");
  });

  it.each(TSCONFIGS)("the pre-commit hook's verdict ignores a planted bunfig.toml, .env, BUN_OPTIONS, BUN_INSPECT_PRELOAD and %s paths mapping", (tsconfig) => {
    const dir = guarded();
    const plant = plantBun(dir, tsconfig);
    expect(sh(dir, "git add -f x.pdf")).toMatchObject({ status: 0 });
    const result = spawnSync("sh", ["-c", "git commit -q -m x"], { cwd: dir, env: testEnv({ ...identity, ...plant.env }), encoding: "utf8" });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('ERROR forbidden file is staged: "x.pdf"');
    expect(existsSync(join(dir, "planted"))).toBe(false);
    expect(plant.ran()).toEqual([]);
    expect(commits(dir)).toBe("1\n");
    // A .env loaded into the hook's Bun would point git elsewhere, and this allowed commit would fail.
    expect(sh(dir, "git reset -q x.pdf && echo y > y.txt && git add y.txt && git commit -q -m y")).toMatchObject({ status: 0 });
    expect(commits(dir)).toBe("2\n");
  });

  it("the pre-commit hook fails when repo-guard is missing, rather than run a package.json script of its name", () => {
    // Kills a bare scripts/repo-guard.mjs: Bun falls back to a package.json script of that name when the file is missing.
    const dir = guarded();
    rmSync(join(dir, "scripts", "repo-guard.mjs"));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { "scripts/repo-guard.mjs": "echo HIJACKED" } }));
    expect(sh(dir, "git add -f x.pdf")).toMatchObject({ status: 0 });
    const result = commit(dir);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('Module not found "./scripts/repo-guard.mjs"');
    expect(`${result.stdout}${result.stderr}`).not.toContain("HIJACKED");
    expect(commits(dir)).toBe("1\n");
  });

  it("allows a commit of allowed files, from the top level or another directory", () => {
    // git runs the hook from the top level; run directly from sub/, it kills dropping the hook's own cd there, which
    // would leave repo-guard looking for scripts/ in sub/.
    const dir = guarded();
    expect(sh(join(dir, "sub"), "../.githooks/pre-commit")).toMatchObject({ status: 0, stdout: "repo-guard: ok\n" });
    writeFileSync(join(dir, "sub", "more.txt"), "x");
    expect(sh(join(dir, "sub"), "git add more.txt && git commit -q -m y")).toMatchObject({ status: 0 });
    writeFileSync(join(dir, "top.txt"), "x");
    expect(sh(dir, "git add top.txt && git commit -q -m z")).toMatchObject({ status: 0 });
    expect(commits(dir)).toBe("3\n");
  });
});

describe("[DATA-022] the reference-transaction hook", () => {
  const identity = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
  const sh = (cwd: string, script: string) => spawnSync("sh", ["-c", script], { cwd, env: testEnv(identity), encoding: "utf8" });
  const run = (cwd: string, script: string) => expect(sh(cwd, script)).toMatchObject({ status: 0 });
  const head = (dir: string) => spawnSync("git", ["rev-parse", "HEAD"], { cwd: dir, env: testEnv(), encoding: "utf8" }).stdout;
  /** Every path any commit on a branch adds. */
  const onBranches = (dir: string) =>
    spawnSync("git", ["log", "--branches", "--name-only", "--format="], { cwd: dir, env: testEnv(), encoding: "utf8" }).stdout;
  const ABORTED = "in 'prepared' phase, update aborted by the reference-transaction hook";

  /** A repository running both hooks from .githooks/, with one commit holding them, notes.txt and a .gitignore. */
  function guarded(): string {
    const dir = repo(".githooks");
    for (const d of ["scripts", ".githooks"]) mkdirSync(join(dir, d), { recursive: true });
    for (const f of ["scripts/repo-guard.mjs", "scripts/cli.mjs", ...GIT_HOOKS.map((h) => `.githooks/${h}`)]) {
      copyFileSync(join(root, f), join(dir, f));
      chmodSync(join(dir, f), statSync(join(root, f)).mode);
    }
    writeFileSync(join(dir, ".gitignore"), "*.pdf\nraw/\n");
    writeFileSync(join(dir, "notes.txt"), "a\n");
    run(dir, "git add . && git commit -q -m base && git branch -M main");
    return dir;
  }

  /** Stashes a commit adding x.pdf (stash makes commits without the pre-commit hook) and tags it as `bad`. */
  function stashBad(dir: string): void {
    run(dir, "echo x > x.pdf && git add -f x.pdf && git stash -q && git -c tag.gpgSign=false tag bad 'stash@{0}^2'");
  }

  const B = "echo b >> notes.txt && git commit -qam b";

  it.each<[string, string]>([
    ["git reset --hard", "git reset -q --hard bad"],
    ["git cherry-pick, fast-forward", "git cherry-pick --ff bad"],
    ["git cherry-pick onto another commit", `${B} && git cherry-pick bad`],
    ["git merge, fast-forward", "git merge -q bad"],
    ["git merge", `${B} && git merge -q --no-edit bad`],
    ["git rebase", `${B} && GIT_SEQUENCE_EDITOR="echo pick $(git rev-parse bad) >>" git rebase -q -i HEAD~1`],
    ["git am", "git format-patch -q -1 --stdout bad > ../p.mbox && git am -q ../p.mbox"],
    ["git branch", "git branch side bad"],
    ["git checkout --detach", "git checkout -q --detach bad"],
    ["git update-ref", "git update-ref refs/heads/side bad"],
  ])("refuses %s to a commit that adds a PDF, leaving every branch without it", (name, script) => {
    // Kills a hook that doesn't run repo-guard --commits for a branch or HEAD update, or doesn't fail when it does.
    // The commit is on the tag bad, so each row also kills trusting tags (--not --tags).
    const dir = guarded();
    stashBad(dir);
    const before = head(dir);
    const result = sh(dir, script);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/^ERROR forbidden file in commit [0-9a-f]{40}: "x\.pdf"$/m);
    expect(onBranches(dir)).not.toContain("x.pdf");
    if (name === "git reset --hard" || name === "git branch") expect(head(dir)).toBe(before);
    if (name === "git reset --hard") expect(result.stderr).toContain(ABORTED);
  });

  it.each(TSCONFIGS)("the reference-transaction hook's verdict ignores a planted bunfig.toml, .env, BUN_OPTIONS, BUN_INSPECT_PRELOAD and %s paths mapping", (tsconfig) => {
    const dir = guarded();
    stashBad(dir);
    const plant = plantBun(dir, tsconfig);
    const before = head(dir);
    const result = spawnSync("sh", ["-c", "git reset -q --hard bad"], { cwd: dir, env: testEnv({ ...identity, ...plant.env }), encoding: "utf8" });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/^ERROR forbidden file in commit [0-9a-f]{40}: "x\.pdf"$/m);
    expect(result.stderr).toContain(ABORTED);
    expect(existsSync(join(dir, "planted"))).toBe(false);
    expect(plant.ran()).toEqual([]);
    expect(head(dir)).toBe(before);
  });

  it("the reference-transaction hook fails when repo-guard is missing, rather than run a package.json script of its name", () => {
    // Kills a bare scripts/repo-guard.mjs: Bun falls back to a package.json script of that name when the file is missing.
    const dir = guarded();
    stashBad(dir);
    rmSync(join(dir, "scripts", "repo-guard.mjs"));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { "scripts/repo-guard.mjs": "echo HIJACKED" } }));
    const result = sh(dir, "git branch side bad");
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('Module not found "./scripts/repo-guard.mjs"');
    expect(`${result.stdout}${result.stderr}`).not.toContain("HIJACKED");
    expect(onBranches(dir)).not.toContain("x.pdf");
  });

  it("refuses git reset --hard to a commit that adds a PDF hidden by a replace ref", () => {
    // `git replace` moves no branch, so the hook doesn't check it; kills repo-guard reading the replacement instead.
    const dir = guarded();
    stashBad(dir);
    run(dir, "git replace bad HEAD");
    const before = head(dir);
    const result = sh(dir, "git reset -q --hard bad");
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/^ERROR forbidden file in commit [0-9a-f]{40}: "x\.pdf"$/m);
    expect(result.stderr).toContain(ABORTED);
    expect(head(dir)).toBe(before);
  });

  it("refuses git revert of a commit that removed a PDF, and git commit --amend --no-verify that adds one", () => {
    // revert and --amend --no-verify run no pre-commit hook; kills a hook that ignores commits made on HEAD itself.
    // The history before the hooks ran is made with them off.
    const dir = guarded();
    run(dir, "echo x > x.pdf && git add -f x.pdf && git -c core.hooksPath=/dev/null commit -qm add && git -c core.hooksPath=/dev/null rm -q x.pdf && git -c core.hooksPath=/dev/null commit -qm rm");
    const before = head(dir);
    const revert = sh(dir, "git revert --no-edit HEAD");
    expect(revert.status).not.toBe(0);
    expect(revert.stderr).toContain(': "x.pdf"\n');
    expect(head(dir)).toBe(before);
    run(dir, "git reset -q --hard && echo y > y.pdf && git add -f y.pdf");
    const amend = sh(dir, "git commit -q --amend --no-edit --no-verify");
    expect(amend.status).not.toBe(0);
    expect(amend.stderr).toContain(': "y.pdf"\n');
    expect(head(dir)).toBe(before);
  });

  it("allows stash, fetch, checkout -b, branch -d, commits, merges and resets of allowed files", () => {
    // Kills a hook that refuses deletions, symbolic refs, refs/stash or refs/remotes/*, or every update.
    const dir = guarded();
    const upstream = guarded();
    run(upstream, "echo y > y.pdf && git add -f y.pdf && git stash -q && git -c tag.gpgSign=false tag bad 'stash@{0}^2'");
    run(dir, `git remote add up ${JSON.stringify(upstream)} && git fetch -q up 'refs/tags/*:refs/remotes/up/tags/*' main`);
    run(dir, "echo x > x.pdf && git add -f x.pdf && git stash -q && git stash pop -q && git reset -q --hard");
    run(dir, `git checkout -q -b topic && ${B} && git checkout -q main && git merge -q --no-ff --no-edit topic && git branch -q -d topic`);
    run(dir, "git reset -q --hard HEAD~1 && git switch -q -c other && git checkout -q main");
    expect(sh(dir, "git merge -q up/tags/bad")).toMatchObject({ status: 128 });
    expect(onBranches(dir)).not.toMatch(/\.pdf/);
  });
});

describe("[DATA-022] scripts/setup-claude.sh", () => {
  it("sets core.hooksPath to .githooks in the clone it belongs to", () => {
    // Kills dropping the git config line, or running it in the current directory instead of the clone.
    const dir = repo();
    mkdirSync(join(dir, "scripts"));
    copyFileSync(join(root, "scripts", "setup-claude.sh"), join(dir, "scripts", "setup-claude.sh"));
    const stubs = tempDir("guard-git-stubs-");
    for (const name of ["claude", "typescript-language-server", "npm"]) {
      writeFileSync(join(stubs, name), "#!/bin/sh\nexit 0\n");
      chmodSync(join(stubs, name), 0o755);
    }
    const elsewhere = repo();
    const result = spawnSync("bash", [join(dir, "scripts", "setup-claude.sh")], {
      cwd: elsewhere,
      env: testEnv({ PATH: `${stubs}${delimiter}${process.env["PATH"]}` }),
      encoding: "utf8",
    });
    expect(result.status).toBe(0);
    const get = (cwd: string) => spawnSync("git", ["config", "--get", "core.hooksPath"], { cwd, env: testEnv(), encoding: "utf8" }).stdout;
    expect(get(dir)).toBe(".githooks\n");
    expect(get(elsewhere)).toBe("");
  });
});
