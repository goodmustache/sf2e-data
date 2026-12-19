// SPDX-License-Identifier: Apache-2.0
// This repository's directory, and the files in it. It is the repository's top level when exported, and a subdirectory of a
// host's when run from a subtree, so nothing here assumes it is the top level.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { testEnv } from "./env.ts";

export const root = join(import.meta.dirname, "..", "..");

/**
 * The files that exist under `base` and are tracked, or untracked and not ignored, relative to `base` with `/`, sorted, so a
 * new file counts before it is committed. `git ls-files` run in `base` lists only the paths under it.
 */
export function listedFiles(base: string = root): string[] {
  const out = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    {
      cwd: base,
      env: testEnv(),
      encoding: "utf8",
    },
  );
  return [...new Set(out.split("\0").filter(Boolean))]
    .filter((f) => existsSync(join(base, f)))
    .sort();
}

/** The files the code scans read: every `.mjs`, the githooks and the TypeScript tests and helpers. */
const SCANNED = /^(?:(?:.+\/)?[^/]+\.mjs|githooks\/[^/]+|test\/.+\.ts)$/;

/** The files the code scans read, as `listedFiles` lists them, so a new file is scanned before it is added. */
export function scannedFiles(base: string = root): string[] {
  return listedFiles(base).filter((f) => SCANNED.test(f));
}

/** True for a test file or a test helper: code under `test/`. */
export const isTest = (file: string): boolean => file.startsWith("test/");
