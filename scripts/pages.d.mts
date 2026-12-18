// SPDX-License-Identifier: Apache-2.0
export interface Release {
  tag_name: string;
  /** Only `true` counts as a draft or a prerelease; any other value, such as the string "false", is neither. */
  draft: unknown;
  prerelease: unknown;
  assets: { name: string; state?: string | null }[];
}
export interface Site {
  tag: string;
  asset: string;
}
/** Picks the site archives for the Pages root and `/delta/`. Throws if neither exists. */
export function chooseSites(i: { releases: Release[]; deltaCommit?: string }): {
  root: Site;
  delta?: Site;
};
