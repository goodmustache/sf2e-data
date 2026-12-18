// SPDX-License-Identifier: Apache-2.0
export interface VersionInfo {
  channel: "delta" | "semver";
  version: string;
  commit: string;
  upstreams: Record<string, { repo: string; ref: string; commit: string }>;
}

export interface Build {
  run: number;
  attempt: number;
  /** `<run>-<attempt>`, exact even when the run exceeds what a number holds. */
  id: string;
  site: string;
  version: string;
  bundle: string;
}

/**
 * Reads a build asset name: `site-<sha>-<run>-<attempt>.tar.gz`, `version-<sha>-<run>-<attempt>.json` or
 * `<bundle>-<sha>-<run>-<attempt>.tar.gz`, and a semver rebuild's `site-<run>-<attempt>.tar.gz` (no sha).
 * Run and attempt are decimal integers without leading zeros. Anything else is undefined. `bundle`
 * defaults to `sf2e-data`.
 */
export function parseAssetName(
  name: string,
  bundle?: string,
):
  | {
      kind: "site" | "version" | "bundle";
      sha: string | undefined;
      run: number;
      attempt: number;
    }
  | undefined;
/** Orders two build asset names by run, then attempt (negative when `a` is older). Both must parse. */
export function compareAssetNames(
  a: string,
  b: string,
  bundle?: string,
): number;
/** Names of the assets that are uploaded; an asset with a null or no `state` counts as uploaded. */
export function uploadedNames(
  assets: { name: string; state?: string | null }[],
): string[];
/** The commit's current build: its complete build with the highest run, then attempt. Undefined when it has none. */
export function latestBuild(
  assetNames: string[],
  commit: string,
  bundle?: string,
): Build | undefined;
/** The parsed `version.json`, or undefined when it is missing or malformed. */
export function parseVersionInfo(
  text: string | undefined,
): VersionInfo | undefined;
/** Whether delta must be rebuilt. `upstreams` maps each upstream name to its current commit. Throws on an unknown event. */
export function needsDelta(i: {
  event: string;
  head: string;
  deltaCommit?: string;
  info?: VersionInfo;
  upstreams: Record<string, string>;
}): boolean;
/** Runs `gh api` with only `PATH`, `HOME`, `GH_REPO`, `GH_TOKEN` and, when set, the proxy, CA and host variables `gh` reads of `env`. Returns stdout, or undefined on HTTP 404. Throws on any other failure. */
export function api(args: string[], env: NodeJS.ProcessEnv): string | undefined;
/**
 * The object `tag` (`delta` or `vX.Y.Z`) points at in `repo` (the tag object of an annotated tag, the commit of a
 * lightweight one) and the commit it names, peeling at most 5 nested annotated tags; undefined when the tag is
 * absent. An answer without a commit or tag object, a missing tag object or a deeper nest throws, as it does in the
 * workflow. `gh` runs with `env`.
 */
export function tagObject(
  repo: string,
  tag: string,
  env: NodeJS.ProcessEnv,
): { object: string; commit: string } | undefined;
/** The commit `tag` names in `repo`, read as `tagObject` reads it, or undefined when the tag is absent. `gh` runs with `env`. */
export function tagCommit(
  repo: string,
  tag: string,
  env: NodeJS.ProcessEnv,
): string | undefined;
/** Commit the `delta` tag points at, peeling annotated tags, or undefined when the tag is absent. `gh` runs with `env`. */
export function deltaCommit(
  repo: string,
  env: NodeJS.ProcessEnv,
): string | undefined;
/**
 * Text of the version file of `commit`'s current build on the `delta` release, or undefined when the
 * release, a complete build or the file is absent. `gh` runs with `env`.
 */
export function buildVersionText(
  repo: string,
  commit: string,
  bundle: string | undefined,
  env: NodeJS.ProcessEnv,
): string | undefined;
