// SPDX-License-Identifier: Apache-2.0
// `wf mutate` on temporary repositories, with the real Vitest of this repository (GUARD-039).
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

interface Listed {
  label: string;
  file: string;
  find: string;
  replace: string;
  tests: string[];
}

describe("wf mutate --changed [GUARD-039]", () => {
  it("[GUARD-039] lists the mutations of the added lines with the tests that import them", async () => {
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

  it("[GUARD-039] takes the default base from a branch, not from a tag of the same name", async () => {
    const repo = changedRepository();
    git(repo, "tag", "main");
    git(repo, "tag", "origin/main");
    git(repo, "tag", "origin/HEAD");
    const r = await mutate(repo, ["--changed", "--dry-run"]);
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toHaveLength(5);
  });

  it("[GUARD-039] runs the list it builds", async () => {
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

  it("[GUARD-039] accepts an importing test file whose tests are all skipped", async () => {
    const repo = changedRepository();
    put(repo, {
      "test/skipped.test.ts": testFile(
        "../src/index.mjs",
        "id",
        `it.skip("id", () => expect(id(1)).toBe(1));`,
      ),
    });
    const r = await mutate(repo, ["--changed", "--max", "1"]);
    expect(r.stdout).toContain("1 mutants: 1 killed");
    expect(r.status).toBe(0);
  });

  it("[GUARD-039] caps the list and says how many it left out", async () => {
    const repo = changedRepository();
    const dry = await mutate(repo, ["--changed", "--max", "2", "--dry-run"]);
    expect(JSON.parse(dry.stdout)).toHaveLength(2);
    expect(dry.stderr).toContain("left out 3 mutants over --max 2");
    const r = await mutate(repo, ["--changed", "--max", "1"]);
    expect(r.stdout).toContain("1 mutants: 1 killed");
    expect(r.stdout).toContain("left out 4 mutants over --max 1");
    expect(r.status).toBe(0);
  });

  it("[GUARD-039] reads the working state, not tests, docs, comments or strings, and reports a module no test imports", async () => {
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

  it("[GUARD-039] says so when the change has nothing to mutate", async () => {
    const repo = repository();
    const r = await mutate(repo, ["--changed"]);
    expect(r.stdout).toBe("no mutants to run: nothing was checked\n");
    expect(r.status).toBe(0);
  });

  it("[GUARD-039] makes a find that occurs once for a repeated line", async () => {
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
