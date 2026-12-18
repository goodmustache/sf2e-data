// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/data-pipeline.md: the guard-git/ subtree is outside the host's scans and test run (DATA-022).
import { describe, expect, it } from "vitest";
import config from "../vitest.config.ts";
import { sourceFiles } from "./helpers/regexp-scan.ts";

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
});
