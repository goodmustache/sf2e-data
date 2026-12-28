// SPDX-License-Identifier: Apache-2.0
// The code scans (GUARD-010): no regular expression is built from text, every child process of a test gets an environment
// built from scratch, only the hook and the fixtures read the environment, no file names the old hook directories, and
// the modules a host may load on their own import nothing, and the scanner modules export what their types declare.
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  ALLOWED_ENV,
  envReadViolations,
  envReads,
  readChecked,
  scan as envScan,
  scanFiles as envScanFiles,
  violations as envViolations,
} from "./helpers/env-scan.ts";
import { lex } from "../source.mjs";
import { testEnv } from "./helpers/env.ts";
import { isTest, listedFiles, root, scannedFiles } from "./helpers/repo.ts";
import {
  scan as regexpScan,
  scanFiles as regexpScanFiles,
  violations as regexpViolations,
} from "./helpers/regexp-scan.ts";

/** Functions that take an `env`, with its position, as a host passes them to `violations`. */
const SCRIPT_FUNCTIONS = new Map([
  ["latestTag", 1],
  ["releaseTags", 1],
  ["api", 1],
  ["tagObject", 2],
  ["tagCommit", 2],
  ["deltaCommit", 1],
  ["buildVersionText", 3],
]);

vi.setConfig({ testTimeout: 30_000 });

