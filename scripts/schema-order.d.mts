// SPDX-License-Identifier: Apache-2.0
export interface Release {
  tag_name: string;
  /** Only `true` counts as a draft or a prerelease; any other value, such as the string "false", is neither. */
  draft: unknown;
  prerelease: unknown;
  assets: { id: number; name: string; state?: string | null }[];
}
/** The highest published, non-prerelease `vX.Y.Z` release that has a site, or undefined. */
export function liveRelease(releases: Release[]): Release | undefined;
/** Why a version built with the schema `ref` can't be released, or undefined when it can. */
export function orderProblem(i: {
  /** The schema tag `vX.Y.Z` this version is built with. */
  ref: string;
  /** Telescope's live release and the schema tag it was built with; absent when it has none. */
  telescope?: { tag: string; ref: string } | undefined;
  /** The tags of telescope's schema repository, in any order; other names than `vX.Y.Z` are ignored. */
  tags: string[];
}): string | undefined;
