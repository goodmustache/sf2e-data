// SPDX-License-Identifier: Apache-2.0
// Tests for docs/spec.md: the code owners file (GUARD-033).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { root } from "./helpers/repo.ts";

vi.setConfig({ testTimeout: 30_000 });

const file = join(root, ".github", "CODEOWNERS");
const text = existsSync(file) ? readFileSync(file, "utf8") : "";
const rules = text
  .split("\n")
  .filter((line) => line.trim() !== "" && !line.trimStart().startsWith("#"));

describe("Code owners", () => {
  it("[GUARD-033] makes XenoPhex the owner of every file", () => {
    expect(rules).toEqual(["* @XenoPhex"]);
  });

  it.each(["CODEOWNERS", "docs/CODEOWNERS"])(
    "[GUARD-033] has no %s beside .github/CODEOWNERS",
    (path) => {
      expect(existsSync(join(root, path))).toBe(false);
    },
  );

  it("[GUARD-033] is printable ASCII", () => {
    const bad = text
      .split("\n")
      .flatMap((line, i) =>
        /[^\x20-\x7e]/.test(line) ? [`${i + 1}: ${JSON.stringify(line)}`] : [],
      );
    expect(bad).toEqual([]);
  });
});
