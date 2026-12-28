// SPDX-License-Identifier: Apache-2.0
// The git hooks that refuse a commit adding a source PDF or raw/ output, run in a fake host (GUARD-001).
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { escapeForLog } from "../log.mjs";
import {
  inspectPreload,
  PLANTED_OPTIONS,
  plantBunConfig,
  TSCONFIGS,
} from "./helpers/bun-stub.ts";
import { testEnv } from "./helpers/env.ts";
import { host } from "./helpers/host.ts";
import { root } from "./helpers/repo.ts";
import { removeTempDirs, tempDir } from "./helpers/temp.ts";

vi.setConfig({ testTimeout: 30_000 });

afterAll(removeTempDirs);

const GIT_HOOKS = ["pre-commit", "reference-transaction"];

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", args, {
    cwd,
    env: testEnv(),
    encoding: "utf8",
  });
  if (result.status !== 0)
    throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

describe("the fake host", () => {
  it("[GUARD-001] the fake host commits both githooks as 100755", () => {
    const dir = host();
    const tree = git(dir, "ls-tree", "HEAD", "guard-git/githooks/");
    expect(
      tree
        .split("\n")
        .filter(Boolean)
        .map((l) => `${l.split(" ")[0]} ${l.split("\t")[1]}`),
    ).toEqual(GIT_HOOKS.map((h) => `100755 guard-git/githooks/${h}`));
  });

  it.each([
    ["by default", undefined, "guard-git/githooks\n"],
    ["to the path given", "elsewhere", "elsewhere\n"],
    ["to nothing for null", null, ""],
  ])(
    "[GUARD-001] the fake host sets core.hooksPath %s",
    (_name, hooksPath, expected) => {
      const dir = host(hooksPath === undefined ? {} : { hooksPath });
      const result = spawnSync("git", ["config", "--get", "core.hooksPath"], {
        cwd: dir,
        env: testEnv(),
        encoding: "utf8",
      });
      expect(result.stdout).toBe(expected);
    },
  );
});

