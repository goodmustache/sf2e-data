// SPDX-License-Identifier: Apache-2.0
// The committed lockfile and the schema it locks. An install that overrides the schema rewrites the working-tree
// lockfile, so tests that assume the pin read HEAD's.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { testEnv } from "./env.ts";

/** `pnpm-lock.yaml` at HEAD of the repository at `cwd`. Throws unless git works and the lockfile is committed. */
export function committedLock(cwd: string): string {
  const r = spawnSync("git", ["show", "HEAD:pnpm-lock.yaml"], { cwd, encoding: "utf8", env: testEnv() });
  if (r.error || r.status !== 0) {
    throw new Error(`these tests read pnpm-lock.yaml at HEAD, so git is required and the lockfile must be committed: ${r.error?.message ?? r.stderr}`);
  }
  return r.stdout;
}

/** The commit the lockfile's importer locks for the schema. */
export function lockedSchemaCommit(lock: string): string {
  const m = /'@goodmustache\/sf2e-schema':\n\s+specifier: .*\n\s+version: \S*\/tar\.gz\/([0-9a-f]{40})/.exec(lock);
  if (!m) throw new Error("the lockfile has no importer entry for @goodmustache/sf2e-schema");
  return m[1]!;
}

/** The version of the schema installed in the repository's node_modules, which the stub pnpm links into its temporary repositories. */
export function installedSchemaVersion(root: string): string {
  const pkg = JSON.parse(readFileSync(join(root, "node_modules", "@goodmustache", "sf2e-schema", "package.json"), "utf8")) as { version: string };
  return pkg.version;
}
