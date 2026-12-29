#!/usr/bin/env bun
// SPDX-License-Identifier: Apache-2.0
// Checks that telescope's live release supports the schema line this version is built with
// (docs/specs/release.md). A line is a schema version's MAJOR.MINOR.
//
//   schema-order.mjs check --upstreams <file> --rebuild <true|false>
//
// Reads telescope's releases, its live release's version.json and the schema's tags through `gh`
// (GH_TOKEN). Telescope is `<owner>/telescope`, with the owner of GITHUB_REPOSITORY. Exits 1 when the
// line isn't supported or can't be checked; a notice says why any other line passed.
import { readFileSync } from "node:fs";
import {
  checkRepository,
  errorForLog,
  escapeForLog,
  parseJson,
  parseOptions,
} from "./cli.mjs";
import {
  api,
  parseAssetName,
  parseVersionInfo,
  uploadedNames,
} from "./delta.mjs";
import { processNetworkEnv } from "./network-env.mjs";
import { compareVersions, tagVersion } from "./release.mjs";

const USAGE =
  "usage: schema-order.mjs check --upstreams <file> --rebuild <true|false>";
const SCHEMA = "sf2e-schema";

const isObject = (v) =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The line (`X.Y`) of a tag `vX.Y.Z`, or undefined for any other name. */
const lineOf = (tag) => tagVersion(tag)?.split(".").slice(0, 2).join(".");
const compareLines = (a, b) => compareVersions(`${a}.0`, `${b}.0`);

/** Whether a semver release's assets include its site: `site.tar.gz`, or a rebuild's `site-<run>-<attempt>.tar.gz`. */
function hasSite(assets) {
  return uploadedNames(assets).some((name) => {
    if (name === "site.tar.gz") return true;
    const p = parseAssetName(name);
    // Of the names that parse, only a semver rebuild's site has no sha.
    return p !== undefined && p.sha === undefined;
  });
}

/** The highest published, non-prerelease `vX.Y.Z` release that has a site, or undefined. */
export function liveRelease(releases) {
  let live;
  for (const r of releases) {
    if (r.draft === true || r.prerelease === true) continue;
    if (typeof r.tag_name !== "string")
      throw new Error(
        `a release's tag_name must be a string, got ${escapeForLog(String(r.tag_name))}`,
      );
    const version = tagVersion(r.tag_name);
    if (!version) continue;
    if (!Array.isArray(r.assets))
      throw new Error("the assets of a release are not a list");
    if (!hasSite(r.assets)) continue;
    if (!live || compareVersions(version, tagVersion(live.tag_name)) > 0)
      live = r;
  }
  return live;
}

/**
 * Why a version built with the schema `ref` can't be released, or undefined when it can. Telescope's live
 * release supports the line of its own schema ref and the released line just before it; `tags` are the
 * schema's tags. Without a telescope release any line can be released.
 */
export function orderProblem({ ref, telescope, tags }) {
  if (!telescope) return undefined;
  const line = lineOf(ref);
  const newest = lineOf(telescope.ref);
  const previous = tags
    .map(lineOf)
    .filter((l) => l !== undefined && compareLines(l, newest) < 0)
    .sort(compareLines)
    .at(-1);
  const supported = previous === undefined ? [newest] : [newest, previous];
  if (supported.includes(line)) return undefined;
  return `this version is built with schema ${line}, but telescope ${telescope.tag} supports only ${supported.join(" and ")}`;
}

/** Every item of a paged listing, or undefined on a 404. `what` names the listing in errors. */
function list(path, what, env) {
  const out = api([`${path}?per_page=100`, "--paginate", "--slurp"], env);
  if (out === undefined) return undefined;
  const pages = parseJson(out, `the ${what} listing`);
  if (!Array.isArray(pages) || !pages.every(Array.isArray))
    throw new Error(`the ${what} listing is not a list of pages`);
  const items = pages.flat();
  if (!items.every(isObject))
    throw new Error(`the ${what} listing holds an item that is not an object`);
  return items;
}

