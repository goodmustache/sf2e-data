// SPDX-License-Identifier: Apache-2.0
// `wf mutate` on temporary repositories, with the real Vitest of this repository (GUARD-039, GUARD-052).
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { withTestLock } from "../wf/run.mjs";
import { testEnv } from "./helpers/env.ts";
import { root } from "./helpers/repo.ts";
import { removeTempDirs, tempDir } from "./helpers/temp.ts";

vi.setConfig({ testTimeout: 30_000 });

afterEach(() => {
  endAll();
  vi.unstubAllEnvs();
});
afterAll(removeTempDirs);

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", ...args],
    { cwd, env: testEnv(), encoding: "utf8" },
  );
  if (r.status !== 0) throw new Error(r.stderr);
}

function put(dir: string, files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
}

/** A test file importing `names` from `from`, with `body` as its tests. */
const testFile = (from: string, names: string, body: string): string =>
  `import { expect, it } from "vitest";
import { ${names} } from "${from}";
${body}
`;

const A = `export const add = (a, b) => a + b;
export const sub = (a, b) => a - b;
`;

const BASIC: Record<string, string> = {
  "package.json": '{ "type": "module" }\n',
  ".gitignore": "node_modules\nsecret.txt\n",
  "src/a.mjs": A,
  "test/a.test.ts": testFile(
    "../src/a.mjs",
    "add, sub",
    `it("adds", () => expect(add(2, 3)).toBe(5));
it("subtracts nothing", () => expect(sub(2, 0)).toBe(2));`,
  ),
};

/** A committed repository on `main` holding `files`, with this repository's node_modules. */
function repository(files: Record<string, string> = BASIC): string {
  const dir = realpathSync(tempDir("wf-mutate-repo-"));
  put(dir, { ".gitignore": "node_modules\n", ...files });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "base");
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
  return dir;
}

const entry = (
  find: string,
  replace: string,
  more: Record<string, unknown> = {},
) => ({
  file: "src/a.mjs",
  find,
  replace,
  tests: ["test/a.test.ts"],
  ...more,
});

const KILLED = entry("a + b", "a * b", { label: "plus" });

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
  tmp: string;
}

const command = (args: string[]) => [join(root, "wf.mjs"), "mutate", ...args];

/** Milliseconds a `wf mutate` of a test may run. */
const LIMIT = 25_000;
const running = new Set<ChildProcess>();

/** SIGKILLs `pid` and every process started below it, whatever process group it is in. */
function killTree(pid: number): void {
  const ps = spawnSync("ps", ["-axo", "pid=,ppid="], {
    env: testEnv(),
    encoding: "utf8",
  });
  const children = new Map<number, number[]>();
  for (const line of ps.stdout.split("\n")) {
    const [child = 0, parent = 0] = line.trim().split(/\s+/).map(Number);
    children.set(parent, [...(children.get(parent) ?? []), child]);
  }
  const all = [pid];
  for (const at of all) all.push(...(children.get(at) ?? []));
  for (const one of all)
    try {
      process.kill(one, "SIGKILL");
    } catch {
      // It has ended.
    }
}

function endAll(): void {
  for (const child of running) killTree(child.pid as number);
  running.clear();
}
process.on("exit", endAll);

/** `wf mutate args` in `cwd`, ended with all it started after `LIMIT` or when the test ends. */
function start(
  cwd: string,
  args: string[],
  tmp: string,
  detached = false,
): ChildProcess {
  const child = spawn(process.execPath, ["--no-env-file", ...command(args)], {
    cwd,
    env: testEnv({ TMPDIR: tmp }),
    detached,
  });
  running.add(child);
  const timer = setTimeout(() => killTree(child.pid as number), LIMIT);
  child.on("close", () => {
    clearTimeout(timer);
    running.delete(child);
  });
  return child;
}

async function mutate(
  cwd: string,
  args: string[],
  input?: unknown,
): Promise<Run> {
  const tmp = realpathSync(tempDir("wf-mutate-tmp-"));
  const child = start(cwd, args, tmp);
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk) => (stdout += String(chunk)));
  child.stderr?.on("data", (chunk) => (stderr += String(chunk)));
  child.stdin?.end(input === undefined ? "" : JSON.stringify(input));
  const status = await new Promise<number | null>((done) =>
    child.on("close", done),
  );
  return { status, stdout, stderr, tmp };
}

const copies = (tmp: string): string[] =>
  readdirSync(tmp).filter((f) => f.startsWith("wf-mutate-copy-"));

async function until(done: () => boolean): Promise<void> {
  while (!done()) await new Promise((r) => setTimeout(r, 50));
}

