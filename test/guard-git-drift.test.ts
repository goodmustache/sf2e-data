// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/data-pipeline.md: guard-git/ is the tree of a guard-git tag (DATA-024).
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { testEnv } from "./helpers/env.ts";
import { removeTempDirs, root, tempDir } from "./helpers/workflow.ts";

const script = join(root, "scripts", "guard-git-drift.mjs");
const IDENTITY = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };

vi.setConfig({ testTimeout: 30_000 });
afterAll(removeTempDirs);

const git = (dir: string, ...args: string[]) => {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: testEnv(IDENTITY) });
  expect(r.stderr).not.toMatch(/^(fatal|error):/m);
  expect(r.status).toBe(0);
  return r.stdout.trim();
};

/** Commits `files` in `dir`. */
function commit(dir: string, files: Record<string, string>, message = "c") {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--no-gpg-sign", "-m", message);
}

/** An upstream repository with a commit tagged v0.1.0, as a file:// URL. */
function upstream() {
  const dir = tempDir("drift-upstream-");
  git(dir, "init", "-q", "-b", "main");
  commit(dir, { "forbidden.mjs": "export const forbidden = () => false;\n", "docs/spec.md": "spec\n" });
  git(dir, "tag", "v0.1.0");
  return { dir, url: `file://${dir}` };
}

/** Commits a change to the upstream and tags it `tag`. */
function release(up: { dir: string }, tag: string) {
  commit(up.dir, { "forbidden.mjs": "export const forbidden = () => true;\n" }, tag);
  git(up.dir, "tag", tag);
}

/** A host repository that added the upstream's `ref` as guard-git/ with `git subtree add --squash`. */
function host(url: string, ref = "v0.1.0") {
  const dir = tempDir("drift-host-");
  git(dir, "init", "-q", "-b", "main");
  commit(dir, { "README.md": "host\n" });
  git(dir, "subtree", "add", "--prefix", "guard-git", "--squash", url, ref);
  return dir;
}

const run = (cwd: string, args: string[]) => spawnSync(process.execPath, ["--no-env-file", script, ...args], { cwd, encoding: "utf8", env: testEnv() });

describe("the guard-git drift check [DATA-024]", () => {
  it("[DATA-024] passes on a guard-git/ that is the tree of a tagged commit", () => {
    const up = upstream();
    const r = run(host(up.url), ["--remote", up.url]);
    expect({ status: r.status, stdout: r.stdout, stderr: r.stderr }).toEqual({ status: 0, stdout: "guard-git-drift: ok\n", stderr: "" });
  });

  it("[DATA-024] uses the newest subtree squash", () => {
    const up = upstream();
    const dir = host(up.url);
    release(up, "v0.2.0");
    git(dir, "subtree", "pull", "--prefix", "guard-git", "--squash", up.url, "v0.2.0");
    const r = run(dir, ["--remote", up.url]);
    expect({ status: r.status, stdout: r.stdout, stderr: r.stderr }).toEqual({ status: 0, stdout: "guard-git-drift: ok\n", stderr: "" });
  });

  it("[DATA-024] uses the newest squash, not the highest tag, after pulling back to an older tag", () => {
    const up = upstream();
    const dir = host(up.url);
    release(up, "v0.2.0");
    git(dir, "subtree", "pull", "--prefix", "guard-git", "--squash", up.url, "v0.2.0");
    git(dir, "subtree", "pull", "--prefix", "guard-git", "--squash", up.url, "v0.1.0");
    expect(git(dir, "rev-parse", "HEAD:guard-git")).toBe(git(up.dir, "rev-parse", "v0.1.0^{tree}"));
    const r = run(dir, ["--remote", up.url]);
    expect({ status: r.status, stdout: r.stdout, stderr: r.stderr }).toEqual({ status: 0, stdout: "guard-git-drift: ok\n", stderr: "" });
  });

  it("[DATA-024] fails when guard-git/ is the older tag's tree after a newer squash", () => {
    const up = upstream();
    const dir = host(up.url);
    release(up, "v0.2.0");
    git(dir, "subtree", "pull", "--prefix", "guard-git", "--squash", up.url, "v0.2.0");
    commit(dir, { "guard-git/forbidden.mjs": "export const forbidden = () => false;\n" }, "revert the pull");
    expect(git(dir, "rev-parse", "HEAD:guard-git")).toBe(git(up.dir, "rev-parse", "v0.1.0^{tree}"));
    const r = run(dir, ["--remote", up.url]);
    expect(r.status).toBe(1);
    expect(r.stderr).toBe("guard-git-drift: guard-git/ differs from the tree of " + git(up.dir, "rev-parse", "v0.2.0") + "\n");
  });

  it("[DATA-024] fails when a file under guard-git/ is edited", () => {
    const up = upstream();
    const dir = host(up.url);
    commit(dir, { "guard-git/forbidden.mjs": "export const forbidden = () => true;\n" });
    const r = run(dir, ["--remote", up.url]);
    expect(r.status).toBe(1);
    expect(r.stderr).toBe("guard-git-drift: guard-git/ differs from the tree of " + git(up.dir, "rev-parse", "v0.1.0") + "\n");
  });

  it("[DATA-024] fails when guard-git/ was squashed from an untagged upstream commit", () => {
    const up = upstream();
    commit(up.dir, { "forbidden.mjs": "export const forbidden = () => true;\n" });
    const r = run(host(up.url, "main"), ["--remote", up.url]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/^guard-git-drift: [0-9a-f]{40} is not reachable from a v\* tag at /);
  });

  it("[DATA-024] fails when no commit has a git-subtree-dir trailer", () => {
    const up = upstream();
    const dir = tempDir("drift-host-");
    git(dir, "init", "-q", "-b", "main");
    commit(dir, { "guard-git/forbidden.mjs": "export const forbidden = () => false;\n" });
    const r = run(dir, ["--remote", up.url]);
    expect(r.status).toBe(1);
    expect(r.stderr).toBe("guard-git-drift: no commit has a git-subtree-dir: guard-git trailer\n");
  });

  it("[DATA-024] fails when the newest git-subtree-dir commit has no git-subtree-split trailer", () => {
    const up = upstream();
    const dir = tempDir("drift-host-");
    git(dir, "init", "-q", "-b", "main");
    commit(dir, { "guard-git/forbidden.mjs": "export const forbidden = () => false;\n" }, "Squashed\n\ngit-subtree-dir: guard-git");
    const r = run(dir, ["--remote", up.url]);
    expect(r.status).toBe(1);
    expect(r.stderr).toBe("guard-git-drift: the newest git-subtree-dir: guard-git commit has no git-subtree-split trailer\n");
  });

  it("[DATA-024] fails when the remote can't be reached", () => {
    const up = upstream();
    const dir = host(up.url);
    const r = run(dir, ["--remote", `file://${join(dir, "missing")}`]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/^guard-git-drift: git fetch "file:[^\n]*failed: /);
  });

  it("[DATA-024] refuses a remote that could be an option, and an unknown argument", () => {
    const dir = host(upstream().url);
    expect(run(dir, ["--remote", "-x"]).status).toBe(1);
    expect(run(dir, ["extra"]).status).toBe(1);
  });
});
