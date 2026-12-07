// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/data-pipeline.md: Oxlint with type-aware rules (DATA-023).
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { testEnv } from "./helpers/env.ts";
import { committedPackageJson } from "./helpers/lock.ts";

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
  rules: Record<string, string>;
}
interface Config {
  categories: Record<string, string>;
  plugins: string[];
  rules: Record<string, string>;
  ignorePatterns: string[];
  jsPlugins?: unknown[];
  overrides: Override[];
}
const config = JSON.parse(rawLines.filter((line) => !wholeLineComment.test(line)).join("\n")) as Config;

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
const TOP_RULES: [string, string][] = [
  ["constructor-super", "error"],
  ["for-direction", "error"],
  ["getter-return", "error"],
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
  ["no-irregular-whitespace", "error"],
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
  ["no-unused-vars", "error"],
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

const PROTECTED = ["scripts/cli.mjs", "scripts/repo-guard.mjs"];

const offRules = (rules: Record<string, string>): string[] =>
  Object.entries(rules)
    .filter(([, level]) => level === "off")
    .map(([name]) => name);

describe("Oxlint", () => {
  it("[DATA-023] lint runs type-aware Oxlint", () => {
    expect(pkg.scripts["lint"]).toBe("oxlint --type-aware");
  });

  it("[DATA-023] oxlint and oxlint-tsgolint are exact devDependencies", () => {
    expect(pkg.devDependencies["oxlint"]).toBe("1.96.0");
    expect(pkg.devDependencies["oxlint-tsgolint"]).toBe("7.0.2009");
  });

  it("[DATA-023] the config turns on correctness, the TypeScript plugin and the type-aware rules", () => {
    expect(config.categories["correctness"]).toBe("error");
    expect(config.plugins).toContain("typescript");
    for (const name of TYPE_AWARE) expect(config.rules[`typescript/${name}`], name).toBe("error");
    expect(config.rules["no-unused-vars"]).toBe("error");
    expect(config.rules["typescript/no-explicit-any"]).toBe("error");
    const ts = config.overrides.find((o) => o.files.includes("**/*.ts"));
    expect(ts?.rules["prefer-const"]).toBe("error");
    expect(config.jsPlugins ?? []).toEqual([]);
  });

  it("[DATA-023] the top-level rules are exactly the pinned list, with their levels", () => {
    const enabled = Object.entries(config.rules).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    expect(enabled).toEqual(TOP_RULES);
  });

  it("[DATA-023] the config ignores generated and build output", () => {
    expect(config.ignorePatterns).toEqual(["**/dist/", "**/build/", "**/.svelte-kit/", "**/node_modules/"]);
  });

  it("[DATA-023] every comment in the config is a whole line", () => {
    for (const line of rawLines) {
      if (wholeLineComment.test(line)) continue;
      expect(line, "a trailing comment").not.toMatch(/^[^"]*(?:"[^"]*"[^"]*)*\/\//);
    }
  });

  it("[DATA-023] a rule is turned off only for a file that can't be edited or the workflow harness's evaluator, with a reason", () => {
    const generated = config.overrides.find((o) => o.files.includes("**/*.ts"));
    expect(generated).toBeDefined();
    expect(offRules(generated!.rules).sort()).toEqual([...TS_CHECKED].sort());
    expect(offRules(config.rules)).toEqual([]);

    const others = config.overrides.filter((o) => o !== generated);
    for (const override of others) {
      const isProtected = override.files.every((f) => PROTECTED.includes(f));
      const isHarness = override.files.length === 1 && override.files[0] === "test/helpers/workflow.ts";
      expect(isProtected || isHarness, `override for ${override.files.join(", ")}`).toBe(true);
      if (isHarness) expect(override.rules).toEqual({ "typescript/no-implied-eval": "off" });
      // A `//` line sits directly above the override's opening brace.
      const filesLine = rawLines.findIndex((line) => line.includes(JSON.stringify(override.files[0])));
      expect(filesLine).toBeGreaterThan(1);
      const open = rawLines.slice(0, filesLine).findLastIndex((line) => line.trim() === "{");
      expect(rawLines[open - 1], `a reason above ${override.files.join(", ")}`).toMatch(wholeLineComment);
    }
    expect(others.some((o) => o.files.length === 1 && o.files[0] === "test/helpers/workflow.ts")).toBe(true);
  });

  it("[DATA-023] type-aware Oxlint reports a floating promise", () => {
    const dir = mkdtempSync(join(tmpdir(), "oxlint-"));
    try {
      copyFileSync(join(root, ".oxlintrc.json"), join(dir, ".oxlintrc.json"));
      writeFileSync(
        join(dir, "tsconfig.json"),
        '{"compilerOptions":{"strict":true,"module":"nodenext","target":"es2023","noEmit":true},"include":["*.ts"]}',
      );
      writeFileSync(join(dir, "floating.ts"), "async function f(): Promise<void> {}\nf();\n");
      symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
      // Oxlint starts the `tsgolint` launcher (`#!/usr/bin/env node`) as a child; only `bun run` puts Bun's `node` link first on its PATH.
      const res = spawnSync(process.execPath, ["--no-env-file", "run", "--bun", "oxlint", "--type-aware", "floating.ts"], {
        cwd: dir,
        encoding: "utf8",
        env: testEnv({ HOME: process.env["HOME"] }),
      });
      expect(res.status, res.stdout + res.stderr).toBe(1);
      expect(res.stdout).toContain("no-floating-promises");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