describe("[GUARD-001] the git hooks", () => {
  const identity = {
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
  };

  function sh(cwd: string, script: string) {
    return spawnSync("sh", ["-c", script], {
      cwd,
      env: testEnv(identity),
      encoding: "utf8",
    });
  }
  const commit = (cwd: string) => sh(cwd, "git commit -q -m x");
  const commits = (dir: string) =>
    spawnSync("git", ["rev-list", "--count", "HEAD"], {
      cwd: dir,
      env: testEnv(),
      encoding: "utf8",
    }).stdout;

  /** A repository that ignores PDFs and raw/, runs guard-git/githooks/pre-commit, and has a commit holding notes.txt after the host commit. */
  function guarded(): string {
    const dir = host();
    mkdirSync(join(dir, "sub", "raw"), { recursive: true });
    writeFileSync(join(dir, ".gitignore"), "*.pdf\nraw/\n");
    writeFileSync(join(dir, "notes.txt"), "same text\n".repeat(20));
    for (const f of ["x.pdf", "sub/x.pdf", "sub/raw/y.json"])
      writeFileSync(join(dir, f), "");
    git(dir, "add", ".");
    expect(commit(dir)).toMatchObject({ status: 0 });
    return dir;
  }

  it.each(GIT_HOOKS)(
    "%s is a POSIX sh script, executable, in ASCII",
    (name) => {
      const file = join(root, "githooks", name);
      const text = readFileSync(file, "utf8");
      expect(text.startsWith("#!/bin/sh\n")).toBe(true);
      expect(/^[\t\n\x20-\x7e]*$/.test(text)).toBe(true);
      expect(statSync(file).mode & 0o111).toBe(0o111);
    },
  );

  it("[GUARD-001] the githooks run repo-guard with Bun from an empty external config", () => {
    const pre = readFileSync(join(root, "githooks/pre-commit"), "utf8");
    const ref = readFileSync(
      join(root, "githooks/reference-transaction"),
      "utf8",
    );
    const run =
      'env -u BUN_OPTIONS -u BUN_INSPECT -u BUN_INSPECT_PRELOAD -u BUN_INSPECT_CONNECT_TO bun --no-env-file --config="$config" --tsconfig-override="$config" ./scripts/repo-guard.mjs';
    expect(pre.split("\n")).toContain(`${run} --staged`);
    expect(ref.split("\n").map((l) => l.trim())).toContain(
      `if ! out=$(${run} --commits "$new" --not --branches </dev/null 2>&1); then`,
    );
    for (const text of [pre, ref]) {
      expect(text).toContain("config=$(mktemp)");
      expect(text).toContain("trap 'rm -f \"$config\"' EXIT");
      expect(text).not.toMatch(/\bnode\b/);
    }
  });

  it.each(TSCONFIGS)(
    "[GUARD-001] the pre-commit hook's verdict ignores a planted bunfig.toml, .env, BUN_OPTIONS, BUN_INSPECT_PRELOAD and %s paths mapping",
    (tsconfig) => {
      const dir = guarded();
      const preload = inspectPreload(tempDir("guard-git-preload-"));
      plantBunConfig(dir, tsconfig);
      expect(sh(dir, "git add -f x.pdf")).toMatchObject({ status: 0 });
      const result = spawnSync("sh", ["-c", "git commit -q -m x"], {
        cwd: dir,
        env: testEnv({
          ...identity,
          BUN_OPTIONS: PLANTED_OPTIONS,
          ...preload.env,
        }),
        encoding: "utf8",
      });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toBe('ERROR forbidden file is staged: "x.pdf"\n');
      expect(existsSync(join(dir, "planted"))).toBe(false);
      expect(preload.ran()).toEqual([]);
      expect(commits(dir)).toBe("2\n");
    },
  );

  it("[GUARD-001] the githooks fail when scripts/repo-guard.mjs is missing, even with a package script of that name", () => {
    // Kills a bare scripts/repo-guard.mjs: Bun runs a package.json script of that name when the file is missing.
    const dir = guarded();
    rmSync(join(dir, "scripts", "repo-guard.mjs"));
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        scripts: { "scripts/repo-guard.mjs": "echo FAKE-PASS" },
      }),
    );
    const missing = spawnSync(
      "bun",
      ["--no-env-file", "./scripts/repo-guard.mjs"],
      { cwd: dir, env: testEnv(), encoding: "utf8", timeout: 20000 },
    );
    expect(missing.stderr).toContain("./scripts/repo-guard.mjs");
    const line = missing.stderr.trim();
    expect(line).not.toBe("");
    expect(line).not.toContain("\n");
    const before = commits(dir);
    writeFileSync(join(dir, "y.txt"), "y\n");
    expect(sh(dir, "git add y.txt")).toMatchObject({ status: 0 });
    const pre = commit(dir);
    expect(pre.status).not.toBe(0);
    expect(pre.stderr.split("\n")).toContain(line);
    expect(`${pre.stdout}${pre.stderr}`).not.toContain("FAKE-PASS");
    expect(commits(dir)).toBe(before);
    const ref = sh(dir, "git branch side");
    expect(ref.status).not.toBe(0);
    expect(ref.stderr.split("\n")).toContain(line);
    expect(`${ref.stdout}${ref.stderr}`).not.toContain("FAKE-PASS");
    expect(
      spawnSync("git", ["rev-parse", "--verify", "-q", "refs/heads/side"], {
        cwd: dir,
        env: testEnv(),
        encoding: "utf8",
      }).status,
    ).not.toBe(0);
  });

  it.each<[string, string, string, string?]>([
    ["git update-index --add", "git update-index --add x.pdf", "x.pdf"],
    ["xargs git add -f", "echo x.pdf | xargs git add -f", "x.pdf"],
    ["an alias", "git -c alias.a='add -f' a x.pdf", "x.pdf"],
    [
      "git add -f in another directory",
      "git add -f raw/y.json",
      "sub/raw/y.json",
      "sub",
    ],
    [
      "git add -f with a path from another directory",
      "git add -f ../x.pdf",
      "x.pdf",
      "sub",
    ],
    ["git mv into a PDF", "git mv notes.txt book.pdf", "book.pdf"],
  ])(
    "refuses a commit of a forbidden path staged by %s",
    (_name, stage, path, sub = "") => {
      // Kills a hook that doesn't run repo-guard --staged, or doesn't fail the commit when it fails.
      const dir = guarded();
      const cwd = join(dir, sub);
      expect(sh(cwd, stage)).toMatchObject({ status: 0 });
      const result = commit(cwd);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toBe(
        `ERROR forbidden file is staged: ${escapeForLog(path)}\n`,
      );
      expect(commits(dir)).toBe("2\n");
    },
  );

  it.each([
    ["commit -a", "git commit -q -a -m x"],
    ["commit <paths>, made from a temporary index", "git commit -q -m x x.pdf"],
  ])(
    "[GUARD-001] refuses %s that stages a forbidden path",
    (_name, command) => {
      // Kills a hook that checks the repository's own index: these commits are made from the index git names in GIT_INDEX_FILE.
      const dir = guarded();
      expect(
        sh(
          dir,
          "git add -f x.pdf && git -c core.hooksPath=/dev/null commit -q -m pdf && echo changed > x.pdf",
        ),
      ).toMatchObject({ status: 0 });
      const before = commits(dir);
      const result = sh(dir, command);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toBe('ERROR forbidden file is staged: "x.pdf"\n');
      expect(commits(dir)).toBe(before);
    },
  );

  it("[GUARD-001] the pre-commit hook fails when git fails under --staged", () => {
    // Kills a hook that lets a commit through when repo-guard can't read the index.
    const dir = guarded();
    const result = spawnSync("sh", ["-c", "./guard-git/githooks/pre-commit"], {
      cwd: dir,
      env: testEnv({ GIT_DIR: join(dir, "no-such-git-dir") }),
      encoding: "utf8",
    });
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain("repo-guard: ok");
  });

  it("allows a commit of allowed files, from the top level or another directory", () => {
    // git runs the hook from the top level; run directly from sub/, it kills dropping the hook's own cd there, which
    // would leave repo-guard looking for scripts/ in sub/.
    const dir = guarded();
    expect(
      sh(join(dir, "sub"), "../guard-git/githooks/pre-commit"),
    ).toMatchObject({ status: 0, stdout: "repo-guard: ok\n" });
    writeFileSync(join(dir, "sub", "more.txt"), "x");
    expect(
      sh(join(dir, "sub"), "git add more.txt && git commit -q -m y"),
    ).toMatchObject({ status: 0 });
    writeFileSync(join(dir, "top.txt"), "x");
    expect(sh(dir, "git add top.txt && git commit -q -m z")).toMatchObject({
      status: 0,
    });
    expect(commits(dir)).toBe("4\n");
  });
});

