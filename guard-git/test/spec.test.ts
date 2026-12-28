// SPDX-License-Identifier: Apache-2.0
// The spec's own checks (GUARD-010): docs/spec.md passes GUARD-011's check, and holds no character that would be invisible or
// break a line.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { check } from "./helpers/spec-project.ts";
import { root } from "./helpers/repo.ts";

vi.setConfig({ testTimeout: 30_000 });

describe("the spec", () => {
  it("[GUARD-010] passes spec-check: every ID is defined once, cited by a test, and every reference resolves", () => {
    const r = check(root, [
      "--specs",
      "docs/spec.md",
      "--skip",
      "none",
      "--refs",
      "README.md",
    ]);
    expect(r.stdout.split("\n").filter((l) => l.startsWith("  ERROR"))).toEqual(
      [],
    );
    expect(r.status, r.stderr).toBe(0);
  });

  it("[GUARD-010] package.json defines spec:check with the options the spec test runs, which the skill relies on", () => {
    const scripts = (
      JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
        scripts: Record<string, string>;
      }
    ).scripts;
    expect(scripts["spec:check"]).toBe(
      "bun spec-check.mjs --specs docs/spec.md --skip none --refs README.md",
    );
  });

  it("[GUARD-011] spec-check finds a definition and a citation for every ID of docs/spec.md", () => {
    const r = check(root, [
      "--specs",
      "docs/spec.md",
      "--skip",
      "none",
      "--quiet",
    ]);
    expect(r.stdout).toBe("");
    expect(r.status).toBe(0);
  });

  it("[GUARD-010] holds no U+2028, U+2029 or DEL character, which would be invisible or break a line", () => {
    expect(readFileSync(join(root, "docs", "spec.md"), "utf8")).not.toMatch(
      /[\u2028\u2029\u007f]/,
    );
  });
});
