// SPDX-License-Identifier: Apache-2.0
// Tests for the forbidden-path rule and the repository's own ignore rules (docs/spec.md GUARD-002, GUARD-029).
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { forbidden } from "../forbidden.mjs";
import { testEnv } from "./helpers/env.js";

vi.setConfig({ testTimeout: 30_000 });

describe("forbidden", () => {
  it.each([
    "X.PDF",
    "a/b.Pdf",
    "a.PDF",
    "Raw/y.json",
    "sub/RAW/y.json",
    "raw/x",
    "data/RAW/x",
  ])("[GUARD-002] refuses %s, in any case", (path) => {
    expect(forbidden(path)).toBe(true);
  });

  it.each(["raw.json", "rawer/y.json", "x.pdfs", "pdf", "raw", "rawx/y"])(
    "[GUARD-002] allows %s",
    (path) => {
      expect(forbidden(path)).toBe(false);
    },
  );
});

describe("guard-git's .gitignore", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  // core.ignorecase=false: on a case-insensitive disk git would match a lowercase-only rule against any case.
  // check-ignore exits 0 for an ignored path, 1 for one that is not, and 128 on error.
  const ignored = (path: string): boolean => {
    const { status } = spawnSync(
      "git",
      ["-c", "core.ignorecase=false", "check-ignore", "-q", "--no-index", path],
      { cwd: root, env: testEnv() },
    );
    expect([0, 1]).toContain(status);
    return status === 0;
  };

  it.each(["x.pdf", "a/X.PDF", "raw/x", "a/RaW/y"])(
    "[GUARD-029] ignores %s",
    (path) => {
      expect(ignored(path)).toBe(true);
    },
  );

  it.each(["raw", "raw.json", "rawx/y", "x.pdfs"])(
    "[GUARD-029] does not ignore %s",
    (path) => {
      expect(ignored(path)).toBe(false);
    },
  );
});
