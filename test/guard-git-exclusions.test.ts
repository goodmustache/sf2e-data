// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/data-pipeline.md: the guard-git/ subtree is outside the host's scans, test run and type check (DATA-039).
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import config from "../vitest.config.ts";
import { BUN, testEnv } from "./helpers/env.ts";
import { sourceFiles } from "./helpers/regexp-scan.ts";
import { byCode } from "./helpers/sort.ts";

// Tests here start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

describe("the guard-git subtree is excluded [DATA-039]", () => {
  it("[DATA-039] no source scan reads a file under guard-git/", () => {
    expect(sourceFiles(["guard-git"], [".ts"]).length).toBeGreaterThan(0);
    for (const [dirs, extensions] of [
      [
        ["scripts", "test", "tools/test"],
        [".mjs", ".ts"],
      ],
      [["test", "tools/test"], [".ts"]],
    ] as const) {
      expect(
        sourceFiles([...dirs], [...extensions]).filter((f) =>
          f.startsWith("guard-git/"),
        ),
      ).toEqual([]);
    }
  });

  it("[DATA-039] the test run excludes guard-git/", () => {
    expect(config.test?.exclude).toEqual([
      "**/node_modules/**",
      "**/.git/**",
      "guard-git/**",
    ]);
  });

  it("[DATA-039] the type check includes only guard-git's declarations that are imported", () => {
    const root = join(import.meta.dirname, "..");
    // Pinned as well as the file list below: tsrs leaves out an included .mjs file while allowJs is off.
    expect(
      (
        JSON.parse(readFileSync(join(root, "tsconfig.json"), "utf8")) as {
          include: string[];
        }
      ).include,
    ).toEqual(["tools/**/*.ts", "scripts/*.d.mts", "test/**/*.ts"]);

    const check = spawnSync(
      BUN,
      [
        "--no-env-file",
        "run",
        "tsrs",
        "--noEmit",
        "-p",
        "tsconfig.json",
        "--explainFiles",
      ],
      {
        cwd: root,
        env: testEnv(),
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      },
    );
    // Each file is an unindented line, and the indented lines below it say why it is included.
    const included = check.stdout
      .split(/\n(?=\S)/)
      .filter((entry) => entry.startsWith("guard-git/"))
      .map((entry) => entry.trimEnd().split(/\n\s+/));
    expect(
      included.map(([file = ""]) => file).sort(byCode),
      check.stderr,
    ).toEqual([
      "guard-git/log.d.mts",
      "guard-git/scope.d.mts",
      "guard-git/shell-env.d.mts",
      "guard-git/source.d.mts",
    ]);
    // Only tests import the others, so only this file's reason is pinned.
    expect(included.find(([file]) => file === "guard-git/log.d.mts")).toEqual([
      "guard-git/log.d.mts",
      `Imported via "../guard-git/log.d.mts" from file 'scripts/cli.d.mts'`,
    ]);
  });
});