describe("wf mutate with a list [GUARD-039]", () => {
  /** A test file with a test that passes and `body`, where `check` throws once `add` is mutated. */
  const hooks = (
    body: string,
  ) => `import { afterAll, beforeAll, describe } from "vitest";
${testFile(
  "../src/a.mjs",
  "add",
  `const check = (error = new Error("leaked")) => { if (add(2, 3) !== 5) throw error; };
it("passes", () => expect(add).toBeDefined());
${body}`,
)}`;

  /** A test file with a test for each of `files`, that the file holds "one". */
  const reader = (files: Record<string, string>) => ({
    "test/read.test.ts": `import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
it.each(${JSON.stringify(Object.keys(files))})("reads %s", (file) =>
  expect(readFileSync(file, "utf8")).toContain("one"));
`,
  });

  /** The mutant of `file` with `text` for "one". */
  const reads = (file: string, text: string) =>
    entry("one", text, {
      file,
      label: `${file} ${text}`,
      tests: ["test/read.test.ts"],
    });

  it("[GUARD-039] reports killed, SURVIVED and NOT APPLIED, and leaves the worktree alone", async () => {
    const repo = repository();
    const list = [
      KILLED,
      entry("a - b", "a + b", { label: "minus" }),
      entry("(a, b)", "(b, a)", { label: "twice" }),
      entry("nowhere", "x"),
    ];
    put(repo, { "list.json": JSON.stringify(list) });
    const r = await mutate(repo, ["list.json"]);
    expect(r.stderr).toBe("");
    expect(r.stdout).toContain('killed "plus": "adds"\n');
    expect(r.stdout).toContain('SURVIVED "minus"; log: ');
    expect(r.stdout).toContain('NOT APPLIED "twice": find occurs 2 times\n');
    expect(r.stdout).toContain(
      'NOT APPLIED "src/a.mjs": find occurs 0 times\n',
    );
    expect(r.stdout).toContain(
      "4 mutants: 1 killed, 1 survived, 2 not applied, 0 errors",
    );
    expect(r.status).toBe(1);
    expect(readFileSync(join(repo, "src/a.mjs"), "utf8")).toBe(A);
    expect(copies(r.tmp)).toEqual([]);
    const log = /SURVIVED "minus"; log: (.*)/.exec(r.stdout)?.[1] ?? "";
    expect(readFileSync(log, "utf8")).toContain("Tests");
  });

  it("[GUARD-039] exits 0 when every mutant is killed, reading the list from stdin", async () => {
    const repo = repository();
    const r = await mutate(
      repo,
      ["-"],
      [KILLED, entry("a - b", "a * b", { name: "subtracts" })],
    );
    expect(r.stdout).toContain(
      "2 mutants: 2 killed, 0 survived, 0 not applied, 0 errors",
    );
    expect(r.status).toBe(0);
  });

  it("[GUARD-039] restores each mutant before the next", async () => {
    const repo = repository({
      ...BASIC,
      "src/b.mjs": "export const unused = 1;\n",
      "test/a.test.ts": `import "../src/b.mjs";
${BASIC["test/a.test.ts"]}`,
    });
    const r = await mutate(
      repo,
      ["-"],
      [KILLED, entry("= 1", "= 2", { file: "src/b.mjs", label: "other" })],
    );
    expect(r.stdout).toContain('SURVIVED "other"');
  });

  it.each([
    ["a failing test", { replaced: "export const add = () => 0;\n" }, {}],
    ["a name that matches no test", {}, { name: "no such test" }],
  ])(
    "[GUARD-039] stops before any mutant on %s without a mutation",
    async (_, files: { replaced?: string }, more) => {
      const repo = repository();
      if (files.replaced !== undefined)
        put(repo, { "src/a.mjs": files.replaced + "// a - b\n" });
      const r = await mutate(repo, ["-"], [entry("a - b", "a + b", more)]);
      expect(r.stdout).toContain("BASELINE ");
      expect(r.stdout).toContain("test/a.test.ts");
      expect(r.stdout).not.toMatch(/killed|SURVIVED/);
      expect(r.status).toBe(1);
      expect(copies(r.tmp)).toEqual([]);
    },
  );

  it("[GUARD-039] calls a runner that fails without a failing test ERROR", async () => {
    const repo = repository();
    const r = await mutate(
      repo,
      ["-"],
      [
        entry("export const add", 'import "./gone.mjs";\nexport const add', {
          label: "gone",
        }),
      ],
    );
    expect(r.stdout).toMatch(/ERROR "gone": .*; log: /);
    expect(r.stdout).toContain("1 errors");
    expect(r.status).toBe(1);
  });

  it.each([
    ["afterAll", "afterAll(() => check());", "leaked"],
    [
      "afterAll of a describe",
      'describe("group", () => { afterAll(() => check()); it("in it", () => {}); });',
      "Error: leaked",
    ],
    [
      "beforeAll of a describe",
      'describe("group", () => { beforeAll(() => check()); it("in it", () => {}); });',
      "Error: leaked",
    ],
    [
      "describe that lost its tests",
      'describe("group", () => { if (add(2, 3) === 5) it("in it", () => {}); });',
      "Error: No test found in suite group",
    ],
  ])(
    "[GUARD-039] counts a failing %s beside a passing test as killed, with its error",
    async (_, body, error) => {
      const repo = repository({ ...BASIC, "test/a.test.ts": hooks(body) });
      const r = await mutate(repo, ["-"], [KILLED]);
      expect(r.stdout).toContain(
        `killed "plus": test/a.test.ts failed outside its tests: "${error}"\n`,
      );
      expect(r.status).toBe(0);
    },
  );

  it.each(["{ message: 42 }", "{ message: { a: 1 } }", "undefined"])(
    "[GUARD-039] counts an afterAll that throws %s as killed",
    async (thrown) => {
      const repo = repository({
        ...BASIC,
        "test/a.test.ts": hooks(
          `afterAll(() => { if (add(2, 3) !== 5) throw ${thrown}; });`,
        ),
      });
      const r = await mutate(repo, ["-"], [KILLED]);
      expect(r.stdout).toMatch(
        /^killed "plus": test\/a\.test\.ts failed outside its tests/,
      );
      expect(r.stdout).toContain("1 mutants: 1 killed");
      expect(r.status).toBe(0);
    },
  );

  it("[GUARD-039] gives the error of the file that failed outside its tests, not another's", async () => {
    const repo = repository({
      ...BASIC,
      "p/package.json": '{ "type": "module" }\n',
      "p/src/a.mjs": A,
      "p/test/a.test.ts": hooks(
        "afterAll(() => check(new Error('leaked\\nmore')));",
      ),
      "p/test/b.test.ts": hooks("check(new Error('not loaded'));"),
    });
    const r = await mutate(
      repo,
      ["-"],
      [
        {
          ...KILLED,
          file: "p/src/a.mjs",
          tests: ["p/test/a.test.ts", "p/test/b.test.ts"],
        },
      ],
    );
    expect(r.stdout).toContain(
      'killed "plus": p/test/a.test.ts failed outside its tests: "leaked"\n',
    );
  });

  it.each([
    [
      "with named projects",
      'export default { test: { projects: [{ test: { name: "one", include: ["test/**/*.test.ts"] } }] } };\n',
    ],
    ["below another root", 'export default { root: "test" };\n'],
  ])(
    "[GUARD-039] gives the error of the describe that failed %s",
    async (_, config) => {
      const failing = (error: string) =>
        hooks(
          `describe("group a.test.ts", () => { afterAll(() => check(new Error("${error}"))); it("in it", () => {}); });`,
        );
      const repo = repository({
        ...BASIC,
        "vitest.config.mjs": config,
        "test/x/a.test.ts": failing("first").replace("../src", "../../src"),
        "test/y/a.test.ts": failing("second").replace("../src", "../../src"),
        "test/b.test.ts": hooks(
          'console.error(" FAIL  test/x/a.test.ts [ test/x/a.test.ts ]\\nError: harmless");',
        ),
      });
      const tests = ["test/x/a.test.ts", "test/y/a.test.ts"];
      const r = await mutate(
        repo,
        ["-"],
        tests.map((test) => ({ ...KILLED, tests: [test, "test/b.test.ts"] })),
      );
      expect(r.stdout).toContain(
        'killed "plus": test/x/a.test.ts failed outside its tests: "Error: first"\n',
      );
      expect(r.stdout).toContain(
        'killed "plus": test/y/a.test.ts failed outside its tests: "Error: second"\n',
      );
      const both = await mutate(repo, ["-"], [{ ...KILLED, tests }]);
      expect(both.stdout).toMatch(
        /x\/a\.test\.ts failed outside its tests: "Error: first"|y\/a\.test\.ts failed outside its tests: "Error: second"/,
      );
    },
  );

  it("[GUARD-039] gives the error that two files share", async () => {
    // Vitest prints an error with the same stack once, below the names of all it failed.
    const body = `const shared = new Error("shared");
shared.stack = "Error: shared";
describe("group", () => { afterAll(() => check(shared)); it("in it", () => {}); });`;
    const repo = repository({
      ...BASIC,
      "test/a.test.ts": hooks(body),
      "test/b.test.ts": hooks(body),
    });
    const tests = ["test/a.test.ts", "test/b.test.ts"];
    const r = await mutate(repo, ["-"], [{ ...KILLED, tests }]);
    expect(r.stdout).toMatch(
      /^killed "plus": test\/[ab]\.test\.ts failed outside its tests: "Error: shared"\n/,
    );
  });

  it.each([
    [
      "a file-level beforeAll",
      "beforeAll(() => check());",
      /Error: leaked"; log: /,
    ],
    [
      "a missing module",
      'if (add(2, 3) !== 5) await import("./gone.mjs");',
      /gone\.mjs.*; log: /,
    ],
    [
      "an unhandled error",
      "afterAll(async () => { setTimeout(check); await new Promise((r) => setTimeout(r, 500)); });",
      /Error: leaked"; log: /,
    ],
    [
      // The wait lets the worker report the tests that passed.
      "a worker killed in afterAll",
      'afterAll(async () => { if (add(2, 3) === 5) return; await new Promise((r) => setTimeout(r, 1000)); process.kill(process.pid, "SIGKILL"); });',
      /; log: /,
    ],
  ])(
    "[GUARD-039] calls %s ERROR, also beside a file that passes",
    async (_, body, why) => {
      const repo = repository({
        ...BASIC,
        "test/a.test.ts": hooks(body),
        "test/b.test.ts": hooks(""),
      });
      const r = await mutate(
        repo,
        ["-"],
        [{ ...KILLED, tests: ["test/a.test.ts", "test/b.test.ts"] }],
      );
      expect(r.stdout).toMatch(/^ERROR "plus": /);
      expect(r.stdout).toMatch(why);
      expect(r.status).toBe(1);
    },
  );

  it("[GUARD-039] stops before any mutant when a file fails outside its tests without a mutation", async () => {
    const repo = repository({
      ...BASIC,
      "test/a.test.ts": hooks(
        "afterAll(() => { throw new Error('always'); });",
      ),
    });
    const r = await mutate(repo, ["-"], [KILLED]);
    expect(r.stdout).toMatch(
      /^BASELINE test\/a\.test\.ts unmutated "always"; log: .*\n$/,
    );
    expect(r.status).toBe(1);
  });

  it("[GUARD-039] parses YAML and shell mutants, and calls one that breaks the syntax ERROR", async () => {
    const files = {
      "ci.yml": "on: one\n",
      "ci.yaml": "on: one\n",
      "run.sh": "cat <(echo one)\n",
      "run.bash": "cat <(echo one)\n",
      "hook-sh": "#!/bin/sh -e\necho one\n",
      "hook-bash": "#!/usr/bin/env bash\ncat <(echo one)\n",
    };
    const repo = repository({ ...BASIC, ...files, ...reader(files) });
    const list = Object.keys(files).flatMap((file) => [
      reads(file, "two"),
      reads(file, "'"),
    ]);
    const r = await mutate(repo, ["-"], list);
    for (const file of Object.keys(files)) {
      expect(r.stdout).toContain(`killed "${file} two": "reads ${file}"\n`);
      // Then the parser's own words, which differ between shells.
      expect(r.stdout).toContain(
        `ERROR "${file} '": ${file} does not parse: "`,
      );
    }
    expect(r.stdout).not.toContain('does not parse: ""');
    expect(r.status).toBe(1);
  });

  it("[GUARD-039] never runs a shell file to check that it parses", async () => {
    // Run, they would fail like a file that does not parse.
    const files = {
      "run.sh": "echo one\nexit 3\n",
      "hook-sh": "#!/bin/sh\necho one\nexit 3\n",
    };
    const repo = repository({ ...BASIC, ...files, ...reader(files) });
    const r = await mutate(
      repo,
      ["-"],
      Object.keys(files).map((file) => reads(file, "two")),
    );
    expect(r.stdout).toContain("2 mutants: 2 killed");
    expect(r.status).toBe(0);
  });

  it("[GUARD-039] leaves files unchecked that do not parse unmutated or have no parser", async () => {
    const files = {
      "broken.yml": "on: [one\n",
      "broken.sh": "if one\n",
      "zsh.sh": "#!/bin/zsh\necho one\n",
      "run.shx": "echo one\n",
      // Only the first line names the program that runs the file.
      "hook-py": "#!/usr/bin/env python3\nbash one\n",
    };
    const repo = repository({ ...BASIC, ...files, ...reader(files) });
    const r = await mutate(
      repo,
      ["-"],
      Object.keys(files).map((file) => reads(file, "two")),
    );
    for (const file of Object.keys(files))
      expect(r.stdout).toContain(
        `UNCHECKED "${file} two": "reads ${file}"; ${file} was not checked to parse\n`,
      );
    expect(r.status).toBe(1);
  });

  it("[GUARD-039] leaves a shell file unchecked when the shell can't be started", async () => {
    const files = {
      "run.sh": "echo one\n",
      "sh.sh": "#!/bin/sh\necho one\n",
    };
    const repo = repository({ ...BASIC, ...files, ...reader(files) });
    const bin = tempDir("wf-mutate-bin-");
    for (const tool of ["git", "lockf", "flock", "sh", "cat", "ps"]) {
      const { stdout } = spawnSync("which", [tool], {
        env: testEnv(),
        encoding: "utf8",
      });
      if (stdout !== "") symlinkSync(stdout.trim(), join(bin, tool));
    }
    vi.stubEnv("PATH", bin);
    const r = await mutate(
      repo,
      ["-"],
      [reads("run.sh", "two"), reads("sh.sh", "two")],
    );
    expect(r.stdout).toContain(
      'UNCHECKED "run.sh two": "reads run.sh"; run.sh was not checked to parse\n',
    );
    expect(r.stdout).toContain('killed "sh.sh two": "reads sh.sh"\n');
    expect(r.status).toBe(1);
  });

  it("[GUARD-039] exits 0 when a YAML, a shell and an afterAll mutant are all killed", async () => {
    const files = { "ci.yml": "on: one\n", "run.sh": "echo one\n" };
    const repo = repository({
      ...BASIC,
      ...files,
      ...reader(files),
      "test/a.test.ts": hooks("afterAll(() => check());"),
    });
    const r = await mutate(
      repo,
      ["-"],
      [reads("ci.yml", "two"), reads("run.sh", "two"), KILLED],
    );
    expect(r.stdout).toContain("3 mutants: 3 killed");
    expect(r.status).toBe(0);
  });

  it("[GUARD-039] counts a timeout as killed and says so", async () => {
    const repo = repository();
    // The loop ends by itself, so nothing outlives the test for long.
    const slow =
      "{ const end = Date.now() + 20_000; while (Date.now() < end); }";
    const r = await mutate(
      repo,
      ["-", "--timeout", "5"],
      [
        entry(
          "export const add",
          `${slow}
export const add`,
          {
            label: "loop",
          },
        ),
      ],
    );
    expect(r.stdout).toContain('killed "loop": timed out after 5 s');
    expect(r.status).toBe(0);
    expect(copies(r.tmp)).toEqual([]);
  });

  it("[GUARD-039] copies untracked files and leaves ignored ones out", async () => {
    const repo = repository();
    put(repo, {
      "src/new.mjs": "export const two = 2;\n",
      "secret.txt": "x\n",
      "test/b.test.ts": `import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
${testFile(
  "../src/new.mjs",
  "two",
  `it("sees the copy", async () => {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
  expect(git("remote")).toBe("");
  expect(git("log", "--format=%s")).toBe("base\\n");
  expect(existsSync("secret.txt")).toBe(false);
  expect(two).toBe(2);
});`,
)}`,
    });
    const r = await mutate(
      repo,
      ["-"],
      [
        {
          file: "src/new.mjs",
          find: "= 2",
          replace: "= 3",
          tests: ["test/b.test.ts"],
        },
      ],
    );
    expect(r.stdout).toContain("1 mutants: 1 killed");
    expect(r.status).toBe(0);
  });

  it("[GUARD-039] runs a package's tests in the package, against the copy of a linked package", async () => {
    const repo = repository({
      "package.json": '{ "type": "module" }\n',
      "packages/q/package.json":
        '{ "name": "@x/q", "type": "module", "exports": "./q.mjs" }\n',
      "packages/q/q.mjs": "export const q = 1;\n",
      "packages/p/package.json": '{ "name": "@x/p", "type": "module" }\n',
      "packages/p/vitest.config.mjs":
        'export default { test: { include: ["spec/*.test.ts"] } };\n',
      "packages/p/spec/p.test.ts": testFile(
        "@x/q",
        "q",
        `it("reads q", async () => {
  expect(process.cwd().endsWith("packages/p")).toBe(true);
  expect(q).toBe(1);
});`,
      ),
    });
    mkdirSync(join(repo, "packages/p/node_modules/@x"), { recursive: true });
    symlinkSync("../../../q", join(repo, "packages/p/node_modules/@x/q"));
    const r = await mutate(
      repo,
      ["-"],
      [
        {
          file: "packages/q/q.mjs",
          find: "= 1",
          replace: "= 2",
          tests: ["packages/p/spec/p.test.ts"],
        },
      ],
    );
    expect(r.stdout).toContain("1 mutants: 1 killed");
    expect(r.status).toBe(0);
  });

  it("[GUARD-039] runs the named test files alone, not others their paths match", async () => {
    const weak = testFile(
      "../../src/a.mjs",
      "add",
      `it("adds little", () => expect(add(2, 2)).toBe(4));`,
    );
    const strong = testFile(
      "../../src/a.mjs",
      "add",
      `it("unnamed strong", () => expect(add(2, 3)).toBe(5));`,
    );
    // Read as a glob, the unnamed path matches the named one and not itself.
    const repo = repository({
      ...BASIC,
      "p/test/a.test.ts": weak,
      "{x,}p/test/a.test.ts": strong,
    });
    const r = await mutate(
      repo,
      ["-"],
      [{ ...KILLED, tests: ["p/test/a.test.ts"] }],
    );
    expect(r.stdout).toContain('SURVIVED "plus"');
    expect(r.status).toBe(1);
  });

  it("[GUARD-039] starts each run from a pristine copy, whatever the run before wrote, changed or removed", async () => {
    // Fails when anything an earlier run did is still there.
    const dirty = `import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
${testFile(
  "../src/a.mjs",
  "add",
  `it("adds", () => {
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" });
  expect(git("log", "--format=%s")).toBe("base\\n");
  git("commit", "-q", "--allow-empty", "-m", "left");
  expect(fs.readFileSync("data.txt", "utf8")).toBe("kept");
  fs.rmSync("data.txt");
  expect(fs.readFileSync("state.txt", "utf8")).toBe("clean");
  fs.writeFileSync("state.txt", "dirty");
  fs.mkdirSync("work");
  fs.mkdirSync("node_modules/left");
  fs.mkdirSync("locked");
  fs.writeFileSync("locked/file", "");
  fs.chmodSync("locked", 0o500);
  const sum = fs.existsSync("cache.txt") ? Number(fs.readFileSync("cache.txt", "utf8")) : add(2, 3);
  fs.writeFileSync("cache.txt", String(sum));
  expect(sum).toBe(5);
});`,
)}`;
    const repo = repository({
      ...BASIC,
      ".gitignore": "node_modules\ncache.txt\n",
      "data.txt": "kept",
      "state.txt": "clean",
      "test/a.test.ts": dirty,
    });
    const r = await mutate(
      repo,
      ["-"],
      [KILLED, entry("a - b", "b - a", { label: "harmless" })],
    );
    expect(r.stdout).toContain('killed "plus": "adds"\n');
    expect(r.stdout).toContain('SURVIVED "harmless"');
  });

  it.each([
    [
      "the configuration leaves out",
      "spec/b.test.ts",
      {},
      "is not run by the runner",
    ],
    [
      "has no test of that name",
      "test/b.test.ts",
      { name: "adds" },
      "has no test that passes",
    ],
  ])(
    "[GUARD-039] stops before any mutant when a named test file %s",
    async (_, other, more, why) => {
      const repo = repository({
        ...BASIC,
        "vitest.config.mjs":
          'export default { test: { include: ["test/**/*.test.ts"] } };\n',
        [other]: testFile(
          "../src/a.mjs",
          "add",
          `it("sums", () => expect(add(2, 3)).toBe(5));`,
        ),
      });
      const r = await mutate(
        repo,
        ["-"],
        [{ ...KILLED, ...more, tests: ["test/a.test.ts", other] }],
      );
      expect(r.stdout).toContain(`unmutated: ${other} ${why}; log: /`);
      expect(r.stdout).not.toMatch(/killed|SURVIVED/);
      expect(r.status).toBe(1);
    },
  );

  it("[GUARD-039] writes nothing into the worktree's node_modules", async () => {
    const repo = repository({
      ...BASIC,
      "test/a.test.ts": `import { mkdirSync, writeFileSync } from "node:fs";
${testFile(
  "../src/a.mjs",
  "add",
  `it("adds", () => {
  for (const dir of [".vite", ".vite-temp", ".vitest", ".vitest-cache", ".cache", ".other", ".bin"]) {
    mkdirSync("node_modules/" + dir, { recursive: true });
    writeFileSync("node_modules/" + dir + "/from-test", "");
  }
  expect(add(2, 3)).toBe(5);
});`,
)}`,
    });
    // node_modules as an installation leaves it: a directory of its own, with caches.
    const modules = join(repo, "node_modules");
    rmSync(modules);
    mkdirSync(join(modules, ".bin"), { recursive: true });
    for (const name of readdirSync(join(root, "node_modules")))
      if (!name.startsWith("."))
        symlinkSync(join(root, "node_modules", name), join(modules, name));
    symlinkSync(join(root, "node_modules/.bun"), join(modules, ".bun"));
    const caches = [".vite", ".vite-temp", ".vitest-cache", ".cache"];
    for (const dir of caches) mkdirSync(join(modules, dir));
    const before = readdirSync(modules).sort((a, b) => a.localeCompare(b));
    const r = await mutate(repo, ["-"], [KILLED]);
    expect(r.stdout).toContain("1 mutants: 1 killed");
    expect(readdirSync(modules).sort((a, b) => a.localeCompare(b))).toEqual(
      before,
    );
    for (const dir of [...caches, ".bin"])
      expect(readdirSync(join(modules, dir)), dir).toEqual([]);
  });

  it.each([
    [
      "imports dynamically",
      `it("loads", async () => expect(typeof (await import("../src/a.mjs")).add).toBe("function"));`,
    ],
    [
      "runs as a process",
      `it("runs", () => execFileSync(process.execPath, ["src/a.mjs"]));`,
    ],
  ])(
    "[GUARD-039] calls a mutant that does not parse ERROR when the test %s it",
    async (_, body) => {
      const repo = repository({
        ...BASIC,
        "test/a.test.ts": `import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
${body}
`,
      });
      const r = await mutate(
        repo,
        ["-"],
        [entry("a + b", "a +", { label: "syntax" })],
      );
      expect(r.stdout).toContain('ERROR "syntax": src/a.mjs does not parse: ');
      expect(r.stdout).not.toContain('killed "syntax"');
      expect(r.status).toBe(1);
    },
  );

  it("[GUARD-039] does not count a kill of a file it cannot parse", async () => {
    const repo = repository({
      ...BASIC,
      "src/c.svelte": "<p>one</p>\n",
      "test/c.test.ts": `import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
it("reads", () => expect(readFileSync("src/c.svelte", "utf8")).toContain("one"));
`,
    });
    const r = await mutate(
      repo,
      ["-"],
      [
        entry("one", "two", {
          file: "src/c.svelte",
          tests: ["test/c.test.ts"],
          label: "text",
        }),
      ],
    );
    expect(r.stdout).toContain(
      'UNCHECKED "text": "reads"; src/c.svelte was not checked to parse',
    );
    expect(r.stdout).toContain("1 unchecked");
    expect(r.status).toBe(1);
  });

  it.each([
    [
      "a file above the tree",
      { file: "../a.mjs" },
      "is not a path of the working tree",
    ],
    [
      "an absolute file",
      { file: "/etc/hosts" },
      "is not a path of the working tree",
    ],
    [
      "a test above the tree",
      { tests: ["test/../../a.test.ts"] },
      "is not a path of the working tree",
    ],
    [
      "a file under node_modules",
      { file: "node_modules/vitest/vitest.mjs" },
      "is not a path of the working tree",
    ],
    [
      "a file under .git",
      { file: ".git/config" },
      "is not a path of the working tree",
    ],
    [
      "a link out of the tree",
      { file: "link.mjs" },
      "leads out of the working tree",
    ],
    [
      "a missing test",
      { tests: ["test/none.test.ts"] },
      "is not a file of the working tree",
    ],
    [
      "an option as a test",
      { tests: ["--root=/"] },
      "is not a path of the working tree",
    ],
    ["no tests", { tests: [] }, "it names no tests"],
    ["an empty find", { find: "" }, "find is empty"],
    [
      "a replacement equal to the find",
      { replace: "a + b" },
      "replace is the same as find",
    ],
  ])("[GUARD-039] refuses %s and runs nothing", async (_, more, why) => {
    const repo = repository();
    const outside = join(tempDir("wf-mutate-out-"), "o.mjs");
    writeFileSync(outside, "a + b\n");
    symlinkSync(outside, join(repo, "link.mjs"));
    const r = await mutate(
      repo,
      ["-"],
      [KILLED, entry("a + b", "a * b", more)],
    );
    expect(r.status).toBe(2);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("mutant 2");
    expect(r.stderr).toContain(why);
    expect(copies(r.tmp)).toEqual([]);
    expect(readFileSync(outside, "utf8")).toBe("a + b\n");
  });

  it.each([
    [[]],
    [["-", "--changed"]],
    [["-", "--timeout", "0"]],
    [["-", "--timeout", "x"]],
    [["-", "--base", "main"]],
    [["-", "--dry-run"]],
    [["--changed", "--max", "0"]],
    [["-", "no-such-list.json"]],
    [["--nope"]],
    [["no-such-list.json"]],
  ])("[GUARD-039] prints the usage and exits 2 for %j", async (args) => {
    const r = await mutate(repository(), args, [KILLED]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("usage: wf mutate");
    expect(r.stdout).toBe("");
  });

  it("[GUARD-036] [GUARD-039] takes the list file from the top level, wherever it is run", async () => {
    const repo = repository();
    put(repo, { "list.json": JSON.stringify([KILLED]) });
    const r = await mutate(join(repo, "src"), ["list.json"], []);
    expect(r.status, r.stderr + r.stdout).toBe(0);
  });

  it.each([["{}"], ["[]"], ["nonsense"], ["[1]"]])(
    "[GUARD-039] exits 2 for the list %s",
    async (text) => {
      const repo = repository();
      put(repo, { "list.json": text });
      expect((await mutate(repo, ["list.json"])).status).toBe(2);
    },
  );

  it("[GUARD-039] takes the lock for each run, not for the whole list", async () => {
    const events = join(tempDir("wf-mutate-events-"), "events");
    const repo = repository({
      ...BASIC,
      "test/a.test.ts": `import { appendFileSync } from "node:fs";
${testFile(
  "../src/a.mjs",
  "add",
  `it("adds", async () => {
  appendFileSync(${JSON.stringify(events)}, "run\\n");
  await new Promise((r) => setTimeout(r, 1500));
  appendFileSync(${JSON.stringify(events)}, "end\\n");
  expect(add(2, 3)).toBe(5);
});`,
)}`,
    });
    put(repo, { "list.json": JSON.stringify([KILLED, KILLED]) });
    const tmp = realpathSync(tempDir("wf-mutate-tmp-"));
    vi.stubEnv("TMPDIR", tmp);
    const child = start(repo, ["list.json"], tmp);
    const closed = new Promise((done) => child.on("close", done));
    await until(() => existsSync(events));
    await withTestLock(() => appendFileSync(events, "other\n"), { need: 2 });
    expect(await closed).toBe(0);
    expect(readFileSync(events, "utf8")).toBe(
      "run\nend\nother\nrun\nend\nrun\nend\n",
    );
  });

  it("[GUARD-039] removes the copy on SIGINT", async () => {
    const started = join(tempDir("wf-mutate-events-"), "started");
    const repo = repository({
      ...BASIC,
      "test/a.test.ts": `import { writeFileSync } from "node:fs";
${testFile(
  "../src/a.mjs",
  "add",
  `it("waits", async () => {
  writeFileSync(${JSON.stringify(started)}, "");
  await new Promise((r) => setTimeout(r, 30_000));
  expect(add).toBeDefined();
}, 40_000);`,
)}`,
    });
    put(repo, { "list.json": JSON.stringify([KILLED]) });
    const tmp = realpathSync(tempDir("wf-mutate-tmp-"));
    const child = start(repo, ["list.json"], tmp, true);
    const closed = new Promise((done) =>
      child.on("close", (_, signal) => done(signal)),
    );
    await until(() => existsSync(started));
    expect(copies(tmp)).toHaveLength(1);
    // As Ctrl-C does: to the whole process group.
    process.kill(-(child.pid as number), "SIGINT");
    expect(await closed).toBe("SIGINT");
    expect(copies(tmp)).toEqual([]);
  });
});

const BEFORE = "export const id = (x) => x;\n";

const CHANGED = `export const id = (x) => x;
export function clamp(n, max) {
  if (n === undefined) return 0;
  if (n < max) {
    return n;
  }
  return Math.min(max, 100);
}
`;

const CHANGED_TESTS = testFile(
  "../src/index.mjs",
  "clamp",
  `it("clamps", async () => {
  expect(clamp(undefined, 5)).toBe(0);
  expect(clamp(1, 5)).toBe(1);
  expect(clamp(500, 200)).toBe(100);
});`,
);

/** A repository whose branch adds `clamp`, tested through a module that re-exports it. */
function changedRepository(): string {
  const repo = repository({
    "package.json": '{ "type": "module" }\n',
    "src/c.mjs": BEFORE,
    "src/index.mjs": 'export * from "./c.mjs";\n',
    "test/c.test.ts": testFile(
      "../src/index.mjs",
      "id",
      `it("id", () => expect(id(1)).toBe(1));`,
    ),
  });
  git(repo, "checkout", "-qb", "topic");
  put(repo, { "src/c.mjs": CHANGED, "test/c.test.ts": CHANGED_TESTS });
  git(repo, "commit", "-qam", "clamp");
  return repo;
}

/** A repository with two new modules of one mutant each: `low` has a test that kills it, `high` has none. */
function twoFiles(): string {
  const repo = repository();
  put(repo, {
    "src/low.mjs": "export const low = (n) => n < 2;\n",
    "src/high.mjs": "export const high = (n) => n > 2;\n",
    "test/low.test.ts": testFile(
      "../src/low.mjs",
      "low",
      `it("low", () => expect([low(1), low(2)]).toEqual([true, false]));`,
    ),
  });
  return repo;
}

interface Listed {
  label: string;
  file: string;
  find: string;
  replace: string;
  tests: string[];
}

describe("wf mutate --changed [GUARD-052]", () => {
  it("[GUARD-052] lists the mutations of the added lines with the tests that import them", async () => {
    const repo = changedRepository();
    const r = await mutate(repo, ["--changed", "--dry-run"]);
    expect(r.status).toBe(0);
    const list = JSON.parse(r.stdout) as Listed[];
    expect(list.map((m) => m.label)).toEqual([
      "src/c.mjs:3 negate the condition",
      "src/c.mjs:3 drop the return guard",
      "src/c.mjs:4 negate the condition",
      "src/c.mjs:4 < to <=",
      "src/c.mjs:7 drop the last argument",
    ]);
    for (const m of list) expect(m.tests).toEqual(["test/c.test.ts"]);
    expect(list[0]?.replace).toContain("if (!(n === undefined)) return 0;");
    expect(list[1]?.replace).not.toContain("return");
    expect(list[4]?.replace).toContain("Math.min(max)");
    expect(copies(r.tmp)).toEqual([]);
  });

  it("[GUARD-052] takes the default base from a branch, not from a tag of the same name", async () => {
    const repo = changedRepository();
    git(repo, "tag", "main");
    git(repo, "tag", "origin/main");
    git(repo, "tag", "origin/HEAD");
    const r = await mutate(repo, ["--changed", "--dry-run"]);
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toHaveLength(5);
  });

  it("[GUARD-052] takes the default base from origin/HEAD, then origin/main, then main", async () => {
    const repo = repository();
    const listed = async () => {
      const r = await mutate(repo, ["--changed", "--dry-run"]);
      expect(r.status, r.stderr).toBe(0);
      return (JSON.parse(r.stdout) as Listed[]).map((m) => m.file);
    };
    const commit = (name: string) => {
      put(repo, {
        [`src/${name}.mjs`]: `export const ${name} = (n) => n < 2;\n`,
        [`test/${name}.test.ts`]: testFile(`../src/${name}.mjs`, name, ""),
      });
      git(repo, "add", ".");
      git(repo, "commit", "-qm", name);
    };
    git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
    commit("one");
    git(repo, "update-ref", "refs/remotes/origin/HEAD", "HEAD");
    commit("two");
    expect(await listed()).toEqual(["src/two.mjs"]);
    git(repo, "update-ref", "-d", "refs/remotes/origin/HEAD");
    expect(await listed()).toEqual(["src/one.mjs", "src/two.mjs"]);
    git(repo, "update-ref", "-d", "refs/remotes/origin/main");
    expect(await listed()).toEqual([]);
  });

  it("[GUARD-052] leaves out declarations, tests, configs and the directories that hold no source", async () => {
    const line = "export const low = (n) => n < 2;\n";
    const repo = repository();
    put(
      repo,
      Object.fromEntries(
        [
          "src/low.mts",
          "src/low.d.ts",
          "src/low.d.mts",
          "src/low.test.ts",
          "src/low.spec.ts",
          "src/low.config.ts",
          ...[
            "test",
            "tests",
            "e2e",
            "__tests__",
            "fixtures",
            "docs",
            "gen",
            "dist",
          ].flatMap((dir) => [`${dir}/low.mjs`, `src/${dir}/low.mjs`]),
          "guard-git/low.mjs",
          "src/guard-git/low.mjs",
        ].map((file) => [file, line]),
      ),
    );
    const r = await mutate(repo, ["--changed"]);
    expect(r.stdout).toBe(
      `NO TESTS "src/guard-git/low.mjs": no test imports it; 1 mutants not run
NO TESTS "src/low.mts": no test imports it; 1 mutants not run
no mutants to run: nothing was checked
`,
    );
  });

  it("[GUARD-052] gives a mutant the tests outside e2e/ that import its file by path or package name, types aside", async () => {
    const repo = repository({
      ...BASIC,
      "package.json":
        '{ "name": "@host/one", "type": "module", "exports": { ".": "./src/low.mjs", "./more": { "import": "./src/more.mjs" } } }\n',
    });
    put(repo, {
      "src/low.mjs": "export const low = (n) => n < 2;\n",
      "src/more.mjs": 'export { low } from "./low.mjs";\n',
      "test/more.test.ts": testFile("@host/one/more", "low", ""),
      "test/name.spec.ts": testFile("@host/one", "low", ""),
      "test/other.test.ts": testFile("@host/one-two", "low", ""),
      "test/path.test.ts": testFile("../src/low.mjs", "low", ""),
      "test/types.test.ts": testFile("../src/low.mjs", "low", "").replace(
        "import { low }",
        "import type { low }",
      ),
      "e2e/low.test.ts": testFile("../src/low.mjs", "low", ""),
    });
    const r = await mutate(repo, ["--changed", "--dry-run"]);
    const list = JSON.parse(r.stdout) as Listed[];
    expect(list.map((m) => m.tests)).toEqual([
      ["test/more.test.ts", "test/name.spec.ts", "test/path.test.ts"],
    ]);
  });

  it("[GUARD-052] swaps each comparison and lists at most 20 mutants by default", async () => {
    const repo = repository();
    const swaps = ["<=", ">", ">=", "<"];
    put(repo, {
      "src/a.mjs": `${A}${Array.from({ length: 21 }, (_, i) => `export const f${i} = (n) => n ${swaps[i % 4]} 2;\n`).join("")}`,
    });
    const r = await mutate(repo, ["--changed", "--dry-run"]);
    const list = JSON.parse(r.stdout) as Listed[];
    expect(list).toHaveLength(20);
    expect(list.slice(0, 4).map((m) => m.label.split(":")[1])).toEqual([
      "3 <= to <",
      "4 > to >=",
      "5 >= to >",
      "6 < to <=",
    ]);
    expect(list[1]?.replace).toContain("n >= 2");
    expect(r.stderr).toContain("left out 1 mutants over --max 20");
  });

  it("[GUARD-052] runs the list it builds", async () => {
    const r = await mutate(changedRepository(), [
      "--changed",
      "--base",
      "main",
    ]);
    expect(r.stdout).toContain(
      "5 mutants: 4 killed, 1 survived, 0 not applied, 0 errors",
    );
    expect(r.stdout).toContain('SURVIVED "src/c.mjs:4 < to <="');
    expect(r.status).toBe(1);
  });

  it("[GUARD-052] accepts an importing test file whose tests are all skipped", async () => {
    const repo = twoFiles();
    rmSync(join(repo, "src/high.mjs"));
    put(repo, {
      "test/skipped.test.ts": testFile(
        "../src/low.mjs",
        "low",
        `it.skip("low", () => expect(low(1)).toBe(true));`,
      ),
    });
    const r = await mutate(repo, ["--changed"]);
    expect(r.stdout).toContain("1 mutants: 1 killed");
    expect(r.status).toBe(0);
  });

  it("[GUARD-052] caps the list and says how many it left out", async () => {
    const repo = changedRepository();
    const dry = await mutate(repo, ["--changed", "--max", "2", "--dry-run"]);
    expect(JSON.parse(dry.stdout)).toHaveLength(2);
    expect(dry.stderr).toContain("left out 3 mutants over --max 2");
    const r = await mutate(repo, ["--changed", "--max", "1"]);
    expect(r.stdout).toContain("1 mutants: 1 killed");
    expect(r.stdout).toContain("left out 4 mutants over --max 1");
    expect(dry.status).toBe(0);
    expect(r.status).toBe(1);
  });

  it("[GUARD-052] exits 1 when --max leaves out every mutant", async () => {
    const r = await mutate(changedRepository(), ["--changed", "--max", "0.5"]);
    expect(r.stdout).toContain("left out 5 mutants over --max 0");
    expect(r.status).toBe(1);
  });

  it("[GUARD-052] limits the list to the named files", async () => {
    const repo = twoFiles();
    const dry = await mutate(repo, ["--changed", "./src/low.mjs", "--dry-run"]);
    expect(dry.status, dry.stderr).toBe(0);
    expect((JSON.parse(dry.stdout) as Listed[]).map((m) => m.file)).toEqual([
      "src/low.mjs",
    ]);
    expect(dry.stderr).toBe("");
    const r = await mutate(repo, ["--changed", "src/low.mjs"]);
    expect(r.stdout).toContain("1 mutants: 1 killed");
    expect(r.stdout).not.toContain("NO TESTS");
    expect(r.status).toBe(0);
    const both = await mutate(repo, [
      "--changed",
      "src/low.mjs",
      "src/high.mjs",
      "--dry-run",
    ]);
    expect(JSON.parse(both.stdout)).toHaveLength(1);
    expect(both.stderr).toContain('NO TESTS "src/high.mjs"');
  });

  it("[GUARD-052] reports a named file that no test imports", async () => {
    const r = await mutate(twoFiles(), ["--changed", "src/high.mjs"]);
    expect(r.stdout).toBe(
      'NO TESTS "src/high.mjs": no test imports it; 1 mutants not run\nno mutants to run: nothing was checked\n',
    );
    expect(r.status).toBe(1);
  });

  it("[GUARD-052] caps the list of the named files", async () => {
    const r = await mutate(changedRepository(), [
      "--changed",
      "src/c.mjs",
      "--max",
      "1",
    ]);
    expect(r.stdout).toContain("1 mutants: 1 killed");
    expect(r.stdout).toContain("left out 4 mutants over --max 1");
    expect(r.status).toBe(1);
  });

  it("[GUARD-052] says that nothing was checked for a named file with no mutations", async () => {
    const repo = twoFiles();
    put(repo, { "src/plain.mjs": "export const one = 1;\n" });
    const r = await mutate(repo, ["--changed", "src/plain.mjs"]);
    expect(r.stdout).toBe("no mutants to run: nothing was checked\n");
    expect(r.status).toBe(0);
  });

  it.each([
    ["src/none.mjs", "is not a file of the working tree"],
    ["src", "is not a file of the working tree"],
    ["-", "is not a file of the working tree"],
    ["test/c.test.ts", "--changed reads no lines of"],
    ["package.json", "--changed reads no lines of"],
    ["src/index.mjs", "--changed reads no lines of"],
    ["src/cut.mjs", "--changed reads no lines of"],
    ["src/empty.mjs", "--changed reads no lines of"],
    ["src/link.mjs", "--changed reads no lines of"],
  ])("[GUARD-052] refuses the file %s and runs nothing", async (file, why) => {
    const repo = changedRepository();
    git(repo, "checkout", "-q", "main");
    put(repo, { "src/cut.mjs": "export const a = 1;\nexport const b = 2;\n" });
    git(repo, "add", "src/cut.mjs");
    git(repo, "commit", "-qm", "cut");
    put(repo, {
      "src/c.mjs": CHANGED,
      "src/cut.mjs": "export const a = 1;\n",
      "src/empty.mjs": "",
      "package.json": '{ "type": "module", "private": true }\n',
    });
    symlinkSync("c.mjs", join(repo, "src/link.mjs"));
    const r = await mutate(repo, ["--changed", "src/c.mjs", file]);
    expect(r.status).toBe(2);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain(why);
    expect(r.stderr).toContain(file);
    expect(r.stderr).toContain("wf mutate --changed [files…]");
    expect(r.stderr).toContain("leaves mutants out exits 1");
    expect(copies(r.tmp)).toEqual([]);
  });

  it("[GUARD-052] reads the working state, not tests, docs, comments or strings, and reports a module no test imports", async () => {
    const repo = changedRepository();
    git(repo, "checkout", "-q", "main");
    put(repo, {
      "src/c.mjs": `${BEFORE}// if (a < b) return f(a, b);
/*
 * if (a < b) return f(a, b);
 */
export const text = "if (a < b) f(a, b)";
`,
      "test/c.test.ts": `${CHANGED_TESTS}if (1 < 2) Math.max(1, 2);\n`,
      "docs/x.mjs": "if (1 < 2) Math.max(1, 2);\n",
      "guard-git/x.mjs": "if (1 < 2) Math.max(1, 2);\n",
      "src/lonely.mjs": "export const low = (n) => n < 2;\n",
    });
    const r = await mutate(repo, ["--changed"]);
    expect(r.stdout).toBe(
      'NO TESTS "src/lonely.mjs": no test imports it; 1 mutants not run\nno mutants to run: nothing was checked\n',
    );
    expect(r.status).toBe(1);
  });

  it("[GUARD-052] exits 1 for a module no test imports, though every mutant that ran was killed", async () => {
    const r = await mutate(twoFiles(), ["--changed"]);
    expect(r.stdout).toContain('NO TESTS "src/high.mjs"');
    expect(r.stdout).toContain("1 mutants: 1 killed");
    expect(r.status).toBe(1);
  });

  it("[GUARD-052] says so when the change has nothing to mutate", async () => {
    const repo = repository();
    const r = await mutate(repo, ["--changed"]);
    expect(r.stdout).toBe("no mutants to run: nothing was checked\n");
    expect(r.status).toBe(0);
  });

  it("[GUARD-052] makes a find that occurs once for a repeated line", async () => {
    const repo = repository();
    const line = "export const f = (a) => {\n  if (a) return 1;\n";
    put(repo, {
      "src/a.mjs": `${A}${line}  return 0;\n};\n${line.replace("f =", "g =")}  return 0;\n};\n`,
      "test/a.test.ts": testFile(
        "../src/a.mjs",
        "f, g",
        `it("f and g", () => expect([f(1), f(0), g(1), g(0)]).toEqual([1, 0, 1, 0]));`,
      ),
    });
    const r = await mutate(repo, ["--changed"]);
    expect(r.stdout).toContain("4 mutants: 4 killed");
    expect(r.status).toBe(0);
  });
});
