#!/usr/bin/env bun
// SPDX-License-Identifier: Apache-2.0
// Checks that guard-git/ is the tree of a guard-git tag (docs/specs/data-pipeline.md, DATA-024).
//
//   guard-git-drift.mjs [--remote <url>]
//
// Exits non-zero unless the newest commit with a `git-subtree-dir: guard-git` trailer has a
// `git-subtree-split: <sha>` trailer, that commit's tree (fetched from the remote) equals HEAD:guard-git, and
// the commit is reachable from a `v*` tag there.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorForLog, escapeForLog, parseOptions } from "./cli.mjs";
import { gitEnv, processNetworkEnv } from "./network-env.mjs";

export const DEFAULT_REMOTE = "https://github.com/goodmustache/guard-git";
const SHA = /^[0-9a-f]{40}$/;
const SUBTREE_DIR = "git-subtree-dir: guard-git";
const SPLIT = /^git-subtree-split: ([0-9a-f]{40})$/m;

/** Runs git with an environment built from scratch: replace refs are ignored, no credential prompt is shown, the proxy variables, `ALL_PROXY`, `all_proxy` and git's CA variables pass through when set (the fetch reaches the network), and neither the caller's git variables nor the user's git configuration apply. */
function git(args, cwd) {
  const env = {
    PATH: process.env.PATH,
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_TERMINAL_PROMPT: "0",
    ...gitEnv(processNetworkEnv()),
  };
  const r = spawnSync("git", args, {
    cwd,
    env,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (r.error)
    throw new Error(`git ${args[0]} failed: ${escapeForLog(r.error.message)}`);
  return r;
}

/** Why `cwd`'s guard-git/ is not the tree of a tagged guard-git commit on `remote`, or undefined when it is. */
export function driftProblem(remote, cwd = process.cwd()) {
  if (remote.startsWith("-"))
    return `the remote ${escapeForLog(remote)} starts with a dash`;
  const log = git(
    ["log", "--format=%H", "-E", "--grep=^git-subtree-dir: guard-git$"],
    cwd,
  );
  if (log.status !== 0)
    return `git log failed: ${escapeForLog(log.stderr.trim())}`;
  let message;
  for (const sha of log.stdout.split("\n").filter((l) => SHA.test(l))) {
    const shown = git(["show", "-s", "--format=%B", sha], cwd);
    if (shown.status !== 0)
      return `git show failed: ${escapeForLog(shown.stderr.trim())}`;
    if (shown.stdout.split("\n").includes(SUBTREE_DIR)) {
      message = shown.stdout;
      break;
    }
  }
  if (message === undefined)
    return "no commit has a git-subtree-dir: guard-git trailer";
  const split = SPLIT.exec(message)?.[1];
  if (split === undefined)
    return "the newest git-subtree-dir: guard-git commit has no git-subtree-split trailer";
  const own = git(["rev-parse", "--verify", "-q", "HEAD:guard-git"], cwd);
  if (own.status !== 0) return "HEAD has no guard-git/";

  const dir = mkdtempSync(join(tmpdir(), "guard-git-drift-"));
  try {
    const init = git(["init", "-q", "--bare"], dir);
    if (init.status !== 0)
      return `git init failed: ${escapeForLog(init.stderr.trim())}`;
    const fetch = git(
      [
        "fetch",
        "-q",
        "--no-write-fetch-head",
        "--",
        remote,
        "+refs/tags/v*:refs/tags/v*",
      ],
      dir,
    );
    if (fetch.status !== 0)
      return `git fetch ${escapeForLog(remote)} failed: ${escapeForLog(fetch.stderr.trim())}`;
    const tags = git(["tag", "--contains", split, "--list", "v*"], dir);
    if (tags.status !== 0 || tags.stdout.trim() === "")
      return `${split} is not reachable from a v* tag at ${escapeForLog(remote)}`;
    const upstream = git(
      ["rev-parse", "--verify", "-q", `${split}^{tree}`],
      dir,
    );
    if (upstream.status !== 0) return `${split} has no tree`;
    if (upstream.stdout.trim() !== own.stdout.trim())
      return `guard-git/ differs from the tree of ${split}`;
    return undefined;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    const opts = parseOptions(process.argv.slice(2), {
      optional: ["--remote"],
    });
    const problem = driftProblem(opts["--remote"] ?? DEFAULT_REMOTE);
    if (problem !== undefined) {
      console.error(`guard-git-drift: ${problem}`);
      process.exit(1);
    }
    console.log("guard-git-drift: ok");
  } catch (e) {
    console.error(`guard-git-drift: ${errorForLog(e)}`);
    process.exit(1);
  }
}
