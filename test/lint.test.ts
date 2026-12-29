// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/data-pipeline.md: Oxlint with type-aware rules (DATA-023).
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { testEnv } from "./helpers/env.ts";
import { parseBunLock } from "../scripts/upstream.mjs";
import { committedLock, committedPackageJson } from "./helpers/lock.ts";

// Tests here start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

const root = join(import.meta.dirname, "..");
const pkg = JSON.parse(committedPackageJson(root)) as {
  scripts: Record<string, string>;
  devDependencies: Record<string, string>;
};
const rawConfig = readFileSync(join(root, ".oxlintrc.json"), "utf8");
const rawLines = rawConfig.split("\n");
const wholeLineComment = /^\s*\/\//;

interface Override {
  files: string[];
  rules: Record<string, unknown>;
}
interface Config {
  categories: Record<string, string>;
  plugins: string[];
  rules: Record<string, unknown>;
  ignorePatterns: string[];
  jsPlugins?: unknown[];
  overrides: Override[];
}
const config = JSON.parse(
  rawLines.filter((line) => !wholeLineComment.test(line)).join("\n"),
) as Config;

const TYPE_AWARE = [
  "no-floating-promises",
  "await-thenable",
  "no-misused-spread",
  "no-base-to-string",
  "no-for-in-array",
  "no-array-delete",
  "unbound-method",
  "restrict-template-expressions",
  "require-array-sort-compare",
  "no-unnecessary-type-assertion",
  "no-redundant-type-constituents",
  "no-implied-eval",
  "no-duplicate-type-constituents",
];

/** The base rules typescript-eslint's `eslint-recommended` leaves to the TypeScript compiler. */
const TS_CHECKED = [
  "constructor-super",
  "getter-return",
  "no-class-assign",
  "no-const-assign",
  "no-dupe-class-members",
  "no-dupe-keys",
  "no-func-assign",
  "no-import-assign",
  "no-new-native-nonconstructor",
  "no-obj-calls",
  "no-redeclare",
  "no-setter-return",
  "no-this-before-super",
  "no-unreachable",
  "no-unsafe-negation",
  "no-with",
];

