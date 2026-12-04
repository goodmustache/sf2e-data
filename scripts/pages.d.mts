// SPDX-License-Identifier: Apache-2.0
export interface Release {
  tag_name: string;
  draft: boolean;
  prerelease: boolean;
  assets: { name: string; state?: string }[];
}
export interface Site {
  tag: string;
  asset: string;
}
/** Picks the site archives for the Pages root and `/delta/`. Throws if neither exists. */
export function chooseSites(i: { releases: Release[]; deltaCommit?: string }): { root: Site; delta?: Site };
