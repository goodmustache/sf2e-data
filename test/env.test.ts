// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/release.md: child processes in tests get an environment built from scratch (RELEASE-010).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { testEnv } from "./helpers/env.ts";
import { scan, violations } from "./helpers/env-scan.ts";
import { sourceFiles } from "./helpers/regexp-scan.ts";

describe("child process environments in test/ and tools/test/ [RELEASE-010]", () => {
  it("[RELEASE-010] every child process gets an env built from scratch", () => {
    expect(scan(["test", "tools/test"], [".ts"])).toEqual([]);
  }, 30_000);

  it("[RELEASE-010] testEnv passes DO_NOT_TRACK only when it is set", () => {
    vi.stubEnv("DO_NOT_TRACK", "1");
    expect(testEnv().DO_NOT_TRACK).toBe("1");
    vi.unstubAllEnvs();
    vi.stubEnv("DO_NOT_TRACK", undefined);
    expect("DO_NOT_TRACK" in testEnv()).toBe(false);
    vi.unstubAllEnvs();
  });

  it("[RELEASE-010] the scan flags the whole environment, however it is spelled", () => {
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
      expect(violations(source), source).not.toEqual([]);
    }
  });

  it("[RELEASE-010] the scan allows reading a variable by name", () => {
    for (const source of [
      "const path = process.env.PATH;",
      'const path = process.env["PATH"];',
      'const path = process.env?.PATH ?? "";',
      'const path = process["env"]["PATH"];',
      "const args = process.argv.slice(2);",
      "// const env = { ...process.env };",
      '/* spawnSync("a") */',
    ]) {
      expect(violations(source), source).toEqual([]);
    }
  });

  it("[RELEASE-010] the scan flags a child process without an env option", () => {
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
      expect(violations(source), source).not.toEqual([]);
    }
  });

  it("[RELEASE-010] the scan flags a child process export used other than as a direct call", () => {
    for (const source of [
      "const s = spawnSync;\ns('a', [], { env: testEnv() });",
      'const run = promisify(execFile);',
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
      expect(violations(source), source).not.toEqual([]);
    }
  });

  it("[RELEASE-010] the scan flags a Bun child without --no-env-file", () => {
    for (const source of ["spawnSync(process.execPath, [script], { env: testEnv() });", 'execFileSync(process.execPath, ["-e", code], { env: testEnv() });']) {
      expect(violations(source)).toContain("process.execPath started without --no-env-file");
    }
  });

  it("[RELEASE-010] the scan allows a Bun child with --no-env-file first", () => {
    expect(violations('spawnSync(process.execPath, ["--no-env-file", script], { env: testEnv() });')).toEqual([]);
  });

  it("[RELEASE-010] the scan flags a Bun shebang without --no-env-file", () => {
    for (const source of ["writeFileSync(f, `#!${process.execPath}\\nprocess.exit(1);\\n`);", "const STUB = `#!${process.execPath}\\nprocess.exit(1);\\n`;"]) {
      expect(violations(source)).toContain("process.execPath shebang without --no-env-file");
    }
  });

  it("[RELEASE-010] the scan allows a Bun shebang with --no-env-file and ignores one inside a string", () => {
    expect(violations("writeFileSync(f, `#!${process.execPath} --no-env-file\\nprocess.exit(1);\\n`);")).toEqual([]);
    expect(violations("const fixture = '`#!${process.execPath} --no-env-file\\n`';")).toEqual([]);
  });

  it("[RELEASE-010] the scan flags a call of a script function that takes an env without one", () => {
    for (const source of [
      "latestTag(dir);",
      "latestTag();",
      "releaseTags(dir);",
      "releaseTags(dir, undefined, { merged: true });",
      "const t = releaseTags(r.dir) ?? [];",
    ]) {
      expect(violations(source), source).not.toEqual([]);
    }
  });

  it("[RELEASE-010] the scan allows a child process with an env option", () => {
    for (const source of [
      'spawnSync("a", ["b"], { env: { PATH: "/bin" } });',
      'spawnSync("a", ["b"], { cwd, env: testEnv(), encoding: "utf8" });',
      'const env = testEnv();\nspawnSync("a", ["b"], { cwd, env, encoding: "utf8" });',
      'const env = { PATH: "/bin" };\nspawnSync("a", ["b"], { cwd, env });',
      'const ENV = testEnv();\nspawnSync("a", ["b"], {\n  cwd,\n  env: ENV,\n});',
      'const ENV = testEnv();\nexecFileSync("git", [...GIT, ...args], { cwd: dir, env: ENV }).trim();',
      'exec(a, [], { cwd, env: { PATH: "/bin" } });',
      'const ENV = testEnv();\nexecFile(file, args, { cwd, env: ENV }, (e) => 1);',
      'fork("a", [], { env: testEnv() });',
      "const m = /x/.exec(text);",
      "const m = RE.exec(text);",
      "function exec(file: string, args: string[], opts: { cwd: string }) { return 1; }",
      'import * as cp from "node:child_process";\ncp.spawnSync("a", [], { env: testEnv() });',
      'import { spawnSync } from "node:child_process";\nspawnSync("a", [], { env: testEnv() });',
      "latestTag(dir, testEnv());",
      "releaseTags(dir, env, { merged: true });",
    ]) {
      expect(violations(source), source).toEqual([]);
    }
  });

  it("[RELEASE-010] the scan flags an env value that is not built from scratch", () => {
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
      expect(violations(source), source).not.toEqual([]);
    }
  });

  it("[RELEASE-010] the scan allows an env value that is built from scratch, or a required env of a parameter", () => {
    for (const source of [
      'spawnSync("a", [], { env: testEnv() });',
      'spawnSync("a", [], { env: { PATH: "/bin" } });',
      'const e = testEnv();\nspawnSync("a", [], { env: e });',
      'const E: Env = testEnv() as Env;\nspawnSync("a", [], { env: E });',
      'function run(o: { cwd: string; env: Env }) { spawnSync("a", [], { env: o.env }) }',
      'interface Opts { cwd: string; env: Env }\nfunction run(o: Opts) { spawnSync("a", [], { env: o.env }) }',
      'type Opts = { cwd: string; env: Env };\nconst run = (o: Opts) => spawnSync("a", [], { env: o.env });',
    ]) {
      expect(violations(source), source).toEqual([]);
    }
  });

  it("[RELEASE-010] the scan allows `typeof process`", () => {
    expect(violations('if (typeof process !== "undefined") run();')).toEqual([]);
    expect(violations("const p = process;")).not.toEqual([]);
  });

  it("[RELEASE-010] the scan reads the tests", () => {
    expect(sourceFiles(["test", "tools/test"], [".ts"])).toContain("test/env.test.ts");
    expect(sourceFiles(["test", "tools/test"], [".ts"])).toContain("tools/test/pipeline.test.ts");
  });

  it("[RELEASE-010] the scan flags a shorthand env that is destructured", () => {
    for (const source of [
      'const env = testEnv();\nfunction run({ cwd, env }) { spawnSync("a", [], { cwd, env }) }',
      'const env = testEnv();\nconst { env } = o;\nspawnSync("a", [], { env });',
      'const env = testEnv();\nconst { cwd, env: e2, env } = o;\nspawnSync("a", [], { env });',
    ]) {
      expect(violations(source), source).not.toEqual([]);
    }
    expect(violations('const env = testEnv();\nconst { cwd } = o;\nfunction run({ cwd }) { return 1; }\nspawnSync("a", [], { cwd, env });'), "unrelated destructuring").toEqual([]);
  });

  it("[RELEASE-010] the scan allows a type query, an object key and a ternary that name a call", () => {
    for (const source of [
      "let r: ReturnType<typeof spawnSync>;",
      "const o = { exec: 1 };",
      "const o = { a: 1, exec: 2, fork: 3 };",
    ]) {
      expect(violations(source), source).toEqual([]);
    }
    for (const source of ["const f = ok ? exec : x;", "const f = ok ? 1 : exec;", "const o = { f: spawnSync };", "const f = typeof x === 'y' ? spawnSync : 1;"]) {
      expect(violations(source), source).not.toEqual([]);
    }
  });

  it("[RELEASE-010] the scan flags a shorthand env that is a parameter or not built from scratch", () => {
    for (const source of [
      'function run(env?) { spawnSync("a", [], { env }) }',
      'const env = testEnv();\nfunction run(env) { spawnSync("a", [], { env }) }',
      'const run = (cwd, env: Env = {}) => spawnSync("a", [], { env });',
      'const run = async (env) => spawnSync("a", [], { cwd, env });',
      'const env = testEnv();\nconst env2 = process.cwd();\nspawnSync("a", [], { env });\nconst env = f();\nspawnSync("b", [], { env });',
    ]) {
      expect(violations(source), source).not.toEqual([]);
    }
  });

  it("[RELEASE-010] a regex after a control-flow parenthesis or default is a regex, a division after a call is not", () => {
    for (const source of [
      'if (ok) /"/.test(s); spawnSync("git", []);',
      'while (ok) /"/.test(s); spawnSync("git", []);',
      'for (const a of b) /"/.test(s); spawnSync("git", []);',
      'if (a) { if (b) /"/.test(s); } spawnSync("git", []);',
      'if (f(x)) /"/.test(s); spawnSync("git", []);',
      'export default /`/;\nspawnSync("git", []);\nconst t = `x`;',
      "if (ok) /`/.test(s);\nspawnSync(...);\nconst t = `x`;",
    ]) {
      expect(violations(source), source).not.toEqual([]);
    }
    for (const source of [
      'const x = (a) / 2; const y = "a"; spawnSync("a", [], { env: testEnv() });',
      'const x = f(x) / 2 / 3; spawnSync("a", [], { env: testEnv() });',
      'const x = (a) / 2; /* " */ spawnSync("a", [], { env: testEnv() });',
    ]) {
      expect(violations(source), source).toEqual([]);
    }
  });

  it("[RELEASE-010] a comment or a literal never hides code or counts as code", () => {
    // A line comment that names a block comment opener must not open a block.
    expect(violations('// a/*.ts\nspawnSync("a");'), "line comment, then a call").not.toEqual([]);
    expect(violations('// workflows/*.yml\nspawnSync("a");\n/* c */'), "opener in a comment").not.toEqual([]);
    expect(violations('spawnSync("a", [], { env: testEnv() }); // spawnSync(x)')).toEqual([]);
    expect(violations('const s = "spawnSync(x)";')).toEqual([]);
    expect(violations("const s = `spawnSync(x) ${1}`;")).toEqual([]);
    expect(violations('const m = /"/.test(x);\nspawnSync("a", [], { env: testEnv() });')).toEqual([]);
    expect(violations('const m = /"/.test(x);\nspawnSync("a");'), "a quote in a regex").not.toEqual([]);
    expect(violations("const s = `a${spawnSync(x)}`;"), "code in a template").not.toEqual([]);
    expect(violations('const s = "// not a comment"; spawnSync("a");')).not.toEqual([]);
  });

  it("[RELEASE-010] the scan flags a computed member of process, a method call on any receiver, and an env of the first object only", () => {
    for (const source of [
      "const e = process[key];",
      'foo.spawnSync("a", []);',
      'this.spawn("a", [], { cwd });',
      'spawnSync("a", { env: testEnv() }, { cwd });',
    ]) {
      expect(violations(source), source).not.toEqual([]);
    }
    expect(violations('const found = RE.exec(text);\nconst id = cluster.fork();')).toEqual([]);
  });

  it("[RELEASE-010] the scan rejects env undefined and void 0 as inheriting the environment", () => {
    for (const value of ["undefined", "void 0"]) {
      const found = violations(`spawnSync("a", [], { env: ${value} });`);
      expect(found, value).toHaveLength(1);
      expect(found[0], value).toContain("inherits the environment");
    }
  });

  it("[RELEASE-010] an identifier counts by its nearest preceding binding, and an arrow parameter is a parameter", () => {
    expect(violations('function a() {\n  const e = testEnv();\n  spawnSync("a", [], { env: e });\n}\nfunction b() {\n  let e = other();\n}')).toEqual([]);
    expect(violations('const env = testEnv();\nconst run = env => spawnSync("a", [], { env });')).not.toEqual([]);
    expect(violations('const e = testEnv();\nconst run = e => spawnSync("a", [], { env: e });')).not.toEqual([]);
  });

  it("[RELEASE-010] <parameter>.env counts only when every declared type requires env", () => {
    for (const source of [
      'function f(o: { env?: Record<string, string> }) { spawnSync("a", [], { env: o.env }); }',
      'interface O { env?: Record<string, string> }\nfunction f(o: O) { spawnSync("a", [], { env: o.env }); }',
      'function f(o: { env: Record<string, string> }) {}\nfunction g(o: { cwd: string }) { spawnSync("a", [], { env: o.env }); }',
      'function f(o: Missing) { spawnSync("a", [], { env: o.env }); }',
    ]) {
      expect(violations(source), source).not.toEqual([]);
    }
    expect(violations('function f(o: { env: Record<string, string> }) { spawnSync("a", [], { env: o.env }); }')).toEqual([]);
  });

  it("[RELEASE-010] a spread argument may carry the env of a script function", () => {
    const name = "releaseTags";
    expect(violations(`${name}(...args);`)).toEqual([]);
    expect(violations(`${name}();`)).not.toEqual([]);
  });

  it("[RELEASE-010] the scan reports the violations of every file under the directories it is given", () => {
    const dir = mkdtempSync(join(tmpdir(), "env-scan-"));
    mkdirSync(join(dir, "t"));
    writeFileSync(join(dir, "t", "a.ts"), 'spawnSync("a", []);\n');
    writeFileSync(join(dir, "t", "b.ts"), 'spawnSync("a", [], { env: testEnv() });\n');
    try {
      expect(scan(["t"], [".ts"], dir)).toEqual([`${join("t", "a.ts")}: spawnSync(…) without an env option`]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