/** Every top-level rule `.oxlintrc.json` enables, with its level, sorted by name. */
const TOP_RULES: [string, unknown][] = [
  ["constructor-super", "error"],
  ["for-direction", "error"],
  ["getter-return", "error"],
  ["guard-git/scanner-agrees", "error"],
  ["no-array-constructor", "error"],
  ["no-async-promise-executor", "error"],
  ["no-case-declarations", "error"],
  ["no-class-assign", "error"],
  ["no-compare-neg-zero", "error"],
  ["no-cond-assign", "error"],
  ["no-const-assign", "error"],
  ["no-constant-binary-expression", "error"],
  ["no-constant-condition", "error"],
  ["no-control-regex", "error"],
  ["no-debugger", "error"],
  ["no-delete-var", "error"],
  ["no-dupe-class-members", "error"],
  ["no-dupe-else-if", "error"],
  ["no-dupe-keys", "error"],
  ["no-duplicate-case", "error"],
  ["no-empty", "error"],
  ["no-empty-character-class", "error"],
  ["no-empty-pattern", "error"],
  ["no-empty-static-block", "error"],
  ["no-ex-assign", "error"],
  ["no-extra-boolean-cast", "error"],
  ["no-fallthrough", "error"],
  ["no-func-assign", "error"],
  ["no-global-assign", "error"],
  ["no-import-assign", "error"],
  ["no-invalid-regexp", "error"],
  [
    "no-irregular-whitespace",
    ["error", { skipJSXText: false, skipRegExps: false, skipTemplates: false }],
  ],
  ["no-loss-of-precision", "error"],
  ["no-misleading-character-class", "error"],
  ["no-new-native-nonconstructor", "error"],
  ["no-nonoctal-decimal-escape", "error"],
  ["no-obj-calls", "error"],
  ["no-prototype-builtins", "error"],
  ["no-redeclare", "error"],
  ["no-regex-spaces", "error"],
  ["no-self-assign", "error"],
  ["no-setter-return", "error"],
  ["no-shadow-restricted-names", "error"],
  ["no-sparse-arrays", "error"],
  ["no-this-before-super", "error"],
  ["no-unassigned-vars", "error"],
  ["no-unexpected-multiline", "error"],
  ["no-unreachable", "error"],
  ["no-unsafe-finally", "error"],
  ["no-unsafe-negation", "error"],
  ["no-unsafe-optional-chaining", "error"],
  ["no-unused-expressions", "error"],
  ["no-unused-labels", "error"],
  ["no-unused-private-class-members", "error"],
  [
    "no-unused-vars",
    [
      "error",
      {
        varsIgnorePattern: "^$",
        argsIgnorePattern: "^$",
        caughtErrorsIgnorePattern: "^$",
        destructuredArrayIgnorePattern: "^$",
        reportVarsOnlyUsedAsTypes: true,
      },
    ],
  ],
  ["no-useless-backreference", "error"],
  ["no-useless-catch", "error"],
  ["no-useless-escape", "error"],
  ["no-with", "error"],
  ["preserve-caught-error", "error"],
  ["require-yield", "error"],
  ["typescript/await-thenable", "error"],
  ["typescript/ban-ts-comment", "error"],
  ["typescript/no-array-delete", "error"],
  ["typescript/no-base-to-string", "error"],
  ["typescript/no-duplicate-enum-values", "error"],
  ["typescript/no-duplicate-type-constituents", "error"],
  ["typescript/no-empty-object-type", "error"],
  ["typescript/no-explicit-any", "error"],
  ["typescript/no-extra-non-null-assertion", "error"],
  ["typescript/no-floating-promises", "error"],
  ["typescript/no-for-in-array", "error"],
  ["typescript/no-implied-eval", "error"],
  ["typescript/no-misused-new", "error"],
  ["typescript/no-misused-spread", "error"],
  ["typescript/no-namespace", "error"],
  ["typescript/no-non-null-asserted-optional-chain", "error"],
  ["typescript/no-redundant-type-constituents", "error"],
  ["typescript/no-require-imports", "error"],
  ["typescript/no-this-alias", "error"],
  ["typescript/no-unnecessary-type-assertion", "error"],
  ["typescript/no-unnecessary-type-constraint", "error"],
  ["typescript/no-unsafe-declaration-merging", "error"],
  ["typescript/no-unsafe-function-type", "error"],
  ["typescript/no-wrapper-object-types", "error"],
  ["typescript/prefer-as-const", "error"],
  ["typescript/prefer-namespace-keyword", "error"],
  ["typescript/require-array-sort-compare", "error"],
  ["typescript/restrict-template-expressions", "error"],
  ["typescript/triple-slash-reference", "error"],
  ["typescript/unbound-method", "error"],
  ["use-isnan", "error"],
  ["valid-typeof", "error"],
];

const bannedFormatter = (name: string): boolean =>
  /^(?:prettier(?:-.*)?|@prettier\/.*|oxfmt)$/.test(name);

const PROTECTED = ["scripts/cli.mjs", "scripts/repo-guard.mjs"];

const levelOf = (setting: unknown) =>
  Array.isArray(setting) ? setting[0] : setting;
/** The levels at which Oxlint fails the run. Everything else (0, 1, "off", "allow", "warn") lets a violation through. */
const ENFORCING = [2, "error", "deny"];
const offRules = (rules: Record<string, unknown>): string[] =>
  Object.entries(rules)
    .filter(
      ([, setting]) => !ENFORCING.includes(levelOf(setting) as string | number),
    )
    .map(([name]) => name);
const optionRules = (rules: Record<string, unknown>): string[] =>
  Object.entries(rules)
    .filter(([, setting]) => Array.isArray(setting) && setting.length > 1)
    .map(([name]) => name);

/** Rules configured with options. Each needs a behavioural test below. */
const WITH_OPTIONS = ["no-irregular-whitespace", "no-unused-vars"];

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

/** Oxlint through `bun run`, so the `tsrs-lint` launcher (`#!/usr/bin/env node`) gets Bun's node link first on its PATH. */
function oxlint(cwd: string, args: string[]) {
  return spawnSync(
    process.execPath,
    ["--no-env-file", "run", "--bun", "oxlint", ...args],
    {
      cwd,
      encoding: "utf8",
      env: testEnv({ HOME: process.env["HOME"] }),
    },
  );
}

