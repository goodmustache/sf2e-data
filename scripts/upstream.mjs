#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Resolves and installs the @goodmustache/sf2e-schema upstream (docs/specs/release.md).
//
//   upstream.mjs install --channel <delta|semver> --out <file>
//
// Reads the request from SF2E_SCHEMA_REPO and SF2E_SCHEMA_VERSION (semver only) and the
// package.json pin, resolves it through `gh api` (GH_TOKEN), runs `pnpm install` in the current
// directory without GH_TOKEN, and checks the lockfile and the installed version. Prints
// `sf2e-schema: <repo>@<ref> (<commit>)` on stdout, writes `{ "sf2e-schema": <upstream> }` to
// --out and appends `EXPECTED_SCHEMA_VERSION=X.Y.Z` to GITHUB_ENV when it is set.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errorForLog, escapeForLog, parseJson, parseOptions } from "./cli.mjs";
import { buildVersionText, deltaCommit, parseVersionInfo, tagCommit } from "./delta.mjs";
import { readPin, schemaRequest, validRepo } from "./upstream-request.mjs";

const SCHEMA = "@goodmustache/sf2e-schema";
const BUNDLE = "sf2e-schema";
const TAG = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const TARBALL = /^https:\/\/codeload\.github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/tar\.gz\/([0-9a-f]{40})$/;
const SPEC = /^github:[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+#[A-Za-z0-9_.-]+$/;
const OVERRIDES = /^(?:overrides|'overrides'|"overrides")[ \t]*:/m;
const DEPENDENCY_GROUPS = ["dependencies", "devDependencies", "optionalDependencies"];

/**
 * Resolves the schema request through `gh`. Semver: the tag's commit; its version is the tag's.
 * Delta: the `delta` tag's commit, whose current complete build must have a version file naming that
 * commit and channel `delta`; its version is that file's. The tag is read before the release. `gh` runs with `env`.
 */
export function resolveUpstream({ channel, repo, tag, env }) {
  if (!validRepo(repo)) throw new Error(`the schema repository must be owner/name, got ${escapeForLog(repo)}`);
  if (channel === "semver") {
    if (typeof tag !== "string" || !TAG.test(tag)) throw new Error(`the schema tag must be vX.Y.Z, got ${escapeForLog(String(tag))}`);
    const commit = tagCommit(repo, tag, env);
    if (commit === undefined) throw new Error(`${repo} has no tag ${tag}`);
    return { upstream: { repo, ref: tag, commit }, version: tag.slice(1) };
  }
  if (channel !== "delta") throw new Error(`unknown channel ${escapeForLog(String(channel))}`);
  const commit = deltaCommit(repo, env);
  if (commit === undefined) throw new Error(`${repo} has no delta tag`);
  const info = parseVersionInfo(buildVersionText(repo, commit, BUNDLE, env));
  if (!info || info.commit !== commit || info.channel !== "delta") {
    throw new Error(`${repo}'s delta commit ${commit} has no complete build with a delta version.json for that commit`);
  }
  return { upstream: { repo, ref: "delta", commit }, version: info.version };
}

/**
 * `pnpm-workspace.yaml` with an `overrides:` entry that installs `spec` for the schema, appended to
 * `text` (undefined when there is no file). Throws if `text` already has a top-level `overrides:`.
 */
export function workspaceWithOverride(text, spec) {
  if (!SPEC.test(spec)) throw new Error(`the override must be github:<owner>/<name>#<ref>, got ${escapeForLog(spec)}`);
  if (text !== undefined && OVERRIDES.test(text)) {
    throw new Error("pnpm-workspace.yaml already has overrides:, so the schema override can't be added");
  }
  const block = `overrides:\n  "${SCHEMA}": ${spec}\n`;
  const kept = text?.trimEnd() ?? "";
  return kept === "" ? block : `${kept}\n${block}`;
}

/** Reads a quoted or plain YAML key at the start of `body`. Returns the key and what follows it. */
function readKey(body) {
  if (body.startsWith("'")) {
    for (let i = 1; i < body.length; i++) {
      if (body[i] !== "'") continue;
      if (body[i + 1] === "'") {
        i++;
        continue;
      }
      return { key: body.slice(1, i).replaceAll("''", "'"), rest: body.slice(i + 1) };
    }
  } else if (body.startsWith('"')) {
    for (let i = 1; i < body.length; i++) {
      if (body[i] === "\\") i++;
      else if (body[i] === '"') return { key: parseJson(body.slice(0, i + 1), "a pnpm-lock.yaml key"), rest: body.slice(i + 1) };
    }
  } else {
    const end = body.search(/:(?:[ \t]|$)/);
    if (end > 0) return { key: body.slice(0, end), rest: body.slice(end) };
  }
  return undefined;
}

function unquote(value) {
  if (/^'.*'$/.test(value)) return value.slice(1, -1).replaceAll("''", "'");
  if (/^".*"$/.test(value)) return parseJson(value, "a pnpm-lock.yaml value");
  return value;
}

/**
 * Parses the block mappings of one lockfile document into nested Maps of `{ value, children }`.
 * Sequence items are skipped. Throws on a duplicate key, a tab indent or a line it can't read.
 */
function parseDocument(text) {
  const root = new Map();
  const stack = [{ indent: -1, map: root }];
  for (const [n, line] of text.split(/\r?\n/).entries()) {
    if (/^\s*(?:#.*)?$/.test(line)) continue;
    const indent = line.length - line.trimStart().length;
    if (line.slice(0, indent).includes("\t")) throw new Error(`pnpm-lock.yaml line ${n + 1} is indented with a tab`);
    while (stack.at(-1).indent >= indent) stack.pop();
    const body = line.slice(indent);
    if (body === "-" || body.startsWith("- ")) {
      stack.push({ indent, map: new Map() });
      continue;
    }
    const entry = readKey(body);
    if (!entry || !entry.rest.startsWith(":")) throw new Error(`pnpm-lock.yaml line ${n + 1} can't be read`);
    const { map } = stack.at(-1);
    if (map.has(entry.key)) throw new Error(`pnpm-lock.yaml has ${escapeForLog(entry.key)} twice (line ${n + 1})`);
    const value = entry.rest.slice(1).trim();
    const node = { value: value === "" ? undefined : unquote(value), children: new Map() };
    map.set(entry.key, node);
    stack.push({ indent, map: node.children });
  }
  return root;
}

/** The `version` of every importer's dependency on the schema in a parsed document. */
function importedVersions(doc) {
  const versions = [];
  for (const importer of doc.get("importers")?.children.values() ?? []) {
    for (const group of DEPENDENCY_GROUPS) {
      const entry = importer.children.get(group)?.children.get(SCHEMA);
      if (entry) versions.push(entry.children.get("version")?.value);
    }
  }
  return versions;
}

/** The entries of a one-line flow mapping such as `{integrity: x, tarball: y}`; undefined if it isn't one or repeats a key. */
function flowEntries(text) {
  const m = /^\{(.*)\}$/.exec(text);
  if (!m) return undefined;
  const entries = new Map();
  for (const part of m[1].split(",")) {
    const e = /^\s*([A-Za-z]+): (\S+)\s*$/.exec(part);
    if (!e || entries.has(e[1])) return undefined;
    entries.set(e[1], e[2]);
  }
  return entries;
}

/**
 * Checks that the lockfile resolves the schema once, to `repo` (case-insensitively) at `commit`: the
 * project document's importer, its one `packages` entry and its one `snapshots` entry. Throws otherwise.
 */
export function assertLocked(lockText, { repo, commit }) {
  const docs = lockText
    .split(/^---[ \t]*$/m)
    .filter((d) => d.trim() !== "")
    .map(parseDocument);
  const projects = docs.filter((d) => importedVersions(d).length > 0);
  if (projects.length !== 1) throw new Error(`pnpm-lock.yaml must have one document that imports ${SCHEMA}, found ${projects.length}`);
  const doc = projects[0];
  const versions = importedVersions(doc);
  if (versions.length !== 1) throw new Error(`pnpm-lock.yaml imports ${SCHEMA} ${versions.length} times`);
  const version = versions[0] ?? "";
  const m = TARBALL.exec(version);
  if (!m) throw new Error(`pnpm-lock.yaml imports ${SCHEMA} from ${escapeForLog(version)}, which isn't a GitHub commit`);
  const locked = `${m[1]}/${m[2]}`;
  if (locked.toLowerCase() !== repo.toLowerCase() || m[3] !== commit) {
    throw new Error(`pnpm-lock.yaml imports ${SCHEMA} from ${locked}@${m[3]}, not ${repo}@${commit}`);
  }
  const key = `${SCHEMA}@${version}`;
  for (const section of ["packages", "snapshots"]) {
    const entries = [...(doc.get(section)?.children.keys() ?? [])].filter((k) => k.startsWith(`${SCHEMA}@`));
    if (entries.length !== 1 || entries[0] !== key) {
      const found = entries.map((k) => escapeForLog(k)).join(", ") || "none";
      throw new Error(`pnpm-lock.yaml ${section} must have one ${SCHEMA} entry, ${escapeForLog(key)}; found ${found}`);
    }
  }
  const resolution = doc.get("packages").children.get(key).children.get("resolution")?.value ?? "";
  const tarball = flowEntries(resolution)?.get("tarball");
  if (tarball !== version) throw new Error(`pnpm-lock.yaml packages resolves ${SCHEMA} from ${escapeForLog(String(tarball))}, not ${escapeForLog(version)}`);
}

/** Runs pnpm in `cwd` with `env` minus the GitHub tokens; its output goes to stderr. */
function pnpm(args, env, cwd) {
  const child = Object.fromEntries(
    Object.entries(env).filter(([k, v]) => v !== undefined && k !== "GH_TOKEN" && k !== "GITHUB_TOKEN"),
  );
  const r = spawnSync("pnpm", args, { cwd, env: child, stdio: ["ignore", 2, 2] });
  if (r.error) throw new Error(`pnpm failed: ${escapeForLog(r.error.message)}`);
  if (r.status !== 0) throw new Error(`pnpm ${args.join(" ")} failed (exit ${r.status})`);
}

/**
 * Installs the requested schema in `root`. A semver request equal to the pin installs the frozen
 * lockfile; any other request is an override, refused outside GitHub Actions. Then checks the
 * lockfile and the installed version, writes the upstream to `out` and the expected version to
 * GITHUB_ENV. `gh` runs with `env`.
 */
export function install({ channel, env, root, out }) {
  if (channel !== "delta" && channel !== "semver") throw new Error(`--channel must be delta or semver, got ${escapeForLog(String(channel))}`);
  const request = schemaRequest({ channel, env, pin: readPin(root) });
  const override = channel === "delta" || request.overridden;
  const workspacePath = join(root, "pnpm-workspace.yaml");
  let workspace;
  if (override) {
    if (env.GITHUB_ACTIONS !== "true") {
      throw new Error(`installing ${request.repo}@${request.tag ?? "delta"} overrides the ${SCHEMA} pin, which is only done in GitHub Actions`);
    }
    workspace = existsSync(workspacePath) ? readFileSync(workspacePath, "utf8") : undefined;
    if (workspace !== undefined && OVERRIDES.test(workspace)) throw new Error("pnpm-workspace.yaml already has overrides:, so the schema override can't be added");
  }
  const { upstream, version } = resolveUpstream({ channel, repo: request.repo, tag: request.tag, env });
  if (override) writeFileSync(workspacePath, workspaceWithOverride(workspace, `github:${upstream.repo}#${upstream.commit}`));
  pnpm(["install", override ? "--no-frozen-lockfile" : "--frozen-lockfile"], env, root);
  assertLocked(readFileSync(join(root, "pnpm-lock.yaml"), "utf8"), upstream);
  const installed = parseJson(readFileSync(join(root, "node_modules", SCHEMA, "package.json"), "utf8"), `installed ${SCHEMA} package.json`)?.version;
  if (typeof installed !== "string") throw new Error(`installed ${SCHEMA} package.json has no version string`);
  if (installed !== version) throw new Error(`installed ${SCHEMA} is ${escapeForLog(installed)}, expected ${version}`);
  writeFileSync(out, `${JSON.stringify({ "sf2e-schema": upstream }, null, 2)}\n`);
  if (env.GITHUB_ENV) appendFileSync(env.GITHUB_ENV, `EXPECTED_SCHEMA_VERSION=${version}\n`);
  return { upstream, version };
}

function main(args) {
  const [command, ...rest] = args;
  if (command !== "install") throw new Error("usage: upstream.mjs install --channel <delta|semver> --out <file>");
  const opts = parseOptions(rest, { required: ["--channel", "--out"] });
  const { upstream } = install({ channel: opts["--channel"], env: process.env, root: ".", out: opts["--out"] });
  process.stdout.write(`sf2e-schema: ${upstream.repo}@${upstream.ref} (${upstream.commit})\n`);
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(`upstream: ${errorForLog(e)}`);
    process.exit(1);
  }
}
