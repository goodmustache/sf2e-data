// SPDX-License-Identifier: Apache-2.0
// `wf t`: the repository's tests under the test lock, with only their failures, counts and log printed (GUARD-038).
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs, stripVTControlCharacters } from "node:util";
import { errorForLog, escapeForLog } from "../log.mjs";
import {
  failures,
  onlyNamed,
  run as start,
  scratchDir,
  withTestLock,
} from "./run.mjs";

export const usage = "usage: wf t [files…] [-t name] [--timeout <seconds>]";

const CONFIG = /^vite(?:st)?\.config\.[cm]?[jt]s$/;
/** A `test` script holding one of these starts several processes at once. */
const SEVERAL = /(?:^|\s)(?:--parallel|--workspaces|--filter|-F)(?=[\s=]|$)/;
/** A line of failures() that says what failed; others can be errors a passing test logged. */
const FAILURE = /^ FAIL |^No test files found/;
/** The line Bun prints for a process of such a script that failed. */
const FAILED = /^(?:Exited with code [1-9]|Signaled: )/;
const MOST_LINES = 100;
const TAIL_LINES = 20;
/** Seconds the runs of one `wf t` may take together. */
const TIME_LIMIT = 1800;

/** The closest directory from `path` up to `root` with a package.json and a Vitest or Vite configuration, else `root`. */
function packageOf(root, path) {
  let dir = statSync(path).isDirectory() ? path : dirname(path);
  while (
    dir !== root &&
    !(
      existsSync(join(dir, "package.json")) &&
      readdirSync(dir).some((name) => CONFIG.test(name))
    )
  )
    dir = dirname(dir);
  return dir;
}

/** The absolute path of the argument `file`, or null when it isn't an existing path under `root`. */
function inside(root, file) {
  const path = resolve(root, file);
  const from = relative(root, path);
  if (from === ".." || from.startsWith(`..${sep}`) || isAbsolute(from))
    return null;
  return existsSync(path) ? path : null;
}

/**
 * The lines of a run's output by the process that printed them. When the script starts several (`prefixed`), Bun puts
 * `<script> | ` and `<package> <script>: ` before each line, which become the label.
 */
function byProcess(text, prefixed) {
  const groups = new Map();
  for (let line of stripVTControlCharacters(text).split("\n")) {
    const labels = [];
    for (const prefix of prefixed
      ? [/^(\S+) +\| /, /^(\S+) test(?::\S+)?: ?/]
      : []) {
      const found = prefix.exec(line);
      if (found === null) continue;
      labels.push(found[1]);
      line = line.slice(found[0].length);
    }
    const label = labels.join(" ");
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(line);
  }
  return groups;
}

const quoted = (line) => `  ${escapeForLog(line)}`;

const tail = (lines) =>
  lines
    .filter((line) => line.trim() !== "")
    .slice(-TAIL_LINES)
    .map(quoted);

const capped = (lines) =>
  lines.length > MOST_LINES
    ? [
        ...lines.slice(0, MOST_LINES),
        `${lines.length - MOST_LINES} more lines in the log`,
      ]
    : lines;

/**
 * What a failed run says failed: for each process Bun reports as failed, its failing lines, and the end of its output when
 * none of them says what failed. Without such a report, the failing lines of the whole output, and its end likewise.
 */
function failureLines(text, groups) {
  const failed = [...groups].filter(([, lines]) =>
    lines.some((line) => FAILED.test(line)),
  );
  const out = [];
  let explained = false;
  for (const [name, lines] of failed.length > 0 ? failed : groups) {
    let found = failures(lines.join("\n")).lines;
    // Vitest prints what failed after everything the tests logged.
    const first = found.findIndex((line) => FAILURE.test(line));
    const says = first !== -1;
    if (says) found = found.slice(first);
    explained ||= says;
    // A process that only passes on the failure of one it started.
    if (
      found.length === 0 &&
      failed.some(([other]) => other.startsWith(`${name} `))
    )
      continue;
    const block = found.map(quoted);
    if (failed.length > 0 && !says) block.push(...tail(lines));
    if (block.length > 0 && name !== "") out.push(`${escapeForLog(name)}:`);
    out.push(...capped(block));
  }
  if (failed.length === 0 && !explained)
    out.push(...tail(stripVTControlCharacters(text).split("\n")));
  return out;
}

/** What one finished run prints: what failed, then its counts; and whether a test ran. */
function summary(text, { code, signal }, { label, prefixed }) {
  const groups = byProcess(text, prefixed);
  const counts = [];
  let ran = false;
  for (const [source, lines] of groups) {
    const name = [label, source].filter((part) => part !== "").join(" ");
    for (const count of failures(lines.join("\n")).counts) {
      counts.push(
        `${name === "" ? "" : `${prefixed ? escapeForLog(name) : name}: `}${escapeForLog(count)}`,
      );
      if (/^Tests .*\d+ (?:passed|failed|expected fail)/.test(count))
        ran = true;
    }
  }
  const failing = code === 0 ? [] : failureLines(text, groups);
  if (label !== "" && failing.length > 0 && !prefixed)
    failing.unshift(`${escapeForLog(label)}:`);
  if (code === null) failing.push(`killed by ${signal}`);
  return { lines: [...failing, ...counts], ran };
}

