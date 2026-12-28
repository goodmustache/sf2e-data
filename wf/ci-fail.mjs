// SPDX-License-Identifier: Apache-2.0
// `wf ci-fail` (GUARD-044): the failing lines of the failed jobs of a pull request or a workflow run.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs, stripVTControlCharacters } from "node:util";
import { errorForLog, escapeForLog } from "../log.mjs";
import { gh, run as launch, scratchDir } from "./run.mjs";

export const usage =
  "usage: wf ci-fail <pr|run id> [--pr|--run] (up to 7 digits is a pull request, more is a run id)";

const MAX_LINES = 40;
const LAST_LINES = 15;
const MAX_WIDTH = 300;
const QUERY_LIMIT = 120_000;
const TIMESTAMP = /^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z ?/;
/** What a runner or `bun run` prints after any failed command, so it alone says nothing about the failure. */
const EXIT_LINE =
  /##\[error\]Process completed with exit code \d+\.?$|(?:^|\s)error: script "[^"]*" exited with code \d+$/;
/** A color code, also as `gh run view` writes it in a log: the escape character as `^[`. */
const CARET_CODE = /\^\[\[[0-9;]*m/g;
/** A line of a step's script, which a runner prints in bright cyan before it runs it. */
const SCRIPT = ["^[[36;1m", "\u001b[36;1m"];
const FAILING =
  /##\[error\]|(?:^|\s)(?:FAIL|✗|✕|×)\s|\w*Error\b[^:]*:|\berror(?::|\[| TS\d)|(?:^|\s)ERROR\s|^\s*(?:Expected|Received):|❯ .*:\d+:\d+|^\s*(?:Test Files|Tests|Errors) {2}|\b(?:fail|failed|failure)\b(?!-)/;

/** A log line without the job and step columns and the timestamp. */
function content(line) {
  const columns = line.split("\t");
  const rest = columns.length > 2 ? columns.slice(2).join("\t") : line;
  return rest.replace(TIMESTAMP, "");
}

/** The log lines worth reading: no escape codes, and neither a step's script nor a passing test. */
const readable = (log) =>
  log
    .split("\n")
    .map(content)
    .filter((line) => !SCRIPT.some((start) => line.startsWith(start)))
    .map((line) =>
      stripVTControlCharacters(line).replace(CARET_CODE, "").trimEnd(),
    )
    .filter((line) => line !== "" && !/(?:^|\s)✓\s/.test(line));

/** One line of the report: indented, quoted and cut to `MAX_WIDTH` characters. */
const shown = (line) => `  ${escapeForLog(line.slice(0, MAX_WIDTH))}`;

/** The jobs of a run that failed, and what else the report should say. */
async function runJobs(root, id) {
  const { jobs, conclusion } = JSON.parse(
    await gh(["run", "view", id, "--json", "jobs,conclusion"], {
      cwd: root,
      timeout: QUERY_LIMIT,
    }),
  );
  const having = (...conclusions) =>
    jobs.filter((job) => conclusions.includes(job.conclusion));
  const cancelled = having("cancelled").length;
  const running = jobs.filter((job) => !job.conclusion).length;
  return {
    ...(jobs.length === 0 ? { empty: String(conclusion ?? "") } : {}),
    cancelled,
    failed: having("failure", "timed_out", "startup_failure").map((job) => ({
      name: job.name,
      state: job.conclusion,
      id: String(Number(job.databaseId)),
    })),
    notes: [
      ...(cancelled > 0 ? [`${cancelled} cancelled`] : []),
      ...(running > 0 ? [`${running} still running`] : []),
    ],
  };
}

/** The checks of a pull request that failed, with the job of each that is a job of a workflow. */
async function prJobs(root, pr) {
  const { code, stdout, stderr } = await launch(
    "gh",
    ["pr", "checks", pr, "--json", "name,bucket,link"],
    { cwd: root, timeout: QUERY_LIMIT },
  );
  if (!stdout.trim().startsWith("["))
    throw new Error(
      `gh pr checks failed (exit ${code}): ${escapeForLog(stderr.trim())}`,
    );
  const checks = JSON.parse(stdout);
  const count = (bucket) => checks.filter((c) => c.bucket === bucket).length;
  const pending = count("pending");
  const cancelled = count("cancel");
  return {
    cancelled,
    failed: checks
      .filter((c) => c.bucket === "fail")
      .map((c) => ({
        name: c.name,
        state: c.bucket,
        id: /\/actions\/runs\/\d+\/job\/(\d+)/.exec(c.link)?.[1],
        link: c.link,
      })),
    notes: [
      ...(cancelled > 0 ? [`${cancelled} cancelled`] : []),
      ...(pending > 0
        ? [`${pending} ${pending === 1 ? "check" : "checks"} still pending`]
        : []),
    ],
  };
}

/** Prints the failing lines of one job and the path of its log. */
async function report(root, job, dir, out) {
  const read = (which) =>
    gh(["run", "view", "--job", job.id, which], {
      cwd: root,
      timeout: QUERY_LIMIT,
    });
  // A job that ran out of time may have no failed step.
  const log = (await read("--log-failed")) || (await read("--log"));
  const file = join(dir, `job-${job.id}.log`);
  writeFileSync(file, `${log}\n`);
  const lines = readable(log);
  const failing = lines.filter((line) => FAILING.test(line));
  if (failing.every((line) => EXIT_LINE.test(line))) {
    out("  no failing line found; the last lines:");
    for (const line of lines.slice(-LAST_LINES)) out(shown(line));
  } else {
    for (const line of failing.slice(0, MAX_LINES)) out(shown(line));
    if (failing.length > MAX_LINES)
      out(`  ${failing.length - MAX_LINES} more failing lines in the log`);
  }
  out(`  log: ${file}`);
}

export async function run(args, { root, out, err }) {
  let target;
  try {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: { pr: { type: "boolean" }, run: { type: "boolean" } },
    });
    const [id] = positionals;
    if (
      positionals.length === 1 &&
      /^[1-9]\d*$/.test(id) &&
      !(values.pr && values.run)
    )
      target = { id, pr: values.pr || (!values.run && id.length <= 7) };
  } catch {
    // An unknown option: the usage says what is accepted.
  }
  if (target === undefined) {
    err(usage);
    return 2;
  }
  try {
    const { failed, notes, cancelled, empty } = await (
      target.pr ? prJobs : runJobs
    )(root, target.id);
    if (empty !== undefined) {
      out(
        `no job; the run ${empty === "" ? "has not concluded" : `concluded ${escapeForLog(empty)}`}`,
      );
      return empty === "success" ? 0 : 1;
    }
    const also = notes.length > 0 ? ` (${notes.join(", ")})` : "";
    if (failed.length === 0) {
      out(`no failed job${also}`);
      return cancelled > 0 ? 1 : 0;
    }
    const dir = scratchDir("wf-ci-fail-");
    dir.keep();
    let code = cancelled > 0 ? 1 : 0;
    for (const job of failed) {
      const title = `job ${escapeForLog(job.name)} (${escapeForLog(job.state).slice(1, -1)})`;
      if (job.id === undefined) {
        out(`${title}: no job log, see ${escapeForLog(job.link)}`);
        continue;
      }
      out(title);
      try {
        await report(root, job, dir.path, out);
      } catch (e) {
        out(`  cannot read the log: ${errorForLog(e)}`);
        code = 1;
      }
    }
    if (also !== "") out(also.slice(2, -1));
    return code;
  } catch (e) {
    err(`ci-fail: ${errorForLog(e)}`);
    return 1;
  }
}
