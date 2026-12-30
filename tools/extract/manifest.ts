// SPDX-License-Identifier: Apache-2.0
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Manifest } from "./types.ts";

/** The file operations of an atomic write, injectable so a test can watch which paths are written. */
export interface FileOps {
  writeFile: (path: string, data: string) => void;
  rename: (from: string, to: string) => void;
}

export const realOps: FileOps = {
  writeFile: (p, d) => writeFileSync(p, d),
  rename: renameSync,
};

let counter = 0;

/** Writes to a temp name beside `path`, then renames over it, so a reader sees the old or the new file. */
export function writeAtomic(
  path: string,
  data: string,
  ops: FileOps = realOps,
): void {
  counter += 1;
  const temp = `${path}.tmp-${process.pid}-${counter}`;
  ops.writeFile(temp, data);
  ops.rename(temp, path);
}

export function writeManifest(
  out: string,
  manifest: Manifest,
  ops: FileOps = realOps,
): void {
  writeAtomic(
    join(out, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    ops,
  );
}

export function readManifest(data: string): Manifest | undefined {
  try {
    const m = JSON.parse(data) as Partial<Manifest>;
    return Array.isArray(m.sources)
      ? {
          generated: m.generated ?? "",
          sources: m.sources,
          duplicates: m.duplicates ?? [],
          unlinked: m.unlinked ?? [],
          ...(m.staleErrataLinks === undefined
            ? {}
            : { staleErrataLinks: m.staleErrataLinks }),
          errors: m.errors ?? [],
        }
      : undefined;
  } catch {
    return undefined;
  }
}