/**
 * Runs the tests of the repository at `root`: its `test` script, or `vitest run` on `files` (relative to `root`) in the packages
 * that hold them, within `timeout` seconds once the lock is held. Resolves `{ code, lines }`: the exit code and the lines to
 * print, or `{ code: 2, error }` for a bad argument and `{ code: 1, error }` when there is nothing to run.
 */
export async function runTests({
  root,
  files = [],
  name,
  timeout = TIME_LIMIT,
}) {
  const pattern = name === undefined ? [] : ["-t", name];
  const runs = [];
  let prefixed = false;
  if (files.length === 0) {
    const { scripts } = JSON.parse(
      readFileSync(join(root, "package.json"), "utf8"),
    );
    const script = scripts?.test;
    if (script === undefined)
      return { code: 1, error: "no test script in package.json" };
    prefixed = SEVERAL.test(script);
    if (prefixed && name !== undefined)
      return {
        code: 2,
        error:
          "-t needs files here: the test script runs several processes, which it can't be passed to",
      };
    runs.push({ dir: root, named: [] });
  } else {
    const packages = new Map();
    for (const file of files) {
      const path = inside(root, file);
      if (path === null)
        return {
          code: 2,
          error: `not a file of this repository: ${escapeForLog(file)}`,
        };
      const dir = packageOf(root, path);
      if (!packages.has(dir)) packages.set(dir, new Set());
      packages.get(dir).add(path);
    }
    for (const [dir, paths] of packages) {
      const filters = [...paths].map((path) => relative(dir, path));
      runs.push({
        dir,
        // The package's own directory among them means all of its tests.
        filters: filters.includes("") ? [] : filters,
        named: [...paths],
      });
    }
  }

  const logs = scratchDir("wf-test-");
  logs.keep();
  return withTestLock(
    async () => {
      const deadline = performance.now() + timeout * 1000;
      const lines = [];
      const paths = [];
      let code = 0;
      let ran = false;
      let expired = false;
      /** Runs Bun in `dir` with its output in `log`, ended at the deadline. */
      const bun = async (args, dir, log) => {
        const result = await start(
          process.execPath,
          ["--no-env-file", ...args],
          {
            cwd: dir,
            log,
            timeout: Math.max(1, Math.ceil(deadline - performance.now())),
          },
        );
        expired = result.code !== 0 && performance.now() >= deadline - 20;
        return result;
      };
      for (const [i, { dir, filters, named }] of runs.entries()) {
        const label = runs.length > 1 ? relative(root, dir) || "." : "";
        const where = escapeForLog(relative(root, dir) || ".");
        const report = (log, result) => {
          const done = summary(readFileSync(log, "utf8"), result, {
            label,
            prefixed,
          });
          lines.push(...done.lines);
          ran ||= done.ran;
          code ||= result.code ?? 1;
          return done;
        };
        const log = join(logs.path, `test-${i + 1}.log`);
        let args = ["run", "test", ...pattern];
        if (files.length > 0) {
          const json = join(logs.path, `list-${i + 1}.json`);
          const listLog = join(logs.path, `list-${i + 1}.log`);
          const vitest = ["--bun", "vitest"];
          const listed = await bun(
            [...vitest, "list", "--filesOnly", `--json=${json}`, ...filters],
            dir,
            listLog,
          );
          if (listed.code !== 0) {
            paths.push(listLog);
            report(listLog, listed);
            if (expired) break;
            continue;
          }
          const { wanted, missing, exclude } = onlyNamed(
            readFileSync(json, "utf8"),
            named,
          );
          for (const path of missing) {
            lines.push(
              `not run by the runner: ${escapeForLog(relative(root, path) || ".")}`,
            );
            code ||= 1;
          }
          if (wanted.length === 0) continue;
          args = [...vitest, "run", ...filters, ...exclude, ...pattern];
        }
        const result = await bun(args, dir, log);
        paths.push(log);
        const done = report(log, result);
        if (expired) break;
        if (
          files.length > 0 &&
          name !== undefined &&
          !done.ran &&
          result.code === 0
        )
          lines.push(`no test matched ${escapeForLog(name)} in ${where}`);
      }
      if (expired) {
        lines.push(`timed out after ${timeout} s`);
        code = 1;
      } else if (!ran) {
        lines.push("no test ran");
        code ||= 1;
      }
      return { code, lines: [...lines, ...paths.map((p) => `log: ${p}`)] };
    },
    { need: prefixed ? 2 : 1 },
  );
}

export async function run(args, { root, out, err }) {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: {
        testNamePattern: { type: "string", short: "t" },
        timeout: { type: "string" },
      },
    });
    const { timeout } = parsed.values;
    if (timeout !== undefined && !/^[1-9]\d{0,5}$/.test(timeout))
      throw new Error("--timeout takes a whole number of seconds");
  } catch (e) {
    err(`${errorForLog(e)}\n${usage}`);
    return 2;
  }
  const { code, lines, error } = await runTests({
    root,
    files: parsed.positionals,
    name: parsed.values.testNamePattern,
    timeout: parsed.values.timeout && Number(parsed.values.timeout),
  });
  if (error !== undefined) err(code === 2 ? `${error}\n${usage}` : error);
  else for (const line of lines) out(line);
  return code;
}
