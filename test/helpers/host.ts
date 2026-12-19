// SPDX-License-Identifier: Apache-2.0
// A fake host: a temporary git repository that holds guard-git as a host's subtree does (GUARD-001).
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { testEnv } from "./env.ts";
import { listedFiles, root } from "./repo.ts";
import { tempDir } from "./temp.ts";

/** The fixtures a host provides, as they are named in the host and in `test/fixtures/host/`. */
const FIXTURES = [
  ["scripts/repo-guard.mjs", "repo-guard.mjs"],
  ["scripts/cli.mjs", "cli.mjs"],
] as const;

const IDENTITY = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
};

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", args, {
    cwd,
    env: testEnv(IDENTITY),
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** Copies `from` to `to`, creating the directories, with its mode. */
function copy(from: string, to: string): void {
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
  chmodSync(to, statSync(from).mode);
}

/**
 * A new temporary git repository, with one commit holding:
 * - this repository's files under `guard-git/`: those tracked, or untracked and not ignored, each with its mode;
 * - the fixtures `scripts/repo-guard.mjs` and `scripts/cli.mjs`.
 *
 * `core.hooksPath` is `guard-git/githooks` unless `hooksPath` overrides it; `null` leaves it unset. It is set after the
 * commit, so the hooks don't run on it. Removed by `removeTempDirs`.
 */
export function host({
  hooksPath = "guard-git/githooks",
}: { hooksPath?: string | null } = {}): string {
  const dir = tempDir("guard-git-host-");
  git(dir, "init", "-q", "-b", "main");
  for (const f of listedFiles(root))
    copy(join(root, f), join(dir, "guard-git", f));
  for (const [to, from] of FIXTURES)
    copy(join(root, "test", "fixtures", "host", from), join(dir, to));
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--no-gpg-sign", "-m", "host");
  if (hooksPath !== null) git(dir, "config", "core.hooksPath", hooksPath);
  return dir;
}
