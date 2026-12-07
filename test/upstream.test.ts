// SPDX-License-Identifier: Apache-2.0
// Tests for the schema upstream's resolution and install in docs/specs/release.md (RELEASE-006).
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { escapeForLog } from "../scripts/cli.mjs";
import { testEnv } from "./helpers/env.ts";
import { assertLocked, workspaceWithOverride } from "../scripts/upstream.mjs";
import { committedLock, lockedSchemaCommit } from "./helpers/lock.ts";
import { ghCalls, writeGhStub, type GhState, type GitObject, type StubAsset, type StubRelease } from "./helpers/gh.ts";
import { nestedTag } from "./helpers/workflow.ts";

const repoRoot = join(import.meta.dirname, "..");
const script = join(repoRoot, "scripts", "upstream.mjs");
const realLock = committedLock(repoRoot);
const SCHEMA = "goodmustache/sf2e-schema";
/** The commit the real lockfile locks, which the pin's v0.2.0 names. */
const P = lockedSchemaCommit(realLock);
const D = "d".repeat(40);
const Q = "a".repeat(40);
const T = "f".repeat(40);

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

const versionJson = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ channel: "delta", version: "0.3.0", commit: D, upstreams: {}, ...over });

/** The assets of one schema delta build, with ids from `first`. */
function schemaBuild(sha: string, run: number, version: string, first: number, state = "uploaded"): StubAsset[] {
  return [
    { id: first, name: `site-${sha}-${run}-1.tar.gz`, state },
    { id: first + 1, name: `version-${sha}-${run}-1.json`, state, text: version },
    { id: first + 2, name: `sf2e-schema-${sha}-${run}-1.tar.gz`, state },
  ];
}

const deltaRelease = (assets: StubAsset[]): StubRelease => ({ id: 7, tag_name: "delta", assets });

/** A schema repository whose `delta` tag is at D with one complete build. */
const deltaRepo = (assets = schemaBuild(D, 4, versionJson(), 10)) => ({
  refs: { "tags/delta": { type: "commit", sha: D } },
  releases: [deltaRelease(assets)],
});

/** Calls resolveUpstream in a child whose PATH starts with the stub `gh`. */
function resolve(state: GhState, input: { channel: "delta" | "semver"; repo: string; tag?: string }) {
  const stub = tempDir("gh-");
  writeGhStub(stub, state);
  const code = `import { resolveUpstream } from ${JSON.stringify(pathToFileURL(script).href)};
try { process.stdout.write(JSON.stringify(resolveUpstream({ ...JSON.parse(process.argv[1]), env: process.env }))); }
catch (e) { process.stderr.write(e.message); process.exit(1); }`;
  const r = spawnSync(process.execPath, ["--no-env-file", "-e", code, JSON.stringify(input)], {
    encoding: "utf8",
    env: testEnv({ PATH: `${stub}${delimiter}${process.env["PATH"]}`, GH_TOKEN: "t" }),
  });
  const paths = ghCalls(stub).map((c) => c[1] ?? "");
  return { status: r.status, stderr: r.stderr, result: r.status === 0 ? JSON.parse(r.stdout) : undefined, paths };
}

describe("resolveUpstream's environment [RELEASE-010]", () => {
  /** Resolves `input` in a child whose own PATH finds an empty gh stub, passing an env whose PATH finds `state`'s. */
  function resolveWithEnv(state: GhState, input: { channel: "delta" | "semver"; repo: string; tag?: string }) {
    const given = tempDir("gh-");
    const own = tempDir("gh-");
    writeGhStub(given, state);
    writeGhStub(own, { repos: {} });
    const env = testEnv({ PATH: `${given}${delimiter}${process.env["PATH"]}`, GH_TOKEN: "t" });
    const code = `import { resolveUpstream } from ${JSON.stringify(pathToFileURL(script).href)};
const [input, env] = JSON.parse(process.argv[1]);
try { process.stdout.write(JSON.stringify(resolveUpstream({ ...input, env }))); }
catch (e) { process.stderr.write(e.message); process.exit(1); }`;
    const r = spawnSync(process.execPath, ["--no-env-file", "-e", code, JSON.stringify([input, env])], {
      encoding: "utf8",
      env: testEnv({ PATH: `${own}${delimiter}${process.env["PATH"]}`, GH_TOKEN: "t" }),
    });
    return { ...r, given: ghCalls(given).map((c) => c[1]), own: ghCalls(own) };
  }

  it("runs gh with the env it is given, not this process's", () => {
    const r = resolveWithEnv({ repos: { [SCHEMA]: { refs: { "tags/v0.2.0": { type: "commit", sha: P } } } } }, { channel: "semver", repo: SCHEMA, tag: "v0.2.0" });
    expect(r.stderr).toBe("");
    expect(JSON.parse(r.stdout)).toEqual({ upstream: { repo: SCHEMA, ref: "v0.2.0", commit: P }, version: "0.2.0" });
    expect(r.given).toEqual([`repos/${SCHEMA}/git/ref/tags/v0.2.0`]);
    expect(r.own).toEqual([]);
  });

  it("reads the delta tag, release and assets with the env it is given, not this process's", () => {
    const r = resolveWithEnv({ repos: { [SCHEMA]: deltaRepo() } }, { channel: "delta", repo: SCHEMA });
    expect(r.stderr).toBe("");
    expect(JSON.parse(r.stdout)).toEqual({ upstream: { repo: SCHEMA, ref: "delta", commit: D }, version: "0.3.0" });
    expect(r.given).toEqual([
      `repos/${SCHEMA}/git/ref/tags/delta`,
      `repos/${SCHEMA}/releases/tags/delta`,
      `repos/${SCHEMA}/releases/7/assets?per_page=100`,
      `repos/${SCHEMA}/releases/assets/11`,
    ]);
    expect(r.own).toEqual([]);
  });
});

