// SPDX-License-Identifier: Apache-2.0
// `wf ci-fail` (GUARD-044) with a stub `gh`.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { testEnv } from "./helpers/env.ts";
import { root } from "./helpers/repo.ts";
import { removeTempDirs, tempDir } from "./helpers/temp.ts";

vi.setConfig({ testTimeout: 30_000 });

afterAll(removeTempDirs);

/** Answers each call from the first rule whose `match` is in the arguments. */
const GH = `import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
const dir = import.meta.dirname;
const key = process.argv.slice(2).join(" ");
appendFileSync(join(dir, "calls"), JSON.stringify(process.argv.slice(2)) + "\\n");
const rules = JSON.parse(readFileSync(join(dir, "rules.json"), "utf8"));
const rule = rules.find((r) => key.includes(r.match));
if (rule === undefined) process.exit(99);
process.stdout.write(rule.stdout ?? "");
process.stderr.write(rule.stderr ?? "");
process.exitCode = rule.code ?? 0;
`;

interface Rule {
  match: string;
  stdout?: string;
  stderr?: string;
  code?: number;
}

function ciFail(rules: Rule[], ...args: string[]) {
  const dir = tempDir("wf-ci-fail-");
  writeFileSync(join(dir, "gh.mjs"), GH);
  writeFileSync(
    join(dir, "gh"),
    '#!/bin/sh\nexec bun --no-env-file "$(dirname "$0")/gh.mjs" "$@"\n',
  );
  chmodSync(join(dir, "gh"), 0o755);
  writeFileSync(join(dir, "rules.json"), JSON.stringify(rules));
  mkdirSync(join(dir, "work"));
  const env = testEnv({
    PATH: `${dir}${delimiter}${process.env["PATH"]}`,
    HOME: dir,
    TMPDIR: dir,
  });
  execFileSync("git", ["init", "-q"], { cwd: join(dir, "work"), env });
  const result = spawnSync(
    "bun",
    ["--no-env-file", join(root, "wf.mjs"), "ci-fail", ...args],
    { cwd: join(dir, "work"), env, encoding: "utf8", timeout: 20_000 },
  );
  const calls = (): string[] =>
    readFileSync(join(dir, "calls"), "utf8")
      .trim()
      .split("\n")
      .map((l) => (JSON.parse(l) as string[]).join(" "));
  return { ...result, calls };
}

const at = "2026-01-02T03:04:05.1234567Z";
const log = (...lines: string[]): string =>
  lines.map((l) => `check (x)\tRun tests\t${at} ${l}\n`).join("");

const jobs = (...list: [number, string, string][]): Rule => ({
  match: "--json jobs",
  stdout: JSON.stringify({
    jobs: list.map(([databaseId, name, conclusion]) => ({
      databaseId,
      name,
      conclusion,
    })),
  }),
});

const RUN = "12345678901";

describe("wf ci-fail arguments [GUARD-044]", () => {
  it("[GUARD-044] prints the usage and exits 2", () => {
    for (const args of [
      [],
      ["x"],
      ["1", "2"],
      ["1", "--pr", "--run"],
      ["-x"],
    ]) {
      const r = ciFail([], ...args);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("usage: wf ci-fail");
    }
  });

  it("[GUARD-044] takes up to 7 digits as a pull request and more as a run, unless told", () => {
    const none = { match: "", stdout: '{"jobs":[]}' };
    const empty = { match: "pr checks", stdout: "[]" };
    expect(ciFail([empty, none], "9999999").calls()[0]).toContain("pr checks");
    expect(ciFail([empty, none], "10000000").calls()[0]).toContain("run view");
    expect(ciFail([empty, none], "5", "--run").calls()[0]).toContain(
      "run view",
    );
    expect(ciFail([empty, none], RUN, "--pr").calls()[0]).toContain(
      "pr checks",
    );
  });
});

