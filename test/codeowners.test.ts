// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/data-pipeline.md: the code owners file (DATA-033).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { root } from "./helpers/workflow.ts";

// A module this file imports can start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

const file = join(root, ".github", "CODEOWNERS");
const text = existsSync(file) ? readFileSync(file, "utf8") : "";
const rules = text
  .split("\n")
  .filter((line) => line.trim() !== "" && !line.trimStart().startsWith("#"));

describe("Code owners", () => {
  it("[DATA-033] makes XenoPhex the owner of every file", () => {
    expect(rules).toEqual(["* @XenoPhex"]);
  });

  it.each(["CODEOWNERS", "docs/CODEOWNERS"])(
    "[DATA-033] has no %s beside .github/CODEOWNERS",
    (path) => {
      expect(existsSync(join(root, path))).toBe(false);
    },
  );

  it("[DATA-033] is printable ASCII", () => {
    const bad = text
      .split("\n")
      .flatMap((line, i) =>
        /[^\x20-\x7e]/.test(line) ? [`${i + 1}: ${JSON.stringify(line)}`] : [],
      );
    expect(bad).toEqual([]);
  });
});
