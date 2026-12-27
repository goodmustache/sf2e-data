// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/data-pipeline.md: tools/ builds regular expressions from text only through escapeRegExp.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { testEnv } from "../../test/helpers/env.ts";
import {
  scan,
  sourceFiles,
  violations,
} from "../../test/helpers/regexp-scan.ts";

// Tests here start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

const REPO = join(import.meta.dirname, "..", "..");

describe("regular expressions in tools/ [DATA-021]", () => {
  it("[DATA-021] none is built from unescaped text", () => {
    expect(scan(["tools"], [".ts"])).toEqual([]);
  });

  it("[DATA-021] the scan reads every tracked .ts file under tools/", () => {
    const tracked = execFileSync(
      "git",
      ["ls-files", "tools/*.ts", "tools/**/*.ts"],
      { cwd: REPO, encoding: "utf8", env: testEnv() },
    )
      .split("\n")
      .filter(Boolean);
    expect(sourceFiles(["tools"], [".ts"]).sort()).toEqual(
      [...new Set(tracked)].sort(),
    );
  });

  it("[DATA-021] tools/reserved.ts passes only through the termPattern allowance", () => {
    const source = readFileSync(join(REPO, "tools", "reserved.ts"), "utf8");
    expect(violations(source, "tools/reserved.ts")).toEqual([]);
    expect(
      violations(
        source.replaceAll("termPattern(", "wordPattern("),
        "tools/reserved.ts",
      ),
    ).not.toEqual([]);
  });
});