describe("resolveUpstream, semver", () => {
  it("[RELEASE-006] resolves a lightweight tag", () => {
    const r = resolve({ repos: { [SCHEMA]: { refs: { "tags/v0.2.0": { type: "commit", sha: P } } } } }, {
      channel: "semver",
      repo: SCHEMA,
      tag: "v0.2.0",
    });
    expect(r.result).toEqual({ upstream: { repo: SCHEMA, ref: "v0.2.0", commit: P }, version: "0.2.0" });
    expect(r.paths).toEqual([`repos/${SCHEMA}/git/ref/tags/v0.2.0`]);
  });

  it("[RELEASE-006] peels an annotated tag", () => {
    const repo = { refs: { "tags/v0.2.0": { type: "tag", sha: T } }, tags: { [T]: { type: "commit", sha: P } } };
    const r = resolve({ repos: { [SCHEMA]: repo } }, { channel: "semver", repo: SCHEMA, tag: "v0.2.0" });
    expect(r.result?.upstream.commit).toBe(P);
  });

  it("[RELEASE-006] a missing tag fails naming the repository", () => {
    const r = resolve({ repos: { "fork/schema": {} } }, { channel: "semver", repo: "fork/schema", tag: "v0.2.0" });
    expect(r.status).toBe(1);
    expect(r.stderr).toBe("fork/schema has no tag v0.2.0");
  });

  const semver = (repo: object) => resolve({ repos: { [SCHEMA]: repo } }, { channel: "semver", repo: SCHEMA, tag: "v0.2.0" });

  it("[RELEASE-009] an answer for the tag without a commit or tag object fails", () => {
    const r = semver({ refs: { "tags/v0.2.0": {} as GitObject } });
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(`the v0.2.0 tag's object must be a commit or a tag, got "undefined"`);
    expect(r.paths).toEqual([`repos/${SCHEMA}/git/ref/tags/v0.2.0`]);
  });

  it("[RELEASE-009] an annotated tag whose tag object is missing fails", () => {
    const r = semver({ refs: { "tags/v0.2.0": { type: "tag", sha: T } } });
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(`gh api "repos/${SCHEMA}/git/tags/${T}" found no tag object`);
  });

  it.each([1, 5])("[RELEASE-009] peels the tag through %i tag objects", (levels) => {
    const { object, tags } = nestedTag(levels, { type: "commit", sha: P });
    const r = semver({ refs: { "tags/v0.2.0": object }, tags });
    expect(r.result?.upstream.commit).toBe(P);
    expect(r.paths.filter((p) => p.includes("/git/tags/"))).toHaveLength(levels);
  });

  it("[RELEASE-009] refuses the tag nested 6 levels after 5 tag objects", () => {
    const { object, tags } = nestedTag(6, { type: "commit", sha: P });
    const r = semver({ refs: { "tags/v0.2.0": object }, tags });
    expect(r.status).toBe(1);
    expect(r.stderr).toBe("the v0.2.0 tag is an annotated tag nested more than 5 levels");
    expect(r.paths.filter((p) => p.includes("/git/tags/"))).toHaveLength(5);
  });

  it("[RELEASE-009] stops a tag object that names itself after 5 reads", () => {
    const r = semver({ refs: { "tags/v0.2.0": { type: "tag", sha: T } }, tags: { [T]: { type: "tag", sha: T } } });
    expect(r.status).toBe(1);
    expect(r.stderr).toBe("the v0.2.0 tag is an annotated tag nested more than 5 levels");
    expect(r.paths.filter((p) => p.includes("/git/tags/"))).toHaveLength(5);
  });

  it.each([
    ["a blob", { type: "blob", sha: P }, `the v0.2.0 tag's object must be a commit or a tag, got "blob"`],
    ["a path for a sha", { type: "tag", sha: "../x" }, `the v0.2.0 tag's object must have a 40-hex sha, got "../x"`],
    ["a commit with a path", { type: "commit", sha: "../x" }, `the v0.2.0 tag's object must have a 40-hex sha, got "../x"`],
  ])("[RELEASE-009] refuses %s before any call uses it", (_n, object, message) => {
    const r = semver({ refs: { "tags/v0.2.0": object as GitObject } });
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(message);
    expect(r.paths).toEqual([`repos/${SCHEMA}/git/ref/tags/v0.2.0`]);
  });

  it("[RELEASE-006] a 500 fails with gh's text", () => {
    const state = { repos: { [SCHEMA]: {} }, fail: [{ match: "git/ref", status: 500, message: "Server Error" }] };
    const r = resolve(state, { channel: "semver", repo: SCHEMA, tag: "v0.2.0" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("Server Error (HTTP 500)");
  });

  it("[RELEASE-006] rejects a repository or tag that isn't valid before any gh call", () => {
    for (const input of [
      { channel: "semver" as const, repo: "../x", tag: "v0.2.0" },
      { channel: "semver" as const, repo: SCHEMA, tag: "main" },
      { channel: "semver" as const, repo: SCHEMA },
    ]) {
      const r = resolve({ repos: {} }, input);
      expect(r.status).toBe(1);
      expect(r.paths).toEqual([]);
    }
  });
});

describe("tagCommit [RELEASE-009]", () => {
  /** Calls delta.mjs's tagCommit in a child whose PATH starts with the stub `gh`. */
  function tagCommit(state: GhState, repo: unknown, tag: unknown) {
    const stub = tempDir("gh-");
    writeGhStub(stub, state);
    const code = `import { tagCommit } from ${JSON.stringify(pathToFileURL(join(repoRoot, "scripts", "delta.mjs")).href)};
const [repo, tag] = JSON.parse(process.argv[1]);
try { process.stdout.write(String(tagCommit(repo, tag, process.env))); }
catch (e) { process.stderr.write(e.message); process.exit(1); }`;
    const r = spawnSync(process.execPath, ["--no-env-file", "-e", code, JSON.stringify([repo, tag])], {
      encoding: "utf8",
      env: testEnv({ PATH: `${stub}${delimiter}${process.env["PATH"]}`, GH_TOKEN: "t" }),
    });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, paths: ghCalls(stub).map((c) => c[1] ?? "") };
  }

  it("reads a vX.Y.Z tag and the delta tag", () => {
    const state = { repos: { [SCHEMA]: { refs: { "tags/v10.0.1": { type: "commit" as const, sha: P }, "tags/delta": { type: "commit" as const, sha: D } } } } };
    expect(tagCommit(state, SCHEMA, "v10.0.1")).toMatchObject({ status: 0, stdout: P, paths: [`repos/${SCHEMA}/git/ref/tags/v10.0.1`] });
    expect(tagCommit(state, SCHEMA, "delta")).toMatchObject({ status: 0, stdout: D, paths: [`repos/${SCHEMA}/git/ref/tags/delta`] });
  });

  it("is undefined for a missing tag", () => {
    expect(tagCommit({ repos: { [SCHEMA]: {} } }, SCHEMA, "v1.0.0")).toMatchObject({ status: 0, stdout: "undefined" });
  });

  it.each([["main"], ["v01.0.0"], ["v1.0"], ["delta/../x"], ["v1.0.0\n::error::x"], [7]])("rejects the tag %j before any gh call", (tag) => {
    const r = tagCommit({ repos: { [SCHEMA]: {} } }, SCHEMA, tag);
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(`the tag must be delta or vX.Y.Z, got ${escapeForLog(String(tag))}`);
    expect(r.paths).toEqual([]);
  });

  it("rejects a repository that isn't owner/name before any gh call", () => {
    const r = tagCommit({ repos: {} }, "a/b/c", "delta");
    expect(r.status).toBe(1);
    expect(r.stderr).toBe('repository must be owner/name, got "a/b/c"');
    expect(r.paths).toEqual([]);
  });
});

describe("resolveUpstream, delta", () => {
  const FORK = "fork/schema";
  const delta = (repo: object) => resolve({ repos: { [FORK]: repo } }, { channel: "delta", repo: FORK });

  it("[RELEASE-006] resolves the delta tag's build and its version", () => {
    const r = delta(deltaRepo());
    expect(r.result).toEqual({ upstream: { repo: FORK, ref: "delta", commit: D }, version: "0.3.0" });
  });

  it("[RELEASE-006] reads the tag before the release and its assets", () => {
    const r = delta(deltaRepo());
    const tag = r.paths.indexOf(`repos/${FORK}/git/ref/tags/delta`);
    const release = r.paths.indexOf(`repos/${FORK}/releases/tags/delta`);
    const assets = r.paths.findIndex((p) => p.startsWith(`repos/${FORK}/releases/7/assets`));
    expect(tag).toBe(0);
    expect(release).toBeGreaterThan(tag);
    expect(assets).toBeGreaterThan(release);
  });

  it("[RELEASE-009] an answer for the delta tag without a commit or tag object fails before the release is read", () => {
    const r = delta({ ...deltaRepo(), refs: { "tags/delta": {} as GitObject } });
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(`the delta tag's object must be a commit or a tag, got "undefined"`);
    expect(r.paths).toEqual([`repos/${FORK}/git/ref/tags/delta`]);
  });

  it("[RELEASE-006] uses the current build of the tag's commit", () => {
    const assets = [...schemaBuild(D, 4, versionJson({ version: "0.2.9" }), 10), ...schemaBuild(D, 5, versionJson(), 20)];
    expect(delta(deltaRepo(assets)).result?.version).toBe("0.3.0");
  });

  it.each([
    ["the tag is missing", { releases: [deltaRelease(schemaBuild(D, 4, versionJson(), 10))] }],
    ["the release is missing", { refs: { "tags/delta": { type: "commit", sha: D } } }],
    ["the only build is still uploading", deltaRepo(schemaBuild(D, 4, versionJson(), 10, "starter"))],
    ["one asset is still uploading", deltaRepo(schemaBuild(D, 4, versionJson(), 10).map((a, i) => (i === 2 ? { ...a, state: "starter" } : a)))],
    ["the build is incomplete", deltaRepo(schemaBuild(D, 4, versionJson(), 10).slice(0, 2))],
    ["version.json is unreadable", deltaRepo(schemaBuild(D, 4, "{nope", 10))],
    ["version.json names another commit", deltaRepo(schemaBuild(D, 4, versionJson({ commit: Q }), 10))],
    ["version.json is semver's", deltaRepo(schemaBuild(D, 4, versionJson({ channel: "semver" }), 10))],
    [
      "the tag moved while its build is still uploading",
      {
        refs: { "tags/delta": { type: "commit", sha: D } },
        releases: [deltaRelease([...schemaBuild(Q, 3, versionJson({ commit: Q }), 10), ...schemaBuild(D, 4, versionJson(), 20, "starter")])],
      },
    ],
  ])("[RELEASE-006] fails naming the repository when %s", (_name, repo) => {
    const r = delta(repo);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(FORK);
  });
});

describe("workspaceWithOverride", () => {
  const SPEC = "github:fork/schema#v0.1.0";
  const LINE = `  "@goodmustache/sf2e-schema": ${SPEC}\n`;

  /** What `prettier --check` requires of these files: two-space indents, no trailing spaces, one final newline. */
  function expectPrettierClean(text: string) {
    expect(text.endsWith("\n")).toBe(true);
    expect(text.endsWith("\n\n")).toBe(false);
    for (const line of text.split("\n")) {
      expect(line).not.toMatch(/\s$/);
      expect(line).not.toMatch(/\t/);
      expect((/^ */.exec(line)?.[0].length ?? 0) % 2).toBe(0);
    }
  }

  it("[RELEASE-006] writes only the override when there is no file", () => {
    const text = workspaceWithOverride(undefined, SPEC);
    expect(text).toBe(`overrides:\n${LINE}`);
    expectPrettierClean(text);
  });

  it("[RELEASE-006] appends the override and keeps the file's settings", () => {
    const existing = "packages:\n  - .\nonlyBuiltDependencies:\n  - esbuild\nsettings:\n  overrides: nested\n";
    const text = workspaceWithOverride(existing, SPEC);
    expect(text).toBe(`${existing}overrides:\n${LINE}`);
    expectPrettierClean(text);
    expectPrettierClean(workspaceWithOverride(existing.trimEnd(), SPEC));
    expect(workspaceWithOverride(existing.trimEnd(), SPEC)).toBe(text);
  });

  it.each([["overrides:\n  a: b\n"], ["packages: []\noverrides: {}\n"], ["'overrides':\n  a: b\n"], ['"overrides": {}\n']])(
    "[RELEASE-006] refuses a file that already has overrides: %j",
    (existing) => {
      expect(() => workspaceWithOverride(existing, SPEC)).toThrow(/overrides/);
    },
  );
});

/** The real lockfile with its two documents split at their `---` lines. */
function lockDocuments(): [string, string] {
  const parts = realLock.split(/^---\n/m).filter(Boolean);
  expect(parts).toHaveLength(2);
  return [`---\n${parts[0]}`, `---\n${parts[1]}`];
}

/** Removes the entry keyed `key` (two-space indent) and its lines from the section `section`. */
function removeEntry(lock: string, section: string, key: string): string {
  const lines = lock.split("\n");
  let inSection = false;
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\S/.test(line)) inSection = line === `${section}:`;
    if (inSection && line === `  ${key}:`) {
      while (i + 1 < lines.length && /^ {4}/.test(lines[i + 1]!)) i++;
      continue;
    }
    out.push(line);
  }
  return out.join("\n");
}

