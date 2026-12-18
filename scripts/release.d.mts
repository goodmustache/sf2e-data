// SPDX-License-Identifier: Apache-2.0
export interface Plan {
  release: boolean;
  rebuild: boolean;
  tag?: string;
  /** One line for the workflow log. */
  warning?: string;
}

/** Exact `X.Y.Z` without leading zeros, or undefined. */
export function parseVersion(
  text: string,
): [number, number, number] | undefined;
/** The version of a release tag `vX.Y.Z`, or undefined for any other name. */
export function tagVersion(tag: string): string | undefined;
/** Numeric comparison. Throws on a malformed version. */
export function compareVersions(a: string, b: string): number;
/** Release tags (`vX.Y.Z`), highest first. With `merged`, only those reachable from HEAD. Runs git with only `PATH` and `HOME` of `env`. Throws if git fails. */
export function releaseTags(
  cwd: string | undefined,
  env: NodeJS.ProcessEnv,
  opts?: { merged?: boolean },
): string[];
/** Highest release tag, or undefined when there is none. Throws if git fails. */
export function latestTag(
  cwd: string | undefined,
  env: NodeJS.ProcessEnv,
): string | undefined;
/** Trimmed text under the `## version` heading, or undefined when absent or empty. */
export function changelogSection(
  changelog: string,
  version: string,
): string | undefined;
/** The problem with `version` against the latest tag and the changelog, or undefined when it passes. */
export function checkVersion(i: {
  version: string;
  latest?: string;
  changelog: string;
}): string | undefined;
/**
 * Plans a push to main. `before` is the version at the commit before the push. `head` is the pushed commit and
 * `tagged` the commit `vVERSION` names (annotated tags peeled), or undefined without that tag. Throws when planning must fail.
 */
export function planPush(i: {
  version: string;
  before: string;
  tags: string[];
  merged: string[];
  changelog: string;
  head?: string;
  tagged?: string;
}): Plan;
/** Plans a manual semver run. Throws when planning must fail. */
export function planManual(i: {
  version: string;
  tags: string[];
  changelog: string;
  hasScript: (tag: string) => boolean;
}): Plan;
