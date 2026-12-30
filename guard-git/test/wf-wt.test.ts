// SPDX-License-Identifier: Apache-2.0
// `wf wt` on a temporary workspace, with stub `gh` and `bun` (GUARD-041).
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { testEnv } from "./helpers/env.ts";
import { root } from "./helpers/repo.ts";
import { removeTempDirs, tempDir } from "./helpers/temp.ts";

vi.setConfig({ testTimeout: 30_000 });

afterAll(removeTempDirs);

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, env: testEnv(), encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trimEnd();
}

function write(dir: string, file: string, text: string): void {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
}

function commit(dir: string, file: string, text = `${file}\n`) {
  write(dir, file, text);
  git(dir, "add", "-f", "--", file);
  git(dir, "commit", "-qm", file);
}

/** A workspace with the repositories `alpha` and `beta`, each with a bare origin, and a directory of stubs. */
function makeWorkspace() {
  const base = realpathSync(tempDir("wf-wt-"));
  const ws = join(base, "ws");
  const bin = join(base, "bin");
  mkdirSync(join(ws, "notes"), { recursive: true });
  for (const name of ["alpha", "beta"]) {
    const origin = join(base, `${name}.git`);
    git(base, "init", "-q", "--bare", "-b", "main", origin);
    git(base, "clone", "-q", origin, join(ws, name));
    const repo = join(ws, name);
    git(repo, "config", "user.name", "t");
    git(repo, "config", "user.email", "t@example.invalid");
    write(repo, ".gitignore", "node_modules/\nbuild/\nraw/\n*.log\n");
    write(repo, "package.json", "{}\n");
    if (name === "beta")
      write(repo, "scripts/setup-claude.sh", "touch setup-ran\n");
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "base");
    git(repo, "push", "-q", "origin", "HEAD:main");
  }
  const stub = (name: string, body: string) => {
    write(bin, name, `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  stub("bun", `echo "$PWD $*" >> '${base}/bun.log'`);
  stub("gh", `echo "$PWD $*" >> '${base}/gh.log'\ncat '${base}/gh.json'`);
  writeFileSync(join(base, "gh.json"), "[]");
  writeFileSync(join(base, "bun.log"), "");
  const env = testEnv({
    PATH: `${bin}${delimiter}${process.env["PATH"] ?? ""}`,
    TMPDIR: base,
  });
  const wf = (args: string[], cwd = join(ws, "alpha")) => {
    const r = spawnSync(
      process.execPath,
      ["--no-env-file", join(root, "wf.mjs"), "wt", ...args],
      { cwd, env, encoding: "utf8" },
    );
    return { status: r.status, out: r.stdout + r.stderr };
  };
  const tree = (repo: string, slug: string) =>
    join(ws, "worktrees", `${repo}-${slug}`);
  return { base, ws, wf, tree, stub };
}

/** A workspace with the worktrees of `slug` made in both repositories. */
function withTrees(slug = "s1") {
  const w = makeWorkspace();
  const r = w.wf(["new", slug]);
  if (r.status !== 0) throw new Error(r.out);
  return w;
}

const hasBranch = (repo: string, name: string) =>
  git(repo, "branch", "--list", name) !== "";

describe("wf wt [GUARD-041]", () => {
  it.each([
    [[]],
    [["nope"]],
    [["new"]],
    [["rm"]],
    [["new", "a/b"]],
    [["rm", ".."]],
    [["status", "a", "b"]],
    [["new", "s", "--discard-ignored"]],
    [["new", "s", "--discard-commits"]],
    [["status", "--discard-commits"]],
    [["rm", "s", "--force"]],
  ])("[GUARD-041] prints the usage and exits 2 for %j", (args) => {
    const r = makeWorkspace().wf(args);
    expect(r.status).toBe(2);
    expect(r.out).toContain("usage: wf wt");
  });
});

describe("wf wt new [GUARD-041]", () => {
  it("[GUARD-041] adds a worktree from the fetched origin/main in each repository and installs", () => {
    const w = makeWorkspace();
    // origin/main moves on after the clone.
    const other = join(w.base, "other");
    git(w.base, "clone", "-q", join(w.base, "alpha.git"), other);
    git(other, "config", "user.name", "t");
    git(other, "config", "user.email", "t@example.invalid");
    commit(other, "new.txt");
    git(other, "push", "-q", "origin", "main");
    const r = w.wf(["new", "s1"]);
    expect(r.status, r.out).toBe(0);
    for (const repo of ["alpha", "beta"]) {
      const dir = w.tree(repo, "s1");
      expect(git(dir, "symbolic-ref", "--short", "HEAD")).toBe("s1");
      expect(r.out).toContain(dir);
      expect(readFileSync(join(w.base, "bun.log"), "utf8")).toContain(
        `${dir} install --frozen-lockfile\n`,
      );
    }
    expect(existsSync(join(w.tree("alpha", "s1"), "new.txt"))).toBe(true);
    // No upstream, so a bare push can't target main.
    expect(
      git(
        w.tree("alpha", "s1"),
        "for-each-ref",
        "--format=%(upstream)",
        "refs/heads/s1",
      ),
    ).toBe("");
  });

  it("[GUARD-041] never runs the setup script, and prints it while the hooks are not set", () => {
    const w = makeWorkspace();
    const r = w.wf(["new", "s1", "beta"]);
    expect(r.status, r.out).toBe(0);
    const dir = w.tree("beta", "s1");
    expect(existsSync(join(dir, "setup-ran"))).toBe(false);
    expect(r.out).toContain(`bash ${dir}/scripts/setup-claude.sh`);
    expect(existsSync(w.tree("alpha", "s1"))).toBe(false);
    git(join(w.ws, "beta"), "config", "core.hooksPath", "guard-git/githooks");
    const set = w.wf(["new", "s2", "beta"]);
    expect(set.status, set.out).toBe(0);
    expect(set.out).toContain("setup: not run, core.hooksPath is already set");
  });

  it("[GUARD-041] works from inside a linked worktree", () => {
    const w = withTrees("s1");
    const r = w.wf(["new", "s2", "beta"], w.tree("alpha", "s1"));
    expect(r.status, r.out).toBe(0);
    expect(existsSync(w.tree("beta", "s2"))).toBe(true);
  });

  it("[GUARD-041] ignores what is not a directory beside the repositories", () => {
    const w = makeWorkspace();
    write(w.ws, ".DS_Store", "x");
    symlinkSync(join(w.base, "nowhere"), join(w.ws, "dangling"));
    const r = w.wf(["new", "s1"]);
    expect(r.status, r.out).toBe(0);
    for (const args of [["status"], ["rm", "s1"]]) {
      const after = w.wf(args);
      expect(after.status, after.out).toBe(0);
    }
  });

  it("[GUARD-041] starts from the remote's main when a branch is named origin/main", () => {
    const w = makeWorkspace();
    const alpha = join(w.ws, "alpha");
    const base = git(alpha, "rev-parse", "HEAD");
    commit(alpha, "local.txt");
    git(alpha, "branch", "origin/main");
    const r = w.wf(["new", "s1"]);
    expect(r.status, r.out).toBe(0);
    expect(git(w.tree("alpha", "s1"), "rev-parse", "HEAD")).toBe(base);
    const removed = w.wf(["rm", "s1"]);
    expect(removed.status, removed.out).toBe(0);
    expect(hasBranch(alpha, "s1"), removed.out).toBe(false);
  });

  it("[GUARD-041] takes no tag named origin/main for the remote's main", () => {
    const w = withTrees("s1");
    const dir = w.tree("alpha", "s1");
    commit(dir, "one.txt");
    git(dir, "tag", "origin/main");
    expect(w.wf(["status"]).out).toMatch(
      /alpha-s1 "s1" \w{7} ahead 1, behind 0/,
    );
    const r = w.wf(["rm", "s1"]);
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain("is not in origin/main");
    expect(existsSync(dir)).toBe(true);
  });

  it.each(["branch", "directory"])(
    "[GUARD-041] creates nothing in any repository when one has the %s",
    (kind) => {
      const w = makeWorkspace();
      if (kind === "branch") git(join(w.ws, "beta"), "branch", "s1");
      else mkdirSync(w.tree("beta", "s1"), { recursive: true });
      const r = w.wf(["new", "s1"]);
      expect(r.status).toBe(1);
      expect(r.out).toContain(`beta: refused: the ${kind}`);
      expect(existsSync(w.tree("alpha", "s1"))).toBe(false);
      expect(hasBranch(join(w.ws, "alpha"), "s1")).toBe(false);
    },
  );

  it("[GUARD-041] creates nothing when one repository has no origin/main", () => {
    const w = makeWorkspace();
    git(join(w.base, "beta.git"), "symbolic-ref", "HEAD", "refs/heads/other");
    git(join(w.base, "beta.git"), "branch", "-m", "main", "trunk");
    git(join(w.ws, "beta"), "update-ref", "-d", "refs/remotes/origin/main");
    const r = w.wf(["new", "s1"]);
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain("beta: refused: there is no origin/main");
    expect(existsSync(w.tree("alpha", "s1"))).toBe(false);
    expect(hasBranch(join(w.ws, "alpha"), "s1")).toBe(false);
  });

  it.each(["s1/x", "S1"])(
    "[GUARD-041] creates nothing when the branch %s blocks the name",
    (branch) => {
      const w = makeWorkspace();
      git(join(w.ws, "beta"), "branch", branch);
      git(join(w.ws, "beta"), "pack-refs", "--all");
      const r = w.wf(["new", "s1"]);
      expect(r.status).toBe(1);
      expect(r.out).toContain(`beta: refused: the branch "${branch}"`);
      expect(r.out).toContain("nothing created");
      expect(existsSync(w.tree("alpha", "s1"))).toBe(false);
      expect(hasBranch(join(w.ws, "alpha"), "s1")).toBe(false);
    },
  );

  it("[GUARD-041] refuses an unknown repository", () => {
    const w = makeWorkspace();
    const r = w.wf(["new", "s1", "alpha", "notes"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain('no repository "notes"');
    expect(existsSync(w.tree("alpha", "s1"))).toBe(false);
  });

  it("[GUARD-041] exits 1 and says so when the install fails, after trying every repository", () => {
    const w = makeWorkspace();
    w.stub("bun", "echo broken-lock >&2; exit 1");
    const r = w.wf(["new", "s1"]);
    expect(r.status).toBe(1);
    expect(r.out.match(/install: failed/g)).toHaveLength(2);
    expect(r.out).toContain("broken-lock");
    expect(existsSync(w.tree("beta", "s1"))).toBe(true);
  });
});

describe("wf wt status [GUARD-041]", () => {
  it("[GUARD-041] shows each checkout's branch, distance, changes and unsigned commits", () => {
    const w = withTrees("s1");
    const dir = w.tree("alpha", "s1");
    commit(dir, "one.txt");
    // A commit with a signature header counts as signed.
    const tip = git(dir, "cat-file", "commit", "HEAD");
    const signed = tip.replace(
      /^(committer .*)$/m,
      "$1\ngpgsig -----BEGIN SSH SIGNATURE-----\n x\n -----END SSH SIGNATURE-----",
    );
    write(w.base, "signed", `${signed}\n`);
    const sha = git(
      dir,
      "hash-object",
      "-t",
      "commit",
      "-w",
      join(w.base, "signed"),
    );
    git(dir, "update-ref", "HEAD", sha);
    commit(dir, "two.txt", "gpgsig in the text\n");
    write(dir, "three.txt", "3\n");
    write(dir, "four.txt", "4\n");
    const r = w.wf(["status"]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain(
      `alpha-s1 "s1" ${git(dir, "rev-parse", "--short=7", "HEAD")} ahead 2, behind 0, changed 2, unsigned 1\n`,
    );
    expect(r.out).toMatch(
      /^alpha "main" \w{7} ahead 0, behind 0, changed 0, unsigned 0$/m,
    );
    expect(r.out).toContain("beta-s1 ");
    expect(existsSync(join(w.base, "gh.log"))).toBe(false);

    const one = w.wf(["status", "s1"]);
    expect(one.out).toContain("alpha-s1 ");
    expect(one.out).not.toMatch(/^alpha /m);
  });

  it("[GUARD-041] lists open pull requests with their checks under --prs", () => {
    const w = withTrees("s1");
    writeFileSync(
      join(w.base, "gh.json"),
      JSON.stringify([
        {
          number: 7,
          headRefName: "s1",
          statusCheckRollup: [
            { status: "COMPLETED", conclusion: "SUCCESS" },
            { status: "COMPLETED", conclusion: "SKIPPED" },
            { status: "COMPLETED", conclusion: "FAILURE" },
            { status: "IN_PROGRESS", conclusion: "" },
            { state: "PENDING" },
            { state: "SUCCESS" },
          ],
        },
        { number: 8, headRefName: "x\n::error", statusCheckRollup: [] },
      ]),
    );
    const r = w.wf(["status", "--prs"]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain('  #7 "s1" checks: 3 ok, 1 failed, 2 pending\n');
    expect(r.out).toContain('  #8 "x\\n::error" checks: none\n');
    expect(w.wf(["status", "s1", "--prs"]).out).not.toContain("#8");
  });

  it("[GUARD-041] exits 1 when gh fails", () => {
    const w = makeWorkspace();
    w.stub("gh", "echo no-auth >&2; exit 4");
    const r = w.wf(["status", "--prs"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("pull requests: unavailable");
    expect(r.out).toContain("no-auth");
  });
});

describe("wf wt rm [GUARD-041]", () => {
  it("[GUARD-041] removes merged, clean worktrees and their local branches only", () => {
    const w = withTrees("s1");
    const dir = w.tree("alpha", "s1");
    const alpha = join(w.ws, "alpha");
    commit(dir, "one.txt");
    // Merged on the origin, while the main checkout's main stays behind.
    git(dir, "push", "-q", "origin", "s1", "s1:main");
    write(dir, "node_modules/a/index.js", "");
    write(dir, "build/out.js", "");
    symlinkSync(w.base, join(dir, "node_modules", "link"));
    const r = w.wf(["rm", "s1"]);
    expect(r.status, r.out).toBe(0);
    for (const repo of ["alpha", "beta"]) {
      expect(existsSync(w.tree(repo, "s1"))).toBe(false);
      expect(hasBranch(join(w.ws, repo), "s1")).toBe(false);
    }
    expect(git(join(w.base, "alpha.git"), "branch", "--list", "s1")).not.toBe(
      "",
    );
    expect(git(alpha, "symbolic-ref", "--short", "HEAD")).toBe("main");
  });

  it.each([
    ["has uncommitted changes", (dir: string) => write(dir, "new.txt", "n\n")],
    ["is not in origin/main", (dir: string) => commit(dir, "one.txt")],
    ["is locked", (dir: string) => git(dir, "worktree", "lock", ".")],
  ])("[GUARD-041] removes nothing when one worktree %s", (reason, arrange) => {
    const w = withTrees("s1");
    arrange(w.tree("beta", "s1"));
    const r = w.wf(["rm", "s1"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("beta: refused");
    expect(r.out).toContain(reason);
    for (const repo of ["alpha", "beta"])
      expect(existsSync(w.tree(repo, "s1")), repo).toBe(true);
  });

  it("[GUARD-041] lists ignored files and refuses without --discard-ignored", () => {
    const w = withTrees("s1");
    const dir = w.tree("beta", "s1");
    write(dir, "raw/book.txt", "x");
    write(dir, "review.log", "x");
    write(dir, "build", "not a directory, and not ignored by name");
    appendFileSync(join(w.ws, "beta", ".git", "info", "exclude"), "/build\n");
    const r = w.wf(["rm", "s1"]);
    expect(r.status).toBe(1);
    for (const file of ["raw/book.txt", "review.log", "build"])
      expect(r.out).toContain(`ignored: "${file}"`);
    expect(existsSync(w.tree("alpha", "s1"))).toBe(true);
    const ok = w.wf(["rm", "s1", "--discard-ignored"]);
    expect(ok.status, ok.out).toBe(0);
    expect(existsSync(dir)).toBe(false);
  });

  it("[GUARD-041] shortens a long list of ignored files", () => {
    const w = withTrees("s1");
    for (let i = 0; i < 25; i++) write(w.tree("alpha", "s1"), `${i}.log`, "");
    const r = w.wf(["rm", "s1"]);
    expect(r.out.match(/ignored: "/g)).toHaveLength(20);
    expect(r.out).toContain("and 5 more");
  });

  it("[GUARD-041] refuses a rebase stopped with an autostash", () => {
    const w = withTrees("s1");
    const dir = w.tree("alpha", "s1");
    appendFileSync(join(dir, "package.json"), "\n");
    git(
      dir,
      "-c",
      "sequence.editor=echo break >",
      "rebase",
      "-i",
      "--autostash",
      "origin/main",
    );
    expect(git(dir, "status", "--porcelain")).toBe("");
    const r = w.wf(["rm", "s1"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("rebase-merge is in progress");
    expect(existsSync(dir)).toBe(true);
    expect(existsSync(w.tree("beta", "s1"))).toBe(true);
  });

  it.each([
    "rebase-merge",
    "rebase-apply",
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "BISECT_LOG",
    "BISECT_START",
    "sequencer",
    "NOTES_MERGE_WORKTREE",
  ])("[GUARD-041] refuses a worktree holding %s", (state) => {
    const w = withTrees("s1");
    const dir = w.tree("alpha", "s1");
    const admin = git(dir, "rev-parse", "--absolute-git-dir");
    writeFileSync(join(admin, state), git(dir, "rev-parse", "HEAD"));
    const r = w.wf(["rm", "s1", "alpha"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain(`${state} is in progress`);
    expect(existsSync(dir)).toBe(true);
  });

  it("[GUARD-041] lists a build output's name where it is not one", () => {
    const w = withTrees("s1");
    const dir = w.tree("alpha", "s1");
    write(dir, "sub/package.json", "{}\n");
    write(dir, "sub/build/untracked-package", "x");
    write(dir, "build/raw/notes", "x");
    write(dir, "raw/build/notes", "x");
    write(dir, "raw/node_modules/notes", "x");
    write(dir, "build/output", "x");
    write(dir, "node_modules/dep/dist/a.js", "x");
    appendFileSync(
      join(w.ws, "alpha", ".git", "info", "exclude"),
      "sub/package.json\n",
    );
    const r = w.wf(["rm", "s1", "alpha"]);
    expect(r.status).toBe(1);
    expect(r.out.match(/ignored: "[^"]*"/g)).toEqual([
      'ignored: "build/raw/notes"',
      'ignored: "raw/build/notes"',
      'ignored: "raw/node_modules/notes"',
      'ignored: "sub/build/untracked-package"',
      'ignored: "sub/package.json"',
    ]);
    const ok = w.wf(["rm", "s1", "alpha", "--discard-ignored"]);
    expect(ok.status, ok.out).toBe(0);
    expect(ok.out).toContain('deleted ignored: "raw/build/notes"');
  });

  it("[GUARD-041] takes a build output beside a tracked package.json as one", () => {
    const w = withTrees("s1");
    const dir = w.tree("alpha", "s1");
    commit(dir, "sub/package.json", "{}\n");
    git(dir, "push", "-q", "origin", "s1:main");
    write(dir, "sub/build/output", "x");
    const r = w.wf(["rm", "s1", "alpha"]);
    expect(r.status, r.out).toBe(0);
  });

  it("[GUARD-041] writes every ignored file to the log", () => {
    const w = withTrees("s1");
    for (let i = 0; i < 25; i++) write(w.tree("alpha", "s1"), `${i}.log`, "");
    const r = w.wf(["rm", "s1", "alpha"]);
    const log = /log: (.*)$/m.exec(r.out)?.[1] ?? "";
    expect(readFileSync(log, "utf8").match(/\.log"$/gm)).toHaveLength(25);
  });

  it.each([
    ["a worktree", ".nested/n"],
    ["a repository under a build output", "build/r"],
    ["a repository under raw", "raw/build/r"],
    ["a directory with a .git file", "sub/deep"],
  ])("[GUARD-041] never removes %s nested in a worktree", (kind, at) => {
    const w = withTrees("s1");
    const dir = w.tree("alpha", "s1");
    appendFileSync(
      join(w.ws, "alpha", ".git", "info", "exclude"),
      ".nested/\nsub/\n",
    );
    if (kind === "a worktree")
      git(dir, "worktree", "add", "-q", "-b", "nest", at);
    else if (at === "sub/deep") write(dir, `${at}/.git`, "gitdir: /x\n");
    else {
      mkdirSync(join(dir, at), { recursive: true });
      git(join(dir, at), "init", "-q");
    }
    for (const flags of [[], ["--discard-ignored"]]) {
      const r = w.wf(["rm", "s1", "alpha", ...flags]);
      expect(r.status).toBe(1);
      expect(r.out).toContain(`nested repository: "${at}"`);
      expect(existsSync(join(dir, at))).toBe(true);
    }
  });

  it("[GUARD-041] takes a repository under node_modules as a dependency", () => {
    const w = withTrees("s1");
    const dir = w.tree("alpha", "s1");
    write(dir, "node_modules/dep/.git", "gitdir: /x\n");
    const r = w.wf(["rm", "s1", "alpha"]);
    expect(r.status, r.out).toBe(0);
  });

  it.each(["--skip-worktree", "--assume-unchanged"])(
    "[GUARD-041] refuses a file marked %s",
    (flag) => {
      const w = withTrees("s1");
      const dir = w.tree("alpha", "s1");
      git(dir, "update-index", flag, "package.json");
      writeFileSync(join(dir, "package.json"), "local\n");
      const r = w.wf(["rm", "s1", "alpha", "--discard-ignored"]);
      expect(r.status).toBe(1);
      expect(r.out).toContain('hides changes: "package.json"');
      expect(existsSync(dir)).toBe(true);
    },
  );

  it("[GUARD-041] refuses files in a submodule's directory", () => {
    const w = withTrees("s1");
    const dir = w.tree("alpha", "s1");
    const sha = git(dir, "rev-parse", "HEAD");
    git(dir, "update-index", "--add", "--cacheinfo", `160000,${sha},mod`);
    git(dir, "commit", "-qm", "submodule");
    git(dir, "push", "-q", "origin", "s1:main");
    write(dir, "mod/notes", "x");
    const r = w.wf(["rm", "s1", "alpha"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain('files in the submodule directory "mod"');
    expect(existsSync(join(dir, "mod/notes"))).toBe(true);
  });

  it("[GUARD-041] refuses submodule repositories kept in the worktree's git directory", () => {
    const w = withTrees("s1");
    const dir = w.tree("alpha", "s1");
    const admin = git(dir, "rev-parse", "--absolute-git-dir");
    mkdirSync(join(admin, "modules", "mod"), { recursive: true });
    const r = w.wf(["rm", "s1", "alpha"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("submodule repositories");
  });

  it("[GUARD-041] refuses refs that only the worktree has", () => {
    const w = withTrees("s1");
    const dir = w.tree("alpha", "s1");
    git(dir, "update-ref", "refs/worktree/kept", "HEAD");
    const r = w.wf(["rm", "s1", "alpha"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain('"refs/worktree/kept"');
  });

  it("[GUARD-041] never removes the worktree it runs in", () => {
    const w = withTrees("s1");
    const dir = w.tree("beta", "s1");
    mkdirSync(join(dir, "sub"));
    for (const cwd of [dir, join(dir, "sub")]) {
      const r = w.wf(["rm", "s1"], cwd);
      expect(r.status).toBe(1);
      expect(r.out).toContain("runs in it");
      expect(existsSync(w.tree("alpha", "s1"))).toBe(true);
    }
    const ok = w.wf(["rm", "s1"], join(w.ws, "beta"));
    expect(ok.status, ok.out).toBe(0);
  });

  it("[GUARD-041] removes from inside another linked worktree", () => {
    const w = withTrees("s1");
    expect(w.wf(["new", "s2", "alpha"]).status).toBe(0);
    const r = w.wf(["rm", "s1"], w.tree("alpha", "s2"));
    expect(r.status, r.out).toBe(0);
    expect(existsSync(w.tree("alpha", "s1"))).toBe(false);
  });

  it("[GUARD-041] refuses a main checkout or a directory that is not a worktree of the repository", () => {
    const w = makeWorkspace();
    const clone = w.tree("alpha", "s1");
    git(w.base, "clone", "-q", join(w.base, "alpha.git"), clone);
    const r = w.wf(["rm", "s1", "alpha"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("is not a linked worktree");
    symlinkSync(join(w.ws, "beta"), w.tree("beta", "s1"));
    const link = w.wf(["rm", "s1", "beta"]);
    expect(link.status).toBe(1);
    expect(link.out).toContain("is not a linked worktree");
    expect(existsSync(join(w.ws, "beta", "package.json"))).toBe(true);
    expect(existsSync(clone)).toBe(true);
  });

  it("[GUARD-041] refuses a symlink standing where the worktree was", () => {
    const w = withTrees("s1");
    const dir = w.tree("alpha", "s1");
    const moved = join(w.base, "moved");
    renameSync(dir, moved);
    symlinkSync(moved, dir);
    const r = w.wf(["rm", "s1", "alpha"], moved);
    expect(r.status).toBe(1);
    expect(r.out).toContain("is not a linked worktree");
    expect(existsSync(join(moved, "package.json"))).toBe(true);
  });

  it("[GUARD-041] exits 1 when there is nothing to remove, or a named repository has none", () => {
    const w = makeWorkspace();
    const none = w.wf(["rm", "s1"]);
    expect(none.status).toBe(1);
    expect(none.out).toContain("no worktree");
    expect(w.wf(["new", "s1", "alpha"]).status).toBe(0);
    const r = w.wf(["rm", "s1", "alpha", "beta"]);
    expect(r.status).toBe(1);
    expect(existsSync(w.tree("alpha", "s1"))).toBe(true);
  });

  it("[GUARD-041] refuses when origin can't be fetched", () => {
    const w = withTrees("s1");
    git(
      join(w.ws, "beta"),
      "remote",
      "set-url",
      "origin",
      join(w.base, "gone"),
    );
    const r = w.wf(["rm", "s1"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("beta: refused: git fetch failed");
    expect(existsSync(w.tree("alpha", "s1"))).toBe(true);
  });
});

/** The path of the log that `out` names. */
const logOf = (out: string) => /log: (.*)$/m.exec(out)?.[1] ?? "";

/** Puts a `git` before the real one that also runs `body`, with the real git, when its arguments match `pattern`. */
function shimGit(
  w: ReturnType<typeof makeWorkspace>,
  pattern: string,
  body: string,
) {
  w.stub(
    "git",
    `PATH='${process.env["PATH"] ?? ""}'\ncase "$*" in\n${pattern}) ${body} ;;\nesac\nexec git "$@"`,
  );
}

describe("wf wt rm --discard-commits [GUARD-041]", () => {
  it("[GUARD-041] lists the commits outside origin/main and names the option when it refuses", () => {
    const w = withTrees("s1");
    const dir = w.tree("beta", "s1");
    commit(dir, "one.txt");
    const one = git(dir, "rev-parse", "HEAD");
    git(dir, "commit", "-q", "--allow-empty", "-m", "##[error]two");
    const two = git(dir, "rev-parse", "HEAD");
    const r = w.wf(["rm", "s1"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain(
      "beta: refused: its HEAD is not in origin/main; --discard-commits gives up its commits\n",
    );
    expect(r.out).toContain(`commit: ${one} "one.txt"\n`);
    expect(r.out).toContain(`commit: ${two} "\\u0023\\u0023[error]two"\n`);
    expect(r.out.match(/commit: /g)).toHaveLength(2);
    expect(r.out).toContain("nothing removed");
    for (const repo of ["alpha", "beta"])
      expect(existsSync(w.tree(repo, "s1")), repo).toBe(true);
  });

  it("[GUARD-041] removes the worktree and its branch, and prints the commits", () => {
    const w = withTrees("s1");
    const dir = w.tree("beta", "s1");
    const beta = join(w.ws, "beta");
    commit(dir, "one.txt");
    const one = git(dir, "rev-parse", "HEAD");
    git(dir, "push", "-q", "origin", "s1");
    // No tag may stand in for the remote branch.
    git(dir, "tag", "origin/main");
    const r = w.wf(["rm", "s1", "--discard-commits"]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("beta: not in origin/main:\n");
    expect(r.out).not.toContain("alpha: not in origin/main");
    expect(r.out).toContain(`commit: ${one} "one.txt"\n`);
    for (const repo of ["alpha", "beta"]) {
      expect(existsSync(w.tree(repo, "s1")), repo).toBe(false);
      expect(hasBranch(join(w.ws, repo), "s1"), repo).toBe(false);
    }
    expect(hasBranch(join(w.base, "beta.git"), "s1")).toBe(true);
    git(beta, "branch", "back", one);
    expect(git(beta, "show", "back:one.txt")).toBe("one.txt");
    // Only the branch with commits is forced.
    const log = readFileSync(logOf(r.out), "utf8");
    expect(log.match(/^\$ git branch -\w .*$/gm)).toEqual([
      `$ git branch -d s1 (in ${join(w.ws, "alpha")})`,
      `$ git branch -D s1 (in ${beta})`,
    ]);
  });

  it("[GUARD-041] prints 20 commits and a count, and names all in the log", () => {
    const w = withTrees("s1");
    const dir = w.tree("alpha", "s1");
    for (let i = 0; i < 23; i++)
      git(dir, "commit", "-q", "--allow-empty", "-m", `c${i}`);
    for (const flags of [[], ["--discard-commits"]]) {
      const r = w.wf(["rm", "s1", "alpha", ...flags]);
      expect(r.status, r.out).toBe(flags.length === 0 ? 1 : 0);
      expect(r.out.match(/commit: [0-9a-f]{40} "c\d+"$/gm)).toHaveLength(20);
      expect(r.out).toContain("and 3 more");
      expect(
        readFileSync(logOf(r.out), "utf8").match(
          /commit: [0-9a-f]{40} "c\d+"$/gm,
        ),
      ).toHaveLength(23);
    }
  });

  it("[GUARD-041] prints no count for exactly 20 commits", () => {
    const w = withTrees("s1");
    const dir = w.tree("alpha", "s1");
    for (let i = 0; i < 20; i++)
      git(dir, "commit", "-q", "--allow-empty", "-m", `c${i}`);
    const r = w.wf(["rm", "s1", "alpha"]);
    expect(r.out.match(/commit: /g)).toHaveLength(20);
    expect(r.out).not.toContain("more");
  });

  it("[GUARD-041] lists a signed commit alone when git log shows signatures", () => {
    const w = withTrees("s1");
    const dir = w.tree("alpha", "s1");
    commit(dir, "one.txt");
    w.stub("fake-gpg", "echo 'gpg: a signature' >&2\nexit 1");
    git(dir, "config", "gpg.program", "fake-gpg");
    git(dir, "config", "log.showSignature", "true");
    writeFileSync(
      join(w.base, "signed"),
      `${git(dir, "cat-file", "commit", "HEAD").replace(
        "\n\n",
        "\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n x\n -----END PGP SIGNATURE-----\n\n",
      )}\n`,
    );
    const signed = git(
      dir,
      "hash-object",
      "-t",
      "commit",
      "-w",
      join(w.base, "signed"),
    );
    git(dir, "reset", "-q", "--hard", signed);
    const r = w.wf(["rm", "s1", "alpha"]);
    expect(r.out).toContain(`  commit: ${signed} "one.txt"\n`);
    expect(r.out.match(/commit: /g)).toHaveLength(1);
  });

  it("[GUARD-041] removes a detached worktree with commits, and leaves the branches", () => {
    const w = withTrees("s1");
    const dir = w.tree("alpha", "s1");
    git(dir, "checkout", "-q", "--detach");
    commit(dir, "one.txt");
    const one = git(dir, "rev-parse", "HEAD");
    const r = w.wf(["rm", "s1", "alpha", "--discard-commits"]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain(`commit: ${one} "one.txt"\n`);
    expect(r.out).toContain("alpha: branch: none to delete");
    expect(existsSync(dir)).toBe(false);
    expect(hasBranch(join(w.ws, "alpha"), "s1")).toBe(true);
  });

  it.each(["main", "MAIN"])(
    "[GUARD-041] never deletes %s, also with commits",
    (name) => {
      const w = withTrees("s1");
      const dir = w.tree("alpha", "s1");
      const alpha = join(w.ws, "alpha");
      git(alpha, "checkout", "-q", "--detach");
      git(dir, "symbolic-ref", "HEAD", `refs/heads/${name}`);
      commit(dir, "one.txt");
      const one = git(dir, "rev-parse", "HEAD");
      const r = w.wf(["rm", "s1", "alpha", "--discard-commits"]);
      expect(r.status, r.out).toBe(0);
      expect(existsSync(dir)).toBe(false);
      expect(git(alpha, "rev-parse", `refs/heads/${name}`)).toBe(one);
    },
  );

  it.each<[string, string, (w: ReturnType<typeof makeWorkspace>) => unknown]>([
    [
      "uncommitted changes",
      "it has uncommitted changes",
      (w) => write(w.tree("beta", "s1"), "new.txt", "n\n"),
    ],
    [
      "ignored files",
      'ignored: "raw/book.txt"',
      (w) => write(w.tree("beta", "s1"), "raw/book.txt", "x"),
    ],
    [
      "a lock",
      "the worktree is locked",
      (w) => git(w.tree("beta", "s1"), "worktree", "lock", "."),
    ],
    [
      "a ref of its own",
      "it has a ref of its own",
      (w) => git(w.tree("beta", "s1"), "update-ref", "refs/worktree/x", "HEAD"),
    ],
    [
      "a failed fetch",
      "git fetch failed",
      (w) =>
        git(join(w.ws, "beta"), "remote", "set-url", "origin", "/nowhere/x"),
    ],
    [
      "no origin/main",
      "its HEAD can't be compared with origin/main",
      (w) => {
        const beta = join(w.ws, "beta");
        git(beta, "config", "remote.origin.fetch", "+refs/none/*:refs/none/*");
        git(beta, "update-ref", "-d", "refs/remotes/origin/main");
      },
    ],
  ])(
    "[GUARD-041] still removes nothing anywhere for %s in one repository",
    (_, reason, arrange) => {
      const w = withTrees("s1");
      for (const repo of ["alpha", "beta"]) commit(w.tree(repo, "s1"), "1.txt");
      arrange(w);
      const r = w.wf(["rm", "s1", "--discard-commits"]);
      expect(r.status).toBe(1);
      expect(r.out).toContain("beta: refused: ");
      expect(r.out).toContain(reason);
      expect(r.out).toContain("nothing removed");
      for (const repo of ["alpha", "beta"]) {
        expect(existsSync(w.tree(repo, "s1")), repo).toBe(true);
        expect(hasBranch(join(w.ws, repo), "s1"), repo).toBe(true);
      }
    },
  );

  it("[GUARD-041] refuses a branch without a commit", () => {
    const w = withTrees("s1");
    const dir = w.tree("alpha", "s1");
    git(dir, "checkout", "-q", "--orphan", "empty");
    const r = w.wf(["rm", "s1", "--discard-commits"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("its HEAD can't be compared with origin/main");
    expect(r.out).toContain("nothing removed");
    expect(existsSync(dir)).toBe(true);
  });

  it("[GUARD-041] discards ignored files and commits with both options", () => {
    const w = withTrees("s1");
    const dir = w.tree("alpha", "s1");
    commit(dir, "one.txt");
    write(dir, "raw/book.txt", "x");
    const flags = ["--discard-commits", "--discard-ignored"];
    const r = w.wf(["rm", "s1", "alpha", ...flags]);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain('deleted ignored: "raw/book.txt"');
    expect(existsSync(dir)).toBe(false);
  });

  it("[GUARD-041] keeps a worktree whose HEAD moved after its commits were listed", () => {
    const w = withTrees("s1");
    const dir = w.tree("alpha", "s1");
    commit(dir, "one.txt");
    const one = git(dir, "rev-parse", "HEAD");
    // The ignored files are read after the commits.
    shimGit(
      w,
      '"ls-files --others"*',
      "git commit -q --allow-empty -m late || exit 9",
    );
    const r = w.wf(["rm", "s1", "--discard-commits"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain(
      `alpha: worktree: not removed: its HEAD is no longer ${one}\n`,
    );
    expect(existsSync(dir)).toBe(true);
    expect(git(dir, "log", "-1", "--format=%s", "s1")).toBe("late");
  });

  it("[GUARD-041] keeps a branch that moved while its worktree was removed", () => {
    const w = withTrees("s1");
    const dir = w.tree("alpha", "s1");
    const alpha = join(w.ws, "alpha");
    commit(dir, "one.txt");
    const one = git(dir, "rev-parse", "HEAD");
    // A tag of the branch's name stays where the branch was.
    git(alpha, "tag", "s1", one);
    shimGit(
      w,
      '"worktree remove"*',
      `git -C '${dir}' commit -q --allow-empty -m late || exit 9`,
    );
    const r = w.wf(["rm", "s1", "alpha", "--discard-commits"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("alpha: worktree removed\n");
    expect(r.out).toContain(
      `alpha: branch "s1" kept: it is no longer at ${one}\n`,
    );
    expect(existsSync(dir)).toBe(false);
    expect(git(alpha, "log", "-1", "--format=%s", "refs/heads/s1")).toBe(
      "late",
    );
  });
});