describe("assertLocked", () => {
  const URL = `https://codeload.github.com/goodmustache/sf2e-schema/tar.gz/${P}`;
  const KEY = `'@goodmustache/sf2e-schema@${URL}'`;

  it("[RELEASE-006] passes for the real lockfile's repository and commit, in any case", () => {
    expect(() => assertLocked(realLock, { repo: SCHEMA, commit: P })).not.toThrow();
    expect(() => assertLocked(realLock, { repo: "GoodMustache/SF2E-schema", commit: P })).not.toThrow();
  });

  it("[RELEASE-006] passes when the project document comes first", () => {
    const [env, project] = lockDocuments();
    expect(() => assertLocked(project + env, { repo: SCHEMA, commit: P })).not.toThrow();
  });

  it.each([
    ["another commit", { repo: SCHEMA, commit: Q }],
    ["another owner", { repo: "fork/sf2e-schema", commit: P }],
    ["another name", { repo: "goodmustache/sf2e-data", commit: P }],
  ])("[RELEASE-006] fails for %s", (_name, i) => {
    expect(() => assertLocked(realLock, i)).toThrow();
  });

  it("[RELEASE-006] fails without the snapshots entry", () => {
    const lock = removeEntry(realLock, "snapshots", KEY);
    expect(lock).not.toBe(realLock);
    expect(() => assertLocked(lock, { repo: SCHEMA, commit: P })).toThrow(/snapshots/);
  });

  it("[RELEASE-006] fails without the packages entry", () => {
    const lock = removeEntry(realLock, "packages", KEY);
    expect(lock).not.toBe(realLock);
    expect(() => assertLocked(lock, { repo: SCHEMA, commit: P })).toThrow(/packages/);
  });

  it("[RELEASE-006] fails when the importer and packages disagree", () => {
    const [env, project] = lockDocuments();
    const stale = project.replace(`  ${KEY}:\n    resolution`, `  ${KEY.replace(P, Q)}:\n    resolution`);
    expect(stale).not.toBe(project);
    expect(() => assertLocked(env + stale, { repo: SCHEMA, commit: P })).toThrow(/packages/);
    expect(() => assertLocked(env + stale, { repo: SCHEMA, commit: Q })).toThrow();
  });

  it("[RELEASE-006] fails when a stale packages entry resolves the schema a second time", () => {
    const [env, project] = lockDocuments();
    const extra = `  ${KEY.replace(P, Q)}:\n    resolution: {tarball: ${URL.replace(P, Q)}}\n    version: 0.1.0\n\n`;
    const twice = project.replace(`  ${KEY}:\n`, `${extra}  ${KEY}:\n`);
    expect(twice).not.toBe(project);
    expect(() => assertLocked(env + twice, { repo: SCHEMA, commit: P })).toThrow(/packages/);
  });

  it("[RELEASE-006] fails when the importer is listed twice", () => {
    const [env, project] = lockDocuments();
    const dup = project.replace("    devDependencies:\n", `      '@goodmustache/sf2e-schema':\n        specifier: x\n        version: ${URL}\n    devDependencies:\n`);
    expect(dup).not.toBe(project);
    expect(() => assertLocked(env + dup, { repo: SCHEMA, commit: P })).toThrow();
  });

  it("[RELEASE-009] quotes the parse error of a double-quoted key that isn't JSON", () => {
    const [env, project] = lockDocuments();
    const bad = project.replace("importers:\n", '"bad\\q": x\nimporters:\n');
    expect(bad).not.toBe(project);
    expect(() => assertLocked(env + bad, { repo: SCHEMA, commit: P })).toThrow(/^a pnpm-lock\.yaml key is not valid JSON: /);
  });

  it("[RELEASE-006] reads only the project document, which is the second", () => {
    const [, project] = lockDocuments();
    const first = `---\nlockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    configDependencies: {}\n\npackages:\n\n  ${KEY}:\n    resolution: {tarball: ${URL}}\n\nsnapshots:\n\n  ${KEY}: {}\n\n`;
    const elsewhere = first + project.replaceAll(P, Q);
    expect(() => assertLocked(elsewhere, { repo: SCHEMA, commit: P })).toThrow();
    expect(() => assertLocked(elsewhere, { repo: SCHEMA, commit: Q })).not.toThrow();
  });

  it.each([
    ["a decoy key ending in tarball", `xtarball: ${URL}, tarball: https://evil.example/x}`, '"https://evil.example/x"'],
    ["a second tarball", `tarball: ${URL}, tarball: https://evil.example/x}`, '"undefined"'],
    ["no tarball", `tarbal: ${URL}}`, '"undefined"'],
  ])("[RELEASE-006] fails when the packages resolution has %s", (_name, tail, found) => {
    const lock = realLock.replace(`tarball: ${URL}}`, tail);
    expect(lock).not.toBe(realLock);
    expect(() => assertLocked(lock, { repo: SCHEMA, commit: P })).toThrow(
      new Error(`pnpm-lock.yaml packages resolves @goodmustache/sf2e-schema from ${found}, not ${escapeForLog(URL)}`),
    );
  });

  it("[RELEASE-006] fails for a lockfile with no or two project documents", () => {
    const [env, project] = lockDocuments();
    expect(() => assertLocked(env, { repo: SCHEMA, commit: P })).toThrow();
    expect(() => assertLocked(project + project, { repo: SCHEMA, commit: P })).toThrow();
  });
});

