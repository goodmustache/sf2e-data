// SPDX-License-Identifier: Apache-2.0
// `wf t` (GUARD-038), run on temporary repositories with the real Vitest.
import { spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { withTestLock } from "../wf/run.mjs";
import { testEnv } from "./helpers/env.ts";
import { root } from "./helpers/repo.ts";
import { removeTempDirs, tempDir } from "./helpers/temp.ts";

vi.setConfig({ testTimeout: 60_000 });

afterEach(() => void vi.unstubAllEnvs());
afterAll(removeTempDirs);

const tmp = realpathSync(tempDir("wf-t-tmp-"));

const config = (include: string) =>
  `export default { test: { include: [${JSON.stringify(include)}] } };\n`;
const testFile = (...cases: string[]) =>
  `import { expect, it } from "vitest";\n${cases.join("\n")}\n`;
const PASS = 'it("adds", () => expect(1 + 1).toBe(2));';
const FAIL = 'it("subtracts", () => expect(2 - 1, "the difference").toBe(7));';

/** A git repository holding `files`, with the `test` script `script` and guard-git's node_modules. */
function repository(
  files: Record<string, string>,
  script: string | null = "bun --bun vitest run",
  others: Record<string, string> = {},
): string {
  const dir = realpathSync(tempDir("wf-t-repo-"));
  const all: Record<string, string> = {
    "package.json": JSON.stringify({
      name: "host",
      private: true,
      type: "module",
      workspaces: ["packages/*"],
      scripts: script === null ? {} : { test: script, ...others },
    }),
    "vitest.config.ts": config("tests/**/*.test.ts"),
    ...files,
  };
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
  spawnSync("git", ["init", "-q"], { cwd: dir, env: testEnv() });
  return dir;
}

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

function start(args: string[], cwd: string) {
  const child = spawn(
    process.execPath,
    ["--no-env-file", join(root, "wf.mjs"), "t", ...args],
    { cwd, env: testEnv({ TMPDIR: tmp }) },
  );
  const result: Run = { status: null, stdout: "", stderr: "" };
  child.stdout.on("data", (c) => (result.stdout += String(c)));
  child.stderr.on("data", (c) => (result.stderr += String(c)));
  const done = new Promise<Run>((resolve) =>
    child.on("close", (status) => resolve({ ...result, status })),
  );
  return { result, done };
}

const wfT = (args: string[], cwd: string) => start(args, cwd).done;

const logs = (stdout: string): string[] =>
  [...stdout.matchAll(/^log: (.+)$/gm)].map((m) => m[1] ?? "");

const NOISY =
  'it("logs", () => { console.error("TypeError: logged and expected"); });';

describe("wf t [GUARD-038]", () => {
  it("[GUARD-038] runs the test script and prints the counts and the log", async () => {
    const repo = repository({ "tests/a.test.ts": testFile(PASS) });
    const r = await wfT([], repo);
    expect(r.status).toBe(0);
    const lines = r.stdout.trimEnd().split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain("Test Files  1 passed (1)");
    expect(lines[1]).toContain("Tests  1 passed (1)");
    const [log] = logs(r.stdout);
    expect(readFileSync(log ?? "", "utf8")).toContain("tests/a.test.ts");
  });

  it("[GUARD-038] prints failing tests with their messages and returns the runner's code", async () => {
    const repo = repository({ "tests/a.test.ts": testFile(PASS, FAIL) });
    const r = await wfT([], repo);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("FAIL  tests/a.test.ts > subtracts");
    expect(r.stdout).toContain("the difference: expected 1 to be 7");
    expect(r.stdout).toContain("1 failed | 1 passed (2)");
    expect(logs(r.stdout)).toHaveLength(1);
  });

  it("[GUARD-038] prints at most 100 lines of a process's failures", async () => {
    const cases = Array.from(
      { length: 120 },
      (_, i) => `it("case ${i}", () => expect(1).toBe(2));`,
    );
    const repo = repository({ "tests/a.test.ts": testFile(...cases) });
    const r = await wfT([], repo);
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/\n\d+ more lines in the log\n/);
    const shown = r.stdout.split("\n").filter((l) => l.startsWith('  "'));
    expect(shown).toHaveLength(100);
  });

  it("[GUARD-038] returns a runner's own exit code and shows the end of the log", async () => {
    const repo = repository({}, "echo the-runner-broke; exit 7");
    const r = await wfT([], repo);
    expect(r.status).toBe(7);
    expect(r.stdout).toContain('"the-runner-broke"');
  });

  it("[GUARD-038] runs files named from the top level in the packages that hold them, one after another", async () => {
    const repo = repository({
      "tests/a.test.ts": testFile(PASS),
      "tests/other.test.ts": testFile(FAIL),
      "packages/p/package.json": '{"name":"p","type":"module"}',
      "packages/p/vitest.config.ts": config("src/**/*.test.ts"),
      "packages/p/src/b.test.ts": testFile(PASS),
    });
    mkdirSync(join(repo, "packages", "p", "src", "deep"));
    const r = await wfT(
      ["packages/p/src/b.test.ts", "tests/a.test.ts"],
      join(repo, "packages", "p", "src"),
    );
    expect(r.status, r.stdout).toBe(0);
    expect(r.stdout).toContain('packages/p: "Tests  1 passed (1)"');
    expect(r.stdout).toContain('.: "Tests  1 passed (1)"');
    expect(r.stdout.indexOf("packages/p:")).toBeLessThan(
      r.stdout.indexOf('.: "'),
    );
    expect(logs(r.stdout)).toHaveLength(2);
  });

  it("[GUARD-038] fails when a named file is one the runner does not run", async () => {
    const repo = repository({
      "tests/a.test.ts": testFile(PASS),
      "outside.test.ts": testFile(PASS),
    });
    const r = await wfT(["tests/a.test.ts", "outside.test.ts"], repo);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('not run by the runner: "outside.test.ts"');
  });

  it("[GUARD-038] runs exactly the named files, whatever else holds their path", async () => {
    const repo = repository({
      "vitest.config.ts": config("**/*.test.ts"),
      "tests/a.test.ts": testFile(PASS),
      "tools/tests/a.test.ts": testFile(FAIL),
      "tools/[id] (x)/tests/a.test.ts": testFile(FAIL),
    });
    for (const named of ["tests/a.test.ts", "tests"]) {
      const r = await wfT([named], repo);
      expect(r.status, r.stdout).toBe(0);
      expect(r.stdout).toContain("Test Files  1 passed (1)");
    }
    const both = await wfT(["tests/a.test.ts", "tools/tests/a.test.ts"], repo);
    expect(both.stdout).toContain("1 failed | 1 passed (2)");
    const whole = await wfT([".", "tests/a.test.ts"], repo);
    expect(whole.stdout).toContain("2 failed | 1 passed (3)");
  });

  it("[GUARD-038] takes a file's path as text, not as a pattern", async () => {
    const repo = repository({
      "vitest.config.ts": config("**/*.test.ts"),
      "tests/a.test.ts": testFile(PASS),
      "x/tests/a.test.ts": testFile(PASS),
      "[x]/tests/a.test.ts": testFile(FAIL),
    });
    const r = await wfT(["tests/a.test.ts", "x/tests/a.test.ts"], repo);
    expect(r.status, r.stdout).toBe(0);
    expect(r.stdout).toContain("Test Files  2 passed (2)");
  });

  it("[GUARD-038] compares the named files by name with those the runner runs", async () => {
    const repo = repository({
      "vitest.config.ts": config("{tests,tools}/**/*.test.ts"),
      "tests/a.test.ts": testFile(PASS),
      "tools/tests/a.test.ts": testFile(PASS),
      "only/x.test.ts": testFile(PASS),
    });
    const r = await wfT(["tests/a.test.ts", "only/x.test.ts"], repo);
    expect(r.status, r.stdout).toBe(1);
    expect(r.stdout).toContain('not run by the runner: "only/x.test.ts"');
    expect(r.stdout).toContain("Test Files  1 passed (1)");

    const none = await wfT(["only/x.test.ts"], repo);
    expect(none.status).toBe(1);
    expect(none.stdout).toContain('not run by the runner: "only/x.test.ts"');
    expect(none.stdout).toContain("no test ran");
    expect(logs(none.stdout)).toEqual([]);
  });

  it("[GUARD-038] prints no logged error of a passing run as a failure", async () => {
    const repo = repository({ "tests/a.test.ts": testFile(NOISY) });
    for (const args of [[], ["tests/a.test.ts"]]) {
      const r = await wfT(args, repo);
      expect(r.status).toBe(0);
      expect(r.stdout.trimEnd().split("\n"), r.stdout).toHaveLength(3);
    }
  });

  it("[GUARD-038] shows what failed, however many errors the tests logged", async () => {
    const many =
      'it("logs", () => { for (let i = 0; i < 150; i++) console.error("TypeError: logged and expected"); });';
    const repo = repository({ "tests/a.test.ts": testFile(many, FAIL) });
    const r = await wfT([], repo);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("FAIL  tests/a.test.ts > subtracts");
    expect(r.stdout).toContain("the difference: expected 1 to be 7");
    expect(r.stdout).not.toContain("logged and expected");
  });

  it("[GUARD-038] names a failed process though a passing one logged errors", async () => {
    const repo = repository(
      { "tests/a.test.ts": testFile(NOISY) },
      "bun run --parallel --no-exit-on-error good bad",
      { good: "bun --bun vitest run", bad: "echo the-real-cause; exit 3" },
    );
    const r = await wfT([], repo);
    expect(r.status).toBe(3);
    expect(r.stdout).toMatch(/^"bad":\n {2}"the-real-cause"/m);
    expect(r.stdout).not.toContain("TypeError: logged");
  });

  it("[GUARD-038] shows the end of the log when error lines don't say what failed", async () => {
    const repo = repository(
      { "tests/a.test.ts": testFile(NOISY) },
      "bun --bun vitest run && echo the-real-cause && false",
    );
    const r = await wfT([], repo);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('"the-real-cause"');
  });

  it("[GUARD-038] names each package where -t matched nothing, and passes if another matched", async () => {
    const repo = repository({
      "packages/p/package.json": '{"name":"p","type":"module"}',
      "packages/p/vitest.config.ts": config("*.test.ts"),
      "packages/p/a.test.ts": testFile(PASS),
      "packages/q/package.json": '{"name":"q","type":"module"}',
      "packages/q/vitest.config.ts": config("*.test.ts"),
      "packages/q/b.test.ts": testFile(FAIL),
    });
    const r = await wfT(
      ["packages/p/a.test.ts", "packages/q/b.test.ts", "-t", "adds"],
      repo,
    );
    expect(r.status, r.stdout).toBe(0);
    expect(r.stdout).toContain('no test matched "adds" in "packages/q"');
    expect(r.stdout).not.toContain('no test matched "adds" in "packages/p"');
  });

  it("[GUARD-038] ends a run at --timeout, says so and fails", async () => {
    const repo = repository({}, "echo started; sleep 8");
    const began = Date.now();
    const r = await wfT(["--timeout", "1"], repo);
    expect(Date.now() - began).toBeLessThan(7_000);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("timed out after 1 s");
    expect(r.stdout).toContain('"started"');
  });

  // Ending more than the direct child is run's part (GUARD-036); wf t can only pass it the limit.
  it("[GUARD-038] leaves no process of a timed out run", async () => {
    const repo = repository(
      {
        "hang.mjs":
          'import { writeFileSync } from "node:fs";\nwriteFileSync("pid", String(process.pid));\nsetTimeout(() => {}, 8000);\n',
      },
      "bun --no-env-file hang.mjs",
    );
    const r = await wfT(["--timeout", "2"], repo);
    expect(r.status).toBe(1);
    const pid = Number(readFileSync(join(repo, "pid"), "utf8"));
    expect(() => process.kill(pid, 0)).toThrow();
  });

  it("[GUARD-038] fails a run that matched no test", async () => {
    const repo = repository({ "tests/a.test.ts": testFile(PASS) });
    for (const args of [
      ["-t", "nomatch"],
      ["tests/a.test.ts", "-t", "no"],
    ]) {
      const r = await wfT(args, repo);
      expect(r.status, args.join(" ")).toBe(1);
      expect(r.stdout).toContain("no test ran");
    }
  });

  it("[GUARD-038] runs only the tests that -t names", async () => {
    const repo = repository({ "tests/a.test.ts": testFile(PASS, FAIL) });
    for (const args of [
      ["-t", "adds"],
      ["tests/a.test.ts", "-t", "adds"],
    ]) {
      const r = await wfT(args, repo);
      expect(r.status, r.stdout).toBe(0);
      expect(r.stdout).toContain("1 passed | 1 skipped (2)");
    }
  });

  it("[GUARD-038] reads the output of a test script that runs several processes", async () => {
    const repo = repository(
      {
        "tests/a.test.ts": testFile(PASS),
        "packages/p/package.json": JSON.stringify({
          name: "@t/p",
          type: "module",
          scripts: { test: "vitest run" },
        }),
        "packages/p/vitest.config.ts": config("*.test.ts"),
        "packages/p/b.test.ts": testFile(FAIL),
      },
      "bun run --parallel --no-exit-on-error test:packages test:repo",
      {
        "test:packages": "bun run --filter '*' --if-present test",
        "test:repo": "bun --bun vitest run",
      },
    );
    const r = await wfT([], repo);
    expect(r.status).not.toBe(0);
    expect(r.stdout).toContain('\n  " FAIL  b.test.ts > subtracts"');
    expect(r.stdout).toContain("@t/p");
    // Not the process that only passes on its package's failure.
    expect(r.stdout).not.toContain('"test:packages":');
    expect(r.stdout).toContain("1 failed (1)");
    expect(r.stdout).toContain("1 passed (1)");

    const named = await wfT(["-t", "adds"], repo);
    expect(named.status).toBe(2);
    expect(named.stderr).toContain("-t needs files");
  });

  it.each([
    ["bun --bun vitest run", false],
    ["bun run --parallel test:a test:b", true],
    ["bun run --filter '*' test", true],
  ])(
    "[GUARD-038] with one slot held, a test script %j waits: %s",
    async (script, waits) => {
      vi.stubEnv("TMPDIR", tmp);
      const repo = repository({}, `true; ${script}`);
      const { result, done } = await withTestLock(
        async () => {
          const started = start([], repo);
          await vi.waitFor(
            () =>
              expect(
                started.result.stderr.includes("waiting") ||
                  started.result.stdout.includes("log: "),
              ).toBe(true),
            { timeout: 30_000, interval: 100 },
          );
          expect(started.result.stderr.includes("waiting")).toBe(waits);
          return started;
        },
        { need: 1 },
      );
      await done;
      expect(result.stdout).toContain("log: ");
    },
  );

  it.each([
    [["--nope"]],
    [["--timeout", "0"]],
    [["--timeout", "soon"]],
    [["tests/missing.test.ts"]],
    [["../elsewhere.test.ts"]],
  ])("[GUARD-038] prints the usage and exits 2 for %j", async (args) => {
    const repo = repository({ "tests/a.test.ts": testFile(PASS) });
    writeFileSync(join(dirname(repo), "elsewhere.test.ts"), testFile(PASS));
    const r = await wfT(args, repo);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("usage: wf t ");
    expect(r.stdout).toBe("");
  });

  it("[GUARD-038] fails without a test script", async () => {
    const r = await wfT([], repository({}, null));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("no test script");
  });
});
