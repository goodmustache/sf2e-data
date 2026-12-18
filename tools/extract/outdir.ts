// SPDX-License-Identifier: Apache-2.0
import { lstatSync, realpathSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import type { RunFn } from "./types.ts";

/** The main worktree's root, found through the repository's common git dir so linked worktrees share one. */
export async function mainRoot(cwd: string, run: RunFn): Promise<string> {
  const r = await run("git", ["-C", cwd, "rev-parse", "--git-common-dir"]);
  if (r.code !== 0)
    throw new Error(
      `cannot find the git repository of ${cwd}: ${r.stderr.trim()}`,
    );
  return dirname(resolve(cwd, r.stdout.trim()));
}

export const defaultOut: (cwd: string, run: RunFn) => Promise<string> = async (
  cwd,
  run,
) => join(await mainRoot(cwd, run), "raw", "corpus");

function refuse(path: string, reason: string): never {
  throw new Error(`refusing --out ${path}: ${reason}`);
}

/**
 * Judges the real location of an output path: it must sit under a `raw/` segment and be ignored by the git
 * repository that holds it. Returns the resolved path, or throws `refusing --out <path>: <reason>`.
 */
export const guardOut: (path: string, run: RunFn) => Promise<string> = async (
  path,
  run,
) => {
  const full = resolve(path);
  let ancestor = full;
  const rest: string[] = [];
  for (;;) {
    try {
      lstatSync(ancestor);
      break;
    } catch {
      const parent = dirname(ancestor);
      if (parent === ancestor) refuse(path, "no part of the path exists");
      rest.unshift(ancestor.slice(parent.length + 1));
      ancestor = parent;
    }
  }
  let real: string;
  try {
    real = realpathSync(ancestor);
  } catch {
    return refuse(path, "a link on the path does not resolve");
  }
  const resolved = join(real, ...rest);
  if (!resolved.split(sep).includes("raw"))
    refuse(path, `${resolved} has no raw/ segment`);
  const r = await run("git", [
    "-C",
    real,
    "check-ignore",
    "-q",
    resolved + sep,
  ]);
  if (r.code === 1) refuse(path, `${resolved} is not ignored by git`);
  if (r.code !== 0)
    refuse(
      path,
      `git check-ignore failed (exit ${r.code}): ${r.stderr.trim()}`,
    );
  return resolved;
};
