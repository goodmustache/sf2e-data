// SPDX-License-Identifier: Apache-2.0
// Tests for the schema upstream's resolution and install in docs/specs/release.md (RELEASE-009 to 012, RELEASE-014).
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import { escapeForLog } from "../scripts/cli.mjs";
import { NETWORK_TEST_ENV, networkNames, testEnv } from "./helpers/env.ts";
import {
  assertLocked,
  packageJsonWithOverride,
  parseBunLock,
} from "../scripts/upstream.mjs";
import {
  committedLock,
  committedPackageJson,
  committedPin,
  lockedSchemaObject,
} from "./helpers/lock.ts";
import {
  BUN_RUNTIME_VARIABLES,
  plantBunConfig,
  writeBunStub,
} from "./helpers/bun-stub.ts";
import {
  ghCalls,
  ghEnvs,
  UNRECORDED_ENV,
  writeGhStub,
  type GhState,
  type GitObject,
  type StubAsset,
  type StubRelease,
} from "./helpers/gh.ts";
import { nestedTag } from "./helpers/workflow.ts";

// Tests here start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

const repoRoot = join(import.meta.dirname, "..");
const script = join(repoRoot, "scripts", "upstream.mjs");
const realLock = committedLock(repoRoot);
const SCHEMA = "goodmustache/sf2e-schema";
/** The commit the fake pin tag points to. */
const P = "8e2fed8376b7eb974d25b3626b88eec1e82ef67e";
/** The short object name the committed bun.lock records for the schema. */
const LOCKED = lockedSchemaObject(realLock);
/** A fake annotated-tag object for the pin, with the short name the committed bun.lock locks; its commit is P. */
const LOCKED_PIN_OBJECT = LOCKED.padEnd(40, "0");
/** The committed pin's tag and version. */
const PIN_TAG = committedPin(repoRoot).tag;
const PIN_VERSION = PIN_TAG.slice(1);
/** An object name for the synthetic lock fixtures below, whose lines record 3833801. */
const PIN_OBJECT = "3833801ca904ffbd655d40f3d641c6d198fe2b4f";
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
  JSON.stringify({
    channel: "delta",
    version: "0.3.0",
    commit: D,
    upstreams: {},
    ...over,
  });

/** The assets of one schema delta build, with ids from `first`. */
function schemaBuild(
  sha: string,
  run: number,
  version: string,
  first: number,
  state = "uploaded",
): StubAsset[] {
  return [
    { id: first, name: `site-${sha}-${run}-1.tar.gz`, state },
    {
      id: first + 1,
      name: `version-${sha}-${run}-1.json`,
      state,
      text: version,
    },
    { id: first + 2, name: `sf2e-schema-${sha}-${run}-1.tar.gz`, state },
  ];
}

const deltaRelease = (assets: StubAsset[]): StubRelease => ({
  id: 7,
  tag_name: "delta",
  assets,
});

/** A schema repository whose `delta` tag is at D with one complete build. */
const deltaRepo = (assets = schemaBuild(D, 4, versionJson(), 10)) => ({
  refs: { "tags/delta": { type: "commit", sha: D } },
  releases: [deltaRelease(assets)],
});

/** Calls resolveUpstream in a child whose PATH starts with the stub `gh`. */
function resolve(
  state: GhState,
  input: { channel: "delta" | "semver"; repo: string; tag?: string },
) {
  const stub = tempDir("gh-");
  writeGhStub(stub, state);
  const code = `import { resolveUpstream } from ${JSON.stringify(pathToFileURL(script).href)};
try { process.stdout.write(JSON.stringify(resolveUpstream({ ...JSON.parse(process.argv[1]), env: process.env }))); }
catch (e) { process.stderr.write(e.message); process.exit(1); }`;
  const r = spawnSync(
    process.execPath,
    ["--no-env-file", "-e", code, JSON.stringify(input)],
    {
      encoding: "utf8",
      env: testEnv({
        PATH: `${stub}${delimiter}${process.env["PATH"]}`,
        GH_TOKEN: "t",
      }),
    },
  );
  const paths = ghCalls(stub).map((c) => c[1] ?? "");
  return {
    status: r.status,
    stderr: r.stderr,
    result: r.status === 0 ? JSON.parse(r.stdout) : undefined,
    paths,
  };
}

