#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Repository hygiene checks (zero dependencies). By default, as CI runs it:
//   - no source PDFs or raw extraction output are tracked (DATA-006)
//   - required legal files exist and contain the required notices
// With --staged, as guard-git/githooks/pre-commit runs it: no source PDFs or raw extraction output are staged (DATA-022).
// With --commits <revisions>, as guard-git/githooks/reference-transaction and CI run it: no commit that `git rev-list <revisions>`
// lists adds one (DATA-006, DATA-022).
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

// guard-git's forbidden-path rule and cli.mjs's log helpers, loaded in the try at the end when this runs as a script, so a missing
// or broken guard-git/ fails with one line, which is escaped by `printable` since escapeForLog can't be loaded.
let forbidden, errorForLog, escapeForLog;

/** `text` with each byte that is not printable ASCII, and each `#`, written as `?`. */
const printable = (text) =>
  Array.from(Buffer.from(String(text)), (b) =>
    b >= 0x20 && b < 0x7f && b !== 0x23 ? String.fromCharCode(b) : "?",
  ).join("");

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
  const errors = gitPaths(["ls-files", "-z"], "git ls-files")
    .filter(forbidden)
    .map((f) => `forbidden file is tracked: ${escapeForLog(f)}`);

  for (const f of ["LICENSE", "NOTICE", "LEGAL.md"]) {
    if (!existsSync(f)) errors.push(`missing required file: ${f}`);
  }

  if (existsSync("LEGAL.md")) {
    const legal = readFileSync("LEGAL.md", "utf8");
    const required = [
      "uses trademarks and/or copyrights owned by Paizo Inc., used under Paizo's Community Use Policy (paizo.com/licenses/communityuse)",
      "We are expressly prohibited from charging you to use or access this content.",
      "is not published, endorsed, or specifically approved by Paizo.",
      "is an unofficial, free, non-commercial community project. It is not affiliated with Paizo Inc. It does not use Paizo's trade dress, logos, or artwork.",
      "This product is licensed under the ORC License located at the Library of Congress at TX 9-307-067",
      "Reserved Material",
      "Expressly Designated Licensed Material",
      "**Free.** Access to this project is and will remain free of charge",
      "Game mechanics in this repository, whether reproduced, paraphrased or summarized",
    ];
    for (const r of required)
      if (!legal.includes(r))
        errors.push(
          `LEGAL.md is missing required notice text: ${escapeForLog(r)}`,
        );
  }

  if (existsSync("LICENSE")) {
    const license = readFileSync("LICENSE", "utf8").replace(/\s+/g, " ");
    const carveOut =
      "`reserved-terms.yaml` is not game data and is not licensed under the ORC License. It lists Paizo proper nouns (Reserved Material) so validation can check how the game data uses them, and uses them only as descriptive references under Paizo's Community Use Policy (see LEGAL.md).";
    if (!license.includes(carveOut))
      errors.push(
        "LICENSE is missing the reserved-terms.yaml carve-out paragraph",
      );
    const scope =
      "(everything outside the `tools/` directory, except `reserved-terms.yaml` at the repository root)";
    if (!license.includes(scope))
      errors.push("LICENSE is missing the reserved-terms.yaml scope clause");
  }

  if (existsSync("NOTICE")) {
    const sentences = [
      "The game data in this repository is licensed under the ORC License (see LICENSE).",
      "reserved-terms.yaml is not game data: it lists Paizo proper nouns, used under Paizo's Community Use Policy.",
    ];
    const notice = readFileSync("NOTICE", "utf8").replace(/\s+/g, " ");
    if (!sentences.every((x) => notice.includes(x)))
      errors.push(
        "NOTICE is missing the game-data and reserved-terms.yaml statements",
      );
  }

  finish(errors);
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
    ({ forbidden } = await import("../guard-git/forbidden.mjs"));
    ({ errorForLog, escapeForLog } = await import("./cli.mjs"));
    if (typeof forbidden !== "function")
      throw new Error("guard-git/forbidden.mjs has no forbidden export");
  } catch (e) {
    console.error(
      `repo-guard: guard-git/ is missing or incomplete: ${printable(e instanceof Error ? e.message : e)}`,
    );
    process.exit(1);
  }
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(`repo-guard: ${errorForLog(e)}`);
    process.exit(1);
  }
}
