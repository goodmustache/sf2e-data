// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/release.md: the time limit of test files that start processes (RELEASE-016).
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const LIMIT = 30_000;
// Dependencies, and the subtree whose tests run in its own repository.
const SKIPPED = new Set(["node_modules", "guard-git"]);
// Test files that only mention a process import as text, each with its reason.
const EXEMPT = new Map([
  ["test/time-limits.test.ts", "its fixtures spell the imports and calls"],
]);

const SPECIFIER = /\b(?:from|import|require)\s*(?:\(\s*)?["']([^"'\n]+)["']/g;
const BUN_PROCESS = /\bBun\.(?:spawn|\$)/;

type Read = (path: string) => string | undefined;

const onDisk: Read = (path) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

function startsProcesses(file: string, read: Read): boolean {
  const queue = [file];
  const seen = new Set(queue);
  for (const path of queue) {
    const source = read(path) ?? "";
    if (BUN_PROCESS.test(source)) return true;
    for (const [, specifier = ""] of source.matchAll(SPECIFIER)) {
      if (/^(?:node:)?child_process$/.test(specifier)) return true;
      if (!specifier.startsWith(".")) continue;
      const base = resolve(dirname(path), specifier);
      const target = [
        base,
        `${base}.ts`,
        base.replace(/\.js$/, ".ts"),
        join(base, "index.ts"),
      ].find((candidate) => read(candidate) !== undefined);
      if (target !== undefined && !seen.has(target)) {
        seen.add(target);
        queue.push(target);
      }
    }
  }
  return false;
}

const enough = (limit: string | undefined): boolean =>
  limit !== undefined && Number(limit.replaceAll("_", "")) >= LIMIT;

/** Whether the file sets the limit itself or its Vitest project does. */
function hasLimit(file: string, read: Read): boolean {
  const own = /^vi\.setConfig\(\{ testTimeout: ([\d_]+) \}\);$/m.exec(
    read(file) ?? "",
  );
  if (own) return enough(own[1]);
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    const config =
      read(join(dir, "vitest.config.ts")) ?? read(join(dir, "vite.config.ts"));
    if (config !== undefined)
      return enough(/^[ \t]*testTimeout: ([\d_]+),$/m.exec(config)?.[1]);
    if (dir === dirname(dir)) return false;
  }
}

function testFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory())
      return SKIPPED.has(entry.name) || entry.name.startsWith(".")
        ? []
        : testFiles(path);
    return entry.name.endsWith(".test.ts") ? [path] : [];
  });
}

describe("time limits", () => {
  it("[RELEASE-016] every test file that starts processes gets 30 s", () => {
    const starters = testFiles(root).filter(
      (file) =>
        !EXEMPT.has(relative(root, file)) && startsProcesses(file, onDisk),
    );
    expect(starters.length).toBeGreaterThan(20);
    expect(
      starters
        .filter((file) => !hasLimit(file, onDisk))
        .map((file) => relative(root, file)),
    ).toEqual([]);
  });

  it("[RELEASE-016] follows relative imports and reads the limit", () => {
    const files: Record<string, string> = {
      "/r/vitest.config.ts": "  testTimeout: 5_000,",
      "/r/a.test.ts": 'import { h } from "./helpers/h.js";',
      "/r/helpers/h.ts": 'export { i } from "../i";',
      "/r/i/index.ts": 'await import("node:child_process");',
      "/r/b.test.ts": "Bun.spawn([]);",
      "/r/c.test.ts": 'import { x } from "vitest";\nimport "./c.test";',
      "/r/d.test.ts": "vi.setConfig({ testTimeout: 30_000 });",
      "/r/e.test.ts": "vi.setConfig({ testTimeout: 29_999 });",
      "/r/p/vite.config.ts": "  testTimeout: 60_000,",
      "/r/p/src/f.test.ts": 'require("child_process");',
    };
    const read: Read = (path) => files[path];
    expect(startsProcesses("/r/a.test.ts", read)).toBe(true);
    expect(startsProcesses("/r/b.test.ts", read)).toBe(true);
    expect(startsProcesses("/r/c.test.ts", read)).toBe(false);
    expect(startsProcesses("/r/p/src/f.test.ts", read)).toBe(true);
    expect(hasLimit("/r/a.test.ts", read)).toBe(false);
    expect(hasLimit("/r/d.test.ts", read)).toBe(true);
    expect(hasLimit("/r/e.test.ts", read)).toBe(false);
    expect(hasLimit("/r/p/src/f.test.ts", read)).toBe(true);
  });
});
