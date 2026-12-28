// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/release.md: tests read package.json and bun.lock as committed, because an install that overrides
// the schema rewrites the working tree's copies before CI's test step (RELEASE-013).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { scan, violations } from "./helpers/working-copy-scan.ts";

// A module this file imports can start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

describe("working-tree package.json and bun.lock in test/ and tools/test/ [RELEASE-013]", () => {
  it("[RELEASE-013] no test reads the working tree's package.json or bun.lock", () => {
    expect(scan(["test", "tools/test"], [".ts"])).toEqual([]);
  });

  it.each([
    [
      "a join with the imported root",
      'import { root } from "./helpers/workflow.ts";\nreadFileSync(join(root, "package.json"), "utf8");',
    ],
    [
      "a renamed import of root",
      'import { tempDir, root as repo } from "./helpers/workflow.js";\nexistsSync(join(repo, "bun.lock"));',
    ],
    [
      "a root bound to the test's parent directory",
      'const repoRoot = join(import.meta.dirname, "..");\nreadFileSync(join(repoRoot, "package.json"));',
    ],
    [
      "a wrapped root binding",
      'const repoRoot =\n  join(import.meta.dirname, "..");\nreadFileSync(join(repoRoot, "package.json"));',
    ],
    [
      "a root from import.meta.url",
      'const here = fileURLToPath(new URL("..", import.meta.url));\nconst r = here;\nreadFileSync(path.join(r, "./package.json"));',
    ],
    [
      "import.meta climbed in the same call",
      'readFileSync(join(import.meta.dirname, "..", "package.json"));',
    ],
    [
      "import.meta climbed in the file name",
      'readFileSync(new URL("../bun.lock", import.meta.url));',
    ],
    ["process.cwd()", 'readFileSync(join(process.cwd(), "package.json"));'],
    [
      "a path relative to the working directory",
      'readFileSync("package.json", "utf8");',
    ],
    [
      "a copy of the working tree",
      'const REPO = join(import.meta.dirname, "..");\ncpSync(REPO, dir, { recursive: true });',
    ],
    [
      "a reader helper",
      'import { root } from "./helpers/workflow.ts";\nconst read = (path: string) => readFileSync(join(root, path), "utf8");\nJSON.parse(read("package.json"));',
    ],
    [
      "a reader function",
      'const ROOT = process.cwd();\nfunction load(p) {\n  return readFileSync(resolve(ROOT, p));\n}\nload("bun.lock");',
    ],
    [
      'a join of the root, a variable directory and package.json that can be "."',
      'import { root } from "./helpers/workflow.ts";\nfor (const dir of dirs) readFileSync(join(root, dir, "package.json"), "utf8");',
    ],
    [
      "a manifest helper whose body joins the root and its parameter",
      'import { root } from "./helpers/workflow.ts";\nconst manifest = (dir: string) => JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8"));\nmanifest(".");',
    ],
    [
      "process.cwd() joined with a variable directory",
      'readFileSync(join(process.cwd(), dir, "bun.lock"));',
    ],
    [
      "a reader helper given a joined path",
      'import { root } from "./helpers/workflow.ts";\nconst read = (p) => readFileSync(join(root, p));\nfor (const dir of dirs) read(join(dir, "package.json"));',
    ],
    ["readPin of the working directory", "readPin();"],
    ["readPin of the root", 'readPin(join(import.meta.dirname, ".."));'],
    [
      "a pin-reading script in the working directory",
      'const script = join(root, "scripts", "delta.mjs");\nspawnSync(process.execPath, ["--no-env-file", script, "plan"], { encoding: "utf8", env: testEnv() });',
    ],
    [
      "a pin-reading script in the root",
      'const repoRoot = join(import.meta.dirname, "..");\nspawnSync(process.execPath, ["--no-env-file", "scripts/upstream.mjs"], { cwd: repoRoot, env: testEnv() });',
    ],
    [
      "a parameter that a constant elsewhere shares its name with",
      'import { root } from "./helpers/workflow.ts";\nconst dir = "pkg";\nconst read = (dir: string) => readFileSync(join(root, dir, "package.json"));\nread(".");',
    ],
    [
      "a callback parameter that shadows a constant",
      'import { root } from "./helpers/workflow.ts";\nconst dir = "pkg";\nworkspaceDirs().forEach((dir) => readFileSync(join(root, dir, "package.json")));',
    ],
    [
      "an unparenthesized arrow parameter that shadows a constant",
      'import { root } from "./helpers/workflow.ts";\nconst dir = "pkg";\nworkspaceDirs().map(dir => readFileSync(join(root, dir, "bun.lock")));',
    ],
    [
      "a method parameter that shadows a constant",
      'import { root } from "./helpers/workflow.ts";\nconst dir = "pkg";\nclass A {\n  read(dir) {\n    return readFileSync(join(root, dir, "package.json"));\n  }\n}',
    ],
    [
      "a destructured parameter that shadows a constant",
      'import { root } from "./helpers/workflow.ts";\nconst dir = "pkg";\nentries.forEach(({ name: dir }) => readFileSync(join(root, dir, "package.json")));',
    ],
    [
      "a later declarator of a declaration list that shadows a constant",
      'import { root } from "./helpers/workflow.ts";\nconst dir = "pkg";\nfunction f(x) {\n  const a = 1, dir = x;\n  return readFileSync(join(root, dir, "package.json"));\n}',
    ],
    [
      "a var in a nested block that shadows a constant in its function",
      'import { root } from "./helpers/workflow.ts";\nconst dir = "pkg";\nfunction f(x) {\n  if (x) {\n    var dir = x;\n  }\n  return readFileSync(join(root, dir, "package.json"));\n}',
    ],
    [
      "a catch binding that shadows a constant",
      'import { root } from "./helpers/workflow.ts";\nconst dir = "pkg";\ntry {} catch (dir) {\n  readFileSync(join(root, dir, "package.json"));\n}',
    ],
    [
      "an imported name that a constant in another scope shares",
      'import { root } from "./helpers/workflow.ts";\nimport { dir } from "./helpers/dirs.ts";\nfunction a() {\n  const dir = "pkg";\n}\nreadFileSync(join(root, dir, "package.json"));',
    ],
    [
      "a pin-reading script bound in scope of the call, whose name another scope binds to another script",
      'function a() {\n  const script = "other.mjs";\n}\nconst script = join(root, "scripts", "delta.mjs");\nspawnSync(process.execPath, ["--no-env-file", script], { env: testEnv() });',
    ],
    [
      "a name that only a constant in a closed block binds",
      'import { root } from "./helpers/workflow.ts";\n{\n  const dir = "pkg";\n}\nreadFileSync(join(root, dir, "package.json"));',
    ],
    [
      "an object-destructured constant that shadows a constant",
      'import { root } from "./helpers/workflow.ts";\nconst dir = "pkg";\nfunction f(o) {\n  const { dir } = o;\n  return readFileSync(join(root, dir, "package.json"));\n}',
    ],
    [
      "an array-destructured constant that shadows a constant",
      'import { root } from "./helpers/workflow.ts";\nconst dir = "pkg";\nfunction f(o) {\n  const [dir] = o;\n  return readFileSync(join(root, dir, "package.json"));\n}',
    ],
    [
      "a nested destructured constant that shadows a constant",
      'import { root } from "./helpers/workflow.ts";\nconst dir = "pkg";\nfunction f(o) {\n  const { a: [, { dir }] } = o;\n  return readFileSync(join(root, dir, "package.json"));\n}',
    ],
    [
      "a destructured loop variable that shadows a constant",
      'import { root } from "./helpers/workflow.ts";\nconst dir = "pkg";\nfor (const [k, dir] of Object.entries(m)) readFileSync(join(root, dir, "package.json"));',
    ],
    [
      "an arrow parameter with an object-literal return type that shadows a constant",
      'import { root } from "./helpers/workflow.ts";\nconst dir = "pkg";\nconst f = (dir: string): { a: 1 } => readFileSync(join(root, dir, "package.json"));',
    ],
    [
      "a function parameter with an object-literal return type that shadows a constant",
      'import { root } from "./helpers/workflow.ts";\nconst dir = "pkg";\nfunction f(dir: string): { a: 1 } {\n  return readFileSync(join(root, dir, "package.json"));\n}',
    ],
    [
      "an arrow parameter with a nested object-literal return type that shadows a constant",
      'import { root } from "./helpers/workflow.ts";\nconst dir = "pkg";\nconst f = (dir: string): { a: { b: 1 } } => readFileSync(join(root, dir, "package.json"));',
    ],
    [
      "a function parameter with a nested object-literal return type that shadows a constant",
      'import { root } from "./helpers/workflow.ts";\nconst dir = "pkg";\nfunction f(dir: string): { a: { b: { c: 1 } } } {\n  return readFileSync(join(root, dir, "package.json"));\n}',
    ],
    [
      "an arrow parameter with a parenthesised return type that shadows a constant",
      'import { root } from "./helpers/workflow.ts";\nconst dir = "pkg";\nconst f = (dir: string): (string | null) => readFileSync(join(root, dir, "package.json"));',
    ],
    [
      "an arrow parameter with a function-type return type that shadows a constant",
      'import { root } from "./helpers/workflow.ts";\nconst dir = "pkg";\nconst f = (dir: string): () => void => () => readFileSync(join(root, dir, "package.json"));',
    ],
    [
      "a method parameter with a generic return type holding a function type that shadows a constant",
      'import { root } from "./helpers/workflow.ts";\nconst dir = "pkg";\nclass A {\n  read(dir: string): Map<string, () => void> {\n    return readFileSync(join(root, dir, "package.json"));\n  }\n}',
    ],
    [
      "an arrow parameter in a conditional's else branch after a parenthesised true branch, shadowing a constant",
      'import { root } from "./helpers/workflow.ts";\nconst dir = "pkg";\nconst f = ok ? (x) : (dir: string) => readFileSync(join(root, dir, "package.json"));',
    ],
    [
      "an arrow parameter in a conditional's else branch after a call in the true branch, shadowing a constant",
      'import { root } from "./helpers/workflow.ts";\nconst dir = "pkg";\nconst f = ok ? g(x) : (dir) => readFileSync(join(root, dir, "package.json"));',
    ],
    [
      "an arrow parameter with a return type in a conditional's true branch, shadowing a constant",
      'import { root } from "./helpers/workflow.ts";\nconst dir = "pkg";\nconst f = ok ? (dir: string): string => readFileSync(join(root, dir, "package.json")) : null;',
    ],
    [
      "a constructor parameter property that shadows a constant",
      'import { root } from "./helpers/workflow.ts";\nconst dir = "pkg";\nclass A {\n  constructor(private dir: string) {\n    readFileSync(join(root, dir, "package.json"));\n  }\n}',
    ],
    [
      "a later readonly constructor parameter property that shadows a constant",
      'import { root } from "./helpers/workflow.ts";\nconst dir = "pkg";\nclass A {\n  constructor(x: number, public readonly dir: string) {\n    readFileSync(join(root, dir, "package.json"));\n  }\n}',
    ],
    [
      "a var in a function with a function-type return type that shadows a constant",
      'import { root } from "./helpers/workflow.ts";\nconst dir = "pkg";\nfunction f(x): () => void {\n  if (x) {\n    var dir = x;\n  }\n  return () => readFileSync(join(root, dir, "package.json"));\n}',
    ],
    [
      "a root bound with a declared type that holds a function type",
      'const repoRoot: ReturnType<() => string> = join(import.meta.dirname, "..");\nreadFileSync(join(repoRoot, "package.json"));',
    ],
    [
      "a reader helper with a return type that holds a function type",
      'import { root } from "./helpers/workflow.ts";\nconst read = (p: string): Map<string, () => void> => readFileSync(join(root, p), "utf8");\nJSON.parse(read("package.json"));',
    ],
    [
      "a reader helper declared with a function type",
      'import { root } from "./helpers/workflow.ts";\nconst read: (p: string) => string = (p) => readFileSync(join(root, p), "utf8");\nJSON.parse(read("package.json"));',
    ],
    [
      "a reader function with a parenthesised return type",
      'import { root } from "./helpers/workflow.ts";\nfunction read(p: string): (string | null) {\n  return readFileSync(join(root, p), "utf8");\n}\nJSON.parse(read("package.json"));',
    ],
    [
      "a rest parameter that shadows a constant",
      'import { root } from "./helpers/workflow.ts";\nconst dir = "pkg";\nconst f = (...dir) => readFileSync(join(root, dir, "package.json"));',
    ],
    [
      "a later rest parameter of a function that shadows a constant",
      'import { root } from "./helpers/workflow.ts";\nconst dir = "pkg";\nfunction f(a, ...dir) {\n  return readFileSync(join(root, dir, "package.json"));\n}',
    ],
    [
      "an object rest in a destructured parameter that shadows a constant",
      'import { root } from "./helpers/workflow.ts";\nconst dir = "pkg";\nconst f = ({ a, ...dir }) => readFileSync(join(root, dir, "package.json"));',
    ],
    [
      "an object-rest constant that shadows a constant",
      'import { root } from "./helpers/workflow.ts";\nconst dir = "pkg";\nfunction f(o) {\n  const { ...dir } = o;\n  return readFileSync(join(root, dir, "package.json"));\n}',
    ],
    [
      "an array-rest constant that shadows a constant",
      'import { root } from "./helpers/workflow.ts";\nconst dir = "pkg";\nfunction f(o) {\n  const [a, ...dir] = o;\n  return readFileSync(join(root, dir, "package.json"));\n}',
    ],
    [
      "a name in an array rest's pattern that shadows a constant",
      'import { root } from "./helpers/workflow.ts";\nconst dir = "pkg";\nfunction f(o) {\n  const [a, ...[dir]] = o;\n  return readFileSync(join(root, dir, "package.json"));\n}',
    ],
    [
      "an arrow parameter in an object literal under a class key that shadows a constant",
      'import { root } from "./helpers/workflow.ts";\nconst dir = "pkg";\nconst o = { class: 1, b: { f: (dir) => readFileSync(join(root, dir, "package.json")) } };',
    ],
    [
      "a pin-reading script passed through a parameter of the constant's name",
      'const script = "scripts/delta.mjs";\nconst run = (script) => spawnSync("bun", [script]);\nrun(script);',
    ],
    [
      "a pin-reading script passed through two such parameters",
      'const script = "scripts/delta.mjs";\nconst outer = (script) => {\n  const run = (script) => spawnSync("bun", [script]);\n  run(script);\n};\nouter(script);',
    ],
    [
      "a pin-reading script passed through a destructured parameter",
      'const script = "scripts/delta.mjs";\nconst run = ({ script }) => spawnSync("bun", [script]);\nrun({ script });',
    ],
    [
      "a pin-reading script passed through a destructured parameter after a default",
      'const script = "scripts/delta.mjs";\nconst run = ({ args = [], script }) => spawnSync("bun", [script, ...args]);\nrun({ script });',
    ],
  ])("[RELEASE-013] flags %s", (_name, source) => {
    expect(violations(source)).toHaveLength(1);
  });

  it.each([
    [
      "the committed file",
      'import { root } from "./helpers/workflow.ts";\nJSON.parse(committedPackageJson(root));\ncommittedLock(root);',
    ],
    [
      "a temporary directory",
      'const dir = tempDir("x-");\nreadFileSync(join(dir, "package.json"));\nreadPin(dir);',
    ],
    [
      "an installed package's manifest",
      'import { root } from "./helpers/workflow.ts";\nreadFileSync(join(root, "node_modules", "@goodmustache", "sf2e-schema", "package.json"));',
    ],
    [
      "another file of the root",
      'import { root } from "./helpers/workflow.ts";\nreadFileSync(join(root, ".oxlintrc.json"));\nconst read = (p) => readFileSync(join(root, p));\nread("ci.yml");',
    ],
    [
      "a directory bound to literal segments",
      'import { root } from "./helpers/workflow.ts";\nconst RULESET = join("packages", "ruleset");\nreadFileSync(join(root, RULESET, "package.json"));',
    ],
    [
      "a directory bound to literal segments in the use's scope, whose name another scope also binds",
      'import { root } from "./helpers/workflow.ts";\nconst DIR = join("packages", "ruleset");\nconst f = (DIR: string) => DIR;\nfor (const dir of dirs) {\n  const DIR = "packages";\n  readFileSync(join(root, DIR, "package.json"));\n}\nreadFileSync(join(root, DIR, "bun.lock"));',
    ],
    [
      "a join with a literal directory",
      'import { root } from "./helpers/workflow.ts";\nreadFileSync(join(root, "packages", "x", "package.json"));',
    ],
    [
      "a reader helper given a literal path",
      'import { root } from "./helpers/workflow.ts";\nconst read = (p) => readFileSync(join(root, p));\nread("packages/x/package.json");',
    ],
    [
      "a directory above the root",
      'readFileSync(join(import.meta.dirname, "..", "..", "package.json"));',
    ],
    [
      "the test's own directory",
      'readFileSync(join(import.meta.dirname, "package.json"));',
    ],
    [
      "a pin-reading script in a temporary directory",
      'const script = join(root, "scripts", "delta.mjs");\nspawnSync(process.execPath, ["--no-env-file", script], { cwd: dir, env: testEnv() });',
    ],
    [
      "a script that reads no pin",
      'spawnSync(process.execPath, ["--no-env-file", join(root, "scripts", "pages.mjs")], { env: testEnv() });',
    ],
    [
      "names inside strings",
      'const stub = `fs.readFileSync(path.join(process.cwd(), "package.json"))`;\nconst s = "readPin()";',
    ],
    [
      "a directory bound to literal segments, whose name a destructuring in a closed function binds",
      'import { root } from "./helpers/workflow.ts";\nconst dir = join("packages", "ruleset");\nfunction f(o) {\n  const { dir } = o;\n  for (const [k, dir] of o) k;\n}\nreadFileSync(join(root, dir, "package.json"));',
    ],
    [
      "a directory bound to literal segments, whose name a parameter in a function-type return type shares",
      'import { root } from "./helpers/workflow.ts";\nconst dir = join("packages", "ruleset");\nconst f = (): (dir: string) => void => () => readFileSync(join(root, dir, "package.json"));',
    ],
    [
      "a directory bound to literal segments, whose name a parameter in a variable's function type shares",
      'import { root } from "./helpers/workflow.ts";\nconst dir = join("packages", "ruleset");\nconst f: (dir: string) => void = () => readFileSync(join(root, dir, "package.json"));',
    ],
    [
      "a directory bound to literal segments, whose name a parameter's type argument shares",
      'import { root } from "./helpers/workflow.ts";\nconst dir = join("packages", "ruleset");\nconst f = (m: Map<string, dir>) => readFileSync(join(root, dir, "package.json"));',
    ],
    [
      "a directory bound to literal segments, spread into a call, an array and an object",
      'import { root } from "./helpers/workflow.ts";\nconst dir = join("packages", "ruleset");\nf(...dir);\nconst a = [...dir], o = { ...dir };\nreadFileSync(join(root, dir, "package.json"));',
    ],
    [
      "a directory bound to literal segments, spread in an arrow function's default value and body",
      'import { root } from "./helpers/workflow.ts";\nconst dir = join("packages", "ruleset");\nconst f = (x = [...dir]) => g(...dir) ?? readFileSync(join(root, dir, "package.json"));\nconst h = () => ({ ...dir, p: readFileSync(join(root, dir, "package.json")) });',
    ],
    [
      "a directory bound to literal segments, whose name a parameter in a class property's function type shares",
      'import { root } from "./helpers/workflow.ts";\nconst dir = join("packages", "ruleset");\nclass A {\n  read: (dir: string) => string = () => readFileSync(join(root, dir, "package.json"));\n}',
    ],
    [
      "a directory bound to literal segments, whose name a parameter in an optional class property's function type shares",
      'import { root } from "./helpers/workflow.ts";\nconst dir = join("packages", "ruleset");\nclass A {\n  read?: (dir: string) => string = () => readFileSync(join(root, dir, "package.json"));\n}',
    ],
    [
      "a directory bound to literal segments, whose name a parameter in a definite class property's function type shares",
      'import { root } from "./helpers/workflow.ts";\nconst dir = join("packages", "ruleset");\nclass A {\n  read!: (dir: string) => string = () => readFileSync(join(root, dir, "package.json"));\n}',
    ],
    [
      "a directory bound to literal segments, whose name a parameter in a readonly class property's function type shares",
      'import { root } from "./helpers/workflow.ts";\nconst dir = join("packages", "ruleset");\nclass A {\n  readonly read: (dir: string) => string = () => readFileSync(join(root, dir, "package.json"));\n}',
    ],
    [
      "a directory bound to literal segments, whose name a parameter in a private static class property's function type shares",
      'import { root } from "./helpers/workflow.ts";\nconst dir = join("packages", "ruleset");\nclass A extends B<{ a: 1 }> {\n  private static read: (dir: string) => string = () => readFileSync(join(root, dir, "package.json"));\n}',
    ],
    [
      "a directory bound to literal segments, whose name a parameter in an interface's or a type literal's function type shares",
      'import { root } from "./helpers/workflow.ts";\nconst dir = join("packages", "ruleset");\ninterface I extends J<{ a: 1 }> {\n  read: (dir: string) => string;\n}\ntype T<U = { a: 1 }> = { read: (dir: string) => string };\nreadFileSync(join(root, dir, "package.json"));',
    ],
    [
      "a harmless script passed through a parameter of the constant's name",
      'const script = "scripts/pages.mjs";\nconst run = (script) => spawnSync("bun", [script]);\nrun(script);',
    ],
  ])("[RELEASE-013] accepts %s", (_name, source) => {
    expect(violations(source)).toEqual([]);
  });

  it("[RELEASE-013] climbs as many levels as the file is deep", () => {
    const source =
      'readFileSync(join(import.meta.dirname, "..", "..", "package.json"));\nreadPin(join(import.meta.dirname, ".."));';
    expect(violations(source, "tools/test/a.ts")).toHaveLength(1);
    expect(violations(source, "test/a.ts")).toHaveLength(1);
    expect(violations(source, "test/helpers/a.ts")).toHaveLength(1);
  });

  it("[RELEASE-013] scans every file under the directories", () => {
    const dir = mkdtempSync(join(tmpdir(), "working-copy-"));
    try {
      mkdirSync(join(dir, "t", "sub"), { recursive: true });
      writeFileSync(join(dir, "t", "sub", "a.ts"), 'readFileSync("bun.lock");');
      writeFileSync(join(dir, "t", "b.ts"), "committedLock(root);");
      expect(scan(["t"], [".ts"], dir)).toEqual([
        `${join("t", "sub", "a.ts")}: a path relative to the working directory: \`readFileSync("bun.lock")\``,
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