describe("upstream.mjs install", () => {
  interface Setup {
    gh: GhState;
    /** What the stub pnpm installs, and the lockfile it leaves (the real one when absent). */
    installed: string;
    lock?: string;
    /** The installed package.json text, in place of one with `installed` as its version. */
    manifest?: string;
    workspace?: string;
    env?: Record<string, string>;
    channel?: string;
  }

  // A stub pnpm that logs its argv and whether it sees GH_TOKEN, then installs the schema's package.json.
  const PNPM = `#!${process.execPath} --no-env-file
const fs = require("node:fs");
const path = require("node:path");
const state = JSON.parse(fs.readFileSync(path.join(__dirname, "pnpm.json"), "utf8"));
fs.appendFileSync(path.join(__dirname, "pnpm.log"), JSON.stringify({ argv: process.argv.slice(2), ghToken: "GH_TOKEN" in process.env, githubToken: "GITHUB_TOKEN" in process.env }) + "\\n");
const dir = path.join(process.cwd(), "node_modules", "@goodmustache", "sf2e-schema");
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, "package.json"), state.manifest ?? JSON.stringify({ name: "@goodmustache/sf2e-schema", version: state.installed }));
if (state.lock !== undefined) fs.writeFileSync("pnpm-lock.yaml", state.lock);
`;

  function install(s: Setup) {
    const stub = tempDir("stub-");
    const root = tempDir("root-");
    const temp = tempDir("temp-");
    writeGhStub(stub, s.gh);
    writeFileSync(join(stub, "pnpm"), PNPM);
    chmodSync(join(stub, "pnpm"), 0o755);
    writeFileSync(join(stub, "pnpm.json"), JSON.stringify({ installed: s.installed, manifest: s.manifest, lock: s.lock }));
    copyFileSync(join(repoRoot, "package.json"), join(root, "package.json"));
    writeFileSync(join(root, "pnpm-lock.yaml"), realLock);
    if (s.workspace !== undefined) writeFileSync(join(root, "pnpm-workspace.yaml"), s.workspace);
    const githubEnv = join(temp, "env");
    writeFileSync(githubEnv, "EARLIER=1\n");
    const out = join(temp, "upstreams.json");
    const r = spawnSync(process.execPath, ["--no-env-file", script, "install", "--channel", s.channel ?? "semver", "--out", out], {
      cwd: root,
      encoding: "utf8",
      env: testEnv({
        PATH: `${stub}${delimiter}${process.env["PATH"]}`,
        GH_TOKEN: "t",
        GITHUB_TOKEN: "t",
        GITHUB_ENV: githubEnv,
        ...s.env,
      }),
    });
    const log = join(stub, "pnpm.log");
    const pnpm = existsSync(log)
      ? readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { argv: string[]; ghToken: boolean; githubToken: boolean })
      : [];
    const workspacePath = join(root, "pnpm-workspace.yaml");
    return {
      ...r,
      pnpm,
      gh: ghCalls(stub),
      out: existsSync(out) ? (JSON.parse(readFileSync(out, "utf8")) as unknown) : undefined,
      githubEnv: readFileSync(githubEnv, "utf8"),
      workspace: existsSync(workspacePath) ? readFileSync(workspacePath, "utf8") : undefined,
    };
  }

  const pinTag = (sha: string) => ({ repos: { [SCHEMA]: { refs: { "tags/v0.2.0": { type: "commit", sha } } } } });
  const ACTIONS = { GITHUB_ACTIONS: "true" };

  it("[RELEASE-006] a default semver run installs the frozen lockfile and reports the pin", () => {
    const r = install({ gh: pinTag(P), installed: "0.2.0" });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(`sf2e-schema: ${SCHEMA}@v0.2.0 (${P})\n`);
    expect(r.pnpm.map((c) => c.argv)).toEqual([["install", "--frozen-lockfile"]]);
    expect(r.out).toEqual({ "sf2e-schema": { repo: SCHEMA, ref: "v0.2.0", commit: P } });
    expect(r.githubEnv).toBe("EARLIER=1\nEXPECTED_SCHEMA_VERSION=0.2.0\n");
    expect(r.workspace).toBeUndefined();
  });

  it("[RELEASE-010] install runs gh and pnpm with the env it is given, not this process's", () => {
    const given = tempDir("stub-");
    const own = tempDir("stub-");
    const root = tempDir("root-");
    const out = join(tempDir("temp-"), "upstreams.json");
    writeGhStub(given, pinTag(P));
    writeGhStub(own, { repos: {} });
    writeFileSync(join(given, "pnpm"), PNPM, { mode: 0o755 });
    writeFileSync(join(given, "pnpm.json"), JSON.stringify({ installed: "0.2.0" }));
    copyFileSync(join(repoRoot, "package.json"), join(root, "package.json"));
    writeFileSync(join(root, "pnpm-lock.yaml"), realLock);
    const env = testEnv({ PATH: given, GH_TOKEN: "t" });
    const code = `import { install } from ${JSON.stringify(pathToFileURL(script).href)};
const [env, root, out] = JSON.parse(process.argv[1]);
try { process.stdout.write(JSON.stringify(install({ channel: "semver", env, root, out }))); }
catch (e) { process.stderr.write(e.message); process.exit(1); }`;
    const r = spawnSync(process.execPath, ["--no-env-file", "-e", code, JSON.stringify([env, root, out])], {
      encoding: "utf8",
      env: testEnv({ PATH: own, GH_TOKEN: "t" }),
    });
    expect(r.stderr).toBe("");
    expect(JSON.parse(r.stdout)).toEqual({ upstream: { repo: SCHEMA, ref: "v0.2.0", commit: P }, version: "0.2.0" });
    expect(ghCalls(given).map((c) => c[1])).toEqual([`repos/${SCHEMA}/git/ref/tags/v0.2.0`]);
    expect(ghCalls(own)).toEqual([]);
    expect(existsSync(join(given, "pnpm.log"))).toBe(true);
  });

  it("[RELEASE-009] quotes a system error's message", () => {
    const githubEnv = join(tempDir("temp-"), "no\n::error::x", "env");
    let message = "";
    try {
      appendFileSync(githubEnv, "");
    } catch (e) {
      message = (e as Error).message;
    }
    const r = install({ gh: pinTag(P), installed: "0.2.0", env: { GITHUB_ENV: githubEnv } });
    expect(r.stderr).toBe(`upstream: ${escapeForLog(message)}\n`);
    expect(r.status).toBe(1);
  });

  it("[RELEASE-006] pnpm doesn't get GH_TOKEN or GITHUB_TOKEN", () => {
    const r = install({ gh: pinTag(P), installed: "0.2.0" });
    expect(r.pnpm).toHaveLength(1);
    expect(r.pnpm[0]?.ghToken).toBe(false);
    expect(r.pnpm[0]?.githubToken).toBe(false);
  });

  it("[RELEASE-006] a default run fails when the pin's tag no longer names the locked commit", () => {
    const r = install({ gh: pinTag(Q), installed: "0.2.0" });
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(`upstream: pnpm-lock.yaml imports @goodmustache/sf2e-schema from ${SCHEMA}@${P}, not ${SCHEMA}@${Q}\n`);
    expect(r.out).toBeUndefined();
    expect(r.githubEnv).toBe("EARLIER=1\n");
  });

  it("[RELEASE-006] fails when the installed version isn't the tag's", () => {
    const r = install({ gh: pinTag(P), installed: "0.2.1" });
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(`upstream: installed @goodmustache/sf2e-schema is "0.2.1", expected 0.2.0\n`);
    expect(r.out).toBeUndefined();
    expect(r.githubEnv).toBe("EARLIER=1\n");
  });

  it("[RELEASE-009] quotes the parse error of an installed package.json that isn't JSON", () => {
    const manifest = '{"version":\n::error::x';
    let parseError = "";
    try {
      JSON.parse(manifest);
    } catch (e) {
      parseError = (e as Error).message;
    }
    const r = install({ gh: pinTag(P), installed: "0.2.0", manifest });
    expect(r.stderr).toBe(`upstream: installed @goodmustache/sf2e-schema package.json is not valid JSON: ${escapeForLog(parseError)}\n`);
    expect(r.status).toBe(1);
    expect(r.out).toBeUndefined();
  });

  it.each(["null", '{"version":["0.2.0"]}'])("[RELEASE-006] fails when the installed package.json is %s", (manifest) => {
    const r = install({ gh: pinTag(P), installed: "0.2.0", manifest });
    expect(r.stderr).toBe(`upstream: installed @goodmustache/sf2e-schema package.json has no version string\n`);
    expect(r.status).toBe(1);
    expect(r.out).toBeUndefined();
  });

  it.each([
    ["a semver version", "semver", { SF2E_SCHEMA_VERSION: "v0.1.0" }, `${SCHEMA}@v0.1.0`],
    ["a semver repository", "semver", { SF2E_SCHEMA_REPO: "fork/sf2e-schema" }, "fork/sf2e-schema@v0.2.0"],
    ["delta", "delta", {}, `${SCHEMA}@delta`],
    ["GITHUB_ACTIONS other than true", "delta", { GITHUB_ACTIONS: "1" }, `${SCHEMA}@delta`],
  ])("[RELEASE-006] refuses an override outside Actions (%s) before writing anything", (_name, channel, env, request) => {
    const r = install({ gh: { repos: {} }, installed: "0.2.0", channel, env });
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(`upstream: installing ${request} overrides the @goodmustache/sf2e-schema pin, which is only done in GitHub Actions\n`);
    expect(r.gh).toEqual([]);
    expect(r.pnpm).toEqual([]);
    expect(r.workspace).toBeUndefined();
    expect(r.out).toBeUndefined();
    expect(r.githubEnv).toBe("EARLIER=1\n");
  });

  it("[RELEASE-006] a semver override in Actions installs the requested tag's commit", () => {
    const FORK = "Fork/SF2E-schema";
    const gh = { repos: { "fork/sf2e-schema": { refs: { "tags/v0.1.0": { type: "tag", sha: T } }, tags: { [T]: { type: "commit", sha: Q } } } } };
    const lock = realLock.replaceAll(P, Q).replaceAll("codeload.github.com/goodmustache/", "codeload.github.com/fork/");
    const env = { ...ACTIONS, SF2E_SCHEMA_REPO: FORK, SF2E_SCHEMA_VERSION: "v0.1.0" };
    const r = install({ gh, installed: "0.1.0", lock, env });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(`sf2e-schema: ${FORK}@v0.1.0 (${Q})\n`);
    expect(r.pnpm.map((c) => c.argv)).toEqual([["install", "--no-frozen-lockfile"]]);
    expect(r.workspace).toBe(`overrides:\n  "@goodmustache/sf2e-schema": github:${FORK}#${Q}\n`);
    expect(r.out).toEqual({ "sf2e-schema": { repo: FORK, ref: "v0.1.0", commit: Q } });
    expect(r.githubEnv).toBe("EARLIER=1\nEXPECTED_SCHEMA_VERSION=0.1.0\n");
    expect(r.pnpm[0]?.ghToken).toBe(false);
  });

  it("[RELEASE-006] an override that pnpm doesn't lock fails", () => {
    const gh = { repos: { [SCHEMA]: { refs: { "tags/v0.1.0": { type: "commit", sha: Q } } } } };
    const r = install({ gh, installed: "0.1.0", env: { ...ACTIONS, SF2E_SCHEMA_VERSION: "v0.1.0" } });
    expect(r.status).toBe(1);
    expect(r.out).toBeUndefined();
  });

  it("[RELEASE-006] a delta install expects the version from delta's version.json", () => {
    const gh = { repos: { [SCHEMA]: deltaRepo() } };
    const lock = realLock.replaceAll(P, D);
    const ok = install({ gh, installed: "0.3.0", lock, channel: "delta", env: { ...ACTIONS, SF2E_SCHEMA_VERSION: "v9.9.9" } });
    expect(ok.stderr).toBe("");
    expect(ok.status).toBe(0);
    expect(ok.stdout).toBe(`sf2e-schema: ${SCHEMA}@delta (${D})\n`);
    expect(ok.workspace).toBe(`overrides:\n  "@goodmustache/sf2e-schema": github:${SCHEMA}#${D}\n`);
    expect(ok.out).toEqual({ "sf2e-schema": { repo: SCHEMA, ref: "delta", commit: D } });
    expect(ok.githubEnv).toBe("EARLIER=1\nEXPECTED_SCHEMA_VERSION=0.3.0\n");

    const wrong = install({ gh, installed: "0.2.0", lock, channel: "delta", env: ACTIONS });
    expect(wrong.status).toBe(1);
    expect(wrong.githubEnv).toBe("EARLIER=1\n");
  });

  it("[RELEASE-006] appends the override to a workspace file with settings", () => {
    const workspace = "packages:\n  - .\nonlyBuiltDependencies:\n  - esbuild\n";
    const lock = realLock.replaceAll(P, D);
    const r = install({ gh: { repos: { [SCHEMA]: deltaRepo() } }, installed: "0.3.0", lock, channel: "delta", env: ACTIONS, workspace });
    expect(r.status).toBe(0);
    expect(r.workspace).toBe(`${workspace}overrides:\n  "@goodmustache/sf2e-schema": github:${SCHEMA}#${D}\n`);
  });

  it("[RELEASE-006] refuses a workspace file that already has overrides, before installing", () => {
    const workspace = "overrides:\n  foo: 1.0.0\n";
    const r = install({ gh: { repos: { [SCHEMA]: deltaRepo() } }, installed: "0.3.0", channel: "delta", env: ACTIONS, workspace });
    expect(r.status).toBe(1);
    expect(r.stderr).toBe("upstream: pnpm-workspace.yaml already has overrides:, so the schema override can't be added\n");
    expect(r.gh).toEqual([]);
    expect(r.pnpm).toEqual([]);
    expect(r.workspace).toBe(workspace);
    expect(r.out).toBeUndefined();
    expect(r.githubEnv).toBe("EARLIER=1\n");
  });

  it("[RELEASE-006] rejects a variable that isn't valid before any gh call, escaped", () => {
    const r = install({ gh: { repos: {} }, installed: "0.2.0", env: { ...ACTIONS, SF2E_SCHEMA_REPO: "o/r\n::error::x" } });
    expect(r.status).toBe(1);
    expect(r.gh).toEqual([]);
    expect(r.stderr).toBe(`upstream: SF2E_SCHEMA_REPO must be owner/name, got ${escapeForLog("o/r\n::error::x")}\n`);
  });

  it.each([
    ["a missing --out", ["install", "--channel", "semver"]],
    ["an unknown channel", ["install", "--channel", "beta", "--out", "x"]],
    ["an unknown command", ["resolve", "--channel", "semver", "--out", "x"]],
  ])("[RELEASE-006] exits 1 on %s", (_name, args) => {
    const r = spawnSync(process.execPath, ["--no-env-file", script, ...args], { encoding: "utf8", env: testEnv() });
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
  });
});
