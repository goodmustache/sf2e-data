// SPDX-License-Identifier: Apache-2.0
/**
 * Writes the bundle archive `out`: `<prefix>/v1/**` from the built `site`, and `LICENSE`, `NOTICE`,
 * `LEGAL.md` and `ATTRIBUTION.md` from `root` (the working directory by default). Throws before
 * writing on a missing file, a symlink, a bad prefix or an existing `out`.
 */
export function buildArchive(i: {
  site: string;
  prefix: string;
  root?: string;
  out: string;
}): void;