/** A directory holding the repository's `.oxlintrc.json`, its `node_modules`, the `guard-git/` that the config loads a plugin from, and a strict `tsconfig.json`. */
function oxlintDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "oxlint-"));
  dirs.push(dir);
  copyFileSync(join(root, ".oxlintrc.json"), join(dir, ".oxlintrc.json"));
  writeFileSync(
    join(dir, "tsconfig.json"),
    '{"compilerOptions":{"strict":true,"module":"nodenext","target":"es2023","noEmit":true},"include":["**/*.ts"]}',
  );
  symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
  symlinkSync(join(root, "guard-git"), join(dir, "guard-git"));
  return dir;
}

/** Whether `version` is one version, not a range, and `locked`, the lockfile's resolution, is that version of `name`. */
function isExactlyLocked(name: string, version: string, locked: string) {
  return (
    /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version) &&
    locked === `${name}@${version}`
  );
}

describe("Oxlint", () => {
  it("[DATA-023] oxlint and tsrs are exact devDependencies, and typecheck runs tsrs", () => {
    const { packages } = parseBunLock(committedLock(root)) as {
      packages: Record<string, [string]>;
    };
    for (const name of ["oxlint", "tsrs"]) {
      const version = pkg.devDependencies[name]!;
      expect(isExactlyLocked(name, version, packages[name]![0]), name).toBe(
        true,
      );
    }
    expect(pkg.devDependencies["oxlint-tsgolint"]).toBeUndefined();
    expect(pkg.scripts["typecheck"]).toBe("tsrs --noEmit -p tsconfig.json");
  });

  it("[DATA-023] a range, or a version the lockfile does not resolve to, is not exact", () => {
    expect(isExactlyLocked("a", "1.2.3", "a@1.2.3")).toBe(true);
    expect(isExactlyLocked("a", "1.2.3-rc.1", "a@1.2.3-rc.1")).toBe(true);
    for (const range of ["^1.2.3", "~1.2.3", ">=1.2.3", "1.2", "1.x", "*"])
      expect(isExactlyLocked("a", range, `a@${range}`), range).toBe(false);
    expect(isExactlyLocked("a", "1.2.3", "a@1.2.4")).toBe(false);
  });

  it("[DATA-023] the config turns on correctness, the TypeScript plugin and the type-aware rules", () => {
    expect(config.categories["correctness"]).toBe("error");
    expect(config.plugins).toEqual(["typescript"]);
    for (const name of TYPE_AWARE)
      expect(config.rules[`typescript/${name}`], name).toBe("error");
    expect(levelOf(config.rules["no-unused-vars"])).toBe("error");
    expect(config.rules["typescript/no-explicit-any"]).toBe("error");
    const ts = config.overrides.find((o) => o.files.includes("**/*.ts"));
    expect(ts?.rules["prefer-const"]).toBe("error");
    expect(config.jsPlugins).toEqual(["./guard-git/oxlint-scanner.mjs"]);
    expect(config.rules["guard-git/scanner-agrees"]).toBe("error");
  });

  it("[DATA-023] the top-level rules are exactly the pinned list, with their levels", () => {
    const enabled = Object.entries(config.rules).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    expect(enabled).toEqual(TOP_RULES);
  });

  it("[DATA-023] the config ignores generated and build output, and the guard-git subtree", () => {
    expect(config.ignorePatterns).toEqual([
      "**/dist/",
      "**/build/",
      "**/.svelte-kit/",
      "**/node_modules/",
      "guard-git/",
    ]);
  });

  it("[DATA-023] every comment in the config is a whole line", () => {
    for (const line of rawLines) {
      if (wholeLineComment.test(line)) continue;
      expect(line, "a trailing comment").not.toMatch(
        /^[^"]*(?:"[^"]*"[^"]*)*\/\//,
      );
    }
  });

  it("[DATA-023] a rule is turned off only for a guarded file or the workflow harness's evaluator, with a reason", () => {
    const generated = config.overrides.find((o) => o.files.includes("**/*.ts"));
    expect(generated).toBeDefined();
    expect(offRules(generated!.rules).sort()).toEqual([...TS_CHECKED].sort());
    expect(offRules(config.rules)).toEqual([]);

    const others = config.overrides.filter((o) => o !== generated);
    for (const override of others) {
      const isProtected = override.files.every((f) => PROTECTED.includes(f));
      const isHarness =
        override.files.length === 1 &&
        override.files[0] === "test/helpers/workflow.ts";
      expect(
        isProtected || isHarness,
        `override for ${override.files.join(", ")}`,
      ).toBe(true);
      if (isHarness)
        expect(override.rules).toEqual({ "typescript/no-implied-eval": "off" });
      // A `//` line sits directly above the override's opening brace.
      const filesLine = rawLines.findIndex((line) =>
        line.includes(JSON.stringify(override.files[0])),
      );
      expect(filesLine).toBeGreaterThan(1);
      const open = rawLines
        .slice(0, filesLine)
        .findLastIndex((line) => line.trim() === "{");
      expect(
        rawLines[open - 1],
        `a reason above ${override.files.join(", ")}`,
      ).toMatch(wholeLineComment);
    }
    expect(
      others.some(
        (o) =>
          o.files.length === 1 && o.files[0] === "test/helpers/workflow.ts",
      ),
    ).toBe(true);
  });

  it("[DATA-023] the installed Oxlint reports code that guard-git's source scanner misreads, in JS and TS files", () => {
    const dir = oxlintDir();
    // The scanner takes `< b, c >` for type arguments, so the inner arrow function's body ends too late.
    const js = "export const f = (b, c, d) => [(a) => a < b, c > [d]];\n";
    const ts =
      "export const f = (b: number, c: number, d: number) => [(a: number) => a < b, c > [d]];\n";
    writeFileSync(join(dir, "misread.mjs"), js);
    writeFileSync(join(dir, "misread.ts"), ts);
    const res = oxlint(dir, [
      "--type-aware",
      "--disable-nested-config",
      "--format=json",
      "misread.mjs",
      "misread.ts",
    ]);
    expect(res.status, res.stdout + res.stderr).toBe(1);
    const { diagnostics } = JSON.parse(res.stdout) as {
      diagnostics: { code?: string; filename: string }[];
    };
    expect(
      diagnostics
        .filter((d) => d.code === "guard-git(scanner-agrees)")
        .map((d) => d.filename)
        .sort(),
    ).toEqual(["misread.mjs", "misread.ts"]);
  });

  it("[DATA-023] a rule has options only when a test pins what they do", () => {
    const all = [config.rules, ...config.overrides.map((o) => o.rules)];
    expect([...new Set(all.flatMap(optionRules))].sort()).toEqual(WITH_OPTIONS);
    expect(
      offRules({
        a: 0,
        b: ["off"],
        c: ["error", {}],
        d: "error",
        e: ["warn"],
        f: "allow",
        g: 1,
        h: "warn",
        i: ["allow", {}],
        j: "deny",
        k: 2,
      }),
    ).toEqual(["a", "b", "e", "f", "g", "h", "i"]);
  });

  it.each(["_x", "_b", "_e", "_y", "_first"])(
    "[DATA-023] no-unused-vars flags the underscore name %s",
    (name) => {
      const dir = oxlintDir();
      writeFileSync(
        join(dir, "unused.ts"),
        [
          "const _x = 1;",
          "export function f(a: number, _b: number) {",
          "  return a;",
          "}",
          "try {",
          "  f(1, 2);",
          "} catch (_e) {",
          "  f(1, 3);",
          "}",
          "const { _y, ...rest } = { _y: 1, z: 2 };",
          "const [_first, second] = [1, 2];",
          "export { rest, second };",
          "",
        ].join("\n"),
      );
      const res = oxlint(dir, ["unused.ts"]);
      expect(res.status, res.stdout + res.stderr).toBe(1);
      expect(res.stdout).toContain("'" + name + "' is declared here");
    },
  );

  it("[DATA-023] no-unused-vars flags a value that is only used as a type", () => {
    const dir = oxlintDir();
    writeFileSync(
      join(dir, "type-only.ts"),
      "const x = 1;\nexport type T = typeof x;\n",
    );
    const res = oxlint(dir, ["type-only.ts"]);
    expect(res.status, res.stdout + res.stderr).toBe(1);
    expect(res.stdout).toContain("'x' is declared here");
  });

  it.each([
    [
      "template.ts",
      "a template",
      (nbsp: string) => "export const t = \x60a" + nbsp + "b\x60;\n",
    ],
    [
      "regex.ts",
      "a regex",
      (nbsp: string) => "export const r = /a" + nbsp + "b/;\n",
    ],
    [
      "jsx.tsx",
      "JSX text",
      (nbsp: string) => "export const j = <p>a" + nbsp + "b</p>;\n",
    ],
  ])(
    "[DATA-023] no-irregular-whitespace flags a no-break space in %2$s (%1$s)",
    (file, _where, source) => {
      const dir = oxlintDir();
      writeFileSync(join(dir, file), source("\u00a0"));
      const res = oxlint(dir, [file]);
      expect(res.status, res.stdout + res.stderr).toBe(1);
      expect(res.stdout).toContain("no-irregular-whitespace");
    },
  );

  const TS_ONLY_SOURCE =
    '/// <reference path="./other.ts" />\n' +
    "export function f() {\n  // @ts-ignore\n  const self = this;\n  return self;\n}\n";

  it("[DATA-023] Oxlint doesn't run the TypeScript-only comment, alias and reference rules on JavaScript", () => {
    const dir = oxlintDir();
    writeFileSync(join(dir, "plain.mjs"), TS_ONLY_SOURCE);
    const js = oxlint(dir, ["plain.mjs"]);
    expect(js.status, js.stdout + js.stderr).toBe(0);
  });

  it.each(["ban-ts-comment", "no-this-alias", "triple-slash-reference"])(
    "[DATA-023] Oxlint runs the TypeScript rule %s on TypeScript",
    (rule) => {
      const dir = oxlintDir();
      writeFileSync(join(dir, "typed.ts"), TS_ONLY_SOURCE);
      const ts = oxlint(dir, ["typed.ts"]);
      expect(ts.status, ts.stdout + ts.stderr).toBe(1);
      expect(ts.stdout).toContain(rule);
    },
  );

  it("[DATA-023] type-aware Oxlint reports a floating promise", () => {
    const dir = oxlintDir();
    writeFileSync(
      join(dir, "floating.ts"),
      "async function f(): Promise<void> {}\nf();\n",
    );
    const res = oxlint(dir, ["--type-aware", "floating.ts"]);
    expect(res.status, res.stdout + res.stderr).toBe(1);
    expect(res.stdout).toContain("no-floating-promises");
  });
});

describe("bun fmt", () => {
  const FMT = [
    "guard-git/",
    "LEGAL.md",
    "ATTRIBUTION.md",
    "/reserved-terms.yaml",
  ];
  const bunfig = readFileSync(join(root, "bunfig.toml"), "utf8");
  const bunFmt = (args: string[], input?: string) =>
    spawnSync(process.execPath, ["--no-env-file", "fmt", ...args], {
      cwd: root,
      encoding: "utf8",
      input,
      env: testEnv({ HOME: process.env["HOME"] }),
    });

  it("[DATA-023] lint runs type-aware Oxlint and bun fmt --check together, and format runs bun fmt before and after oxlint --fix", () => {
    expect(pkg.scripts["lint"]).toBe(
      "bun run --parallel --no-exit-on-error 'oxlint --type-aware --disable-nested-config' 'bun fmt --check'",
    );
    expect(pkg.scripts["format"]).toBe(
      "bun fmt && oxlint --type-aware --disable-nested-config --fix && bun fmt",
    );
    expect(pkg.scripts["fmt"]).toBeUndefined();
  });

  it("[DATA-023] bunfig.toml's [fmt] holds only ignorePatterns, in this order", () => {
    const section = bunfig.slice(bunfig.indexOf("[fmt]"));
    expect(section).toBe(
      `[fmt]\nignorePatterns = [\n${FMT.map((p) => `  ${JSON.stringify(p)},\n`).join("")}]\n`,
    );
  });

  it("[DATA-023] no formatter configuration or dependency sets the style at any depth", () => {
    const tracked = spawnSync("git", ["ls-files", "-z"], {
      cwd: root,
      encoding: "utf8",
      env: testEnv({ HOME: process.env["HOME"] }),
    });
    expect(tracked.status).toBe(0);
    const files = tracked.stdout
      .split("\0")
      .filter((f) => f !== "" && !f.startsWith("guard-git/"));
    const forbidden =
      /(?:^|\/)(?:\.prettierrc[^/]*|prettier\.config\.[^/]*|\.prettierignore|\.editorconfig|\.oxfmtrc[^/]*|oxfmt\.config\.[^/]*)$/;
    expect(files.filter((f) => forbidden.test(f))).toEqual([]);
    for (const file of files.filter(
      (f) => f === "package.json" || f.endsWith("/package.json"),
    )) {
      const manifest = JSON.parse(
        readFileSync(join(root, file), "utf8"),
      ) as Record<string, unknown>;
      expect(manifest["prettier"], `${file} prettier key`).toBeUndefined();
      for (const field of [
        "dependencies",
        "devDependencies",
        "peerDependencies",
        "optionalDependencies",
      ]) {
        for (const name of Object.keys(manifest[field] ?? {}))
          expect(name, `${file} ${field}`).not.toSatisfy(bannedFormatter);
      }
    }
  });

  it.each([
    ["prettier", true],
    ["prettier-plugin-x", true],
    ["@prettier/plugin-x", true],
    ["oxfmt", true],
    ["prettierx", false],
    ["@prettierx/y", false],
    ["@oxfmt/x", false],
    ["oxfmtx", false],
  ])(
    "[DATA-023] formatter dependency check: %s is banned: %s",
    (name, banned) => {
      expect(bannedFormatter(name)).toBe(banned);
    },
  );

  it("[DATA-039] [DATA-023] the Oxlint commands of lint and format skip guard-git/, which holds a config of its own", () => {
    for (const script of ["lint", "format"]) {
      const command = /\boxlint ([^&\x27]+)/.exec(pkg.scripts[script]!)![1]!;
      const args = command.split(" ").filter((a) => a !== "" && a !== "--fix");
      const res = oxlint(root, [...args, "--debug=files"]);
      expect(res.status, res.stderr).toBe(0);
      const files = res.stdout.split("\n").filter((f) => f !== "");
      expect(files, script).toContain("scripts/cli.mjs");
      expect(
        files.filter((f) => f.startsWith("guard-git/")),
        script,
      ).toEqual([]);
    }
  });

  it("[DATA-023] bun fmt skips guard-git/ and the generated files, and formats the fixtures' reserved-terms.yaml", () => {
    const r = bunFmt(["--list-files", "."]);
    expect(r.status).toBe(0);
    const files = r.stdout.split("\n").filter((l) => l !== "");
    expect(files.filter((f) => f.startsWith("guard-git/"))).toEqual([]);
    for (const skipped of ["LEGAL.md", "ATTRIBUTION.md", "reserved-terms.yaml"])
      expect(files, skipped).not.toContain(skipped);
    expect(files).toContain("fixtures/reserved-terms.yaml");
  });

  it("[DATA-023] the site template marks the CUP paragraph with <!-- prettier-ignore --> on the line before it", () => {
    const lines = readFileSync(join(root, "tools/site/index.html"), "utf8")
      .split("\n")
      .map((l) => l.trim());
    const cup = lines.findIndex(
      (l) => l.startsWith("<p>") && l.includes("Community Use Policy"),
    );
    expect(cup).toBeGreaterThan(0);
    expect(lines[cup - 1]).toBe("<!-- prettier-ignore -->");
    expect(lines[cup]).toMatch(/<\/p>$/);
  });

  it("[DATA-023] the package.json that the install writes with an override passes bun fmt --check", async () => {
    const { packageJsonWithOverride } = await import("../scripts/upstream.mjs");
    const text = packageJsonWithOverride(
      committedPackageJson(root),
      "github:o/r#0123456789abcdef0123456789abcdef01234567",
    );
    const r = bunFmt(["--stdin-filepath=package.json"], text);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(text);
  });
});
