#!/usr/bin/env bun
// SPDX-License-Identifier: Apache-2.0
// Version logic for the semver channel (docs/specs/release.md).
//
//   release.mjs check
//   release.mjs plan --event push --before <sha>
//   release.mjs plan --event manual
//
// `plan` prints release=, rebuild= and tag= lines on stdout (empty when absent) and
// writes notes.md when it releases or rebuilds. Everything else goes to stderr.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { errorForLog, escapeForLog, parseJson, parseOptions } from "./cli.mjs";

const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const RELEASE_TAG = /^v(.+)$/;
const ZERO = "0.0.0";
const SHA = /^[0-9a-f]{40}$/;

/** Runs git with only `PATH` and `HOME` from `env` (RELEASE-006). */
function git(args, cwd, env) {
  const r = spawnSync("git", args, {
    cwd,
    env: { PATH: env.PATH, HOME: env.HOME },
    encoding: "utf8",
  });
  if (r.error)
    throw new Error(`git ${args[0]} failed: ${escapeForLog(r.error.message)}`);
  return r;
}

/** Exact `X.Y.Z` without leading zeros, or undefined. */
export function parseVersion(text) {
  const m = typeof text === "string" ? VERSION.exec(text) : null;
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

/** Numeric comparison. Throws on a malformed version. */
export function compareVersions(a, b) {
  const [x, y] = [a, b].map((v) => {
    const p = parseVersion(v);
    if (!p) throw new Error(`malformed version ${escapeForLog(String(v))}`);
    return p;
  });
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

/** The version of a release tag `vX.Y.Z`, or undefined for any other name. */
export function tagVersion(tag) {
  const v =
    (typeof tag === "string" ? RELEASE_TAG.exec(tag)?.[1] : undefined) ?? "";
  return parseVersion(v) ? v : undefined;
}

function sortTags(tags) {
  return tags
    .filter((t) => tagVersion(t))
    .sort((a, b) => compareVersions(b.slice(1), a.slice(1)));
}

/** Release tags (`vX.Y.Z`), highest first. With `merged`, only those reachable from HEAD. Throws if git fails. */
export function releaseTags(cwd, env, opts = {}) {
  const args = [
    "tag",
    "--list",
    "v*",
    ...(opts.merged ? ["--merged", "HEAD"] : []),
  ];
  const r = git(args, cwd, env);
  if (r.status !== 0)
    throw new Error(
      `git tag failed (exit ${r.status}): ${escapeForLog(r.stderr.trim())}`,
    );
  return sortTags(r.stdout.split("\n").map((l) => l.trim()));
}

/** Highest release tag, or undefined when there is none. Throws if git fails. */
export function latestTag(cwd, env) {
  return releaseTags(cwd, env)[0];
}

/** Trimmed text under the `## version` heading, or undefined when absent or empty. */
export function changelogSection(changelog, version) {
  const lines = changelog.split(/\r?\n/);
  const heading = (line) => /^## (\d+\.\d+\.\d+)[ \t]*$/.exec(line)?.[1];
  const start = lines.findIndex((l) => heading(l) === version);
  if (start < 0) return undefined;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => heading(l) !== undefined);
  const text = (end < 0 ? rest : rest.slice(0, end)).join("\n").trim();
  return text || undefined;
}

/** The problem with `version` against the latest tag and the changelog, or undefined when it passes. */
export function checkVersion({ version, latest, changelog }) {
  if (!parseVersion(version))
    return `version ${escapeForLog(String(version))} is not X.Y.Z without leading zeros`;
  if (latest === undefined && version === ZERO) return undefined;
  const cmp =
    latest === undefined ? 1 : compareVersions(version, latest.slice(1));
  if (cmp < 0)
    return `version ${escapeForLog(version)} is below the latest tag ${escapeForLog(latest)}`;
  if (cmp === 0) return undefined;
  if (!changelogSection(changelog, version))
    return `CHANGELOG.md has no section for version ${escapeForLog(version)}`;
  return undefined;
}

/**
 * Plans a push to main. `before` is the version at the commit before the push. `head` is the pushed commit and
 * `tagged` the commit `vVERSION` names (annotated tags peeled), or undefined without that tag. Throws when planning must fail.
 */
export function planPush({
  version,
  before,
  tags,
  merged,
  changelog,
  head,
  tagged,
}) {
  if (!parseVersion(version))
    throw new Error(
      `version ${escapeForLog(String(version))} is not X.Y.Z without leading zeros`,
    );
  if (version === ZERO) return { release: false, rebuild: false };
  if (version === before) {
    const plan = { release: false, rebuild: false };
    const highest = sortTags(tags)[0];
    if (
      tags.includes(`v${version}`) ||
      (highest !== undefined && compareVersions(version, highest.slice(1)) < 0)
    )
      return plan;
    return {
      ...plan,
      warning: `v${version} has no tag, and this push doesn't change the version. If no run is publishing it, a manual semver run of publish.yml releases it`,
    };
  }
  if (tagged !== undefined) {
    if (!SHA.test(head))
      throw new Error(`head ${escapeForLog(String(head))} is not a commit`);
    if (!SHA.test(tagged))
      throw new Error(
        `tagged commit ${escapeForLog(String(tagged))} is not a commit`,
      );
  }
  if (tagged !== undefined && tagged !== head) {
    return {
      release: false,
      rebuild: false,
      warning: `v${version} is already released at ${tagged}, so this push releases nothing`,
    };
  }
  const problem = checkVersion({
    version,
    latest: sortTags(merged)[0],
    changelog,
  });
  if (problem) throw new Error(problem);
  // checkVersion skips the changelog when V equals the highest merged tag, which re-releases V.
  if (!changelogSection(changelog, version))
    throw new Error(
      `CHANGELOG.md has no section for version ${escapeForLog(version)}`,
    );
  const tag = `v${version}`;
  return { release: true, rebuild: false, tag };
}

/** Plans a manual semver run. Throws when planning must fail, and first when `version` is not a string in X.Y.Z form. */
export function planManual({ version, tags, changelog, hasScript }) {
  if (!parseVersion(version))
    throw new Error(
      `version ${escapeForLog(String(version))} is not X.Y.Z without leading zeros`,
    );
  if (version === ZERO) throw new Error(`version ${ZERO} is unreleased`);
  const sorted = sortTags(tags);
  const tag = `v${version}`;
  if (!sorted.includes(tag)) {
    const problem = checkVersion({ version, latest: sorted[0], changelog });
    if (problem) throw new Error(problem);
    return { release: true, rebuild: false, tag };
  }
  const highest = sorted[0];
  if (!hasScript(highest))
    throw new Error(
      `${escapeForLog(highest)} does not contain scripts/release.mjs`,
    );
  return { release: false, rebuild: true, tag: highest };
}

function readChangelog() {
  try {
    return readFileSync("CHANGELOG.md", "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return "";
    throw e;
  }
}

function packageVersion() {
  return parseJson(readFileSync("package.json", "utf8"), "package.json")
    .version;
}

function forcePushed(before) {
  return `before ${escapeForLog(before)} is not an ancestor of HEAD, so main was force-pushed. A manual semver run of publish.yml releases the version if it has no tag`;
}

function versionBefore(before, env) {
  if (!SHA.test(before))
    throw new Error(
      `--before must be 40 lowercase hex characters, got ${escapeForLog(before)}`,
    );
  if (/^0+$/.test(before)) return ZERO;
  // A discarded head is gone, or still held by a ref such as the delta tag.
  if (git(["cat-file", "-e", before], undefined, env).status === 1)
    throw new Error(forcePushed(before));
  const ancestor = git(
    ["merge-base", "--is-ancestor", before, "HEAD"],
    undefined,
    env,
  );
  if (ancestor.status === 1) throw new Error(forcePushed(before));
  if (ancestor.status !== 0)
    throw new Error(
      `git merge-base failed for before ${escapeForLog(before)}: ${escapeForLog(ancestor.stderr.trim())}`,
    );
  const r = git(["show", `${before}:package.json`], undefined, env);
  if (r.status !== 0) return ZERO;
  try {
    const v = JSON.parse(r.stdout).version;
    return typeof v === "string" && v ? v : ZERO;
  } catch {
    return ZERO;
  }
}

/** The commit sha git printed. Throws on anything else. */
function commitSha(stdout) {
  const sha = stdout.trim();
  if (!SHA.test(sha))
    throw new Error(
      `git rev-parse returned ${escapeForLog(sha)}, not a commit`,
    );
  return sha;
}

/** The commit `vVERSION` names, annotated tags peeled, or undefined without that tag. */
function taggedCommit(version, env) {
  const r = git(
    ["rev-parse", "--verify", "--quiet", `refs/tags/v${version}^{commit}`],
    undefined,
    env,
  );
  if (r.status === 0) return commitSha(r.stdout);
  if (r.status === 1) return undefined;
  throw new Error(
    `git rev-parse failed for ${escapeForLog(`v${version}`)}: ${escapeForLog(r.stderr.trim())}`,
  );
}

function headCommit(env) {
  const r = git(["rev-parse", "HEAD"], undefined, env);
  if (r.status !== 0)
    throw new Error(
      `git rev-parse HEAD failed: ${escapeForLog(r.stderr.trim())}`,
    );
  return commitSha(r.stdout);
}

function main(args) {
  const [command, ...rest] = args;
  const env = { PATH: process.env.PATH, HOME: process.env.HOME };
  if (command === "check") {
    const problem = checkVersion({
      version: packageVersion(),
      latest: latestTag(process.cwd(), env),
      changelog: readChangelog(),
    });
    if (problem) throw new Error(problem);
    return;
  }
  if (command !== "plan")
    throw new Error(
      "usage: release.mjs check | plan --event push --before <sha> | plan --event manual",
    );
  const version = packageVersion();
  const changelog = readChangelog();
  const tags = releaseTags(process.cwd(), env);
  const opts = parseOptions(rest, {
    required: ["--event"],
    optional: ["--before"],
  });
  const event = opts["--event"];
  let plan;
  if (event === "push") {
    if (!opts["--before"]) throw new Error("missing --before");
    const before = versionBefore(opts["--before"], env);
    const changed =
      parseVersion(version) && version !== ZERO && version !== before;
    plan = planPush({
      version,
      before,
      tags,
      merged: releaseTags(process.cwd(), env, { merged: true }),
      changelog,
      ...(changed
        ? { head: headCommit(env), tagged: taggedCommit(version, env) }
        : {}),
    });
  } else if (event === "manual") {
    const hasScript = (tag) =>
      git(["cat-file", "-e", `${tag}:scripts/release.mjs`], undefined, env)
        .status === 0;
    plan = planManual({ version, tags, changelog, hasScript });
  } else {
    throw new Error(`unknown event ${escapeForLog(event)}`);
  }
  if (plan.release || plan.rebuild) {
    writeFileSync(
      "notes.md",
      plan.tag ? (changelogSection(changelog, plan.tag.slice(1)) ?? "") : "",
    );
  }
  // On stderr: stdout holds the outputs.
  if (plan.warning) console.error(`::warning::${plan.warning}`);
  process.stdout.write(
    `release=${plan.release}\nrebuild=${plan.rebuild}\ntag=${plan.tag ?? ""}\n`,
  );
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(`release: ${errorForLog(e)}`);
    process.exit(1);
  }
}