/** The schema's repository and ref in the release's uploaded `version.json`. Throws unless it is a semver build's `vX.Y.Z`. */
function schemaOf(repo, release, env) {
  const asset = release.assets.find((a) =>
    uploadedNames([a]).includes("version.json"),
  );
  if (asset && !(Number.isSafeInteger(asset.id) && asset.id > 0))
    throw new Error(
      `the id of version.json must be a positive integer, got ${escapeForLog(String(asset.id))}`,
    );
  const info =
    asset &&
    parseVersionInfo(
      api(
        [
          `repos/${repo}/releases/assets/${asset.id}`,
          "-H",
          "Accept: application/octet-stream",
        ],
        env,
      ),
    );
  const upstream =
    info?.channel === "semver" ? info.upstreams[SCHEMA] : undefined;
  if (!tagVersion(upstream?.ref))
    throw new Error(
      `${repo}'s release ${release.tag_name} has no version.json with a ${SCHEMA} release`,
    );
  return { repo: checkRepository(upstream.repo), ref: upstream.ref };
}

/** Telescope's live release and its schema's repository and ref, or undefined when it has none or the repository is missing. */
function readTelescope(repo, env) {
  const releases = list(`repos/${repo}/releases`, "releases", env);
  const live = releases && liveRelease(releases);
  return live && { tag: live.tag_name, ...schemaOf(repo, live, env) };
}

/** The names of the repository's tags that start with `v`. */
function versionTags(repo, env) {
  const refs = list(`repos/${repo}/git/matching-refs/tags/v`, "tags", env);
  if (!refs) throw new Error(`repository ${repo} not found`);
  return refs.map(({ ref }) => {
    if (typeof ref !== "string")
      throw new Error(
        `a tag's ref must be a string, got ${escapeForLog(String(ref))}`,
      );
    return ref.replace(/^refs\/tags\//, "");
  });
}

/** The schema's `vX.Y.Z` ref in the upstreams file. */
function readRef(file) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    throw new Error(
      `cannot read upstreams file ${escapeForLog(file)}: ${errorForLog(e)}`,
      { cause: e },
    );
  }
  const upstream = parseJson(text, "the upstreams file")?.[SCHEMA];
  if (!tagVersion(upstream?.ref))
    throw new Error(
      `the upstreams file has no ${SCHEMA} release, got ${escapeForLog(String(upstream?.ref))}`,
    );
  return upstream.ref;
}

function check({ file, repository, env }) {
  const ref = readRef(file);
  const telescopeRepo = `${checkRepository(repository).split("/")[0]}/telescope`;
  const telescope = readTelescope(telescopeRepo, env);
  if (!telescope) {
    console.log(
      `::notice::${telescopeRepo} has no semver release with a site, so any schema line may be released`,
    );
    return;
  }
  const problem = orderProblem({
    ref,
    telescope,
    // Telescope's own schema repository says which line came before its line; a fork's schema may lack some.
    tags: versionTags(telescope.repo, env),
  });
  if (problem) throw new Error(problem);
}

if (import.meta.main) {
  try {
    const [command, ...args] = process.argv.slice(2);
    if (command !== "check") throw new Error(USAGE);
    const opts = parseOptions(args, { required: ["--upstreams", "--rebuild"] });
    const rebuild = opts["--rebuild"];
    if (rebuild !== "true" && rebuild !== "false")
      throw new Error(
        `--rebuild must be true or false, got ${escapeForLog(rebuild)}`,
      );
    if (rebuild === "true")
      console.log("::notice::the release order is not checked on a rebuild");
    else
      check({
        file: opts["--upstreams"],
        repository: process.env.GITHUB_REPOSITORY || "goodmustache/sf2e-data",
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          GH_TOKEN: process.env.GH_TOKEN,
          ...processNetworkEnv(),
        },
      });
  } catch (e) {
    console.error(`schema-order: ${errorForLog(e)}`);
    process.exit(1);
  }
}
