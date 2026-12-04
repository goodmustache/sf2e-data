// SPDX-License-Identifier: Apache-2.0
import type { Upstream } from "./upstream.d.mts";

/**
 * Builds one channel's site into `out`, which must be absent or an empty directory, from the
 * `sources/` of `root` (the working directory by default). Throws before writing on invalid input.
 */
export function buildSite(i: {
  channel: "delta" | "semver";
  commit: string;
  upstreams: Record<string, Upstream>;
  repository?: string;
  root?: string;
  out: string;
}): void;