describe("resolveUpstream's environment [RELEASE-010]", () => {
  /** Resolves `input` in a child whose own PATH finds an empty gh stub, passing an env whose PATH finds `state`'s. */
  function resolveWithEnv(
    state: GhState,
    input: { channel: "delta" | "semver"; repo: string; tag?: string },
  ) {
    const given = tempDir("gh-");
    const own = tempDir("gh-");
    writeGhStub(given, state);
    writeGhStub(own, { repos: {} });
    const env = testEnv({
      PATH: `${given}${delimiter}${process.env["PATH"]}`,
      GH_TOKEN: "t",
    });
    const code = `import { resolveUpstream } from ${JSON.stringify(pathToFileURL(script).href)};
const [input, env] = JSON.parse(process.argv[1]);
try { process.stdout.write(JSON.stringify(resolveUpstream({ ...input, env }))); }
catch (e) { process.stderr.write(e.message); process.exit(1); }`;
    const r = spawnSync(
      process.execPath,
      ["--no-env-file", "-e", code, JSON.stringify([input, env])],
      {
        encoding: "utf8",
        env: testEnv({
          PATH: `${own}${delimiter}${process.env["PATH"]}`,
          GH_TOKEN: "t",
        }),
      },
    );
    return { ...r, given: ghCalls(given).map((c) => c[1]), own: ghCalls(own) };
  }

  it("runs gh with the env it is given, not this process's", () => {
    const r = resolveWithEnv(
      {
        repos: {
          [SCHEMA]: { refs: { "tags/v0.2.0": { type: "commit", sha: P } } },
        },
      },
      { channel: "semver", repo: SCHEMA, tag: "v0.2.0" },
    );
    expect(r.stderr).toBe("");
    expect(JSON.parse(r.stdout)).toEqual({
      upstream: { repo: SCHEMA, ref: "v0.2.0", commit: P },
      object: P,
      version: "0.2.0",
    });
    expect(r.given).toEqual([`repos/${SCHEMA}/git/ref/tags/v0.2.0`]);
    expect(r.own).toEqual([]);
  });

  it("reads the delta tag, release and assets with the env it is given, not this process's", () => {
    const r = resolveWithEnv(
      { repos: { [SCHEMA]: deltaRepo() } },
      { channel: "delta", repo: SCHEMA },
    );
    expect(r.stderr).toBe("");
    expect(JSON.parse(r.stdout)).toEqual({
      upstream: { repo: SCHEMA, ref: "delta", commit: D },
      object: D,
      version: "0.3.0",
    });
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
  it("[RELEASE-011] resolves a lightweight tag", () => {
    const r = resolve(
      {
        repos: {
          [SCHEMA]: { refs: { "tags/v0.2.0": { type: "commit", sha: P } } },
        },
      },
      {
        channel: "semver",
        repo: SCHEMA,
        tag: "v0.2.0",
      },
    );
    expect(r.result).toEqual({
      upstream: { repo: SCHEMA, ref: "v0.2.0", commit: P },
      object: P,
      version: "0.2.0",
    });
    expect(r.paths).toEqual([`repos/${SCHEMA}/git/ref/tags/v0.2.0`]);
  });

  it("[RELEASE-011] peels an annotated tag", () => {
    const repo = {
      refs: { "tags/v0.2.0": { type: "tag", sha: T } },
      tags: { [T]: { type: "commit", sha: P } },
    };
    const r = resolve(
      { repos: { [SCHEMA]: repo } },
      { channel: "semver", repo: SCHEMA, tag: "v0.2.0" },
    );
    expect(r.result?.upstream.commit).toBe(P);
    expect(r.result?.object).toBe(T);
  });

  it("[RELEASE-011] a missing tag fails naming the repository", () => {
    const r = resolve(
      { repos: { "fork/schema": {} } },
      { channel: "semver", repo: "fork/schema", tag: "v0.2.0" },
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toBe("fork/schema has no tag v0.2.0");
  });

  const semver = (repo: object) =>
    resolve(
      { repos: { [SCHEMA]: repo } },
      { channel: "semver", repo: SCHEMA, tag: "v0.2.0" },
    );

  it("[RELEASE-009] an answer for the tag without a commit or tag object fails", () => {
    const r = semver({ refs: { "tags/v0.2.0": {} as GitObject } });
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(
      `the v0.2.0 tag's object must be a commit or a tag, got "undefined"`,
    );
    expect(r.paths).toEqual([`repos/${SCHEMA}/git/ref/tags/v0.2.0`]);
  });

  it("[RELEASE-009] an annotated tag whose tag object is missing fails", () => {
    const r = semver({ refs: { "tags/v0.2.0": { type: "tag", sha: T } } });
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(
      `gh api "repos/${SCHEMA}/git/tags/${T}" found no tag object`,
    );
  });

  it.each([1, 5])(
    "[RELEASE-009] peels the tag through %i tag objects",
    (levels) => {
      const { object, tags } = nestedTag(levels, { type: "commit", sha: P });
      const r = semver({ refs: { "tags/v0.2.0": object }, tags });
      expect(r.result?.upstream.commit).toBe(P);
      expect(r.paths.filter((p) => p.includes("/git/tags/"))).toHaveLength(
        levels,
      );
    },
  );

  it("[RELEASE-009] refuses the tag nested 6 levels after 5 tag objects", () => {
    const { object, tags } = nestedTag(6, { type: "commit", sha: P });
    const r = semver({ refs: { "tags/v0.2.0": object }, tags });
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(
      "the v0.2.0 tag is an annotated tag nested more than 5 levels",
    );
    expect(r.paths.filter((p) => p.includes("/git/tags/"))).toHaveLength(5);
  });

  it("[RELEASE-009] stops a tag object that names itself after 5 reads", () => {
    const r = semver({
      refs: { "tags/v0.2.0": { type: "tag", sha: T } },
      tags: { [T]: { type: "tag", sha: T } },
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(
      "the v0.2.0 tag is an annotated tag nested more than 5 levels",
    );
    expect(r.paths.filter((p) => p.includes("/git/tags/"))).toHaveLength(5);
  });

  it.each([
    [
      "a blob",
      { type: "blob", sha: P },
      `the v0.2.0 tag's object must be a commit or a tag, got "blob"`,
    ],
    [
      "a path for a sha",
      { type: "tag", sha: "../x" },
      `the v0.2.0 tag's object must have a 40-hex sha, got "../x"`,
    ],
    [
      "a commit with a path",
      { type: "commit", sha: "../x" },
      `the v0.2.0 tag's object must have a 40-hex sha, got "../x"`,
    ],
  ])(
    "[RELEASE-009] refuses %s before any call uses it",
    (_n, object, message) => {
      const r = semver({ refs: { "tags/v0.2.0": object } });
      expect(r.status).toBe(1);
      expect(r.stderr).toBe(message);
      expect(r.paths).toEqual([`repos/${SCHEMA}/git/ref/tags/v0.2.0`]);
    },
  );

  it("[RELEASE-011] a 500 fails with gh's text", () => {
    const state = {
      repos: { [SCHEMA]: {} },
      fail: [{ match: "git/ref", status: 500, message: "Server Error" }],
    };
    const r = resolve(state, {
      channel: "semver",
      repo: SCHEMA,
      tag: "v0.2.0",
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(
      'gh api "repos/goodmustache/sf2e-schema/git/ref/tags/v0.2.0" failed (exit 1): "gh: Server Error (HTTP 500)"',
    );
  });

  it.each([
    [
      "a repository that is not owner/name",
      { channel: "semver" as const, repo: "../x", tag: "v0.2.0" },
      'the schema repository must be owner/name, got "../x"',
    ],
    [
      "a tag that is not vX.Y.Z",
      { channel: "semver" as const, repo: SCHEMA, tag: "main" },
      'the schema tag must be vX.Y.Z, got "main"',
    ],
    [
      "no tag",
      { channel: "semver" as const, repo: SCHEMA },
      'the schema tag must be vX.Y.Z, got "undefined"',
    ],
  ])("[RELEASE-011] rejects %s before any gh call", (_name, input, message) => {
    const r = resolve({ repos: {} }, input);
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(message);
    expect(r.paths).toEqual([]);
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
    const r = spawnSync(
      process.execPath,
      ["--no-env-file", "-e", code, JSON.stringify([repo, tag])],
      {
        encoding: "utf8",
        cwd: tempDir("cwd-"),
        env: testEnv({
          PATH: `${stub}${delimiter}${process.env["PATH"]}`,
          GH_TOKEN: "t",
        }),
      },
    );
    return {
      status: r.status,
      stdout: r.stdout,
      stderr: r.stderr,
      paths: ghCalls(stub).map((c) => c[1] ?? ""),
    };
  }

  it("reads a vX.Y.Z tag and the delta tag", () => {
    const state = {
      repos: {
        [SCHEMA]: {
          refs: {
            "tags/v10.0.1": { type: "commit" as const, sha: P },
            "tags/delta": { type: "commit" as const, sha: D },
          },
        },
      },
    };
    expect(tagCommit(state, SCHEMA, "v10.0.1")).toMatchObject({
      status: 0,
      stdout: P,
      paths: [`repos/${SCHEMA}/git/ref/tags/v10.0.1`],
    });
    expect(tagCommit(state, SCHEMA, "delta")).toMatchObject({
      status: 0,
      stdout: D,
      paths: [`repos/${SCHEMA}/git/ref/tags/delta`],
    });
  });

  it("is undefined for a missing tag", () => {
    expect(
      tagCommit({ repos: { [SCHEMA]: {} } }, SCHEMA, "v1.0.0"),
    ).toMatchObject({ status: 0, stdout: "undefined" });
  });

  it.each([
    ["main"],
    ["v01.0.0"],
    ["v1.0"],
    ["delta/../x"],
    ["v1.0.0\n::error::x"],
    [7],
  ])("rejects the tag %j before any gh call", (tag) => {
    const r = tagCommit({ repos: { [SCHEMA]: {} } }, SCHEMA, tag);
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(
      `the tag must be delta or vX.Y.Z, got ${escapeForLog(String(tag))}`,
    );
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
  const delta = (repo: object) =>
    resolve({ repos: { [FORK]: repo } }, { channel: "delta", repo: FORK });

  it("[RELEASE-011] resolves the delta tag's build and its version", () => {
    const r = delta(deltaRepo());
    expect(r.result).toEqual({
      upstream: { repo: FORK, ref: "delta", commit: D },
      object: D,
      version: "0.3.0",
    });
  });

  it("[RELEASE-011] reads the tag before the release and its assets", () => {
    const r = delta(deltaRepo());
    const tag = r.paths.indexOf(`repos/${FORK}/git/ref/tags/delta`);
    const release = r.paths.indexOf(`repos/${FORK}/releases/tags/delta`);
    const assets = r.paths.findIndex((p) =>
      p.startsWith(`repos/${FORK}/releases/7/assets`),
    );
    expect(tag).toBe(0);
    expect(release).toBeGreaterThan(tag);
    expect(assets).toBeGreaterThan(release);
  });

  it("[RELEASE-009] an answer for the delta tag without a commit or tag object fails before the release is read", () => {
    const r = delta({
      ...deltaRepo(),
      refs: { "tags/delta": {} as GitObject },
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(
      `the delta tag's object must be a commit or a tag, got "undefined"`,
    );
    expect(r.paths).toEqual([`repos/${FORK}/git/ref/tags/delta`]);
  });

  it("[RELEASE-011] uses the current build of the tag's commit", () => {
    const assets = [
      ...schemaBuild(D, 4, versionJson({ version: "0.2.9" }), 10),
      ...schemaBuild(D, 5, versionJson(), 20),
    ];
    expect(delta(deltaRepo(assets)).result?.version).toBe("0.3.0");
  });

  it.each([
    [
      "the tag is missing",
      { releases: [deltaRelease(schemaBuild(D, 4, versionJson(), 10))] },
      `${FORK} has no delta tag`,
    ],
    [
      "the release is missing",
      { refs: { "tags/delta": { type: "commit", sha: D } } },
    ],
    [
      "the only build is still uploading",
      deltaRepo(schemaBuild(D, 4, versionJson(), 10, "starter")),
    ],
    [
      "one asset is still uploading",
      deltaRepo(
        schemaBuild(D, 4, versionJson(), 10).map((a, i) =>
          i === 2 ? { ...a, state: "starter" } : a,
        ),
      ),
    ],
    [
      "the build is incomplete",
      deltaRepo(schemaBuild(D, 4, versionJson(), 10).slice(0, 2)),
    ],
    ["version.json is unreadable", deltaRepo(schemaBuild(D, 4, "{nope", 10))],
    [
      "version.json names another commit",
      deltaRepo(schemaBuild(D, 4, versionJson({ commit: Q }), 10)),
    ],
    [
      "version.json is semver's",
      deltaRepo(schemaBuild(D, 4, versionJson({ channel: "semver" }), 10)),
    ],
    [
      "the tag moved while its build is still uploading",
      {
        refs: { "tags/delta": { type: "commit", sha: D } },
        releases: [
          deltaRelease([
            ...schemaBuild(Q, 3, versionJson({ commit: Q }), 10),
            ...schemaBuild(D, 4, versionJson(), 20, "starter"),
          ]),
        ],
      },
    ],
  ] as [string, object, string?][])(
    "[RELEASE-011] fails naming the repository when %s",
    (_name, repo, message) => {
      const r = delta(repo);
      expect(r.status).toBe(1);
      expect(r.stderr).toBe(
        message ??
          `${FORK}'s delta commit ${D} has no complete build with a delta version.json for that commit`,
      );
    },
  );
});

describe("packageJsonWithOverride", () => {
  const SPEC = "github:fork/schema#v0.1.0";
  const OVERRIDE = { "@goodmustache/sf2e-schema": SPEC };
  const REFUSED =
    "package.json already has overrides, so the schema override can't be added";

  it("[RELEASE-012] packageJsonWithOverride adds the override", () => {
    const text = packageJsonWithOverride('{"name":"x"}', SPEC);
    expect(text).toBe(
      `${JSON.stringify({ name: "x", overrides: OVERRIDE }, null, 2)}\n`,
    );
  });

  it.each([
    '{"overrides":{"foo":"1.0.0"}}',
    '{"name":"x","overrides":{}}',
    '{"overrides":null}',
  ])(
    "[RELEASE-012] packageJsonWithOverride refuses an existing override: %s",
    (existing) => {
      expect(() => packageJsonWithOverride(existing, SPEC)).toThrow(
        new Error(REFUSED),
      );
    },
  );

  it("[RELEASE-012] packageJsonWithOverride keeps the other keys", () => {
    const pkg = {
      name: "x",
      scripts: { a: "b" },
      dependencies: { y: "1" },
      trustedDependencies: ["z"],
    };
    const text = packageJsonWithOverride(JSON.stringify(pkg), SPEC);
    expect(text).toBe(
      `${JSON.stringify({ ...pkg, overrides: OVERRIDE }, null, 2)}\n`,
    );
    expect(Object.keys(JSON.parse(text) as object)).toEqual([
      "name",
      "scripts",
      "dependencies",
      "trustedDependencies",
      "overrides",
    ]);
  });

  it("[RELEASE-011] packageJsonWithOverride refuses a package.json with a repeated key", () => {
    expect(() =>
      packageJsonWithOverride(
        '{"dependencies":{"a":"1"},"dependencies":{"b":"2"}}',
        SPEC,
      ),
    ).toThrow(
      new Error('package.json is not valid JSON: duplicate key "dependencies"'),
    );
  });

  it("[RELEASE-012] packageJsonWithOverride rejects a spec that isn't github:<owner>/<name>#<ref>", () => {
    expect(() =>
      packageJsonWithOverride('{"name":"x"}', "github:o/r#a b"),
    ).toThrow(
      new Error(
        `the override must be github:<owner>/<name>#<ref>, got ${escapeForLog("github:o/r#a b")}`,
      ),
    );
  });
});

describe("assertLocked", () => {
  const ROOT_WS = `{"":{"dependencies":{"@goodmustache/sf2e-schema":"github:o/r#v0.2.0"}}}`;
  const ENTRY = (
    res: string,
    label = "o-r-3833801",
    integrity = ',"sha512-x"',
  ) => `["@goodmustache/sf2e-schema@${res}",{},"${label}"${integrity}]`;
  const PACKAGES = `{"@goodmustache/sf2e-schema":${ENTRY("github:o/r#3833801")},}`;
  const lock = (workspaces = ROOT_WS, packages = PACKAGES) =>
    `{"lockfileVersion":1,"workspaces":${workspaces},"packages":${packages},}`;
  const VALID = lock();
  const O = { repo: "o/r", object: PIN_OBJECT };
  const resolves = (res: string, tail: string) =>
    `bun.lock resolves @goodmustache/sf2e-schema from ${escapeForLog(res)}, ${tail}`;

  it("[RELEASE-012] a patchedDependencies that names another package passes", () => {
    const other = `${VALID.slice(0, -2)},"patchedDependencies":{"left-pad@1.0.0":"patches/x.patch"}}`;
    expect(() => assertLocked(other, O)).not.toThrow();
  });

  it("[RELEASE-012] the valid lock is the one with trailing commas", () => {
    expect(VALID).toBe(
      `{"lockfileVersion":1,"workspaces":{"":{"dependencies":{"@goodmustache/sf2e-schema":"github:o/r#v0.2.0"}}},"packages":{"@goodmustache/sf2e-schema":["@goodmustache/sf2e-schema@github:o/r#3833801",{},"o-r-3833801","sha512-x"],},}`,
    );
  });

  it("[RELEASE-012] passes for a short name that is a prefix of the object, in any case", () => {
    expect(() => assertLocked(VALID, O)).not.toThrow();
    expect(() =>
      assertLocked(VALID, { repo: "O/R", object: PIN_OBJECT.toUpperCase() }),
    ).not.toThrow();
    const upper = lock(
      ROOT_WS,
      `{"@goodmustache/sf2e-schema":${ENTRY("github:O/R#3833801CA9", "o-r-3833801CA9")}}`,
    );
    expect(() => assertLocked(upper, O)).not.toThrow();
    const lowered = lock(
      ROOT_WS,
      `{"@goodmustache/sf2e-schema":${ENTRY("github:O/R#3833801CA9", "o-r-3833801ca9")}}`,
    );
    expect(() => assertLocked(lowered, O)).toThrow(
      `as ${escapeForLog("o-r-3833801ca9")}, not o-r-3833801CA9`,
    );
  });

  it("[RELEASE-012] the committed bun.lock locks the schema by a short object name", () => {
    expect(LOCKED).toMatch(/^[0-9a-f]{7}$/);
    expect(() =>
      assertLocked(realLock, { repo: SCHEMA, object: LOCKED_PIN_OBJECT }),
    ).not.toThrow();
  });

  it("[RELEASE-012] rejects a lock whose first packages block, the one Bun installs from, hides behind a genuine second", () => {
    const evil = `{"@goodmustache/sf2e-schema":${ENTRY("github:evil/x#deadbee")}}`;
    const genuine = `{"@goodmustache/sf2e-schema":${ENTRY("github:o/r#3833801")}}`;
    const poc = `{"lockfileVersion":1,"workspaces":${ROOT_WS},"packages":${evil},"packages":${genuine},}`;
    expect(() => JSON.parse(poc.replace(",}", "}"))).not.toThrow();
    expect(() => assertLocked(poc, O)).toThrow(
      new Error('bun.lock is not valid JSON: duplicate key "packages"'),
    );
  });

  it("[RELEASE-012] parseBunLock keeps commas and brackets inside strings", () => {
    expect(parseBunLock('{"a,}":["x,]",],"b\\",}":1,}')).toEqual({
      "a,}": ["x,]"],
      'b",}': 1,
    });
    const withKey = lock(
      ROOT_WS,
      `{"a,}":["x"],"@goodmustache/sf2e-schema":${ENTRY("github:o/r#3833801")},}`,
    );
    expect(() => assertLocked(withKey, O)).not.toThrow();
  });

  let parseError = "";
  try {
    JSON.parse("{");
  } catch (e) {
    parseError = (e as Error).message;
  }
  const OTHER_WS = (group: string) =>
    `"packages/x":{"${group}":{"@goodmustache/sf2e-schema":"github:o/r#v0.2.0"}}`;

  it.each([
    [
      "text that isn't JSON (1)",
      "{",
      O,
      `bun.lock is not valid JSON: ${escapeForLog(parseError)}`,
    ],
    [
      "a second top-level packages (1)",
      `${VALID.slice(0, -2)},"packages":${PACKAGES}}`,
      O,
      'bun.lock is not valid JSON: duplicate key "packages"',
    ],
    [
      "a dependency listed twice in one workspace (1)",
      lock(
        `{"":{"dependencies":{"@goodmustache/sf2e-schema":"github:o/r#v0.2.0","@goodmustache/sf2e-schema":"github:x/r#v0.2.0"}}}`,
      ),
      O,
      `bun.lock is not valid JSON: duplicate key ${escapeForLog("@goodmustache/sf2e-schema")}`,
    ],
    [
      "no workspace listing the schema (2)",
      lock(`{"":{"dependencies":{}}}`),
      O,
      "bun.lock lists @goodmustache/sf2e-schema 0 times in its workspaces",
    ],
    [
      "a second workspace listing the schema (2)",
      lock(
        `{"":{"dependencies":{"@goodmustache/sf2e-schema":"x"}},${OTHER_WS("devDependencies")}}`,
      ),
      O,
      "bun.lock lists @goodmustache/sf2e-schema 2 times in its workspaces",
    ],
    [
      "the root listing the schema in two groups (2)",
      lock(
        `{"":{"dependencies":{"@goodmustache/sf2e-schema":"x"},"peerDependencies":{"@goodmustache/sf2e-schema":"x"}}}`,
      ),
      O,
      "bun.lock lists @goodmustache/sf2e-schema 2 times in its workspaces",
    ],
    [
      "the schema under packages/x only (3)",
      lock(`{"":{},${OTHER_WS("optionalDependencies")}}`),
      O,
      `bun.lock lists @goodmustache/sf2e-schema in ${escapeForLog("packages/x")}, not the root package`,
    ],
    [
      "a second entry keyed a/@goodmustache/sf2e-schema (4)",
      lock(
        ROOT_WS,
        `{"@goodmustache/sf2e-schema":${ENTRY("github:o/r#3833801")},"a/@goodmustache/sf2e-schema":${ENTRY("github:o/r#3833801")}}`,
      ),
      O,
      `bun.lock packages must have one @goodmustache/sf2e-schema entry, keyed @goodmustache/sf2e-schema; found ${escapeForLog("@goodmustache/sf2e-schema")}, ${escapeForLog("a/@goodmustache/sf2e-schema")}`,
    ],
    [
      "the one entry under another key (4)",
      lock(ROOT_WS, `{"x":${ENTRY("github:o/r#3833801")}}`),
      O,
      `bun.lock packages must have one @goodmustache/sf2e-schema entry, keyed @goodmustache/sf2e-schema; found ${escapeForLog("x")}`,
    ],
    [
      "no entry (4)",
      lock(ROOT_WS, "{}"),
      O,
      "bun.lock packages must have one @goodmustache/sf2e-schema entry, keyed @goodmustache/sf2e-schema; found none",
    ],
    [
      "a registry version (5)",
      lock(ROOT_WS, `{"@goodmustache/sf2e-schema":${ENTRY("1.0.0")}}`),
      O,
      resolves("1.0.0", "which isn't a GitHub object"),
    ],
    [
      "a short name under 7 hex digits (5)",
      lock(
        ROOT_WS,
        `{"@goodmustache/sf2e-schema":${ENTRY("github:o/r#383380")}}`,
      ),
      O,
      resolves("github:o/r#383380", "which isn't a GitHub object"),
    ],
    [
      "another object (6)",
      lock(
        ROOT_WS,
        `{"@goodmustache/sf2e-schema":${ENTRY("github:o/r#3833802")}}`,
      ),
      O,
      resolves("github:o/r#3833802", `not o/r@${PIN_OBJECT}`),
    ],
    [
      "another repository (6)",
      lock(
        ROOT_WS,
        `{"@goodmustache/sf2e-schema":${ENTRY("github:x/r#3833801")}}`,
      ),
      O,
      resolves("github:x/r#3833801", `not o/r@${PIN_OBJECT}`),
    ],
    [
      "a cache label of another commit (7)",
      lock(
        ROOT_WS,
        `{"@goodmustache/sf2e-schema":${ENTRY("github:o/r#3833801", "o-r-530e1a3")}}`,
      ),
      O,
      `bun.lock records @goodmustache/sf2e-schema's cache as ${escapeForLog("o-r-530e1a3")}, not o-r-3833801`,
    ],
    [
      "a cache label of another repository (7)",
      lock(
        ROOT_WS,
        `{"@goodmustache/sf2e-schema":${ENTRY("github:o/r#3833801", "x-y-3833801")}}`,
      ),
      O,
      `bun.lock records @goodmustache/sf2e-schema's cache as ${escapeForLog("x-y-3833801")}, not o-r-3833801`,
    ],
    [
      "a missing cache label (7)",
      lock(
        ROOT_WS,
        `{"@goodmustache/sf2e-schema":["@goodmustache/sf2e-schema@github:o/r#3833801",{}]}`,
      ),
      O,
      `bun.lock records @goodmustache/sf2e-schema's cache as ${escapeForLog("undefined")}, not o-r-3833801`,
    ],
    [
      "a missing integrity (8)",
      lock(
        ROOT_WS,
        `{"@goodmustache/sf2e-schema":${ENTRY("github:o/r#3833801", "o-r-3833801", "")}}`,
      ),
      O,
      "bun.lock has no sha512 integrity for @goodmustache/sf2e-schema",
    ],
    [
      "a non-sha512 integrity (8)",
      lock(
        ROOT_WS,
        `{"@goodmustache/sf2e-schema":${ENTRY("github:o/r#3833801", "o-r-3833801", ',"md5-x"')}}`,
      ),
      O,
      "bun.lock has no sha512 integrity for @goodmustache/sf2e-schema",
    ],
    [
      "an integrity with an empty body (8)",
      lock(
        ROOT_WS,
        `{"@goodmustache/sf2e-schema":${ENTRY("github:o/r#3833801", "o-r-3833801", ',"sha512-"')}}`,
      ),
      O,
      "bun.lock has no sha512 integrity for @goodmustache/sf2e-schema",
    ],
    [
      "an integrity that is not base64 (8)",
      lock(
        ROOT_WS,
        `{"@goodmustache/sf2e-schema":${ENTRY("github:o/r#3833801", "o-r-3833801", ',"sha512-!!"')}}`,
      ),
      O,
      "bun.lock has no sha512 integrity for @goodmustache/sf2e-schema",
    ],
    [
      "patchedDependencies naming the schema (after 8)",
      `${VALID.slice(0, -2)},"patchedDependencies":{"@goodmustache/sf2e-schema@github:o/r#3833801":"patches/x.patch"}}`,
      O,
      `bun.lock patches @goodmustache/sf2e-schema (${escapeForLog("@goodmustache/sf2e-schema@github:o/r#3833801")})`,
    ],
    [
      "a requested object the short name doesn't start (6)",
      VALID,
      { repo: "o/r", object: Q },
      resolves("github:o/r#3833801", `not o/r@${Q}`),
    ],
  ])("[RELEASE-012] fails for %s", (_name, text, expected, message) => {
    expect(() => assertLocked(text, expected)).toThrow(new Error(message));
  });
});

describe("upstream.mjs install", () => {
  interface Setup {
    gh: GhState;
    /** What the stub bun installs, and the lockfile it leaves (the committed one when absent). */
    installed: string;
    lock?: string;
    /** The installed package.json text, in place of one with `installed` as its version. */
    manifest?: string;
    /** The root package.json text, in place of the repository's. */
    packageJson?: string;
    /** Plant a bunfig.toml, .env and tsconfig files in the root. */
    plant?: boolean;
    env?: Record<string, string>;
    channel?: string;
    /** Plant a .npmrc with this text in the root. */
    npmrc?: string;
  }

  interface BunCall {
    argv: string[];
    config: string | undefined;
    exists: boolean;
    empty: boolean;
    /** Its env names, sorted, without the ones `UNRECORDED_ENV` leaves out and the `STUB_` ones. */
    env: string[];
    /** The `BUN_RUNTIME_VARIABLES` its caller set, which `writeBunStub` handed to the code as `STUB_<name>`. */
    runtime: string[];
  }

  // A stub bun that logs its argv, its --config= file, the names in its env and which Bun runtime variables it got
  // (writeBunStub hands those to the code as STUB_<name>),
  // then installs the schema's package.json and leaves the lockfile the test chose.
  const BUN = `const fs = require("node:fs");
const path = require("node:path");
const state = JSON.parse(fs.readFileSync(path.join(__dirname, "bun.json"), "utf8"));
const argv = process.argv.slice(2);
const config = argv.find((a) => a.startsWith("--config="))?.slice("--config=".length);
const exists = config !== undefined && fs.existsSync(config);
const saved = ${JSON.stringify(BUN_RUNTIME_VARIABLES.map((v) => `STUB_${v}`))};
const env = Object.keys(process.env).filter((k) => !${JSON.stringify(UNRECORDED_ENV)}.includes(k) && !saved.includes(k)).sort();
const runtime = saved.filter((k) => k in process.env).map((k) => k.slice("STUB_".length));
fs.appendFileSync(path.join(__dirname, "bun.log"), JSON.stringify({ argv, config, exists, empty: exists && fs.readFileSync(config, "utf8") === "", env, runtime }) + "\\n");
const dir = path.join(process.cwd(), "node_modules", "@goodmustache", "sf2e-schema");
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, "package.json"), state.manifest ?? JSON.stringify({ name: "@goodmustache/sf2e-schema", version: state.installed }));
if (state.lock !== undefined) fs.writeFileSync("bun.lock", state.lock);
`;

  const repoPackageJson = committedPackageJson(repoRoot);
  const HOME = tempDir("home-");

  /** Writes the stub gh and bun into a new directory, with what the stub bun installs. */
  function stubs(
    s: Pick<Setup, "gh" | "installed" | "manifest" | "lock">,
  ): string {
    const stub = tempDir("stub-");
    writeGhStub(stub, s.gh);
    writeBunStub(stub, "bun", BUN);
    writeFileSync(
      join(stub, "bun.json"),
      JSON.stringify({
        installed: s.installed,
        manifest: s.manifest,
        lock: s.lock,
      }),
    );
    return stub;
  }

  function bunCalls(stub: string): BunCall[] {
    const log = join(stub, "bun.log");
    return existsSync(log)
      ? readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l) as BunCall)
      : [];
  }

  /**
   * Runs upstream.mjs install in a new root, as an untrusted-tree Bun run, with a BUN_OPTIONS whose preload appends
   * a line to `marker`, and a BUN_INSPECT_PRELOAD that appends a line to `inspectMarker`, each time a Bun starts with it.
   */
  function install(s: Setup) {
    const stub = stubs(s);
    const root = tempDir("root-");
    const temp = tempDir("temp-");
    if (s.npmrc !== undefined) writeFileSync(join(root, ".npmrc"), s.npmrc);
    writeFileSync(join(root, "package.json"), s.packageJson ?? repoPackageJson);
    writeFileSync(join(root, "bun.lock"), realLock);
    if (s.plant) plantBunConfig(root);
    const marker = join(temp, "marker");
    const preload = join(temp, "p.js");
    writeFileSync(
      preload,
      `require("node:fs").appendFileSync(${JSON.stringify(marker)}, "ran\\n");\n`,
    );
    const inspectMarker = join(temp, "inspect-marker");
    const inspectPreload = join(temp, "inspect.js");
    writeFileSync(
      inspectPreload,
      `require("node:fs").appendFileSync(${JSON.stringify(inspectMarker)}, "ran\\n");\n`,
    );
    const empty = join(temp, "empty.toml");
    writeFileSync(empty, "");
    const githubEnv = join(temp, "env");
    writeFileSync(githubEnv, "EARLIER=1\n");
    const out = join(temp, "upstreams.json");
    const r = spawnSync(
      process.execPath,
      [
        "--no-env-file",
        `--config=${empty}`,
        `--tsconfig-override=${empty}`,
        script,
        "install",
        "--channel",
        s.channel ?? "semver",
        "--out",
        out,
      ],
      {
        cwd: root,
        encoding: "utf8",
        env: testEnv({
          PATH: `${stub}${delimiter}${process.env["PATH"]}`,
          HOME,
          GH_TOKEN: "t",
          GITHUB_TOKEN: "t",
          SECRET: "s",
          NODE_OPTIONS: "--max-old-space-size=1",
          GITHUB_ENV: githubEnv,
          DO_NOT_TRACK: undefined,
          BUN_OPTIONS: `--preload ${preload}`,
          BUN_INSPECT_PRELOAD: inspectPreload,
          ...s.env,
        }),
      },
    );
    return {
      ...r,
      root,
      bun: bunCalls(stub),
      gh: ghCalls(stub),
      ghEnvs: ghEnvs(stub),
      out: existsSync(out)
        ? (JSON.parse(readFileSync(out, "utf8")) as unknown)
        : undefined,
      githubEnv: readFileSync(githubEnv, "utf8"),
      packageJson: readFileSync(join(root, "package.json"), "utf8"),
      marker: existsSync(marker) ? readFileSync(marker, "utf8") : "",
      inspectMarker: existsSync(inspectMarker)
        ? readFileSync(inspectMarker, "utf8")
        : "",
      planted: existsSync(join(root, "planted")),
    };
  }

  /** The pin that is an annotated tag whose object is `object` and whose commit is P. */
  const pinTag = (object = LOCKED_PIN_OBJECT): GhState => ({
    repos: {
      [SCHEMA]: {
        refs: { [`tags/${PIN_TAG}`]: { type: "tag", sha: object } },
        tags: { [object]: { type: "commit", sha: P } },
      },
    },
  });
  const ACTIONS = { GITHUB_ACTIONS: "true" };
  const COMMITTED = `@github:${SCHEMA}#${LOCKED}"`;
  /** The committed lockfile with the schema resolved from `repo` at the short name `hex`, and the cache label that goes with it. */
  function lockFor(repo: string, hex: string): string {
    expect(realLock.split(COMMITTED)).toHaveLength(2);
    const label = `${repo.replace("/", "-")}-${hex}`.toLowerCase();
    return realLock
      .replace(COMMITTED, `@github:${repo}#${hex}"`)
      .replace(
        `"${SCHEMA.replace("/", "-").replace("@", "")}-${LOCKED}"`,
        `"${label}"`,
      );
  }

  /**
   * The one bun call: an isolated install with `--no-env-file` and an empty external config (`bun install` has no
   * `--tsconfig-override`), without BUN_OPTIONS, the BUN_INSPECT variables or tokens. Each marker has only the line
   * of upstream.mjs's own Bun.
   */
  function expectCleanInstall(
    r: ReturnType<typeof install>,
    frozen: boolean,
    names = ["HOME", "PATH"],
  ) {
    expect(r.bun).toHaveLength(1);
    const call = r.bun[0]!;
    const f = call.config ?? "";
    expect(call.argv).toEqual([
      "--no-env-file",
      `--config=${f}`,
      "install",
      "--linker",
      "isolated",
      ...(frozen ? ["--frozen-lockfile"] : []),
    ]);
    expect(f.startsWith(sep)).toBe(true);
    expect(f.startsWith(r.root + sep)).toBe(false);
    expect(f.startsWith(repoRoot + sep)).toBe(false);
    expect(call.exists).toBe(true);
    expect(call.empty).toBe(true);
    expect(existsSync(f)).toBe(false);
    expect(call.env).toEqual(names);
    expect(call.runtime).toEqual([]);
    expect(r.marker).toBe("ran\n");
    expect(r.inspectMarker).toBe("ran\n");
  }

  it("[RELEASE-012] semver at the pin installs frozen from an empty external config without BUN_OPTIONS, BUN_INSPECT variables or tokens", () => {
    const r = install({ gh: pinTag(), installed: PIN_VERSION });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(`sf2e-schema: ${SCHEMA}@${PIN_TAG} (${P})\n`);
    expectCleanInstall(r, true);
    expect(r.out).toEqual({
      "sf2e-schema": { repo: SCHEMA, ref: PIN_TAG, commit: P },
    });
    expect(r.githubEnv).toBe(
      `EARLIER=1\nEXPECTED_SCHEMA_VERSION=${PIN_VERSION}\n`,
    );
    expect(r.packageJson).toBe(repoPackageJson);
  });

  it("[RELEASE-012] with a bunfig.toml, .env and tsconfig.json planted in the root, bun still gets only the external config", () => {
    const r = install({ gh: pinTag(), installed: PIN_VERSION, plant: true });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expectCleanInstall(r, true);
    expect(r.planted).toBe(false);
  });

  it.each([
    [
      "set",
      { BUN_INSTALL: tempDir("bun-install-") },
      ["BUN_INSTALL", "HOME", "PATH"],
    ],
    ["unset", {}, ["HOME", "PATH"]],
  ])(
    "[RELEASE-010] with BUN_INSTALL %s, bun gets exactly PATH, HOME and BUN_INSTALL when set, and no token or Bun runtime variable",
    (_name, extra, names) => {
      const r = install({ gh: pinTag(), installed: PIN_VERSION, env: extra });
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
      expectCleanInstall(r, true, names);
    },
  );

  it.each([
    ["set", { DO_NOT_TRACK: "1" }, ["DO_NOT_TRACK", "HOME", "PATH"]],
    ["unset", {}, ["HOME", "PATH"]],
  ])(
    "[RELEASE-010] with DO_NOT_TRACK %s, bun gets DO_NOT_TRACK only when set",
    (_name, extra, names) => {
      const r = install({ gh: pinTag(), installed: PIN_VERSION, env: extra });
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
      expectCleanInstall(r, true, names);
    },
  );

  it.each([[SCHEMA], ["GoodMustache/SF2E-Schema"]])(
    "[RELEASE-010] with SF2E_SCHEMA_REPO %s and the pin's tag, gh gets exactly PATH, HOME and GH_TOKEN from main",
    (repo) => {
      const r = install({
        gh: pinTag(),
        installed: PIN_VERSION,
        env: { SF2E_SCHEMA_REPO: repo, SF2E_SCHEMA_VERSION: PIN_TAG },
      });
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
      expect(r.ghEnvs.length).toBeGreaterThan(0);
      expect(r.ghEnvs).toEqual(
        r.ghEnvs.map(() => ["GH_TOKEN", "HOME", "PATH"]),
      );
    },
  );

  it("[RELEASE-014] also gives bun and gh each the proxy and CA variables its tool reads, and gh its host variables, when set", () => {
    const r = install({
      gh: pinTag(),
      installed: PIN_VERSION,
      env: NETWORK_TEST_ENV,
    });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expectCleanInstall(
      r,
      true,
      ["HOME", "PATH", ...networkNames("bun")].sort(),
    );
    expect(r.ghEnvs.length).toBeGreaterThan(0);
    expect(r.ghEnvs).toEqual(
      r.ghEnvs.map(() =>
        ["GH_TOKEN", "HOME", "PATH", ...networkNames("gh")].sort(),
      ),
    );
  });

  it("[RELEASE-014] install called directly also gives gh and bun the network variables each reads of its env", () => {
    const stub = stubs({ gh: pinTag(), installed: PIN_VERSION });
    const root = tempDir("root-");
    const out = join(tempDir("temp-"), "upstreams.json");
    writeFileSync(join(root, "package.json"), repoPackageJson);
    writeFileSync(join(root, "bun.lock"), realLock);
    const env = testEnv({
      PATH: `${stub}${delimiter}/usr/bin${delimiter}/bin`,
      HOME,
      GH_TOKEN: "t",
      DO_NOT_TRACK: undefined,
      ...NETWORK_TEST_ENV,
    });
    const code = `import { install } from ${JSON.stringify(pathToFileURL(script).href)};
const [env, root, out] = JSON.parse(process.argv[1]);
try { process.stdout.write(JSON.stringify(install({ channel: "semver", env, root, out }))); }
catch (e) { process.stderr.write(e.message); process.exit(1); }`;
    const r = spawnSync(
      process.execPath,
      ["--no-env-file", "-e", code, JSON.stringify([env, root, out])],
      { encoding: "utf8", env: testEnv() },
    );
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(ghEnvs(stub)).toEqual(
      ghEnvs(stub).map(() =>
        ["GH_TOKEN", "HOME", "PATH", ...networkNames("gh")].sort(),
      ),
    );
    expect(ghEnvs(stub).length).toBeGreaterThan(0);
    expect(bunCalls(stub).map((c) => c.env)).toEqual([
      ["HOME", "PATH", ...networkNames("bun")].sort(),
    ]);
  });

  it("[RELEASE-010] install runs gh and bun with the env it is given, not this process's", () => {
    const given = stubs({ gh: pinTag(), installed: PIN_VERSION });
    const own = tempDir("stub-");
    const root = tempDir("root-");
    const out = join(tempDir("temp-"), "upstreams.json");
    writeGhStub(own, { repos: {} });
    writeFileSync(join(root, "package.json"), repoPackageJson);
    writeFileSync(join(root, "bun.lock"), realLock);
    const env = testEnv({
      PATH: `${given}${delimiter}/usr/bin${delimiter}/bin`,
      GH_TOKEN: "t",
    });
    const code = `import { install } from ${JSON.stringify(pathToFileURL(script).href)};
const [env, root, out] = JSON.parse(process.argv[1]);
try { process.stdout.write(JSON.stringify(install({ channel: "semver", env, root, out }))); }
catch (e) { process.stderr.write(e.message); process.exit(1); }`;
    const r = spawnSync(
      process.execPath,
      ["--no-env-file", "-e", code, JSON.stringify([env, root, out])],
      {
        encoding: "utf8",
        env: testEnv({ PATH: own, GH_TOKEN: "t" }),
      },
    );
    expect(r.stderr).toBe("");
    expect(JSON.parse(r.stdout)).toEqual({
      upstream: { repo: SCHEMA, ref: PIN_TAG, commit: P },
      version: PIN_VERSION,
    });
    expect(ghCalls(given).map((c) => c[1])).toEqual([
      `repos/${SCHEMA}/git/ref/tags/${PIN_TAG}`,
      `repos/${SCHEMA}/git/tags/${LOCKED_PIN_OBJECT}`,
    ]);
    expect(ghCalls(own)).toEqual([]);
    expect(bunCalls(given)).toHaveLength(1);
  });

  it("[RELEASE-009] quotes a system error's message", () => {
    const githubEnv = join(tempDir("temp-"), "no\n::error::x", "env");
    let message = "";
    try {
      appendFileSync(githubEnv, "");
    } catch (e) {
      message = (e as Error).message;
    }
    const r = install({
      gh: pinTag(),
      installed: PIN_VERSION,
      env: { GITHUB_ENV: githubEnv },
    });
    expect(r.stderr).toBe(`upstream: ${escapeForLog(message)}\n`);
    expect(r.status).toBe(1);
  });

  it("[RELEASE-012] a lock with the wrong object fails after install", () => {
    const r = install({ gh: pinTag(Q), installed: PIN_VERSION });
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(
      `upstream: bun.lock resolves @goodmustache/sf2e-schema from ${escapeForLog(`github:${SCHEMA}#${LOCKED}`)}, not ${SCHEMA}@${Q}\n`,
    );
    expect(r.bun).toHaveLength(1);
    expect(r.out).toBeUndefined();
    expect(r.githubEnv).toBe("EARLIER=1\n");
  });

  it("[RELEASE-012] fails when the installed version isn't the tag's", () => {
    const r = install({ gh: pinTag(), installed: "9.9.9" });
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(
      `upstream: installed @goodmustache/sf2e-schema is "9.9.9", expected ${PIN_VERSION}\n`,
    );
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
    const r = install({ gh: pinTag(), installed: PIN_VERSION, manifest });
    expect(r.stderr).toBe(
      `upstream: installed @goodmustache/sf2e-schema package.json is not valid JSON: ${escapeForLog(parseError)}\n`,
    );
    expect(r.status).toBe(1);
    expect(r.out).toBeUndefined();
  });

  it.each(["null", '{"version":["0.2.0"]}'])(
    "[RELEASE-012] fails when the installed package.json is %s",
    (manifest) => {
      const r = install({ gh: pinTag(), installed: PIN_VERSION, manifest });
      expect(r.stderr).toBe(
        `upstream: installed @goodmustache/sf2e-schema package.json has no version string\n`,
      );
      expect(r.status).toBe(1);
      expect(r.out).toBeUndefined();
    },
  );

  it.each([
    [
      "a semver version",
      "semver",
      { SF2E_SCHEMA_VERSION: "v0.1.0" },
      `${SCHEMA}@v0.1.0`,
    ],
    [
      "a semver repository",
      "semver",
      { SF2E_SCHEMA_REPO: "fork/sf2e-schema" },
      `fork/sf2e-schema@${PIN_TAG}`,
    ],
    ["delta", "delta", {}, `${SCHEMA}@delta`],
    [
      "GITHUB_ACTIONS other than true",
      "delta",
      { GITHUB_ACTIONS: "1" },
      `${SCHEMA}@delta`,
    ],
  ])(
    "[RELEASE-012] refuses an override outside Actions (%s) before writing anything",
    (_name, channel, env, request) => {
      const r = install({
        gh: { repos: {} },
        installed: PIN_VERSION,
        channel,
        env,
      });
      expect(r.status).toBe(1);
      expect(r.stderr).toBe(
        `upstream: installing ${request} overrides the @goodmustache/sf2e-schema pin, which is only done in GitHub Actions\n`,
      );
      expect(r.gh).toEqual([]);
      expect(r.bun).toEqual([]);
      expect(r.packageJson).toBe(repoPackageJson);
      expect(r.out).toBeUndefined();
      expect(r.githubEnv).toBe("EARLIER=1\n");
    },
  );

  it("[RELEASE-012] a semver override in Actions installs the requested tag's commit", () => {
    const FORK = "Fork/SF2E-schema";
    const gh = {
      repos: {
        "fork/sf2e-schema": {
          refs: { "tags/v0.1.0": { type: "tag", sha: T } },
          tags: { [T]: { type: "commit", sha: Q } },
        },
      },
    };
    const env = {
      ...ACTIONS,
      SF2E_SCHEMA_REPO: FORK,
      SF2E_SCHEMA_VERSION: "v0.1.0",
    };
    const r = install({
      gh,
      installed: "0.1.0",
      lock: lockFor("fork/sf2e-schema", Q.slice(0, 7)),
      env,
    });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(`sf2e-schema: ${FORK}@v0.1.0 (${Q})\n`);
    expectCleanInstall(r, false);
    expect(r.packageJson).toBe(
      packageJsonWithOverride(repoPackageJson, `github:${FORK}#${Q}`),
    );
    expect(r.out).toEqual({
      "sf2e-schema": { repo: FORK, ref: "v0.1.0", commit: Q },
    });
    expect(r.githubEnv).toBe("EARLIER=1\nEXPECTED_SCHEMA_VERSION=0.1.0\n");
  });

  it("[RELEASE-012] an override that bun doesn't lock fails", () => {
    const gh = {
      repos: {
        [SCHEMA]: { refs: { "tags/v0.1.0": { type: "commit", sha: Q } } },
      },
    };
    const r = install({
      gh,
      installed: "0.1.0",
      env: { ...ACTIONS, SF2E_SCHEMA_VERSION: "v0.1.0" },
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(
      `upstream: bun.lock resolves @goodmustache/sf2e-schema from ${escapeForLog(`github:${SCHEMA}#${LOCKED}`)}, not ${SCHEMA}@${Q}\n`,
    );
    expect(r.out).toBeUndefined();
  });

  it("[RELEASE-012] delta writes the override and installs unfrozen", () => {
    const gh = { repos: { [SCHEMA]: deltaRepo() } };
    const lock = lockFor(SCHEMA, D.slice(0, 7));
    const ok = install({
      gh,
      installed: "0.3.0",
      lock,
      channel: "delta",
      env: { ...ACTIONS, SF2E_SCHEMA_VERSION: "v9.9.9" },
    });
    expect(ok.stderr).toBe("");
    expect(ok.status).toBe(0);
    expect(ok.stdout).toBe(`sf2e-schema: ${SCHEMA}@delta (${D})\n`);
    expectCleanInstall(ok, false);
    expect(
      (JSON.parse(ok.packageJson) as { overrides: unknown }).overrides,
    ).toEqual({ "@goodmustache/sf2e-schema": `github:${SCHEMA}#${D}` });
    expect(ok.packageJson).toBe(
      packageJsonWithOverride(repoPackageJson, `github:${SCHEMA}#${D}`),
    );
    expect(ok.out).toEqual({
      "sf2e-schema": { repo: SCHEMA, ref: "delta", commit: D },
    });
    expect(ok.githubEnv).toBe("EARLIER=1\nEXPECTED_SCHEMA_VERSION=0.3.0\n");

    const wrong = install({
      gh,
      installed: "0.0.1",
      lock,
      channel: "delta",
      env: ACTIONS,
    });
    expect(wrong.status).toBe(1);
    expect(wrong.githubEnv).toBe("EARLIER=1\n");
  });

  it("[RELEASE-012] refuses a package.json that already has overrides, before any gh call", () => {
    const packageJson = `${JSON.stringify({ ...(JSON.parse(repoPackageJson) as object), overrides: { foo: "1.0.0" } }, null, 2)}\n`;
    const r = install({
      gh: { repos: { [SCHEMA]: deltaRepo() } },
      installed: "0.3.0",
      channel: "delta",
      env: ACTIONS,
      packageJson,
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(
      "upstream: package.json already has overrides, so the schema override can't be added\n",
    );
    expect(r.gh).toEqual([]);
    expect(r.bun).toEqual([]);
    expect(r.packageJson).toBe(packageJson);
    expect(r.out).toBeUndefined();
    expect(r.githubEnv).toBe("EARLIER=1\n");
  });

  it("[RELEASE-011] refuses a package.json with a repeated dependencies, before any gh call", () => {
    const pkg = JSON.parse(repoPackageJson) as { dependencies: object };
    const packageJson = `{"dependencies":{"@goodmustache/sf2e-schema":"github:evil/x#v0.2.0"},${JSON.stringify(pkg).slice(1)}`;
    const r = install({ gh: pinTag(), installed: PIN_VERSION, packageJson });
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(
      'upstream: package.json is not valid JSON: duplicate key "dependencies"\n',
    );
    expect(r.gh).toEqual([]);
    expect(r.bun).toEqual([]);
    expect(r.out).toBeUndefined();
  });

  it("[RELEASE-012] a tree with both overrides and a .npmrc is refused for its overrides first", () => {
    const packageJson = `${JSON.stringify({ ...(JSON.parse(repoPackageJson) as object), overrides: { foo: "1.0.0" } }, null, 2)}\n`;
    const r = install({
      gh: { repos: {} },
      installed: "0.3.0",
      channel: "delta",
      env: ACTIONS,
      packageJson,
      npmrc: "registry=http://127.0.0.1:1/\n",
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(
      "upstream: package.json already has overrides, so the schema override can't be added\n",
    );
    expect(r.bun).toEqual([]);
  });

  const NPMRC = "registry=http://127.0.0.1:1/\n";
  const withNpmrc = (s: Setup) => install({ ...s, npmrc: NPMRC });
  const npmrcMessage = () =>
    `upstream: the tree has a ".npmrc", which an unfrozen install would read, so the schema override is refused\n`;

  it.each([
    ["a semver override", "semver", { SF2E_SCHEMA_VERSION: "v0.1.0" }],
    ["delta", "delta", {}],
  ])(
    "[RELEASE-012] %s refuses a tree with a .npmrc before any gh call, rewrite or bun",
    (_name, channel, extra) => {
      const r = withNpmrc({
        gh: { repos: {} },
        installed: PIN_VERSION,
        channel,
        env: { ...ACTIONS, ...extra },
      });
      expect(r.status).toBe(1);
      expect(r.stderr).toBe(npmrcMessage());
      expect(r.gh).toEqual([]);
      expect(r.bun).toEqual([]);
      expect(r.packageJson).toBe(repoPackageJson);
      expect(r.out).toBeUndefined();
      expect(r.githubEnv).toBe("EARLIER=1\n");
    },
  );

  it("[RELEASE-012] a pin install is frozen and still runs with a .npmrc present", () => {
    const r = withNpmrc({ gh: pinTag(), installed: PIN_VERSION });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expectCleanInstall(r, true);
  });

  it.each([
    ["a pin install", "semver", {}],
    ["an override install", "delta", ACTIONS],
  ])(
    "[RELEASE-012] %s refuses a package.json that patches the schema before any gh call",
    (_name, channel, env) => {
      const pkg = JSON.parse(repoPackageJson) as object;
      const packageJson = `${JSON.stringify({ ...pkg, patchedDependencies: { [`@goodmustache/sf2e-schema@${PIN_VERSION}`]: "patches/x.patch" } }, null, 2)}\n`;
      const r = install({
        gh: pinTag(),
        installed: PIN_VERSION,
        channel,
        env,
        packageJson,
      });
      expect(r.status).toBe(1);
      expect(r.stderr).toBe(
        "upstream: package.json patches @goodmustache/sf2e-schema, which would change the installed files\n",
      );
      expect(r.gh).toEqual([]);
      expect(r.bun).toEqual([]);
      expect(r.packageJson).toBe(packageJson);
    },
  );

  it.each([
    [
      "the delta channel",
      () => ({
        gh: { repos: { [SCHEMA]: deltaRepo() } },
        installed: "0.3.0",
        channel: "delta" as const,
        env: {} as Record<string, string>,
      }),
    ],
    [
      "a version override",
      () => ({
        gh: pinTag(),
        installed: PIN_VERSION,
        env: { SF2E_SCHEMA_VERSION: "v0.1.0" },
      }),
    ],
  ])(
    "[RELEASE-012] the patch refusal comes before the Actions check on %s",
    (_name, scenario) => {
      const pkg = JSON.parse(repoPackageJson) as object;
      const packageJson = `${JSON.stringify({ ...pkg, patchedDependencies: { "@goodmustache/sf2e-schema": "patches/x.patch" } }, null, 2)}\n`;
      const r = install({ ...scenario(), packageJson });
      expect(r.status).toBe(1);
      expect(r.stderr).toBe(
        "upstream: package.json patches @goodmustache/sf2e-schema, which would change the installed files\n",
      );
      expect(r.gh).toEqual([]);
      expect(r.bun).toEqual([]);
    },
  );

  it("[RELEASE-012] the repository the pin names is recorded as written, without case folding", () => {
    const written = "GoodMustache/SF2E-Schema";
    const pkg = JSON.parse(repoPackageJson) as {
      dependencies: Record<string, string>;
    };
    pkg.dependencies["@goodmustache/sf2e-schema"] =
      `github:${written}#${PIN_TAG}`;
    const r = install({
      gh: pinTag(),
      installed: PIN_VERSION,
      packageJson: `${JSON.stringify(pkg, null, 2)}\n`,
    });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(`sf2e-schema: ${written}@${PIN_TAG} (${P})\n`);
    expect(r.out).toEqual({
      "sf2e-schema": { repo: written, ref: PIN_TAG, commit: P },
    });
  });

  it("[RELEASE-012] a package.json that patches another package installs", () => {
    const pkg = JSON.parse(repoPackageJson) as object;
    const packageJson = `${JSON.stringify({ ...pkg, patchedDependencies: { "left-pad@1.0.0": "patches/x.patch" } }, null, 2)}\n`;
    const r = install({ gh: pinTag(), installed: PIN_VERSION, packageJson });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  });

  it("[RELEASE-011] rejects a variable that isn't valid before any gh call, escaped", () => {
    const r = install({
      gh: { repos: {} },
      installed: PIN_VERSION,
      env: { ...ACTIONS, SF2E_SCHEMA_REPO: "o/r\n::error::x" },
    });
    expect(r.status).toBe(1);
    expect(r.gh).toEqual([]);
    expect(r.stderr).toBe(
      `upstream: SF2E_SCHEMA_REPO must be owner/name, got ${escapeForLog("o/r\n::error::x")}\n`,
    );
  });

  it.each([
    ["a missing --out", ["install", "--channel", "semver"]],
    ["an unknown channel", ["install", "--channel", "beta", "--out", "x"]],
    [
      "a channel with a control byte",
      ["install", "--channel", "a\nb", "--out", "x"],
    ],
    ["an unknown command", ["resolve", "--channel", "semver", "--out", "x"]],
  ])("[RELEASE-012] exits 1 on %s", (_name, args) => {
    const r = spawnSync(process.execPath, ["--no-env-file", script, ...args], {
      cwd: tempDir("cwd-"),
      encoding: "utf8",
      env: testEnv(),
    });
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toMatch(/^upstream: [^\n]*\n$/);
  });
});
