#!/usr/bin/env bun
// SPDX-License-Identifier: Apache-2.0
// Builds one channel's site (docs/specs/release.md), run from the repository root.
//
//   build-site.mjs --channel <delta|semver> --commit <sha> --upstreams <file> --out <dir>
//
// `--upstreams` names the JSON file `upstream.mjs install` wrote. The repository for links comes
// from GITHUB_REPOSITORY (empty is unset; default goodmustache/sf2e-data). The output directory
// must be absent or empty; nothing is deleted. It holds v1/ (the bundles of `sources/` only),
// index.html and version.json.
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { writeBundle } from "../tools/bundle.ts";
import { errorForLog, escapeForLog, parseJson, parseOptions } from "./cli.mjs";
import { parseVersion } from "./release.mjs";
import { validRepo } from "./upstream-request.mjs";

const SHA = /^[0-9a-f]{40}$/;
const SEMVER_TAG = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const CHANNELS = new Set(["delta", "semver"]);
const SCHEMA = "sf2e-schema";

function checkUpstreams(channel, upstreams) {
  const bad = (why) => new Error(`upstreams ${why}`);
  if (
    upstreams === null ||
    typeof upstreams !== "object" ||
    Array.isArray(upstreams)
  )
    throw bad("must be an object");
  const names = Object.keys(upstreams);
  if (names.length !== 1 || names[0] !== SCHEMA)
    throw bad(
      `must name exactly ${SCHEMA}, got ${escapeForLog(names.join(","))}`,
    );
  const { repo, ref, commit, ...extra } = upstreams[SCHEMA] ?? {};
  if (Object.keys(extra).length > 0) throw bad(`${SCHEMA} has unknown fields`);
  if (typeof repo !== "string" || !validRepo(repo))
    throw bad(
      `${SCHEMA}.repo must be owner/name, got ${escapeForLog(String(repo))}`,
    );
  if (typeof commit !== "string" || !SHA.test(commit))
    throw bad(`${SCHEMA}.commit must be 40 lowercase hex characters`);
  const expected = channel === "delta" ? "delta" : undefined;
  if (
    typeof ref !== "string" ||
    (expected ? ref !== expected : !SEMVER_TAG.test(ref))
  ) {
    throw bad(
      `${SCHEMA}.ref must be ${expected ?? "vX.Y.Z"} on ${channel}, got ${escapeForLog(String(ref))}`,
    );
  }
}

/**
 * Builds one channel's site into `out`, which must be absent or an empty directory, from the
 * `sources/` of `root`. Throws before writing on invalid input, a `package.json` version included.
 */
export function buildSite({
  channel,
  commit,
  upstreams,
  repository,
  root = ".",
  out,
}) {
  if (!CHANNELS.has(channel))
    throw new Error(`unknown channel ${escapeForLog(String(channel))}`);
  if (typeof commit !== "string" || !SHA.test(commit))
    throw new Error(
      `commit must be 40 lowercase hex characters, got ${escapeForLog(String(commit))}`,
    );
  checkUpstreams(channel, upstreams);
  if (repository !== undefined && repository !== "" && !validRepo(repository)) {
    throw new Error(
      `repository must be owner/name, got ${escapeForLog(repository)}`,
    );
  }
  if (!out) throw new Error("missing out");
  const rootDir = resolve(root);
  const version = parseJson(
    readFileSync(join(rootDir, "package.json"), "utf8"),
    "package.json",
  )?.version;
  if (!parseVersion(version))
    throw new Error(
      `package.json version must be X.Y.Z, got ${escapeForLog(String(version))}`,
    );
  writeBundle({
    roots: [join(rootDir, "sources")],
    outDir: resolve(out),
    repository: repository || undefined,
  });
  writeFileSync(
    join(resolve(out), "version.json"),
    `${JSON.stringify({ channel, version, commit, upstreams }, null, 2)}\n`,
  );
}

if (import.meta.main) {
  try {
    const opts = parseOptions(process.argv.slice(2), {
      required: ["--channel", "--commit", "--upstreams", "--out"],
    });
    let upstreams;
    try {
      upstreams = JSON.parse(readFileSync(opts["--upstreams"], "utf8"));
    } catch (e) {
      throw new Error(
        `cannot read upstreams file ${escapeForLog(opts["--upstreams"])}: ${errorForLog(e)}`,
        { cause: e },
      );
    }
    buildSite({
      channel: opts["--channel"],
      commit: opts["--commit"],
      upstreams,
      out: opts["--out"],
      repository: process.env.GITHUB_REPOSITORY,
    });
  } catch (e) {
    console.error(`build-site: ${errorForLog(e)}`);
    process.exit(1);
  }
}
