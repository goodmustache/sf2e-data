// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/data-pipeline.md: the guard-git/ subtree is outside the host's scans, test run and type check (DATA-022).
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import config from "../vitest.config.ts";
import { BUN, testEnv } from "./helpers/env.ts";
import { sourceFiles } from "./helpers/regexp-scan.ts";

// Tests here start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

describe("the guard-git subtree is excluded [DATA-022]", () => {
  it("[DATA-022] no source scan reads a file under guard-git/", () => {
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

  it("[DATA-022] the test run excludes guard-git/", () => {
    expect(config.test?.exclude).toEqual([
      "**/node_modules/**",
      "**/.git/**",
      "guard-git/**",
    ]);
  });

  it("[DATA-022] the type check includes guard-git/ only through scripts/cli.d.mts", () => {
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
    expect(included, check.stderr).toEqual([
      [
        "guard-git/log.d.mts",
        `Imported via "../guard-git/log.d.mts" from file 'scripts/cli.d.mts'`,
      ],
    ]);
  });
});