describe("wf ci-fail [GUARD-044]", () => {
  it("[GUARD-044] shows each failed job's failing lines without columns, times or colors", () => {
    const text = `\uFEFF${log(
      "installing",
      " \u001b[41m FAIL \u001b[0m test/a.test.ts > one",
      "AssertionError: expected 1 to be 2",
      "Expected: 2",
      " ❯ test/a.test.ts:3:5",
      "      Tests  1 failed | 3 passed (4)",
      "##[error]Process completed with exit code 1.",
    )}`;
    const r = ciFail(
      [
        jobs([1, "good", "success"], [2, "check \u001b\n::x", "failure"]),
        { match: "--job 2 --log-failed", stdout: text },
      ],
      RUN,
    );
    expect({ status: r.status, stderr: r.stderr }).toEqual({
      status: 0,
      stderr: "",
    });
    const out = r.stdout.trimEnd().split("\n");
    expect(out[0]).toBe('job "check \\u001b\\n::x" (failure)');
    expect(out.slice(1, -1)).toEqual([
      '  "  FAIL  test/a.test.ts > one"',
      '  "AssertionError: expected 1 to be 2"',
      '  "Expected: 2"',
      '  " ❯ test/a.test.ts:3:5"',
      '  "      Tests  1 failed | 3 passed (4)"',
      '  "\\u0023\\u0023[error]Process completed with exit code 1."',
    ]);
    const path = /^ {2}log: (.*)$/.exec(out.at(-1) ?? "")?.[1] ?? "";
    expect(readFileSync(path, "utf8")).toBe(text.slice(1));
  });

  it("[GUARD-044] drops escapes written as text, passing tests, the step's script and cache sizes", () => {
    const r = ciFail(
      [
        jobs([2, "j", "failure"]),
        {
          match: "--log-failed",
          stdout: log(
            '^[[36;1m  echo "::error::not this"^[[0m',
            '\u001b[36;1m  echo "::error::nor this"\u001b[0m',
            "Received 499 of 499 (100.0%), 56.6 MBs/sec",
            "  fail-on-cache-miss: false",
            "  @app/pkg test:    ^[[32m✓^[[39m a prune that fails is retried and can make a build fail ^[[2m(15)^[[22m",
            "^[[41m^[[1m FAIL ^[[22m^[[49m test/a.test.ts",
            'Received: ^[[31m"2"^[[39m',
          ),
        },
      ],
      RUN,
    );
    expect(r.stdout.trimEnd().split("\n").slice(1, -1)).toEqual([
      '  " FAIL  test/a.test.ts"',
      '  "Received: \\"2\\""',
    ]);
  });

  it("[GUARD-044] caps the lines and their length, and counts the rest", () => {
    const r = ciFail(
      [
        jobs([2, "j", "timed_out"]),
        {
          match: "--log-failed",
          stdout: log(
            `Error: ${"x".repeat(500)}`,
            ...Array.from({ length: 50 }, (_, i) => `Error: ${i}`),
          ),
        },
      ],
      RUN,
    );
    const lines = r.stdout.split("\n").filter((l) => l.startsWith('  "'));
    expect(lines).toHaveLength(40);
    expect(lines[0]?.length).toBeLessThan(320);
    expect(r.stdout).toContain("  11 more failing lines in the log");
  });

  it("[GUARD-044] shows the last lines when none looks failing, from the whole log if no step failed", () => {
    const r = ciFail(
      [
        jobs([2, "j", "failure"]),
        { match: "--log-failed", stdout: "" },
        {
          match: "--log",
          stdout: log(...Array.from({ length: 30 }, (_, i) => `line ${i}`)),
        },
      ],
      RUN,
    );
    expect(r.stdout).toContain("no failing line found");
    expect(r.stdout).toContain('"line 29"');
    expect(r.stdout).toContain('"line 15"');
    expect(r.stdout).not.toContain('"line 14"');
  });

  it("[GUARD-044] takes the failed jobs of a pull request from its checks", () => {
    const link = (job: number) =>
      `https://github.com/o/r/actions/runs/1/job/${job}`;
    const r = ciFail(
      [
        {
          match: "pr checks",
          code: 1,
          stdout: JSON.stringify([
            { name: "check", bucket: "fail", link: link(5) },
            { name: "test", bucket: "pass", link: link(6) },
            { name: "e2e", bucket: "pending", link: link(7) },
            {
              name: "CodeQL",
              bucket: "fail",
              link: "https://github.com/o/r/runs/8",
            },
          ]),
        },
        { match: "--job 5 --log-failed", stdout: log("Error: boom") },
      ],
      "7",
    );
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('job "check" (fail)');
    expect(r.stdout).toContain('"Error: boom"');
    expect(r.stdout).toContain(
      'job "CodeQL" (fail): no job log, see "https://github.com/o/r/runs/8"',
    );
    expect(r.stdout).toContain("1 check still pending");
    expect(r.calls().filter((c) => c.includes("--job 6"))).toEqual([]);
  });

  it("[GUARD-044] says when nothing failed", () => {
    const r = ciFail([jobs([1, "a", "success"], [2, "b", "skipped"])], RUN);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("no failed job\n");
  });

  it("[GUARD-044] shows ERROR lines", () => {
    const r = ciFail(
      [
        jobs([2, "j", "failure"]),
        {
          match: "--log-failed",
          stdout: log(
            "  ERROR FIX-001 has no test",
            "ERROR forbidden path x",
            "##[error]Process completed with exit code 1.",
          ),
        },
      ],
      RUN,
    );
    expect(r.stdout).toContain('"  ERROR FIX-001 has no test"');
    expect(r.stdout).toContain('"ERROR forbidden path x"');
    expect(r.stdout).not.toContain("no failing line found");
  });

  it("[GUARD-044] shows the last lines when only the runner's exit code line looks failing", () => {
    const r = ciFail(
      [
        jobs([2, "j", "failure"]),
        {
          match: "--log-failed",
          stdout: log(
            "something odd",
            "##[error]Process completed with exit code 2.",
          ),
        },
      ],
      RUN,
    );
    expect(r.stdout).toContain("no failing line found");
    expect(r.stdout).toContain('"something odd"');
    expect(r.stdout).toContain("exit code 2.");
  });

  it("[GUARD-044] shows the last lines when only the exit lines of the runner and bun run look failing", () => {
    // An ESLint stylish report as `bun run --parallel` prints it, in a script run by `bun run`.
    const lines = [
      "$ bun run --parallel --no-exit-on-error eslint ok",
      "eslint | /home/runner/work/x/x/src/a.ts",
      "eslint |   3:5  error  'x' is assigned a value but never used  no-unused-vars",
      "eslint | \u2716 1 problem (1 error, 0 warnings)",
      "eslint | Exited with code 1",
      'error: script "par" exited with code 1',
      'error: script "checks" exited with code 1',
      "##[error]Process completed with exit code 1.",
    ];
    const r = ciFail(
      [
        jobs([2, "j", "failure"]),
        { match: "--log-failed", stdout: log(...lines) },
      ],
      RUN,
    );
    expect(r.stdout).toContain("no failing line found");
    expect(r.stdout).toContain("no-unused-vars");
  });

  it("[GUARD-044] counts a cancelled check or job and exits 1", () => {
    const run = ciFail([jobs([1, "a", "success"], [2, "b", "cancelled"])], RUN);
    const pr = ciFail(
      [
        {
          match: "pr checks",
          stdout: JSON.stringify([
            { name: "test", bucket: "cancel", link: "x" },
            { name: "lint", bucket: "pass", link: "x" },
          ]),
        },
      ],
      "7",
    );
    for (const r of [run, pr]) {
      expect(r.status).toBe(1);
      expect(r.stdout).toBe("no failed job (1 cancelled)\n");
    }
    const both = ciFail(
      [
        jobs([2, "j", "failure"], [3, "k", "cancelled"]),
        { match: "--job 2", stdout: log("Error: boom") },
      ],
      RUN,
    );
    expect(both.stdout).toContain("Error: boom");
    expect(both.status).toBe(1);
  });

  it("[GUARD-044] reports the conclusion of a run without jobs", () => {
    const ended = (conclusion: string) =>
      ciFail(
        [{ match: "", stdout: JSON.stringify({ conclusion, jobs: [] }) }],
        RUN,
      );
    const bad = ended("startup_failure");
    expect(bad.status).toBe(1);
    expect(bad.stdout).toBe('no job; the run concluded "startup_failure"\n');
    expect(bad.calls()[0]).toContain("--json jobs,conclusion");
    expect(ended("").status).toBe(1);
    expect(ended("").stdout).toBe("no job; the run has not concluded\n");
    const good = ended("success");
    expect(good.status).toBe(0);
    expect(good.stdout).toBe('no job; the run concluded "success"\n');
  });

  it("[GUARD-044] fails when a query or a log can't be read", () => {
    const broken = ciFail([{ match: "", stderr: "HTTP 404", code: 1 }], RUN);
    expect(broken.status).toBe(1);
    expect(broken.stderr).toContain("HTTP 404");
    const noLog = ciFail(
      [
        jobs([2, "j", "failure"], [3, "k", "failure"]),
        { match: "--job 2", stderr: "still in progress", code: 1 },
        { match: "--job 3", stdout: log("Error: k") },
      ],
      RUN,
    );
    expect(noLog.status).toBe(1);
    expect(noLog.stdout).toContain("still in progress");
    expect(noLog.stdout).toContain('"Error: k"');
    const prBroken = ciFail(
      [{ match: "", stderr: "no pull requests found", code: 1 }],
      "7",
    );
    expect(prBroken.status).toBe(1);
  });
});
