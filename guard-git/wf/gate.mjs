// SPDX-License-Identifier: Apache-2.0
// `wf gate`: the checks, the guard, the spec check against the sibling repositories and the suite (GUARD-037).
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseArgs, stripVTControlCharacters } from "node:util";
import { errorForLog, escapeForLog } from "../log.mjs";
import { git, run as start, scratchDir, tryGit } from "./run.mjs";
import { runTests } from "./test.mjs";

export const usage = "usage: wf gate [--no-test]";

const REPOS = ["telescope", "sf2e-schema", "sf2e-data", "guard-git"];
const TAIL_LINES = 40;
/** A warning of the spec check, alone or behind the prefix of `bun run --parallel`. */
const WARNING = /^(?:[^|]*\| )?\s*warn\s/;
/** A script that means the same split at spaces as to a shell. */
const PLAIN_SCRIPT = /^[\w@%+=:,./^~ -]*$/;

/** Runs Bun with `args` in `root`: its exit code, and for a failure the end of its output and the log. */
async function bun(args, { root, log }) {
  const { code, signal } = await start(
    process.execPath,
    ["--no-env-file", ...args],
    {
      cwd: root,
      log,
    },
  );
  if (code === 0) return { code, lines: [] };
  const lines = stripVTControlCharacters(readFileSync(log, "utf8"))
    .split("\n")
    .filter((line) => line.trim() !== "" && !WARNING.test(line))
    .slice(-TAIL_LINES)
    .map((line) => `  ${escapeForLog(line)}`);
  if (code === null) lines.push(`  killed by ${signal}`);
  return { code: code ?? 1, lines: [...lines, `  log: ${log}`] };
}

const commit = (dir, revision) =>
  git(["rev-parse", "--verify", `${revision}^{commit}`], { cwd: dir });

/**
 * Where each other repository is read: the worktree with the slug of the one at `root`, else origin/main of the main checkout
 * beside this repository's, exported into `into`. Resolves the `--sibling` arguments and a line per repository.
 */
async function siblings(root, into) {
  const main = dirname(
    await git(["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd: root,
    }),
  );
  const own = basename(main);
  const slug =
    main !== root && basename(root).startsWith(`${own}-`)
      ? basename(root).slice(own.length + 1)
      : undefined;
  const args = [];
  const sources = [];
  for (const repo of REPOS.filter((name) => name !== own)) {
    const found = (dir, source) => {
      args.push("--sibling", `${repo}=${dir}`);
      sources.push(`  sibling ${repo}: ${source}`);
    };
    const worktree = join(dirname(root), `${repo}-${slug}`);
    if (slug !== undefined && existsSync(join(worktree, ".git"))) {
      found(worktree, `worktree ${worktree}`);
      continue;
    }
    const checkout = join(dirname(main), repo);
    const head = existsSync(join(checkout, ".git"))
      ? await tryGit(
          ["rev-parse", "--verify", "refs/remotes/origin/main^{commit}"],
          {
            cwd: checkout,
          },
        )
      : undefined;
    if (head?.code !== 0) {
      sources.push(`  sibling ${repo}: not found`);
      continue;
    }
    const sha = head.stdout.trim();
    const tar = join(into, `${repo}.tar`);
    const dir = join(into, repo);
    mkdirSync(dir);
    await git(["archive", "--format=tar", "-o", tar, sha], { cwd: checkout });
    const unpacked = await start("tar", ["-xf", tar, "-C", dir]);
    if (unpacked.code !== 0)
      throw new Error(`cannot unpack ${escapeForLog(tar)}`);
    found(dir, `origin/main ${sha.slice(0, 12)} of ${checkout}`);
  }
  return { args, sources };
}

/** The spec check again, with the siblings and the options of the repository's `spec:check` script. */
async function siblingCheck({ root, log }) {
  const { scripts } = JSON.parse(
    readFileSync(join(root, "package.json"), "utf8"),
  );
  const script = scripts?.["spec:check"];
  if (script === undefined) return { skipped: "no spec:check script" };
  const { args, sources } = await siblings(
    root,
    scratchDir("wf-sibling-").path,
  );
  if (args.length === 0) return { skipped: "no sibling found", lines: sources };
  const [command, file, ...options] = script.trim().split(/ +/);
  if (
    !PLAIN_SCRIPT.test(script) ||
    command !== "bun" ||
    !file?.endsWith("spec-check.mjs")
  )
    return {
      code: 1,
      lines: [
        `  cannot take the options from the spec:check script, which is not \`bun <path>spec-check.mjs <options>\`: ${escapeForLog(script)}`,
      ],
    };
  const done = await bun([file, ...options, ...args], { root, log });
  return { code: done.code, lines: [...sources, ...done.lines] };
}

export async function run(args, { root, out, err }) {
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: { "no-test": { type: "boolean" } },
    }));
  } catch (e) {
    err(`${errorForLog(e)}\n${usage}`);
    return 2;
  }
  const logs = scratchDir("wf-gate-");
  logs.keep();
  let failed = false;
  const step = async (name, work) => {
    let done;
    try {
      done = await work(join(logs.path, `${name.replace(/\W+/g, "-")}.log`));
    } catch (e) {
      done = { code: 1, lines: [`  ${errorForLog(e)}`] };
    }
    const { code, skipped, lines = [] } = done;
    out(
      `${name}: ${skipped === undefined ? `exit ${code}` : `skipped (${skipped})`}`,
    );
    for (const line of lines) out(line);
    failed ||= skipped === undefined && code !== 0;
  };

  await step("checks", (log) => bun(["run", "checks"], { root, log }));

  const guard = "scripts/repo-guard.mjs";
  if (existsSync(join(root, guard))) {
    await step("guard commits", async (log) => {
      const range = `${await commit(root, "refs/remotes/origin/main")}..${await commit(root, "HEAD")}`;
      return bun([guard, "--commits", range], { root, log });
    });
    await step("guard tree", (log) => bun([guard], { root, log }));
  } else await step("guard", () => ({ skipped: `no ${guard}` }));

  await step("spec:check siblings", (log) => siblingCheck({ root, log }));

  await step("suite", async () => {
    if (values["no-test"]) return { skipped: "--no-test" };
    const { code, lines, error } = await runTests({ root });
    return { code, lines: error === undefined ? lines : [`  ${error}`] };
  });

  out(`logs: ${logs.path}`);
  return failed ? 1 : 0;
}
