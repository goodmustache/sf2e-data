// SPDX-License-Identifier: Apache-2.0
// The time limit of test files that start processes (GUARD-046).
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const LIMIT = 30_000;
/** Test files that only spell a process import or call as text, each with its reason. */
const EXEMPT = new Map([
  ["test/time-limits.test.ts", "its fixtures spell the imports and calls"],
]);

const SPECIFIER = /\b(?:from|import|require)\s*(?:\(\s*)?["']([^"'\n]+)["']/g;
const BUN_PROCESS = /\bBun\.(?:spawn|\$)/;

type Read = (path: string) => string | undefined;

/** Reads each path once. */
function cached(read: Read): Read {
  const sources = new Map<string, string | undefined>();
  return (path) => {
    if (!sources.has(path)) sources.set(path, read(path));
    return sources.get(path);
  };
}

const onDisk = cached((path) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
});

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

function hasLimit(file: string, read: Read): boolean {
  const limit = /^vi\.setConfig\(\{ testTimeout: ([\d_]+) \}\);$/m.exec(
    read(file) ?? "",
  )?.[1];
  return limit !== undefined && Number(limit.replaceAll("_", "")) >= LIMIT;
}

/** The files Vitest runs (vitest.config.ts). */
function testFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return testFiles(path);
    return entry.name.endsWith(".test.ts") ? [path] : [];
  });
}

describe("time limits [GUARD-046]", () => {
  it("[GUARD-046] every test file that starts processes sets 30 s", () => {
    const starters = testFiles(join(root, "test")).filter(
      (file) =>
        !EXEMPT.has(relative(root, file)) && startsProcesses(file, onDisk),
    );
    expect(starters.map((file) => relative(root, file))).toContain(
      "test/githooks.test.ts",
    );
    expect(
      starters
        .filter((file) => !hasLimit(file, onDisk))
        .map((file) => relative(root, file)),
    ).toEqual([]);
  });

  const files: Record<string, string> = {
    "/r/through.test.ts": 'import { h } from "./helpers/h.js";',
    "/r/helpers/h.ts": 'export { i } from "../i";',
    "/r/i/index.ts": 'export * from "../run.mjs";',
    "/r/run.mjs": 'await import("node:child_process");',
    "/r/bun.test.ts": "Bun.spawnSync([]);",
    "/r/shell.test.ts": "await Bun.$`true`;",
    "/r/require.test.ts": 'require("child_process");',
    "/r/none.test.ts": 'import { x } from "vitest";\nimport "./none.test";',
    "/r/limit.test.ts": "vi.setConfig({ testTimeout: 30_000 });",
    "/r/short.test.ts": "vi.setConfig({ testTimeout: 29_999 });",
    "/r/comment.test.ts": "// vi.setConfig({ testTimeout: 30_000 });",
  };
  const read: Read = (path) => files[path];

  it.each([
    ["through", true],
    ["bun", true],
    ["shell", true],
    ["require", true],
    ["none", false],
  ])(
    "[GUARD-046] the scan says whether %s.test.ts starts processes",
    (name, expected) => {
      expect(startsProcesses(`/r/${name}.test.ts`, read)).toBe(expected);
    },
  );

  it.each([
    ["limit", true],
    ["short", false],
    ["comment", false],
    ["none", false],
  ])("[GUARD-046] the scan reads the limit of %s.test.ts", (name, expected) => {
    expect(hasLimit(`/r/${name}.test.ts`, read)).toBe(expected);
  });
});
