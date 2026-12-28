// SPDX-License-Identifier: Apache-2.0
// The entry point of the workflow commands (GUARD-036). Each command's module is loaded only when it is named.
import { existsSync } from "node:fs";
import { errorForLog } from "./log.mjs";
import { git } from "./wf/run.mjs";

/** Each command's module and one-line summary. */
const COMMANDS = new Map([
  ["gate", ["wf/gate.mjs", "run the checks, the guard and the suite"]],
  ["t", ["wf/test.mjs", "run tests quietly, under the test lock"]],
  ["show", ["wf/show.mjs", "show a requirement or ruling"]],
  ["mutate", ["wf/mutate.mjs", "check that tests fail for each mutant"]],
  ["commit", ["wf/commit.mjs", "check, commit and autosquash"]],
  ["ship", ["wf/ship.mjs", "sign, verify, push and open the pull request"]],
  ["land", ["wf/land.mjs", "check a pull request and print the merge command"]],
  ["ci-fail", ["wf/ci-fail.mjs", "show the failing lines of failed jobs"]],
  ["wt", ["wf/wt.mjs", "create, check and remove worktrees"]],
]);

const out = (text) => void process.stdout.write(`${text}\n`);
const err = (text) => void process.stderr.write(`${text}\n`);

const list = () =>
  [
    "usage: wf <command> [args]; wf <command> --help",
    ...[...COMMANDS].map(
      ([name, [, summary]]) => `  ${name.padEnd(8)}  ${summary}`,
    ),
  ].join("\n");

async function main([name, ...args]) {
  if (name === undefined || name === "--help") {
    out(list());
    return 0;
  }
  const entry = COMMANDS.get(name);
  if (entry === undefined) {
    err(list());
    return 2;
  }
  const url = new URL(entry[0], import.meta.url);
  if (!existsSync(url)) {
    err(`wf ${name} is not available: ${entry[0]} is missing`);
    return 2;
  }
  const command = await import(url.href);
  if (args[0] === "--help") {
    out(command.usage);
    return 0;
  }
  const cwd = process.cwd();
  const root = await git(["rev-parse", "--show-toplevel"], { cwd });
  const code = await command.run(args, { root, cwd, out, err });
  if (!Number.isInteger(code))
    throw new Error(`wf ${name}: run returned no exit code`);
  return code;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (e) {
  err(errorForLog(e).split("\n").join(" "));
  process.exitCode = 1;
}