describe("child process environments in modules, githooks and tests [GUARD-010]", () => {
  it("[GUARD-010] every child process gets an env built from scratch", () => {
    expect(envScanFiles(scannedFiles())).toEqual([]);
  }, 30_000);

  it("[GUARD-010] the scan flags the whole environment, however it is spelled", () => {
    for (const source of [
      "const env = { ...process.env };",
      'const env = {...process.env, A: "1"};',
      "const env = { ... process.env };",
      "const env = {\n...process\n.env };",
      'spawnSync("a", [], { env: process.env });',
      'spawnSync("a", [], { env: process?.env });',
      "const run = (env = process.env) => 1;",
      "Object.assign({}, process.env);",
      'const e = process["env"];',
      "const e = process['env'];",
      "const { env } = process;",
      "const { env: e, cwd } = globalThis.process;",
      'import { env } from "node:process";',
      'import process from "process";',
      "f(process.env);",
      "const e = process.env.valueOf();",
      'const e = process.env["toString"]();',
      "const p = process;",
      "f(process);",
      "const p = globalThis.process;",
    ]) {
      expect(envViolations(source), source).not.toEqual([]);
    }
  });

  it("[GUARD-010] the scan allows reading a variable by name", () => {
    for (const source of [
      "const path = process.env.PATH;",
      'const path = process.env["PATH"];',
      'const path = process.env?.PATH ?? "";',
      'const path = process["env"]["PATH"];',
      "const args = process.argv.slice(2);",
      "// const env = { ...process.env };",
      '/* spawnSync("a") */',
    ]) {
      expect(envViolations(source), source).toEqual([]);
    }
  });

  it("[GUARD-010] the scan flags a child process without an env option", () => {
    for (const source of [
      'spawnSync("a", ["b"]);',
      'spawnSync("a", ["b"], { cwd: dir, encoding: "utf8" });',
      'execFileSync("git", args, opts);',
      'spawnSync("a", ["b"], { ...opts });',
      'spawnSync("a", ["--env", "x"], { cwd });',
      'spawnSync("a", ["b"], { cwd: "env" });',
      'exec("a", [], { cwd });',
      'cp.spawn("a", [], { cwd });',
      'child_process.execSync("a", { cwd });',
      'spawn ("a", [], { stdio: "pipe" });',
      'execFile\n("a", [], { cwd }, done);',
      'spawnSync(`a${b(")")}`, [")"], { cwd });',
      'import { spawnSync as run } from "node:child_process";',
      'fork("a", [], { cwd });',
      'execSync("a", { cwd });',
      'spawnSync("a", [], { env: undefined });',
      'spawnSync("a", [], { cwd, env: undefined });',
      'spawnSync("a", [], { cwd, env });',
      'const env = process.cwd();\nspawnSync("a", [], { cwd, env });',
      'spawnSync("a", [], { args: [env, x] });',
      'spawnSync("a", [], [env, x]);',
      'spawnSync("a", [], { cwd: "env, x" });',
      'spawnSync("a", [], { cwd: { env: e } });',
      'import * as cp from "node:child_process";\ncp.spawnSync("a");',
      'import * as proc from "node:child_process";\nproc.execFileSync("a");',
      'import cp from "node:child_process";\ncp.fork("a");',
    ]) {
      expect(envViolations(source), source).not.toEqual([]);
    }
  });

  it("[GUARD-010] the scan flags a child process export used other than as a direct call", () => {
    for (const source of [
      "const s = spawnSync;\ns('a', [], { env: testEnv() });",
      "const run = promisify(execFile);",
      'const s = cp["spawnSync"];',
      'const s = cp["spawn" + "Sync"];',
      "run(spawnSync);",
      "const s = cp.spawnSync;",
      "const s = cp;",
      'const { spawnSync } = await import("node:child_process");',
      'const cp = await import("node:child_process");',
      'const cp = require("child_process");',
      'const x = await import("node:child_process");\nx.spawnSync("a", [], { env: testEnv() });',
      'const x = require("node:child_process");\nx.spawnSync("a", [], { env: testEnv() });',
    ]) {
      expect(envViolations(source), source).not.toEqual([]);
    }
  });

  it("[GUARD-010] the scan flags a Bun child without --no-env-file", () => {
    for (const source of [
      "spawnSync(process.execPath, [script], { env: testEnv() });",
      'execFileSync(process.execPath, ["-e", code], { env: testEnv() });',
    ]) {
      expect(envViolations(source)).toContain(
        "process.execPath started without --no-env-file",
      );
    }
  });

  it("[GUARD-010] the scan allows a Bun child with --no-env-file first", () => {
    expect(
      envViolations(
        'spawnSync(process.execPath, ["--no-env-file", script], { env: testEnv() });',
      ),
    ).toEqual([]);
  });

  it("[GUARD-010] the scan flags a Bun shebang without --no-env-file", () => {
    for (const source of [
      "writeFileSync(f, `#!${process.execPath}\\nprocess.exit(1);\\n`);",
      "const STUB = `#!${process.execPath}\\nprocess.exit(1);\\n`;",
    ]) {
      expect(envViolations(source)).toContain(
        "process.execPath shebang without --no-env-file",
      );
    }
  });

  it("[GUARD-010] the scan allows a Bun shebang with --no-env-file and ignores one inside a string", () => {
    expect(
      envViolations(
        "writeFileSync(f, `#!${process.execPath} --no-env-file\\nprocess.exit(1);\\n`);",
      ),
    ).toEqual([]);
    expect(
      envViolations("const fixture = '`#!${process.execPath}\\n`';"),
    ).toEqual([]);
  });

  it("[GUARD-010] the scan flags a call of a script function that takes an env without one", () => {
    for (const source of [
      "latestTag(dir);",
      "latestTag();",
      "releaseTags(dir);",
      "releaseTags(dir, undefined, { merged: true });",
      "const t = releaseTags(r.dir) ?? [];",
    ]) {
      expect(envViolations(source, SCRIPT_FUNCTIONS), source).not.toEqual([]);
    }
  });

  it("[GUARD-010] the scan allows a child process with an env option", () => {
    for (const source of [
      'spawnSync("a", ["b"], { env: { PATH: "/bin" } });',
      'spawnSync("a", ["b"], { cwd, env: testEnv(), encoding: "utf8" });',
      'const env = testEnv();\nspawnSync("a", ["b"], { cwd, env, encoding: "utf8" });',
      'const env = { PATH: "/bin" };\nspawnSync("a", ["b"], { cwd, env });',
      'const ENV = testEnv();\nspawnSync("a", ["b"], {\n  cwd,\n  env: ENV,\n});',
      'const ENV = testEnv();\nexecFileSync("git", [...GIT, ...args], { cwd: dir, env: ENV }).trim();',
      'exec(a, [], { cwd, env: { PATH: "/bin" } });',
      "const ENV = testEnv();\nexecFile(file, args, { cwd, env: ENV }, (e) => 1);",
      'fork("a", [], { env: testEnv() });',
      "const m = /x/.exec(text);",
      "const m = RE.exec(text);",
      "function exec(file: string, args: string[], opts: { cwd: string }) { return 1; }",
      'import * as cp from "node:child_process";\ncp.spawnSync("a", [], { env: testEnv() });',
      'import { spawnSync } from "node:child_process";\nspawnSync("a", [], { env: testEnv() });',
      "latestTag(dir, testEnv());",
      "releaseTags(dir, env, { merged: true });",
    ]) {
      expect(envViolations(source, SCRIPT_FUNCTIONS), source).toEqual([]);
    }
  });

  it("[GUARD-010] the scan flags an env value that is not built from scratch", () => {
    for (const source of [
      'function run(extra?: Env) { spawnSync("a", [], { env: extra }) }',
      'spawnSync("a", [], { env: someEnv });',
      'spawnSync("a", [], { env: build() });',
      'spawnSync("a", [], { env: { ...base } as Env, cwd });\nspawnSync("b", [], { env: cfg });',
      'const e = f();\nspawnSync("a", [], { env: e });',
      'let e = testEnv();\nspawnSync("a", [], { env: e });',
      'const e = testEnv();\nconst run = (e) => spawnSync("a", [], { env: e });',
      'function run(o: { cwd: string; env?: Env }) { spawnSync("a", [], { env: o.env }) }',
      'function run(o: Opts) { spawnSync("a", [], { env: o.env }) }',
      'interface Opts { env?: Env }\nfunction run(o: Opts) { spawnSync("a", [], { env: o.env }) }',
      'spawnSync("a", [], { env: o.env });',
    ]) {
      expect(envViolations(source), source).not.toEqual([]);
    }
  });

  it("[GUARD-010] the scan allows an env value that is built from scratch, or a required env of a parameter", () => {
    for (const source of [
      'spawnSync("a", [], { env: testEnv() });',
      'spawnSync("a", [], { env: { PATH: "/bin" } });',
      'const e = testEnv();\nspawnSync("a", [], { env: e });',
      'const E: Env = testEnv() as Env;\nspawnSync("a", [], { env: E });',
      'function run(o: { cwd: string; env: Env }) { spawnSync("a", [], { env: o.env }) }',
      'interface Opts { cwd: string; env: Env }\nfunction run(o: Opts) { spawnSync("a", [], { env: o.env }) }',
      'type Opts = { cwd: string; env: Env };\nconst run = (o: Opts) => spawnSync("a", [], { env: o.env });',
    ]) {
      expect(envViolations(source), source).toEqual([]);
    }
  });

  it("[GUARD-010] the scan flags the whole of process.env passed as a call argument", () => {
    for (const source of [
      "fn(repo, process.env);",
      "api([], process?.env);",
      "f(process.env);",
    ]) {
      expect(envViolations(source), source).toEqual([
        "the whole environment of the test run: `process.env`",
      ]);
    }
    expect(envViolations("f(process.env.PATH);")).toEqual([]);
  });

  it("[GUARD-010] the scan allows `typeof process`", () => {
    expect(envViolations('if (typeof process !== "undefined") run();')).toEqual(
      [],
    );
    expect(envViolations("const p = process;")).not.toEqual([]);
  });

  it("[GUARD-010] the scan reads the modules, githooks, tests and fixtures, and nothing else", () => {
    const files = scannedFiles();
    for (const file of [
      "guard-git.mjs",
      "forbidden.mjs",
      "log.mjs",
      "githooks/pre-commit",
      "test/scans.test.ts",
      "test/helpers/env-scan.ts",
      "test/fixtures/host/repo-guard.mjs",
      "wf.mjs",
      "wf/run.mjs",
    ]) {
      expect(files, file).toContain(file);
    }
    for (const file of files)
      expect(file, file).toMatch(
        /^(?:[^/]+\.mjs|githooks\/|test\/|wf\/.+\.mjs$)/,
      );
    expect(
      files.filter((f) => f.endsWith(".d.mts")),
      "declarations define nothing",
    ).toEqual([]);
    expect(
      files.filter((f) => f.startsWith("docs/")),
      "docs are not code",
    ).toEqual([]);
  });

  it("[GUARD-010] a violation in a module at any depth under wf/ fails the scans", () => {
    const dir = mkdtempSync(join(tmpdir(), "wf-scan-"));
    try {
      spawnSync("git", ["init", "-q"], { cwd: dir, env: testEnv() });
      mkdirSync(join(dir, "wf", "deep"), { recursive: true });
      writeFileSync(
        join(dir, "wf", "deep", "bad.mjs"),
        'spawnSync("a", []);\nconst t = process.env.GH_TOKEN;\nnew RegExp(t);\n',
      );
      const file = "wf/deep/bad.mjs";
      expect(scannedFiles(dir)).toEqual([file]);
      expect(envScanFiles([file], dir)).toHaveLength(1);
      expect(regexpScanFiles([file], dir)).toHaveLength(1);
      expect(
        envReadViolations(readFileSync(join(dir, file), "utf8"), file),
      ).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("[GUARD-010] the scan flags a shorthand env that is destructured", () => {
    for (const source of [
      'const env = testEnv();\nfunction run({ cwd, env }) { spawnSync("a", [], { cwd, env }) }',
      'const env = testEnv();\nconst { env } = o;\nspawnSync("a", [], { env });',
      'const env = testEnv();\nconst { cwd, env: e2, env } = o;\nspawnSync("a", [], { env });',
    ]) {
      expect(envViolations(source), source).not.toEqual([]);
    }
    expect(
      envViolations(
        'const env = testEnv();\nconst { cwd } = o;\nfunction run({ cwd }) { return 1; }\nspawnSync("a", [], { cwd, env });',
      ),
      "unrelated destructuring",
    ).toEqual([]);
  });

  it("[GUARD-010] the scan allows a type query, an object key and a ternary that name a call", () => {
    for (const source of [
      "let r: ReturnType<typeof spawnSync>;",
      "const o = { exec: 1 };",
      "const o = { a: 1, exec: 2, fork: 3 };",
    ]) {
      expect(envViolations(source), source).toEqual([]);
    }
    for (const source of [
      "const f = ok ? exec : x;",
      "const f = ok ? 1 : exec;",
      "const o = { f: spawnSync };",
      "const f = typeof x === 'y' ? spawnSync : 1;",
    ]) {
      expect(envViolations(source), source).not.toEqual([]);
    }
  });

  it("[GUARD-010] the scan flags a shorthand env that is a parameter or not built from scratch", () => {
    for (const source of [
      'function run(env?) { spawnSync("a", [], { env }) }',
      'const env = testEnv();\nfunction run(env) { spawnSync("a", [], { env }) }',
      'const run = (cwd, env: Env = {}) => spawnSync("a", [], { env });',
      'const run = async (env) => spawnSync("a", [], { cwd, env });',
      'const env = testEnv();\nconst env2 = process.cwd();\nspawnSync("a", [], { env });\nconst env = f();\nspawnSync("b", [], { env });',
    ]) {
      expect(envViolations(source), source).not.toEqual([]);
    }
  });

  it("[GUARD-010] a regex after a control-flow parenthesis or default is a regex, a division after a call is not", () => {
    for (const source of [
      'if (ok) /"/.test(s); spawnSync("git", []);',
      'while (ok) /"/.test(s); spawnSync("git", []);',
      'for (const a of b) /"/.test(s); spawnSync("git", []);',
      'if (a) { if (b) /"/.test(s); } spawnSync("git", []);',
      'if (f(x)) /"/.test(s); spawnSync("git", []);',
      'export default /`/;\nspawnSync("git", []);\nconst t = `x`;',
      "if (ok) /`/.test(s);\nspawnSync(...);\nconst t = `x`;",
    ]) {
      expect(envViolations(source), source).not.toEqual([]);
    }
    for (const source of [
      'const x = (a) / 2; const y = "a"; spawnSync("a", [], { env: testEnv() });',
      'const x = f(x) / 2 / 3; spawnSync("a", [], { env: testEnv() });',
      'const x = (a) / 2; /* " */ spawnSync("a", [], { env: testEnv() });',
    ]) {
      expect(envViolations(source), source).toEqual([]);
    }
  });

  it("[GUARD-010] a comment or a literal never hides code or counts as code", () => {
    // A line comment that names a block comment opener must not open a block.
    expect(
      envViolations('// a/*.ts\nspawnSync("a");'),
      "line comment, then a call",
    ).not.toEqual([]);
    expect(
      envViolations('// workflows/*.yml\nspawnSync("a");\n/* c */'),
      "opener in a comment",
    ).not.toEqual([]);
    expect(
      envViolations('spawnSync("a", [], { env: testEnv() }); // spawnSync(x)'),
    ).toEqual([]);
    expect(envViolations('const s = "spawnSync(x)";')).toEqual([]);
    expect(envViolations("const s = `spawnSync(x) ${1}`;")).toEqual([]);
    expect(
      envViolations(
        'const m = /"/.test(x);\nspawnSync("a", [], { env: testEnv() });',
      ),
    ).toEqual([]);
    expect(
      envViolations('const m = /"/.test(x);\nspawnSync("a");'),
      "a quote in a regex",
    ).not.toEqual([]);
    expect(
      envViolations("const s = `a${spawnSync(x)}`;"),
      "code in a template",
    ).not.toEqual([]);
    expect(
      envViolations('const s = "// not a comment"; spawnSync("a");'),
    ).not.toEqual([]);
  });

  it("[GUARD-010] the scan flags a computed member of process, a method call on any receiver, and an env of the first object only", () => {
    for (const source of [
      "const e = process[key];",
      'foo.spawnSync("a", []);',
      'this.spawn("a", [], { cwd });',
      'spawnSync("a", { env: testEnv() }, { cwd });',
    ]) {
      expect(envViolations(source), source).not.toEqual([]);
    }
    expect(
      envViolations("const found = RE.exec(text);\nconst id = cluster.fork();"),
    ).toEqual([]);
  });

  it("[GUARD-010] the scan rejects env undefined and void 0 as inheriting the environment", () => {
    for (const value of ["undefined", "void 0"]) {
      const found = envViolations(`spawnSync("a", [], { env: ${value} });`);
      expect(found, value).toEqual([
        "spawnSync(…) with `env: undefined`, which inherits the environment",
      ]);
    }
  });

  it("[GUARD-010] an identifier counts by its nearest preceding binding, and an arrow parameter is a parameter", () => {
    expect(
      envViolations(
        'function a() {\n  const e = testEnv();\n  spawnSync("a", [], { env: e });\n}\nfunction b() {\n  let e = other();\n}',
      ),
    ).toEqual([]);
    expect(
      envViolations(
        'const env = testEnv();\nconst run = env => spawnSync("a", [], { env });',
      ),
    ).not.toEqual([]);
    expect(
      envViolations(
        'const e = testEnv();\nconst run = e => spawnSync("a", [], { env: e });',
      ),
    ).not.toEqual([]);
  });

  it("[GUARD-010] <parameter>.env counts only when every declared type requires env", () => {
    for (const source of [
      'function f(o: { env?: Record<string, string> }) { spawnSync("a", [], { env: o.env }); }',
      'interface O { env?: Record<string, string> }\nfunction f(o: O) { spawnSync("a", [], { env: o.env }); }',
      'function f(o: { env: Record<string, string> }) {}\nfunction g(o: { cwd: string }) { spawnSync("a", [], { env: o.env }); }',
      'function f(o: Missing) { spawnSync("a", [], { env: o.env }); }',
    ]) {
      expect(envViolations(source), source).not.toEqual([]);
    }
    expect(
      envViolations(
        'function f(o: { env: Record<string, string> }) { spawnSync("a", [], { env: o.env }); }',
      ),
    ).toEqual([]);
  });

  it("[GUARD-010] a spread argument may carry the env of a script function", () => {
    const name = "releaseTags";
    expect(envViolations(`${name}(...args);`, SCRIPT_FUNCTIONS)).toEqual([]);
    expect(envViolations(`${name}();`, SCRIPT_FUNCTIONS)).not.toEqual([]);
  });

  it("[GUARD-010] the scan reports the violations of every file under the directories it is given", () => {
    const dir = mkdtempSync(join(tmpdir(), "env-scan-"));
    mkdirSync(join(dir, "t"));
    writeFileSync(join(dir, "t", "a.ts"), 'spawnSync("a", []);\n');
    writeFileSync(
      join(dir, "t", "b.ts"),
      'spawnSync("a", [], { env: testEnv() });\n',
    );
    try {
      expect(envScan(["t"], [".ts"], dir)).toEqual([
        `${join("t", "a.ts")}: spawnSync(…) without an env option`,
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("environment reads outside tests [GUARD-010]", () => {
  it("[GUARD-010] the hook and the fixtures read only their allow-listed variables", () => {
    const found = scannedFiles()
      .filter(readChecked)
      .flatMap((f) =>
        envReadViolations(readFileSync(join(root, f), "utf8"), f).map(
          (v) => `${f}: ${v}`,
        ),
      );
    expect(found).toEqual([]);
  });

  it.each([
    ["set", "1"],
    ["unset", undefined],
  ])(
    "[GUARD-010] testEnv passes DO_NOT_TRACK only when it is set (%s)",
    (_name, value) => {
      vi.stubEnv("DO_NOT_TRACK", value);
      try {
        const env = testEnv();
        expect("DO_NOT_TRACK" in env).toBe(value !== undefined);
        expect(env["DO_NOT_TRACK"]).toBe(value);
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it("[GUARD-010] the allowlists are exact", () => {
    expect(
      ALLOWED_ENV.map(([area, names]) => [area.source, [...names]]),
    ).toEqual([
      ["^guard-git\\.mjs$", ["CLAUDE_PROJECT_DIR", "HOME", "PATH"]],
      [
        "^test\\/fixtures\\/host\\/repo-guard\\.mjs$",
        ["GIT_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE", "HOME", "PATH"],
      ],
      [
        "^wf\\/run\\.mjs$",
        [
          "CI",
          "GH_CONFIG_DIR",
          "GH_HOST",
          "GH_TOKEN",
          "GITHUB_TOKEN",
          "GIT_CONFIG_COUNT",
          "GIT_CONFIG_GLOBAL",
          "GIT_CONFIG_NOSYSTEM",
          "GIT_CONFIG_SYSTEM",
          "GNUPGHOME",
          "GPG_TTY",
          "HOME",
          "LANG",
          "LC_ALL",
          "LC_COLLATE",
          "LC_CTYPE",
          "LC_MESSAGES",
          "LC_MONETARY",
          "LC_NUMERIC",
          "LC_TIME",
          "NO_COLOR",
          "PATH",
          "SSH_AGENT_PID",
          "SSH_AUTH_SOCK",
          "TERM",
          "TMPDIR",
          "USER",
          "WF_TEST_LOCK",
          "XDG_CONFIG_HOME",
          null,
        ],
      ],
    ]);
  });

  it("[GUARD-010] the read check covers code outside tests and the fixtures, not the tests", () => {
    expect(isTest("test/fixtures/host/cli.mjs")).toBe(true);
    for (const file of [
      "guard-git.mjs",
      "forbidden.mjs",
      "log.mjs",
      "test/fixtures/host/repo-guard.mjs",
    ])
      expect(readChecked(file), file).toBe(true);
    for (const file of [
      "test/guard-git-add-commit.test.ts",
      "test/helpers/env.ts",
    ])
      expect(readChecked(file), file).toBe(false);
  });

  it("[GUARD-010] reads a variable by member or by string key, with the code after it", () => {
    expect(
      envReads(
        'const a = process.env.HOME === "x";\nconst b = process.env["PATH"] ?? "";\nconst c = process?.env?.GIT_DIR;',
      ),
    ).toEqual([
      { name: "HOME", after: '=== "x";' },
      { name: "PATH", after: '?? "";' },
      { name: "GIT_DIR", after: ";" },
    ]);
    expect(envReads("const k = process.env[key];")).toEqual([
      { name: null, after: ";" },
    ]);
    expect(envReads('// process.env.X\nconst s = "process.env.Y";')).toEqual(
      [],
    );
  });

  it.each([
    [
      "a variable outside the hook's allowlist",
      "guard-git.mjs",
      "const t = process.env.GITHUB_TOKEN;",
    ],
    [
      "a fixture variable in the hook",
      "guard-git.mjs",
      "const d = process.env.GIT_DIR;",
    ],
    [
      "a hook variable in the fixture",
      "test/fixtures/host/repo-guard.mjs",
      "const d = process.env.CLAUDE_PROJECT_DIR;",
    ],
    ["a computed variable", "guard-git.mjs", "const v = process.env[name];"],
    [
      "any variable in a module of no area",
      "log.mjs",
      "const p = process.env.PATH;",
    ],
    [
      "any variable in a fixture of no area",
      "test/fixtures/host/cli.mjs",
      "const p = process.env.PATH;",
    ],
    [
      "a variable wf/run.mjs doesn't pass on",
      "wf/run.mjs",
      "const d = process.env.GIT_DIR;",
    ],
    [
      "an environment read in another module of wf",
      "wf/gate.mjs",
      "const p = process.env.PATH;",
    ],
  ])("[GUARD-010] flags %s", (_case, file, source) => {
    expect(envReadViolations(source, file)).toHaveLength(1);
  });

  it.each([
    [
      "guard-git.mjs",
      "const dir = process.env.CLAUDE_PROJECT_DIR || process.cwd();",
    ],
    [
      "guard-git.mjs",
      "const env = { PATH: process.env.PATH, HOME: process.env.HOME };",
    ],
    ["test/fixtures/host/repo-guard.mjs", "const dir = process.env.GIT_DIR;"],
    [
      "test/fixtures/host/repo-guard.mjs",
      'const tree = process.env["GIT_WORK_TREE"];',
    ],
  ])("[GUARD-010] allows, in %s, %s", (file, source) => {
    expect(envReadViolations(source, file)).toEqual([]);
  });
});

const TAG = "/<\\/?[A-Za-z][^<>\\n]*>/g";

describe("regular expressions in modules, githooks and tests [GUARD-010]", () => {
  it("[GUARD-010] none is built from unescaped text", () => {
    expect(regexpScanFiles(scannedFiles())).toEqual([]);
  });

  it("[GUARD-010] the scan flags a partial escape and a bare variable", () => {
    for (const source of [
      'new RegExp(`^${GUARD.replace(/\\./g, "\\\\.")}$`)',
      'const x = text.replace(/\\./g, "\\\\.");',
      'const x = text.replaceAll(/\\./g, "\\\\.");',
      'const x = text.replaceAll(".", "\\\\.");',
      "new RegExp(someVar)",
      'new RegExp(`^${what}$`, "m")',
      'new RegExp("a" + b)',
      "const ID = f(x);\nnew RegExp(`^${ID}$`)",
      "const ID = `a${b}`;\nnew RegExp(`^${ID}$`)",
      "new RegExp(`^${ID}$`)",
    ]) {
      expect(regexpViolations(source), source).not.toEqual([]);
    }
  });

  it("[GUARD-010] the scan flags a non-literal match or search argument", () => {
    for (const source of [
      "const m = text.match(x);",
      "const m = text.search(x);",
      "const m = text.match(parts[1]);",
      "const m = text.matchAll(x);",
      "const pattern = build();\nconst m = text.match(pattern);",
      "const m = text.match(`^${name}$`);",
    ]) {
      expect(regexpViolations(source), source).not.toEqual([]);
    }
  });

  it("[GUARD-010] the scan allows literals, escaped text, pattern constants and stub matches", () => {
    for (const source of [
      'new RegExp("^a+$", "m")',
      'const ID = /[a-z]+/;\nnew RegExp(`\\\\[(${ID})\\\\]`, "g")',
      'const ID = "[a-z]+";\nnew RegExp(`\\\\[(${ID})\\\\]`, "g")',
      "new RegExp(f.match).test(x)",
      '// new RegExp(someVar)\nnew RegExp("a")',
      'const s = "new RegExp(someVar)";',
      "const m = text.match(/a+/);",
      'const m = text.match("a+");',
      "const re = /a+/g;\nconst m = text.match(re);\nconst n = text.search(re);",
      'const m = text.match(new RegExp("a"));',
    ]) {
      expect(regexpViolations(source), source).toEqual([]);
    }
  });

  it("[GUARD-010] the scan flags a one-pass removal of a tag, a link, a comment or a group", () => {
    for (const source of [
      `const full = decoded.replace(${TAG}, "");`,
      `const TAG = ${TAG};\nconst full = decoded.replace(TAG, "");`,
      `const tag = ${TAG};\nconst full = decoded.replace(tag, "");`,
      `const full = decoded.replaceAll(${TAG}, "");`,
      `const full = decoded.replace(${TAG}, "  ");`,
      `const full = decoded.replace(${TAG}, () => "");`,
      `const full = decoded.replace(${TAG}, function () { return ""; });`,
      'x.replace(/\\[([^[\\]]*)\\]\\([^()]*\\)/g, "$1");',
      'x.replace(/\\/\\*[\\s\\S]*?\\*\\//g, "");',
      'x.replace(/\\([^()]*\\)/g, "");',
      'x.replace(/\\[[^\\]]*\\]\\(\\S*/g, "");',
      'x.replace(/[(][^()]*[)]/g, "");',
      `x.replace(${TAG}, "$&");`,
      `x.replace(${TAG}, "$<name>");`,
      `x.replace(${TAG}, " $1 ");`,
    ]) {
      expect(regexpViolations(source), source).not.toEqual([]);
    }
  });

  it("[GUARD-010] the scan reports the violations of every file under the directories it is given", () => {
    const dir = mkdtempSync(join(tmpdir(), "regexp-scan-"));
    mkdirSync(join(dir, "t"));
    writeFileSync(join(dir, "t", "a.ts"), "new RegExp(someVar);\n");
    writeFileSync(join(dir, "t", "b.ts"), 'new RegExp("a");\n');
    try {
      expect(regexpScan(["t"], [".ts"], dir)).toEqual([
        `${join("t", "a.ts")}: regular expression from \`someVar\` is not a literal, a template, or a stub match`,
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("[GUARD-010] a postfix non-null assertion does not hide code from the scan", () => {
    expect(
      regexpViolations(
        "const n = a.length! / 2; const m = s.match(userText); const k = 1 / 2;",
      ),
      "after `!`",
    ).not.toEqual([]);
    expect(
      regexpViolations("if (!/x/.test(s)) s.match(userText);"),
      "prefix `!`",
    ).not.toEqual([]);
  });

  it("[GUARD-010] a pattern variable that is reassigned is not a literal constant", () => {
    expect(
      regexpViolations('let p = "a"; p = userText; s.match(p);'),
    ).not.toEqual([]);
    expect(regexpViolations('const p = "a"; s.match(p);')).toEqual([]);
  });

  it("[GUARD-010] the source of a constant regex literal may be interpolated", () => {
    expect(
      regexpViolations("const RE = /a+/;\nnew RegExp(`^${RE.source}$`);"),
    ).toEqual([]);
    expect(
      regexpViolations("let RE = /a+/;\nnew RegExp(`^${RE.source}$`);"),
    ).not.toEqual([]);
    expect(
      regexpViolations("const RE = f();\nnew RegExp(`^${RE.source}$`);"),
    ).not.toEqual([]);
    expect(regexpViolations("new RegExp(`^${other.source}$`);")).not.toEqual(
      [],
    );
  });

  it("[GUARD-010] the scan reads the modules, githooks and tests", () => {
    for (const file of [
      "guard-git.mjs",
      "forbidden.mjs",
      "log.mjs",
      "githooks/pre-commit",
      "githooks/reference-transaction",
      "test/fixtures/host/repo-guard.mjs",
      "test/scans.test.ts",
      "test/helpers/regexp-scan.ts",
    ]) {
      expect(scannedFiles(), file).toContain(file);
    }
  });

  it("[GUARD-010] the scan allows a function replacement that does not return an empty string, and a built regex whose text is a literal's", () => {
    for (const source of [
      `const full = t.replace(${TAG}, (m, n) => vars[n]);`,
      `const full = t.replace(${TAG}, function (m) { return vars[m]; });`,
      'const re = /a+/;\nconst r = new RegExp(re.source, "g");',
    ]) {
      expect(regexpViolations(source), source).toEqual([]);
    }
    for (const source of [
      `const full = t.replace(${TAG}, (m) => '');`,
      `const full = t.replace(${TAG}, (m) => { return ""; });`,
      `const full = t.replace(${TAG}, function (m) { return ''; });`,
      'const r = new RegExp(f.source, "g");',
      'const re = f();\nconst r = new RegExp(re.source, "g");',
    ]) {
      expect(regexpViolations(source), source).not.toEqual([]);
    }
  });

  it("[GUARD-010] the scan allows replaceUntilStable and unrelated replacements", () => {
    for (const source of [
      `x.replace(${TAG}, "x");`,
      `x.replace(${TAG}, "<$1>");`,
      'replaceUntilStable(x, /<[^>]*>/g, "");',
      'x.replace(/\\s+/g, " ");',
      'x.replace(/(?<![a-z])y/g, "");',
    ]) {
      expect(regexpViolations(source), source).toEqual([]);
    }
  });

  it("[GUARD-010] a parameter typed RegExp may be a pattern argument; a string or untyped one may not", () => {
    expect(
      regexpViolations(
        "const spans = (regex: RegExp, text: string) => [...text.matchAll(regex)];",
      ),
    ).toEqual([]);
    expect(
      regexpViolations(
        "function f(text: string, regex: RegExp) { return text.search(regex); }",
      ),
    ).toEqual([]);
    for (const source of [
      "const spans = (regex: string, text: string) => [...text.matchAll(regex)];",
      "const spans = (regex: RegExp | string, text: string) => [...text.matchAll(regex)];",
      "const spans = (regex, text) => [...text.matchAll(regex)];",
      "const f = (regex: RegExp) => 1;\nconst g = (regex: string, t: string) => t.match(regex);",
      "const f = (regex: RegExp) => 1;\nconst regex = userText;\nt.match(regex);",
      "function f(regex: RegExp) { regex = userText; return t.match(regex); }",
    ]) {
      expect(regexpViolations(source), source).not.toEqual([]);
    }
  });

  it("[GUARD-010] no escaping call is trusted: escapeRegExp and termPattern are unescaped text", () => {
    for (const name of ["escapeRegExp", "termPattern"]) {
      const source = "new RegExp(`^${" + name + "(a)}$`);";
      expect(regexpViolations(source), source).toEqual([
        "regular expression from ``^${" +
          name +
          "(a)}$`` interpolates `" +
          name +
          "(a)`",
      ]);
    }
  });

  it("[GUARD-010] the scan flags a function replacement that escapes, a RegExp string and a one-character class", () => {
    for (const source of [
      'x.replace(/[.*]/g, (c) => "\\\\" + c);',
      "x.replace(/[.*]/g, (c) => `\\\\${c}`);",
      'x.replace(/[.*]/g, function (c) { return "\\\\" + c; });',
      'x.replace(/[.*]/g, c => "\\\\" + c);',
      'const out = decoded.replace(new RegExp("<[^>]*>", "g"), "");',
      'const TAG = new RegExp("<[^>]*>", "g");\nconst out = decoded.replace(TAG, "");',
      'const out = decoded.replace(/[<][^>]*[>]/g, "");',
      'const out = decoded.replace(/[<][^>]*>/g, "");',
      'x.replace(new RegExp("\\\\[[^\\\\]]*\\\\]\\\\([^()]*\\\\)", "g"), "$1");',
    ]) {
      expect(regexpViolations(source), source).not.toEqual([]);
    }
    for (const source of [
      "x.replace(/[<>&]/g, (c) => ENTITIES[c]);",
      'x.replace(/[<]/g, "&lt;");',
      'x.replace(new RegExp("\\\\s+", "g"), " ");',
    ]) {
      expect(regexpViolations(source), source).toEqual([]);
    }
  });

  it("[GUARD-010] an all-caps constant is a safe pattern only when declared with const", () => {
    for (const source of [
      "let ID = /[a-z]+/;\nnew RegExp(`^${ID}$`);",
      'var ID = "a";\nnew RegExp(`^${ID}$`);',
      'const ID = "a";\nvar ID = "b";\nnew RegExp(`^${ID}$`);',
    ]) {
      expect(regexpViolations(source), source).not.toEqual([]);
    }
    expect(regexpViolations('const ID = "a";\nnew RegExp(`^${ID}$`);')).toEqual(
      [],
    );
    for (const name of ["id", "Id", "pattern"])
      expect(
        regexpViolations(
          `const ${name} = "a";\nnew RegExp(\`^\${${name}}$\`);`,
        ),
        name,
      ).not.toEqual([]);
  });

  it("[GUARD-010] a slash inside a character class does not end a regex literal", () => {
    for (const source of [
      "const names = [...lock.matchAll(/^ {2}'?((?:@[^/@\\s]+\\/)?[^@\\s'(]+)@/gm)];",
      "const p = /[/]x/;\nconst m = s.match(p);",
      "const RE = /a[/]b/;\nnew RegExp(`^${RE.source}$`);",
      "const m = s.search(/[\\]/]+/);",
    ]) {
      expect(regexpViolations(source), source).toEqual([]);
    }
    expect(
      regexpViolations('x.replace(/<[^/>]*>/g, "");'),
      "a tag removal with a slash in a class",
    ).not.toEqual([]);
    expect(
      regexpViolations("const p = /[/]x/ + y;\nconst m = s.match(p);"),
      "a literal followed by more code",
    ).not.toEqual([]);
  });

  it("[GUARD-010] a comment or a literal never hides code or counts as code", () => {
    expect(
      regexpViolations("// a/*.ts\nnew RegExp(x);"),
      "line comment, then a call",
    ).not.toEqual([]);
    expect(
      regexpViolations("// workflows/*.yml\nconst m = t.match(x);\n/* c */"),
      "opener in a comment",
    ).not.toEqual([]);
    expect(regexpViolations('new RegExp("a"); // new RegExp(x)')).toEqual([]);
    expect(regexpViolations('const s = "RegExp(x)";')).toEqual([]);
    expect(regexpViolations("const s = `RegExp(x) ${1}`;")).toEqual([]);
    expect(
      regexpViolations('const m = /"/.test(x);\nnew RegExp(y);'),
      "a quote in a regex",
    ).not.toEqual([]);
    expect(
      regexpViolations('const m = f(/"/, "a");\nnew RegExp("a");'),
    ).toEqual([]);
    expect(
      regexpViolations("const s = `a${new RegExp(x)}`;"),
      "code in a template",
    ).not.toEqual([]);
  });
});

const OLD_PATHS = [".git" + "hooks", ".claude/" + "hooks"];

/** The files of `files` (relative to `base`), other than the README, that name an old hook directory in any case. */
const namingOldPaths = (files: string[], base: string = root): string[] =>
  files.filter(
    (f) =>
      f !== "README.md" &&
      OLD_PATHS.some((old) =>
        readFileSync(join(base, f), "utf8").toLowerCase().includes(old),
      ),
  );

describe("the old hook directories [GUARD-010]", () => {
  it(`[GUARD-010] no code or message names ${OLD_PATHS.join(" or ")}`, () => {
    expect(namingOldPaths(listedFiles())).toEqual([]);
  });

  it("[GUARD-010] the check flags either path in any file but the README", () => {
    const dir = mkdtempSync(join(tmpdir(), "old-paths-"));
    try {
      for (const [file, text] of [
        ["README.md", OLD_PATHS[0]!],
        ["a.mjs", `x ${OLD_PATHS[1]!}/y`],
        ["b.txt", OLD_PATHS[0]!.toUpperCase()],
        ["c.txt", "githooks"],
      ] as const)
        writeFileSync(join(dir, file), text);
      expect(
        namingOldPaths(["README.md", "a.mjs", "b.txt", "c.txt"], dir),
      ).toEqual(["a.mjs", "b.txt"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** True if the source loads another module: a static import, a re-export from one, `import(` or `require(`. */
const importsAnything = (source: string): boolean =>
  /(?<![\w$.])(?:import(?!\s*\.\s*meta)|require\s*\()|(?<![\w$.])from\s*["'`]/.test(
    lex(source).masked,
  );

describe("modules that import nothing [GUARD-010]", () => {
  it.each([
    "forbidden.mjs",
    "log.mjs",
    "source.mjs",
    "scope.mjs",
    "shell-env.mjs",
  ])("[GUARD-010] %s imports nothing", (file) => {
    expect(importsAnything(readFileSync(join(root, file), "utf8"))).toBe(false);
  });

  it.each(["source", "scope", "shell-env"])(
    "[GUARD-010] %s.mjs exports the names its .d.mts declares",
    async (name) => {
      const declared = [
        ...readFileSync(join(root, `${name}.d.mts`), "utf8").matchAll(
          /^export (?:declare )?(?:function|const|class|let) ([\w$]+)/gm,
        ),
      ].map((m) => m[1]!);
      const exported = Object.keys(await import(`../${name}.mjs`));
      const byName = (a: string, b: string): number => (a < b ? -1 : 1);
      expect(declared).not.toEqual([]);
      expect(exported.sort(byName)).toEqual(declared.sort(byName));
    },
  );

  it("[GUARD-010] the check flags a static import, a re-export, a dynamic import and require", () => {
    for (const source of [
      'import { a } from "./a.mjs";',
      'import "./a.mjs";',
      'export { a } from "./a.mjs";',
      'export * from "./a.mjs";',
      'const m = await import("./a.mjs");',
      'const m = require("./a.mjs");',
    ]) {
      expect(importsAnything(source), source).toBe(true);
    }
    for (const source of [
      '// import { a } from "./a.mjs";',
      'const s = "import x from y";',
      "const u = import.meta.url;",
      "const a = Array.from(x);",
    ]) {
      expect(importsAnything(source), source).toBe(false);
    }
  });
});
