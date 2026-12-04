#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Assembles the Pages site from release assets (docs/specs/release.md), run in the deploy job.
//
//   pages.mjs --out <dir>
//
// Reads GH_REPO and GH_TOKEN. The root is the site of the highest published, non-prerelease
// `vX.Y.Z` release that has a site, else delta's site; `/delta/` is the site of the current build
// of the `delta` tag's commit. A release's site is its `site-<run>-<attempt>.tar.gz` with the
// highest run, then attempt, else `site.tar.gz`. The output directory must be absent or empty;
// nothing is deleted.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseOptions } from "./cli.mjs";
import { api, compareAssetNames, deltaCommit, latestBuild, parseAssetName, uploadedNames } from "./delta.mjs";
import { compareVersions, tagVersion } from "./release.mjs";

const SEMVER_SITE = "site.tar.gz";

/** A semver release's site asset: its highest rebuilt `site-<run>-<attempt>.tar.gz` (parsed by delta.mjs), else `site.tar.gz`. */
function semverSite(release) {
  const names = uploadedNames(release.assets);
  const rebuilt = names
    .filter((name) => {
      const p = parseAssetName(name);
      return p?.kind === "site" && p.sha === undefined;
    })
    .sort((a, b) => compareAssetNames(b, a))[0];
  return rebuilt ?? names.find((n) => n === SEMVER_SITE);
}

/** Picks the site archives for the Pages root and `/delta/`. Throws if neither exists. */
export function chooseSites({ releases, deltaCommit: commit }) {
  const semver = releases
    .filter((r) => !r.draft && !r.prerelease && tagVersion(r.tag_name) && semverSite(r))
    .sort((a, b) => compareVersions(tagVersion(b.tag_name), tagVersion(a.tag_name)))[0];
  const deltaRelease = commit === undefined ? undefined : releases.find((r) => r.tag_name === "delta" && !r.draft);
  const deltaSite = deltaRelease && latestBuild(uploadedNames(deltaRelease.assets), commit)?.site;
  const delta = deltaSite ? { tag: "delta", asset: deltaSite } : undefined;
  const root = semver ? { tag: semver.tag_name, asset: semverSite(semver) } : delta;
  if (!root) throw new Error("no site to publish: no semver release with a site and no delta site");
  return delta ? { root, delta } : { root };
}

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new Error(`${cmd} failed: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`${cmd} ${args.slice(0, 2).join(" ")} failed (exit ${r.status}): ${r.stderr.trim()}`);
  return r.stdout;
}

function listReleases(repo) {
  const out = api([`repos/${repo}/releases?per_page=100`, "--paginate", "--slurp"]);
  if (out === undefined) throw new Error(`repository ${repo} not found`);
  return JSON.parse(out).flat();
}

function download(site, dir) {
  run("gh", ["release", "download", site.tag, "--pattern", site.asset, "--dir", dir, "--clobber"]);
  return join(dir, site.asset);
}

function hasTopLevelDelta(archive) {
  return run("tar", ["-tzf", archive])
    .split("\n")
    .some((l) => l.replace(/^(\.\/)+/, "").split("/")[0] === "delta");
}

function unpack(archive, dir) {
  mkdirSync(dir, { recursive: true });
  run("tar", ["-xzf", archive, "-C", dir]);
}

/** Downloads the chosen sites and unpacks them into `out` and `out/delta`. Returns the choice. */
function assemble({ repo, out }) {
  const outDir = resolve(out);
  if (existsSync(outDir) && (!statSync(outDir).isDirectory() || readdirSync(outDir).length > 0)) {
    throw new Error(`out "${outDir}" must be absent or an empty directory`);
  }
  // The tag before the releases: assets are added before the tag moves, and pruning keeps the build before.
  const commit = deltaCommit(repo);
  const chosen = chooseSites({ releases: listReleases(repo), deltaCommit: commit });
  const tmp = mkdtempSync(join(tmpdir(), "pages-"));
  try {
    const rootArchive = download(chosen.root, tmp);
    const deltaArchive = chosen.delta && (chosen.delta.asset === chosen.root.asset ? rootArchive : download(chosen.delta, tmp));
    if (deltaArchive && hasTopLevelDelta(rootArchive)) {
      throw new Error(`${chosen.root.asset} has a top-level "delta" entry, which would collide with the delta site`);
    }
    unpack(rootArchive, outDir);
    if (deltaArchive) unpack(deltaArchive, join(outDir, "delta"));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  return chosen;
}

if (import.meta.main) {
  try {
    const out = parseOptions(process.argv.slice(2), { required: ["--out"] })["--out"];
    const repo = process.env.GH_REPO;
    if (!repo) throw new Error("GH_REPO is not set");
    const { root, delta } = assemble({ repo, out });
    process.stdout.write(`root=${root.tag}/${root.asset}\n${delta ? `delta=${delta.tag}/${delta.asset}\n` : ""}`);
  } catch (e) {
    console.error(`pages: ${e.message}`);
    process.exit(1);
  }
}
