// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/data-pipeline.md: what repo-guard.mjs checks in a working tree (DATA-006).
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { testEnv } from "./helpers/env.ts";
import { removeTempDirs, root, tempDir } from "./helpers/workflow.ts";

afterAll(removeTempDirs);

const IDENTITY = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
};

/** Runs `script` in `cwd` with git's hooks and global configuration off. */
function sh(cwd: string, script: string) {
  return spawnSync("sh", ["-c", script], { cwd, env: testEnv(IDENTITY), encoding: "utf8" });
}

/** Runs repo-guard in `cwd`, with `vars` added to its environment. */
function guardWith(cwd: string, vars: Record<string, string>) {
  return spawnSync(process.execPath, ["--no-env-file", join(root, "scripts", "repo-guard.mjs")], { cwd, env: testEnv(vars), encoding: "utf8", timeout: 20000 });
}

describe("repo-guard", () => {
  it("[DATA-006] reads paths relative to the directory it runs in within GIT_WORK_TREE", () => {
    const dir = tempDir("repo-guard-");
    expect(sh(dir, "git init -q -b main && mkdir sub && echo x > sub/y.pdf && echo x > x.pdf && git add -f sub/y.pdf x.pdf")).toMatchObject({ status: 0 });
    // The git dir lives outside the work tree, so repo-guard finds the repository only through GIT_DIR.
    const gitDir = join(tempDir("repo-guard-gitdir-"), "repo.git");
    expect(sh(dir, `mv .git '${gitDir}'`)).toMatchObject({ status: 0 });
    const r = guardWith(join(dir, "sub"), { GIT_DIR: gitDir, GIT_WORK_TREE: dir });
    expect(r.status, r.stderr).toBe(1);
    // The temporary repository has no legal files, so the legal checks fail too.
    expect(r.stdout).toBe(["ERROR forbidden file is tracked: \"y.pdf\"", "ERROR missing required file: LICENSE", "ERROR missing required file: NOTICE", "ERROR missing required file: LEGAL.md", ""].join("\n"));
  });
});
