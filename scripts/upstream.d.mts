// SPDX-License-Identifier: Apache-2.0
export interface Upstream {
  repo: string;
  /** The tag for semver, `delta` for delta. */
  ref: string;
  commit: string;
}

/**
 * Resolves the schema request through `gh`. Semver: the tag's object (the tag object of an annotated tag, the
 * commit of a lightweight one) and its commit, annotated tags peeled; the version is the tag's. Delta: the `delta`
 * tag's commit, which is also `object`, whose current complete build must have a version file naming that commit
 * and channel `delta`; the version is that file's. Throws naming the repository when it can't resolve.
 */
export function resolveUpstream(i: {
  channel: "delta" | "semver";
  repo: string;
  tag?: string;
  env: NodeJS.ProcessEnv;
}): {
  upstream: Upstream;
  object: string;
  version: string;
};

/**
 * `package.json` text with an `overrides` entry that installs `spec` for the schema, other keys kept, written with
 * two-space indents and a final newline. Throws if `spec` isn't `github:<owner>/<name>#<ref>` or `text` already has
 * an own `overrides` key.
 */
export function packageJsonWithOverride(text: string, spec: string): string;

/** Parses `bun.lock`: JSON that allows trailing commas. Throws `bun.lock is not valid JSON: …` on a syntax error or a key repeated in one object. */
export function parseBunLock(text: string): unknown;

/** The `bun.lock` workspace key of the root package: the empty string. */
export const LOCK_WORKSPACE: "";

/**
 * Checks that `bun.lock` lists the schema once, in the root package, and has one `packages` entry for it that
 * resolves it from `repo` (case-insensitively) at a short name that is a prefix of `object`. Throws at the first of
 * RELEASE-006's eight checks (including the cache label and the sha512 integrity), then its patch check, that fails.
 */
export function assertLocked(
  lockText: string,
  expected: { repo: string; object: string },
): void;

/**
 * The arguments of the schema install: `--no-env-file`, `configFile` as `--config=`, `install --linker isolated`, and
 * `--frozen-lockfile` unless `override`. `bun install` has no `--tsconfig-override`.
 */
export function bunInstallArgs(override: boolean, configFile: string): string[];

/**
 * Installs the requested schema in `root` with `bun` from `env.PATH`, given an empty config file outside the tree,
 * without GH_TOKEN, GITHUB_TOKEN, BUN_OPTIONS, BUN_INSPECT, BUN_INSPECT_PRELOAD and BUN_INSPECT_CONNECT_TO. A semver
 * request equal to the pin installs the frozen lockfile; any other request adds an `overrides` entry to
 * `package.json`, refused unless `env.GITHUB_ACTIONS` is `true` and when `package.json` already has `overrides`.
 * Then checks `bun.lock` and the installed version, writes `{ "sf2e-schema": Upstream }` to `out` and appends
 * `EXPECTED_SCHEMA_VERSION` to `env.GITHUB_ENV` when set. `gh` runs with `env`, passed through `resolveUpstream`.
 */
export function install(i: {
  channel: "delta" | "semver";
  env: Record<string, string | undefined>;
  root: string;
  out: string;
}): { upstream: Upstream; version: string };
