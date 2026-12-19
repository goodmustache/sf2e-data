#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// A fake host's scripts/repo-guard.mjs: the host contract guard-git's githooks rely on, with no legal checks. By default it
// fails when a forbidden path is tracked. With --staged, as githooks/pre-commit runs it, it fails when one is staged. With
// --commits <revisions>, as githooks/reference-transaction runs it, it fails when a commit that `git rev-list <revisions>`
// lists adds one (GUARD-001).
import { spawnSync } from "node:child_process";
import { forbidden } from "../guard-git/forbidden.mjs";

// cli.mjs's log helpers, loaded in the try at the end when this runs as a script; until then, errors are quoted by a copy of
// its escapeForLog.
let errorForLog = (e) =>
  JSON.stringify(String(e?.message ?? e))
    .split("#")
    .join("\\u0023")
    .split("\u2028")
    .join("\\u2028")
    .split("\u2029")
    .join("\\u2029")
    .split("\u007f")
    .join("\\u007f");
let escapeForLog;

/**
 * The paths `git <args>` lists, NUL-separated. Paths come from `-z`, so a path git would quote (non-ASCII, control
 * characters) is matched as written. Exits on a git failure.
 */
function gitPaths(args, label) {
  return gitOutput(args, label).split("\0").filter(Boolean);
}

/**
 * The environment of every git call: `PATH`, `HOME` and the variables git sets for a hook to name the repository and the
 * index it is committing from (a commit made from a temporary index, `commit -a` or `commit <paths>`, is checked as git
 * will make it), with replace refs off, so `git replace` can't make a commit read as another one.
 */
const GIT_ENV = {
  ...(process.env.PATH === undefined ? {} : { PATH: process.env.PATH }),
  ...(process.env.HOME === undefined ? {} : { HOME: process.env.HOME }),
  ...(process.env.GIT_DIR === undefined
    ? {}
    : { GIT_DIR: process.env.GIT_DIR }),
  ...(process.env.GIT_INDEX_FILE === undefined
    ? {}
    : { GIT_INDEX_FILE: process.env.GIT_INDEX_FILE }),
  ...(process.env.GIT_WORK_TREE === undefined
    ? {}
    : { GIT_WORK_TREE: process.env.GIT_WORK_TREE }),
  GIT_NO_REPLACE_OBJECTS: "1",
};

/** What `git <args>` prints. Exits on a git failure, printing git's stderr escaped. */
function gitOutput(args, label) {
  const r = spawnSync("git", args, {
    encoding: "utf8",
    env: GIT_ENV,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const stderr = String(r.stderr ?? "").trim();
  if (stderr) console.error(`repo-guard: ${escapeForLog(stderr)}`);
  if (r.error || r.status !== 0) {
    console.error(
      `repo-guard: ${label} failed: ${r.error ? errorForLog(r.error) : escapeForLog(r.signal ? `signal ${r.signal}` : `exit ${r.status}`)}`,
    );
    process.exit(1);
  }
  return r.stdout;
}

/** The lines `git <args>` prints. Exits on a git failure. */
function gitLines(args, label) {
  return gitOutput(args, label).split("\n").filter(Boolean);
}

function finish(errors) {
  for (const e of errors) console.log(`ERROR ${e}`);
  if (!errors.length) console.log("repo-guard: ok");
  process.exit(errors.length ? 1 : 0);
}

/** The staged additions, copies, modifications and renames (a rename or copy lists its new path) that are forbidden. */
function staged() {
  const paths = gitPaths(
    ["diff", "--cached", "--name-only", "-z", "--diff-filter=ACMR"],
    "git diff --cached",
  );
  finish(
    paths
      .filter(forbidden)
      .map((f) => `forbidden file is staged: ${escapeForLog(f)}`),
  );
}

const SHA = /^[0-9a-f]{40}$/;
/** A revision `--commits` passes to `git rev-list`: a full SHA, a range of two, or `--not`, `--branches` or `--tags`. */
const revision = (arg) =>
  SHA.test(arg) ||
  /^[0-9a-f]{40}\.\.[0-9a-f]{40}$/.test(arg) ||
  ["--not", "--branches", "--tags"].includes(arg);

/** The commits `revisions` list that add, copy, modify or rename into a forbidden path, merges against each parent. */
function commits(revisions) {
  const bad = revisions.find((r) => !revision(r));
  if (bad !== undefined) {
    console.error(
      `repo-guard: --commits takes full SHAs, A..B of full SHAs, --not, --branches and --tags, not ${escapeForLog(bad)}`,
    );
    process.exit(1);
  }
  if (revisions.every((r) => r.startsWith("--"))) {
    console.error("repo-guard: --commits needs a commit");
    process.exit(1);
  }
  const listed = gitLines(["rev-list", ...revisions, "--"], "git rev-list");
  const errors = [];
  for (const sha of listed) {
    if (!SHA.test(sha)) {
      console.error(
        `repo-guard: git rev-list printed ${escapeForLog(sha)}, not a full SHA`,
      );
      process.exit(1);
    }
    const paths = gitPaths(
      [
        "diff-tree",
        "-r",
        "--root",
        "-m",
        "--name-only",
        "-z",
        "--no-commit-id",
        "--diff-filter=ACMR",
        sha,
      ],
      "git diff-tree",
    );
    for (const f of [...new Set(paths)].filter(forbidden))
      errors.push(`forbidden file in commit ${sha}: ${escapeForLog(f)}`);
  }
  finish(errors);
}

function tracked() {
  finish(
    gitPaths(["ls-files", "-z"], "git ls-files")
      .filter(forbidden)
      .map((f) => `forbidden file is tracked: ${escapeForLog(f)}`),
  );
}

function main(args) {
  if (args.length === 0) tracked();
  else if (args.length === 1 && args[0] === "--staged") staged();
  else if (args[0] === "--commits") commits(args.slice(1));
  else {
    console.error(
      `repo-guard: unknown argument ${escapeForLog(args.find((a) => a !== "--staged") ?? args[0])}`,
    );
    process.exit(1);
  }
}

if (import.meta.main) {
  try {
    ({ errorForLog, escapeForLog } = await import("./cli.mjs"));
    main(process.argv.slice(2));
  } catch (e) {
    console.error(`repo-guard: ${errorForLog(e)}`);
    process.exit(1);
  }
}
