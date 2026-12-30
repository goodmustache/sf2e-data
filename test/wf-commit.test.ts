// SPDX-License-Identifier: Apache-2.0
// `wf commit` on temporary repositories (GUARD-040).
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { testEnv } from "./helpers/env.ts";
import { root } from "./helpers/repo.ts";
import { removeTempDirs, tempDir } from "./helpers/temp.ts";

vi.setConfig({ testTimeout: 30_000 });

afterAll(removeTempDirs);

const TMPDIR = tempDir("wf-commit-tmp-");

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, env: testEnv(), encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trimEnd();
}

function write(repo: string, file: string, text: string): void {
  mkdirSync(dirname(join(repo, file)), { recursive: true });
  writeFileSync(join(repo, file), text);
}

function commit(repo: string, file: string, text: string, message = file) {
  write(repo, file, text);
  git(repo, "add", "--", file);
  git(repo, "commit", "-qm", message);
  return git(repo, "rev-parse", "HEAD");
}

function hook(repo: string, name: string, body: string): void {
  const file = join(repo, ".git", "hooks", name);
  write(repo, join(".git", "hooks", name), `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
}

/** A hook line that signals the `wf` process, git's parent, and waits for it to be seen. */
const signalWf = (signal: string) =>
  `kill -${signal.slice(3)} $(ps -o ppid= -p $PPID); sleep 1`;

/**
 * Puts a `git` before the real one on PATH: once the file `.git/armed` exists, it runs `body` for each read of HEAD,
 * with the number of the read in `$n`.
 */
function headReadShim(body: string): Record<string, string> {
  const dir = tempDir("wf-commit-shim-");
  const real = spawnSync("sh", ["-c", "command -v git"], {
    env: testEnv(),
    encoding: "utf8",
  }).stdout.trim();
  writeFileSync(
    join(dir, "git"),
    `#!/bin/sh
if [ "$*" = "rev-parse -q --verify HEAD" ] && [ -e .git/armed ]; then
  echo x >> .git/reads
  n=$(($(wc -l < .git/reads)))
  ${body}
fi
exec "${real}" "$@"
`,
  );
  chmodSync(join(dir, "git"), 0o755);
  return { PATH: `${dir}${delimiter}${process.env["PATH"]}` };
}

const worktreeCount = (repo: string) =>
  git(repo, "worktree", "list").split("\n").length;

/** A repository whose `origin/main` is its first commit, on the branch `work`. */
function makeRepo(): string {
  const repo = realpathSync(tempDir("wf-commit-"));
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.name", "t");
  git(repo, "config", "user.email", "t@example.invalid");
  // A commit that asks for a signature fails.
  git(repo, "config", "commit.gpgsign", "true");
  git(repo, "config", "gpg.program", "false");
  const run = (...a: string[]) => git(repo, "-c", "commit.gpgsign=false", ...a);
  write(repo, "base.txt", "base\n");
  write(repo, "gone.txt", "gone\n");
  run("add", ".");
  run("commit", "-qm", "base");
  run("update-ref", "refs/remotes/origin/main", "HEAD");
  run("switch", "-qc", "work");
  git(repo, "config", "commit.gpgsign", "false");
  return repo;
}

/** Turns signing on again, after the fixture's own commits. */
const askSignature = (repo: string) =>
  git(repo, "config", "commit.gpgsign", "true");

function wf(
  repo: string,
  args: string[],
  input = "",
  cwd = repo,
  env: Record<string, string> = {},
) {
  const r = spawnSync(
    process.execPath,
    ["--no-env-file", join(root, "wf.mjs"), "commit", ...args],
    { cwd, input, env: testEnv({ TMPDIR, ...env }), encoding: "utf8" },
  );
  return { status: r.status, signal: r.signal, out: r.stdout + r.stderr };
}

const head = (repo: string) => git(repo, "rev-parse", "HEAD");
const status = (repo: string) =>
  git(repo, "status", "--porcelain", "--untracked-files=all");
const subjects = (repo: string) =>
  git(repo, "log", "--format=%s", "origin/main..HEAD").split("\n");

const GUARD = `import { execFileSync } from "node:child_process";
if (process.argv[2] !== "--staged") process.exit(2);
const staged = execFileSync("git", ["diff", "--cached", "--name-only"], { encoding: "utf8" });
if (staged.includes("forbidden")) {
  console.error("repo-guard: forbidden file is staged");
  process.exit(1);
}
`;

describe("wf commit [GUARD-040]", () => {
  it("[GUARD-040] commits exactly the paths, unsigned, with the message from a file, hooks on", () => {
    const repo = makeRepo();
    askSignature(repo);
    hook(repo, "pre-commit", "touch .git/hooked");
    write(repo, "a.txt", "a\n");
    write(repo, "other.txt", "other\n");
    rmSync(join(repo, "gone.txt"));
    write(repo, ".git/msg", "feat: a\n\nbody\n");
    const r = wf(repo, ["-F", ".git/msg", "a.txt", "gone.txt"]);
    expect(r.out).toContain("guard: skipped (no scripts/repo-guard.mjs)");
    expect(r.out).toContain('"feat: a"');
    expect(r.status).toBe(0);
    expect(git(repo, "log", "-1", "--format=%B")).toBe("feat: a\n\nbody");
    expect(git(repo, "show", "--name-status", "--format=", "HEAD")).toBe(
      "A\ta.txt\nD\tgone.txt",
    );
    expect(status(repo)).toBe("?? other.txt");
    expect(existsSync(join(repo, ".git", "hooked"))).toBe(true);
  });

  it("[GUARD-036] [GUARD-040] takes -F and the paths from the top level, wherever it is run", () => {
    const repo = makeRepo();
    write(repo, "a.txt", "top\n");
    write(repo, "sub/a.txt", "below\n");
    write(repo, "msg.txt", "from the top level\n");
    write(repo, "sub/msg.txt", "from below\n");
    git(repo, "rm", "-q", "gone.txt");
    const r = wf(
      repo,
      ["-F", "msg.txt", "a.txt", "gone.txt"],
      "",
      join(repo, "sub"),
    );
    expect(r.status, r.out).toBe(0);
    expect(subjects(repo)).toEqual(["from the top level"]);
    expect(status(repo)).toBe("?? msg.txt\n?? sub/a.txt\n?? sub/msg.txt");
  });

  it("[GUARD-040] prints the files it committed", () => {
    const repo = makeRepo();
    write(repo, "sub/a.txt", "a\n");
    git(repo, "rm", "-q", "gone.txt");
    const r = wf(repo, ["-F", "-", "sub", "gone.txt"], "two files\n");
    expect(r.status, r.out).toBe(0);
    expect(r.out).toMatch(
      /^commit: .*two files"\n {2}"gone\.txt"\n {2}"sub\/a\.txt"\nlog: /m,
    );
  });

  it.each([
    [20, undefined],
    [23, "  and 3 more"],
  ])("[GUARD-040] prints at most 20 of %i committed files", (count, rest) => {
    const repo = makeRepo();
    for (let i = 0; i < count; i++)
      write(repo, `many/${String(i).padStart(2, "0")}`, "x\n");
    const r = wf(repo, ["-F", "-", "many"], "many files\n");
    expect(r.status, r.out).toBe(0);
    const lines = r.out.split("\n");
    expect(lines.filter((line) => line.startsWith('  "many/'))).toHaveLength(
      20,
    );
    expect(lines.find((line) => line.startsWith("  and "))).toBe(rest);
  });

  it.each([
    ["no paths", ["-F", "-"]],
    ["no message", ["a.txt"]],
    ["both -F and --fixup", ["-F", "-", "--fixup", "HEAD", "a.txt"]],
    ["an unknown option", ["--amend", "a.txt"]],
  ])("[GUARD-040] prints the usage and exits 2 for %s", (_, args) => {
    const r = wf(makeRepo(), args);
    expect(r.status).toBe(2);
    expect(r.out).toContain("usage: wf commit");
  });

  it.each([
    ["main", (repo: string) => git(repo, "switch", "-q", "main")],
    [
      "on main: switch to a branch",
      (repo: string) => {
        git(repo, "switch", "-q", "main");
        git(repo, "tag", "main");
      },
    ],
    [
      "detached",
      (repo: string) => git(repo, "switch", "-q", "--detach", "HEAD"),
    ],
  ])("[GUARD-040] refuses on %s", (word, arrange) => {
    const repo = makeRepo();
    arrange(repo);
    const before = head(repo);
    write(repo, "a.txt", "a\n");
    const r = wf(repo, ["-F", "-", "a.txt"], "m\n");
    expect(r.status).toBe(1);
    expect(r.out).toContain(word);
    expect(head(repo)).toBe(before);
    expect(status(repo)).toBe("?? a.txt");
  });

  it("[GUARD-040] refuses during a merge", () => {
    const repo = makeRepo();
    const tip = commit(repo, "a.txt", "a\n");
    write(repo, ".git/MERGE_HEAD", `${tip}\n`);
    write(repo, "b.txt", "b\n");
    const r = wf(repo, ["-F", "-", "b.txt"], "m\n");
    expect(r.status).toBe(1);
    expect(r.out).toContain("merge is in progress");
    expect(head(repo)).toBe(tip);
  });

  it("[GUARD-040] refuses a path that neither exists nor is a tracked deletion", () => {
    const repo = makeRepo();
    write(repo, "a.txt", "a\n");
    const r = wf(repo, ["-F", "-", "a.txt", "nothing.txt"], "m\n");
    expect(r.status).toBe(1);
    expect(r.out).toContain('"nothing.txt"');
    expect(status(repo)).toBe("?? a.txt");
  });

  it("[GUARD-040] refuses when something else is already staged", () => {
    const repo = makeRepo();
    write(repo, "a.txt", "a\n");
    write(repo, "staged.txt", "s\n");
    git(repo, "add", "staged.txt");
    const r = wf(repo, ["-F", "-", "a.txt"], "m\n");
    expect(r.status).toBe(1);
    expect(r.out).toContain('"staged.txt"');
    expect(status(repo)).toBe("A  staged.txt\n?? a.txt");
  });

  it("[GUARD-040] takes a path literally, not as a pattern", () => {
    const repo = makeRepo();
    write(repo, "*", "star\n");
    write(repo, "a.txt", "a\n");
    const r = wf(repo, ["-F", "-", "*"], "m\n");
    expect(r.status, r.out).toBe(0);
    expect(status(repo)).toBe("?? a.txt");
  });

  it("[GUARD-040] refuses a staged file that only a pattern would match", () => {
    const repo = makeRepo();
    write(repo, "*", "star\n");
    write(repo, "a.txt", "a\n");
    git(repo, "add", "a.txt");
    const r = wf(repo, ["-F", "-", "*"], "m\n");
    expect(r.status).toBe(1);
    expect(r.out).toContain('"a.txt"');
    expect(status(repo)).toBe("A  a.txt\n?? *");
  });

  it("[GUARD-040] refuses when the paths hold no change", () => {
    const repo = makeRepo();
    const r = wf(repo, ["-F", "-", "base.txt"], "m\n");
    expect(r.status).toBe(1);
    expect(r.out).toContain("nothing to commit");
  });

  it("[GUARD-040] runs the guard on the staged files and leaves the index as it was when it fails", () => {
    const repo = makeRepo();
    commit(repo, "scripts/repo-guard.mjs", GUARD);
    const before = head(repo);
    write(repo, "forbidden.txt", "x\n");
    write(repo, "kept.txt", "k\n");
    git(repo, "add", "kept.txt");
    const r = wf(repo, ["-F", "-", "forbidden.txt", "kept.txt"], "m\n");
    expect(r.status).toBe(1);
    expect(r.out).toContain("guard: failed");
    expect(r.out).toContain("forbidden file is staged");
    expect(head(repo)).toBe(before);
    expect(status(repo)).toBe("A  kept.txt\n?? forbidden.txt");
    const log = /^log: (.+)$/m.exec(r.out)?.[1] ?? "";
    expect(readFileSync(log, "utf8")).toContain("forbidden file is staged");
    const ok = wf(repo, ["-F", "-", "kept.txt"], "m\n");
    expect(ok.status, ok.out).toBe(0);
    expect(ok.out).toContain("guard: ok");
  });

  it("[GUARD-040] leaves the index as it was when a hook refuses the commit", () => {
    const repo = makeRepo();
    hook(repo, "commit-msg", "echo no-thanks >&2; exit 1");
    write(repo, "a.txt", "a\n");
    const before = head(repo);
    const r = wf(repo, ["-F", "-", "a.txt"], "m\n");
    expect(r.status).toBe(1);
    expect(r.out).toContain("no-thanks");
    expect(head(repo)).toBe(before);
    expect(status(repo)).toBe("?? a.txt");
  });
});

describe("wf commit --fixup [GUARD-040]", () => {
  it("[GUARD-040] folds the paths into the target and reports the tree, the log and the status", () => {
    const repo = makeRepo();
    const below = commit(repo, "one.txt", "1\n", "one");
    const target = commit(repo, "two.txt", "2\n", "two");
    commit(repo, "three.txt", "3\n", "three");
    askSignature(repo);
    write(repo, "two.txt", "2 fixed\n");
    write(repo, "untracked.txt", "u\n");
    const r = wf(repo, ["--fixup", target.slice(0, 8), "two.txt"]);
    expect(r.status, r.out).toBe(0);
    expect(subjects(repo)).toEqual(["three", "two", "one"]);
    expect(git(repo, "show", "HEAD~1:two.txt")).toBe("2 fixed");
    expect(git(repo, "rev-parse", "HEAD~2")).toBe(below);
    expect(r.out).toContain("tree: the same as before the rebase");
    expect(r.out).toContain('"three"');
    expect(r.out).toContain('?? "untracked.txt"');
  });

  it("[GUARD-040] refuses a target that is not in origin/main..HEAD", () => {
    const repo = makeRepo();
    commit(repo, "one.txt", "1\n");
    write(repo, "one.txt", "2\n");
    for (const sha of ["origin/main", "nonsense", "--all"]) {
      const r = wf(repo, [`--fixup=${sha}`, "one.txt"]);
      expect(r.status, sha).toBe(1);
      expect(r.out, sha).toContain("origin/main..HEAD");
    }
    expect(status(repo)).toBe(" M one.txt");
  });

  it("[GUARD-040] takes no tag named origin/main for the remote's main", () => {
    const repo = makeRepo();
    const one = commit(repo, "one.txt", "1\n", "one");
    git(repo, "tag", "origin/main");
    write(repo, "one.txt", "2\n");
    const r = wf(repo, ["--fixup", one, "one.txt"]);
    expect(r.status, r.out).toBe(0);
  });

  it("[GUARD-040] refuses a target that is itself a fixup", () => {
    const repo = makeRepo();
    commit(repo, "one.txt", "1\n", "one");
    const fix = commit(repo, "two.txt", "2\n", "fixup! one");
    write(repo, "two.txt", "3\n");
    const r = wf(repo, ["--fixup", fix, "two.txt"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("is itself a fixup");
    expect(head(repo)).toBe(fix);
  });

  it("[GUARD-040] refuses a target at or below a subtree merge, and takes one above it", () => {
    const repo = makeRepo();
    const below = commit(repo, "one.txt", "1\n", "one");
    git(repo, "switch", "-q", "--orphan", "tool");
    commit(repo, "tool.txt", "t\n", "squash\n\ngit-subtree-dir: tool");
    git(repo, "switch", "-q", "work");
    git(repo, "merge", "-q", "--allow-unrelated-histories", "--no-ff", "tool");
    const merge = head(repo);
    const above = commit(repo, "two.txt", "2\n", "two");
    write(repo, "two.txt", "2 fixed\n");
    for (const sha of [below, merge, "tool"]) {
      const r = wf(repo, ["--fixup", sha, "two.txt"]);
      expect(r.status, sha).toBe(1);
      expect(r.out, sha).toContain(`the merge ${merge.slice(0, 7)}`);
    }
    expect(head(repo)).toBe(above);
    expect(status(repo)).toBe(" M two.txt");
    const ok = wf(repo, ["--fixup", above, "two.txt"]);
    expect(ok.status, ok.out).toBe(0);
    expect(git(repo, "rev-parse", "HEAD^")).toBe(merge);
  });

  it("[GUARD-040] folds in beside another modified file, which it leaves as it was", () => {
    const repo = makeRepo();
    const target = commit(repo, "one.txt", "1\n", "one");
    write(repo, "one.txt", "2\n");
    write(repo, "base.txt", "changed\n");
    utimesSync(join(repo, "base.txt"), 1_700_000_000, 1_700_000_000);
    const written = statSync(join(repo, "base.txt")).mtimeMs;
    const r = wf(repo, ["--fixup", target, "one.txt"]);
    expect(r.status, r.out).toBe(0);
    expect(subjects(repo)).toEqual(["one"]);
    expect(git(repo, "show", "HEAD:one.txt")).toBe("2");
    expect(r.out).toContain('\n   M "base.txt"\n');
    expect(readFileSync(join(repo, "base.txt"), "utf8")).toBe("changed\n");
    expect(statSync(join(repo, "base.txt")).mtimeMs).toBe(written);
    expect(status(repo)).toBe(" M base.txt");
  });

  it("[GUARD-040] makes two fixups in a row, each beside a change to the other's file", () => {
    const repo = makeRepo();
    const one = commit(repo, "one.txt", "1\n", "one");
    commit(repo, "two.txt", "2\n", "two");
    write(repo, "one.txt", "1 fixed\n");
    write(repo, "two.txt", "2 fixed\n");
    const first = wf(repo, ["--fixup", one, "one.txt"]);
    expect(first.status, first.out).toBe(0);
    write(repo, "one.txt", "1 again\n");
    const second = wf(repo, ["--fixup", head(repo), "two.txt"]);
    expect(second.status, second.out).toBe(0);
    expect(subjects(repo)).toEqual(["two", "one"]);
    expect(git(repo, "show", "HEAD~1:one.txt")).toBe("1 fixed");
    expect(git(repo, "show", "HEAD:two.txt")).toBe("2 fixed");
    expect(readFileSync(join(repo, "one.txt"), "utf8")).toBe("1 again\n");
    expect(status(repo)).toBe(" M one.txt");
  });

  it("[GUARD-040] leaves an unstaged deletion of another file", () => {
    const repo = makeRepo();
    const target = commit(repo, "one.txt", "1\n", "one");
    write(repo, "one.txt", "2\n");
    rmSync(join(repo, "gone.txt"));
    const r = wf(repo, ["--fixup", target, "one.txt"]);
    expect(r.status, r.out).toBe(0);
    expect(subjects(repo)).toEqual(["one"]);
    expect(existsSync(join(repo, "gone.txt"))).toBe(false);
    expect(status(repo)).toBe(" D gone.txt");
  });

  it("[GUARD-040] refuses a fixup when something else is already staged", () => {
    const repo = makeRepo();
    const target = commit(repo, "one.txt", "1\n", "one");
    write(repo, "one.txt", "2\n");
    write(repo, "staged.txt", "s\n");
    git(repo, "add", "staged.txt");
    const r = wf(repo, ["--fixup", target, "one.txt"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain('already staged: "staged.txt"');
    expect(head(repo)).toBe(target);
    expect(status(repo)).toBe(" M one.txt\nA  staged.txt");
  });

  it("[GUARD-040] puts the index back with its time, so git still sees an edit as old as the index", () => {
    const repo = makeRepo();
    // Git compares the content of a file only when it is no older than the index.
    const time = 1_700_000_000;
    git(repo, "config", "core.trustctime", "false");
    write(repo, "one.txt", "1\n");
    utimesSync(join(repo, "one.txt"), time, time);
    git(repo, "add", "one.txt");
    git(repo, "commit", "-qm", "one");
    write(repo, "one.txt", "2\n");
    utimesSync(join(repo, "one.txt"), time, time);
    utimesSync(join(repo, ".git", "index"), time, time);
    hook(repo, "pre-commit", "exit 1");
    const r = wf(repo, ["--fixup", "HEAD", "one.txt"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("refused: nothing committed");
    expect(status(repo)).toBe(" M one.txt");
  });

  it("[GUARD-040] aborts a conflicting rebase, keeps the fixup commit and names the files", () => {
    const repo = makeRepo();
    const target = commit(repo, "one.txt", "a\n", "one");
    commit(repo, "one.txt", "b\n", "two");
    write(repo, "one.txt", "c\n");
    const r = wf(repo, ["--fixup", target, "one.txt"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain('conflict: "one.txt"');
    expect(subjects(repo)).toEqual(["fixup! one", "two", "one"]);
    expect(git(repo, "symbolic-ref", "--short", "HEAD")).toBe("work");
    expect(existsSync(join(repo, ".git", "rebase-merge"))).toBe(false);
    expect(status(repo)).toBe("");
    expect(worktreeCount(repo)).toBe(1);
  });

  it("[GUARD-040] exits 1 when the tree differs from the one before the rebase", () => {
    const repo = makeRepo();
    const target = commit(repo, "one.txt", "1\n", "one");
    hook(
      repo,
      "post-rewrite",
      "echo x > extra && git add extra && git commit -qm extra",
    );
    write(repo, "one.txt", "2\n");
    const r = wf(repo, ["--fixup", target, "one.txt"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("tree: DIFFERS");
    expect(subjects(repo)).toEqual(["fixup! one", "one"]);
    expect(status(repo)).toBe("");
    expect(worktreeCount(repo)).toBe(1);
  });

  it("[GUARD-040] leaves ignored files alone that the rebased commits add and untrack", () => {
    const repo = makeRepo();
    const target = commit(repo, "one.txt", "1\n", "one");
    write(repo, ".git/info/exclude", "raw/\n");
    write(repo, "raw/key", "committed\n");
    git(repo, "add", "-f", "--", "raw/key");
    git(repo, "commit", "-qm", "add key");
    git(repo, "rm", "-q", "--cached", "raw/key");
    git(repo, "commit", "-qm", "untrack key");
    write(repo, "raw/key", "local\n");
    write(repo, "one.txt", "2\n");
    const written = statSync(join(repo, "one.txt")).mtimeMs;
    const r = wf(repo, ["--fixup", target, "one.txt"]);
    expect(r.status, r.out).toBe(0);
    expect(readFileSync(join(repo, "raw/key"), "utf8")).toBe("local\n");
    expect(statSync(join(repo, "one.txt")).mtimeMs).toBe(written);
    expect(subjects(repo)).toEqual(["untrack key", "add key", "one"]);
    expect(git(repo, "symbolic-ref", "--short", "HEAD")).toBe("work");
    expect(status(repo)).toBe("");
    expect(worktreeCount(repo)).toBe(1);
  });

  it("[GUARD-040] leaves the branch when it moved during the rebase", () => {
    const repo = makeRepo();
    const target = commit(repo, "one.txt", "1\n", "one");
    hook(
      repo,
      "post-rewrite",
      "git update-ref refs/heads/work refs/remotes/origin/main",
    );
    write(repo, "one.txt", "2\n");
    const r = wf(repo, ["--fixup", target, "one.txt"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("the branch is not moved");
    expect(head(repo)).toBe(git(repo, "rev-parse", "origin/main"));
  });

  it("[GUARD-040] moves the branch with the git hooks on", () => {
    const repo = makeRepo();
    const target = commit(repo, "one.txt", "1\n", "one");
    hook(
      repo,
      "post-rewrite",
      'touch "$(git rev-parse --git-common-dir)/done"',
    );
    hook(
      repo,
      "reference-transaction",
      '[ "$1" = prepared ] && [ -e "$(git rev-parse --git-common-dir)/done" ] && grep -q refs/heads/work && exit 1\nexit 0',
    );
    write(repo, "one.txt", "2\n");
    const r = wf(repo, ["--fixup", target, "one.txt"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("the branch is not moved");
    expect(subjects(repo)).toEqual(["fixup! one", "one"]);
    expect(worktreeCount(repo)).toBe(1);
  });

  it.each(["SIGINT", "SIGTERM", "SIGHUP"])(
    "[GUARD-040] removes the temporary worktree on %s",
    (signal) => {
      const repo = makeRepo();
      const target = commit(repo, "one.txt", "1\n", "one");
      hook(repo, "post-rewrite", signalWf(signal));
      write(repo, "one.txt", "2\n");
      const r = wf(repo, ["--fixup", target, "one.txt"]);
      expect(r.signal, r.out).toBe(signal);
      expect(subjects(repo)).toEqual(["fixup! one", "one"]);
      expect(worktreeCount(repo)).toBe(1);
    },
  );

  it.each(["SIGINT", "SIGTERM", "SIGHUP"])(
    "[GUARD-040] puts the index back when %s stops the commit",
    (signal) => {
      const repo = makeRepo();
      hook(repo, "pre-commit", `${signalWf(signal)}\nexit 1`);
      write(repo, "a.txt", "a\n");
      const r = wf(repo, ["-F", "-", "a.txt"], "a\n");
      expect(r.signal, r.out).toBe(signal);
      expect(status(repo)).toBe("?? a.txt");
    },
  );

  it.each(["SIGINT", "SIGTERM", "SIGHUP"])(
    "[GUARD-040] keeps the index of a commit that was made before %s stopped git",
    (signal) => {
      const repo = makeRepo();
      hook(repo, "post-commit", signalWf(signal));
      write(repo, "a.txt", "a\n");
      const r = wf(repo, ["-F", "-", "a.txt"], "add a\n");
      expect(r.signal, r.out).toBe(signal);
      expect(subjects(repo)).toEqual(["add a"]);
      expect(status(repo)).toBe("");
      expect(r.out).not.toContain("nothing committed");
    },
  );

  it.each(["SIGINT", "SIGTERM", "SIGHUP"])(
    "[GUARD-040] commits nothing after %s in the guard step",
    (signal) => {
      const repo = makeRepo();
      // A guard that signals wf, then passes.
      commit(
        repo,
        "scripts/repo-guard.mjs",
        `process.kill(process.ppid, "${signal}");\nawait new Promise((r) => setTimeout(r, 1000));\n`,
      );
      const head = git(repo, "rev-parse", "HEAD");
      write(repo, "a.txt", "a\n");
      const r = wf(repo, ["-F", "-", "a.txt"], "a\n");
      expect(r.signal, r.out).toBe(signal);
      expect(git(repo, "rev-parse", "HEAD")).toBe(head);
      expect(status(repo)).toBe("?? a.txt");
    },
  );

  it("[GUARD-040] puts the index back after a refused commit when a signal stops the last read of HEAD", () => {
    const repo = makeRepo();
    hook(repo, "pre-commit", "touch .git/armed; exit 1");
    write(repo, "a.txt", "a\n");
    const env = headReadShim(`[ $n = 2 ] && { kill -INT $PPID; sleep 5; }`);
    const r = wf(repo, ["-F", "-", "a.txt"], "a\n", repo, env);
    expect(r.signal, r.out).toBe("SIGINT");
    expect(status(repo)).toBe("?? a.txt");
  });

  it("[GUARD-040] leaves the index and says so when HEAD cannot be read", () => {
    const repo = makeRepo();
    hook(repo, "pre-commit", "touch .git/armed; exit 1");
    write(repo, "a.txt", "a\n");
    const env = headReadShim("exit 128");
    const r = wf(repo, ["-F", "-", "a.txt"], "a\n", repo, env);
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain(
      "refused: git commit failed and HEAD cannot be read",
    );
    expect(r.out).toContain("the index is left as it is");
    expect(status(repo)).toBe("A  a.txt");
    // Three tries after the commit step, three before the index would be put back.
    expect(readFileSync(join(repo, ".git", "reads"), "utf8")).toBe(
      "x\n".repeat(6),
    );
  });

  it("[GUARD-040] puts the index back on a branch with no commits", () => {
    const repo = makeRepo();
    git(repo, "switch", "-q", "--orphan", "empty");
    hook(repo, "pre-commit", "exit 1");
    write(repo, "a.txt", "a\n");
    const r = wf(repo, ["-F", "-", "a.txt"], "a\n");
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain("refused: nothing committed");
    expect(status(repo)).toBe("?? a.txt");
  });
});