describe("[GUARD-001] the reference-transaction hook", () => {
  const identity = {
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
  };
  const sh = (cwd: string, script: string) =>
    spawnSync("sh", ["-c", script], {
      cwd,
      env: testEnv(identity),
      encoding: "utf8",
    });
  const run = (cwd: string, script: string) =>
    expect(sh(cwd, script)).toMatchObject({ status: 0 });
  const head = (dir: string) =>
    spawnSync("git", ["rev-parse", "HEAD"], {
      cwd: dir,
      env: testEnv(),
      encoding: "utf8",
    }).stdout;
  /** Every path any commit on a branch adds. */
  const onBranches = (dir: string) =>
    spawnSync("git", ["log", "--branches", "--name-only", "--format="], {
      cwd: dir,
      env: testEnv(),
      encoding: "utf8",
    }).stdout;
  const sha = (text: string) => text.replace(/[0-9a-f]{40}/g, "<sha>");
  const BAD = 'ERROR forbidden file in commit <sha>: "x.pdf"\n';
  const ABORTED =
    "in 'prepared' phase, update aborted by the reference-transaction hook";

  /** A repository running both hooks from guard-git/githooks/, with one commit holding them, notes.txt and a .gitignore. */
  function guarded(): string {
    const dir = host();
    writeFileSync(join(dir, ".gitignore"), "*.pdf\nraw/\n");
    writeFileSync(join(dir, "notes.txt"), "a\n");
    run(dir, "git add . && git commit -q -m base && git branch -M main");
    return dir;
  }

  /** Stashes a commit adding x.pdf (stash makes commits without the pre-commit hook) and tags it as `bad`. */
  function stashBad(dir: string): void {
    run(
      dir,
      "echo x > x.pdf && git add -f x.pdf && git stash -q && git -c tag.gpgSign=false tag bad 'stash@{0}^2'",
    );
  }

  const B = "echo b >> notes.txt && git commit -qam b";
  const ABORT = `fatal: ${ABORTED}\n`;
  const EXPECTED: Record<string, string> = {
    "git reset --hard": `${BAD}${ABORT}`,
    "git cherry-pick, fast-forward": `${BAD}${ABORT}`,
    "git cherry-pick onto another commit": `repo-guard: ok\n${BAD}${ABORT}`,
    "git merge, fast-forward": `${BAD}${ABORT}`,
    "git merge": `repo-guard: ok\n${BAD}${BAD}${ABORT}`,
    "git rebase": `repo-guard: ok\n${BAD}${ABORT}`,
    "git am": `${BAD}${ABORT}`,
    "git branch": `${BAD}${ABORT}`,
    "git checkout --detach": `${BAD}${ABORT}`,
    "git update-ref": `${BAD}${ABORT}`,
  };

  it.each<[string, string]>([
    ["git reset --hard", "git reset -q --hard bad"],
    ["git cherry-pick, fast-forward", "git cherry-pick --ff bad"],
    ["git cherry-pick onto another commit", `${B} && git cherry-pick bad`],
    ["git merge, fast-forward", "git merge -q bad"],
    ["git merge", `${B} && git merge -q --no-edit bad`],
    [
      "git rebase",
      `${B} && GIT_SEQUENCE_EDITOR="echo pick $(git rev-parse bad) >>" git rebase -q -i HEAD~1`,
    ],
    [
      "git am",
      "git format-patch -q -1 --stdout bad > ../p.mbox && git am -q ../p.mbox",
    ],
    ["git branch", "git branch side bad"],
    ["git checkout --detach", "git checkout -q --detach bad"],
    ["git update-ref", "git update-ref refs/heads/side bad"],
  ])(
    "refuses %s to a commit that adds a PDF, leaving every branch without it",
    (name, script) => {
      // Kills a hook that doesn't run repo-guard --commits for a branch or HEAD update, or doesn't fail when it does.
      // The commit is on the tag bad, so each row also kills trusting tags (--not --tags).
      const dir = guarded();
      stashBad(dir);
      const before = head(dir);
      const result = sh(dir, script);
      expect(result.status).not.toBe(0);
      expect(sha(result.stderr)).toBe(EXPECTED[name]);
      expect(onBranches(dir)).not.toContain("x.pdf");
      if (name === "git reset --hard" || name === "git branch")
        expect(head(dir)).toBe(before);
    },
  );

  it.each(TSCONFIGS)(
    "[GUARD-001] the reference-transaction hook's verdict ignores a planted bunfig.toml, .env, BUN_OPTIONS, BUN_INSPECT_PRELOAD and %s paths mapping",
    (tsconfig) => {
      const dir = guarded();
      const preload = inspectPreload(tempDir("guard-git-preload-"));
      stashBad(dir);
      plantBunConfig(dir, tsconfig);
      const before = head(dir);
      const result = spawnSync("sh", ["-c", "git reset -q --hard bad"], {
        cwd: dir,
        env: testEnv({
          ...identity,
          BUN_OPTIONS: PLANTED_OPTIONS,
          ...preload.env,
        }),
        encoding: "utf8",
      });
      expect(result.status).not.toBe(0);
      expect(sha(result.stderr)).toBe(`${BAD}fatal: ${ABORTED}\n`);
      expect(existsSync(join(dir, "planted"))).toBe(false);
      expect(preload.ran()).toEqual([]);
      expect(head(dir)).toBe(before);
    },
  );

  it("refuses git reset --hard to a commit that adds a PDF hidden by a replace ref", () => {
    // `git replace` moves no branch, so the hook doesn't check it; kills repo-guard reading the replacement instead.
    const dir = guarded();
    stashBad(dir);
    run(dir, "git replace bad HEAD");
    const before = head(dir);
    const result = sh(dir, "git reset -q --hard bad");
    expect(result.status).not.toBe(0);
    expect(sha(result.stderr)).toBe(`${BAD}fatal: ${ABORTED}\n`);
    expect(head(dir)).toBe(before);
  });

  it("refuses git revert of a commit that removed a PDF, and git commit --amend --no-verify that adds one", () => {
    // revert and --amend --no-verify run no pre-commit hook; kills a hook that ignores commits made on HEAD itself.
    // The history before the hooks ran is made with them off.
    const dir = guarded();
    run(
      dir,
      "echo x > x.pdf && git add -f x.pdf && git -c core.hooksPath=/dev/null commit -qm add && git -c core.hooksPath=/dev/null rm -q x.pdf && git -c core.hooksPath=/dev/null commit -qm rm",
    );
    const before = head(dir);
    const revert = sh(dir, "git revert --no-edit HEAD");
    expect(revert.status).not.toBe(0);
    expect(sha(revert.stderr)).toBe(`${BAD}fatal: ${ABORTED}\n`);
    expect(head(dir)).toBe(before);
    run(dir, "git reset -q --hard && echo y > y.pdf && git add -f y.pdf");
    const amend = sh(dir, "git commit -q --amend --no-edit --no-verify");
    expect(amend.status).not.toBe(0);
    expect(sha(amend.stderr)).toBe(
      `${BAD.replace("x.pdf", "y.pdf")}fatal: ${ABORTED}\n`,
    );
    expect(head(dir)).toBe(before);
  });

  it("allows stash, fetch, checkout -b, branch -d, commits, merges and resets of allowed files", () => {
    // Kills a hook that refuses deletions, symbolic refs, refs/stash or refs/remotes/*, or every update.
    const dir = guarded();
    const upstream = guarded();
    run(
      upstream,
      "echo y > y.pdf && git add -f y.pdf && git stash -q && git -c tag.gpgSign=false tag bad 'stash@{0}^2'",
    );
    run(
      dir,
      `git remote add up ${JSON.stringify(upstream)} && git fetch -q up 'refs/tags/*:refs/remotes/up/tags/*' main`,
    );
    run(
      dir,
      "echo x > x.pdf && git add -f x.pdf && git stash -q && git stash pop -q && git reset -q --hard",
    );
    run(
      dir,
      `git checkout -q -b topic && ${B} && git checkout -q main && git merge -q --no-ff --no-edit topic && git branch -q -d topic`,
    );
    run(
      dir,
      "git reset -q --hard HEAD~1 && git switch -q -c other && git checkout -q main",
    );
    expect(sh(dir, "git merge -q up/tags/bad")).toMatchObject({ status: 128 });
    expect(onBranches(dir)).not.toMatch(/\.pdf/);
  }, 60_000);
});
