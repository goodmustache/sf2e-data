// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/release.md (RELEASE-017).
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { chooseSites } from "../scripts/pages.mjs";
import {
  liveRelease,
  orderProblem,
  type Release,
} from "../scripts/schema-order.mjs";
import { NETWORK_TEST_ENV, networkNames, testEnv } from "./helpers/env.ts";
import {
  ghCalls,
  ghEnvs,
  writeGhStub,
  type GhState,
  type StubAsset,
  type StubRelease,
  type StubRepo,
} from "./helpers/gh.ts";

// Tests here start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

const script = join(import.meta.dirname, "..", "scripts", "schema-order.mjs");
const SHA = "a".repeat(40);
const SCHEMA = "goodmustache/sf2e-schema";
const TELESCOPE = "goodmustache/telescope";
const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "schema-order-"));
  dirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const site: StubAsset = { id: 900, name: "site.tar.gz", state: "uploaded" };
const release = (over: Partial<Release> = {}): Release => ({
  tag_name: "v1.0.0",
  draft: false,
  prerelease: false,
  assets: [site],
  ...over,
});

describe("orderProblem [RELEASE-017]", () => {
  const tags = ["v0.9.0", "v0.12.1", "v0.10.0", "v0.12.0", "v0.11.3"];
  const problem = (ref: string, telescopeRef: string, released = tags) =>
    orderProblem({
      ref,
      telescope: { tag: "v2.3.4", ref: telescopeRef },
      tags: released,
    });
  const refused = (line: string, supported: string) =>
    `this version is built with schema ${line}, but telescope v2.3.4 supports only ${supported}`;

  it.each([
    ["telescope's line", "v0.11.0", "v0.11.3"],
    ["another patch of telescope's line", "v0.11.9", "v0.11.3"],
    ["the line before", "v0.10.0", "v0.11.3"],
    ["the line before, by number and not by text", "v0.9.0", "v0.10.0"],
  ])("[RELEASE-017] passes %s", (_name, ref, telescope) => {
    expect(problem(ref, telescope)).toBeUndefined();
  });

  it.each([
    ["one line newer", "v0.12.0", "v0.11.3", "0.12", "0.11 and 0.10"],
    ["two lines older", "v0.10.0", "v0.12.0", "0.10", "0.12 and 0.11"],
    [
      "a line that isn't released",
      "v0.13.0",
      "v0.12.0",
      "0.13",
      "0.12 and 0.11",
    ],
  ])("[RELEASE-017] refuses %s", (_name, ref, telescope, line, supported) => {
    expect(problem(ref, telescope)).toBe(refused(line, supported));
  });

  it("[RELEASE-017] the line before is the one released before, over a gap and a major version", () => {
    const released = ["v1.0.0", "v0.10.0", "v0.12.0"];
    expect(problem("v0.12.0", "v1.0.0", released)).toBeUndefined();
    expect(problem("v0.10.0", "v0.12.0", released)).toBeUndefined();
    expect(problem("v1.0.0", "v0.12.0", released)).toBe(
      refused("1.0", "0.12 and 0.10"),
    );
    expect(problem("v0.10.0", "v1.0.0", released)).toBe(
      refused("0.10", "1.0 and 0.12"),
    );
  });

  it("[RELEASE-017] tags that aren't vX.Y.Z are no released line", () => {
    const released = ["v0.10.0", "v0.12.0", "v0.11", "v0.11.0-rc.1", "0.11.0"];
    expect(problem("v0.10.0", "v0.12.0", released)).toBeUndefined();
  });

  it("[RELEASE-017] names one line when none was released before telescope's", () => {
    expect(problem("v0.10.0", "v0.9.0")).toBe(refused("0.10", "0.9"));
  });

  it("[RELEASE-017] passes any line without a telescope release", () => {
    expect(orderProblem({ ref: "v9.0.0", tags })).toBeUndefined();
  });
});

describe("liveRelease [RELEASE-017]", () => {
  // pages.mjs has the same rule for the Pages root, so each case feeds both.
  const live = (releases: Release[]): string | undefined => {
    const tag = liveRelease(releases)?.tag_name;
    const root = () => chooseSites({ releases }).root.tag;
    if (tag === undefined) expect(root).toThrow("no site to publish");
    else expect(root()).toBe(tag);
    return tag;
  };

  it("[RELEASE-017] is the highest version, in any order of the listing", () => {
    const releases = ["v0.9.0", "v0.10.1", "delta", "v0.10.0"].map((tag_name) =>
      release({ tag_name }),
    );
    expect(live(releases)).toBe("v0.10.1");
  });

  it.each<[string, Partial<Release>]>([
    ["a draft", { draft: true }],
    ["a prerelease", { prerelease: true }],
    ["a tag that isn't vX.Y.Z", { tag_name: "v2.0" }],
    ["no asset", { assets: [] }],
    ["a site that isn't uploaded", { assets: [{ ...site, state: "starter" }] }],
    ["only other assets", { assets: [{ ...site, name: "version.json" }] }],
    [
      "only a delta build's site",
      { assets: [{ ...site, name: `site-${SHA}-1-1.tar.gz` }] },
    ],
  ])("[RELEASE-017] skips a release with %s", (_name, over) => {
    const bad = release({ tag_name: "v2.0.0", ...over });
    expect(live([bad])).toBeUndefined();
    expect(live([bad, release()])).toBe("v1.0.0");
  });

  it.each<[string, Partial<Release>]>([
    ["a rebuilt site", { assets: [{ ...site, name: "site-7-1.tar.gz" }] }],
    ["draft and prerelease as text", { draft: "false", prerelease: "false" }],
  ])("[RELEASE-017] counts a release with %s", (_name, over) => {
    const good = release({ tag_name: "v2.0.0", ...over });
    expect(live([release(), good])).toBe("v2.0.0");
  });

  it("[RELEASE-017] refuses a published release whose tag_name isn't a string", () => {
    expect(() => liveRelease([release({ tag_name: 1 as never })])).toThrow(
      'a release\'s tag_name must be a string, got "1"',
    );
  });
});

const versionJson = (over: Record<string, unknown> = {}, ref = "v0.12.0") =>
  JSON.stringify({
    channel: "semver",
    version: "1.0.0",
    commit: SHA,
    upstreams: { "sf2e-schema": { repo: SCHEMA, ref, commit: SHA } },
    ...over,
  });

let nextId = 1;
/** A telescope release with a site, built with the schema `ref`. */
const telescopeRelease = (
  tag: string,
  ref: string,
  over: Partial<StubRelease> = {},
): StubRelease => ({
  id: nextId++,
  tag_name: tag,
  draft: false,
  prerelease: false,
  assets: [
    { ...site, id: nextId++ },
    {
      id: nextId++,
      name: "version.json",
      state: "uploaded",
      text: versionJson({}, ref),
    },
  ],
  ...over,
});
const schemaRepo = (...tags: string[]): StubRepo => ({
  refs: Object.fromEntries(
    tags.map((t) => [`tags/${t}`, { type: "commit", sha: SHA }]),
  ),
});
const LINES = schemaRepo("v0.12.0", "v0.9.0", "v0.11.0", "v0.10.0", "v0.13.0");

describe("schema-order.mjs check [RELEASE-017]", () => {
  interface Input {
    ref?: string;
    repo?: string;
    state?: GhState;
    rebuild?: string;
    /** The text of the upstreams file, in place of one with `repo` and `ref`. */
    upstreams?: string;
    args?: string[];
    env?: Record<string, string>;
  }
  function run(input: Input) {
    const dir = tempDir();
    writeGhStub(dir, input.state ?? { repos: {} });
    const file = join(dir, "upstreams.json");
    writeFileSync(
      file,
      input.upstreams ??
        JSON.stringify({
          "sf2e-schema": {
            repo: input.repo ?? SCHEMA,
            ref: input.ref ?? "v0.12.0",
            commit: SHA,
          },
        }),
    );
    const args = input.args ?? [
      "check",
      "--upstreams",
      file,
      "--rebuild",
      input.rebuild ?? "false",
    ];
    const r = spawnSync(process.execPath, ["--no-env-file", script, ...args], {
      cwd: dir,
      encoding: "utf8",
      env: testEnv({
        PATH: `${dir}${delimiter}${process.env["PATH"]}`,
        GH_TOKEN: "t",
        ...input.env,
      }),
    });
    return {
      status: r.status,
      stdout: r.stdout,
      stderr: r.stderr,
      calls: ghCalls(dir),
      envs: ghEnvs(dir),
      file,
    };
  }
  /** Telescope's releases, and the schema's released lines. */
  const state = (
    releases: StubRelease[],
    over: Partial<GhState> = {},
  ): GhState => ({
    repos: { [TELESCOPE]: { releases }, [SCHEMA]: LINES },
    ...over,
  });
  const passes = (r: ReturnType<typeof run>, stdout = "") =>
    expect({ status: r.status, stdout: r.stdout, stderr: r.stderr }).toEqual({
      status: 0,
      stdout,
      stderr: "",
    });
  const fails = (r: ReturnType<typeof run>, message: string) =>
    expect({ status: r.status, stdout: r.stdout, stderr: r.stderr }).toEqual({
      status: 1,
      stdout: "",
      stderr: `schema-order: ${message}\n`,
    });
  const noRelease = (repo = TELESCOPE) =>
    `::notice::${repo} has no semver release with a site, so any schema line may be released\n`;

  // The live release and the tags are on later pages than the first, which holds two items.
  const releases = [
    telescopeRelease("v0.1.0", "v0.10.0"),
    telescopeRelease("v0.2.0", "v0.11.0"),
    telescopeRelease("v0.10.0", "v0.12.0"),
    telescopeRelease("v0.9.0", "v0.9.0"),
  ];

  it.each(["v0.12.0", "v0.11.0"])(
    "[RELEASE-017] passes schema %s when telescope's highest release has 0.12",
    (ref) => passes(run({ ref, state: state(releases) })),
  );

  it.each([
    ["v0.13.0", "0.13"],
    ["v0.10.0", "0.10"],
  ])(
    "[RELEASE-017] refuses schema %s when telescope's highest release has 0.12",
    (ref, line) =>
      fails(
        run({ ref, state: state(releases) }),
        `this version is built with schema ${line}, but telescope v0.10.0 supports only 0.12 and 0.11`,
      ),
  );

  it("[RELEASE-017] takes the released lines from the schema repository telescope was built with", () => {
    const r = run({
      ref: "v0.10.0",
      repo: "fork/schema",
      state: {
        repos: {
          [TELESCOPE]: { releases },
          [SCHEMA]: LINES,
          "fork/schema": schemaRepo("v0.10.0", "v0.12.0"),
        },
      },
    });
    fails(
      r,
      "this version is built with schema 0.10, but telescope v0.10.0 supports only 0.12 and 0.11",
    );
  });

  it("[RELEASE-017] takes them from a fork's schema repository when telescope was built with it", () => {
    const upstreams = {
      "sf2e-schema": { repo: "fork/schema", ref: "v0.12.0", commit: SHA },
    };
    const text = versionJson({ upstreams });
    const r = run({
      ref: "v0.11.0",
      state: {
        repos: {
          [TELESCOPE]: {
            releases: [
              telescopeRelease("v1.0.0", "v0.12.0", {
                assets: [site, asset({ text })],
              }),
            ],
          },
          [SCHEMA]: LINES,
          "fork/schema": schemaRepo("v0.10.0", "v0.12.0"),
        },
      },
    });
    fails(
      r,
      "this version is built with schema 0.11, but telescope v1.0.0 supports only 0.12 and 0.10",
    );
  });

  it("[RELEASE-017] a rebuild passes with a notice and calls no gh", () => {
    const r = run({ ref: "v0.10.0", rebuild: "true", state: state(releases) });
    passes(r, "::notice::the release order is not checked on a rebuild\n");
    expect(r.calls).toEqual([]);
  });

  it.each<[string, StubRelease[]]>([
    ["no release", []],
    ["only a draft", [telescopeRelease("v1.0.0", "v0.9.0", { draft: true })]],
    [
      "only a prerelease",
      [telescopeRelease("v1.0.0", "v0.9.0", { prerelease: true })],
    ],
    [
      "only a release without a site",
      [telescopeRelease("v1.0.0", "v0.9.0", { assets: [] })],
    ],
    ["only delta", [telescopeRelease("delta", "delta")]],
  ])(
    "[RELEASE-017] any line passes with a notice when telescope has %s",
    (_name, rs) =>
      passes(run({ ref: "v0.13.0", state: state(rs) }), noRelease()),
  );

  it("[RELEASE-017] any line passes with a notice when telescope's repository is missing", () =>
    passes(run({ state: { repos: {} } }), noRelease()));

  it("[RELEASE-017] a fork is checked against its owner's telescope", () => {
    const repos = {
      [TELESCOPE]: { releases: [telescopeRelease("v1.0.0", "v0.9.0")] },
      "o/telescope": { releases },
      [SCHEMA]: LINES,
    };
    const env = { GITHUB_REPOSITORY: "o/renamed" };
    passes(run({ state: { repos }, env }));
    passes(
      run({ state: { repos }, env: { GITHUB_REPOSITORY: "p/data" } }),
      noRelease("p/telescope"),
    );
  });

  it("[RELEASE-017] an empty GITHUB_REPOSITORY is unset", () =>
    passes(
      run({ state: { repos: {} }, env: { GITHUB_REPOSITORY: "" } }),
      noRelease(),
    ));

  it("[RELEASE-017] a malformed GITHUB_REPOSITORY fails before any gh call", () => {
    const r = run({ env: { GITHUB_REPOSITORY: "../x/y" } });
    fails(r, 'repository must be owner/name, got "../x/y"');
    expect(r.calls).toEqual([]);
  });

  const asset = (over: Partial<StubAsset> = {}): StubAsset => ({
    id: 800,
    name: "version.json",
    state: "uploaded",
    text: versionJson(),
    ...over,
  });
  it.each<[string, StubAsset[]]>([
    ["no version.json", []],
    ["a version.json that isn't uploaded", [asset({ state: "starter" })]],
    ["a version.json that isn't JSON", [asset({ text: "{" })]],
    [
      "a delta version.json",
      [asset({ text: versionJson({ channel: "delta" }) })],
    ],
    ["no schema upstream", [asset({ text: versionJson({ upstreams: {} }) })]],
    ["the schema's delta", [asset({ text: versionJson({}, "delta") })]],
    [
      "a schema ref that starts a workflow command",
      [asset({ text: versionJson({}, "v0.12.0\n::error::x") })],
    ],
  ])("[RELEASE-017] fails when the live release has %s", (_name, assets) =>
    fails(
      run({
        state: state([
          telescopeRelease("v1.0.0", "v0.12.0", { assets: [site, ...assets] }),
        ]),
      }),
      `${TELESCOPE}'s release v1.0.0 has no version.json with a sf2e-schema release`,
    ),
  );

  it("[RELEASE-017] refuses a schema repository in version.json that isn't owner/name", () => {
    const upstreams = {
      "sf2e-schema": { repo: "../x/y", ref: "v0.12.0", commit: SHA },
    };
    const text = versionJson({ upstreams });
    const r = run({
      state: state([
        telescopeRelease("v1.0.0", "v0.12.0", {
          assets: [site, asset({ text })],
        }),
      ]),
    });
    fails(r, 'repository must be owner/name, got "../x/y"');
    expect(r.calls).toHaveLength(2);
  });

  it("[RELEASE-017] fails when the version.json asset is gone", () =>
    fails(
      run({
        state: state(releases, {
          fail: [{ match: "releases/assets", status: 404 }],
        }),
      }),
      `${TELESCOPE}'s release v0.10.0 has no version.json with a sf2e-schema release`,
    ));

  it.each([0, -1, 1.5, "../7", null])(
    "[RELEASE-017] refuses the asset id %j",
    (id) => {
      const r = run({
        state: state([
          telescopeRelease("v1.0.0", "v0.12.0", {
            assets: [site, asset({ id: id as number })],
          }),
        ]),
      });
      fails(
        r,
        `the id of version.json must be a positive integer, got ${JSON.stringify(String(id))}`,
      );
      expect(r.calls).toHaveLength(1);
    },
  );

  it("[RELEASE-017] fails when the schema repository is missing", () =>
    fails(
      run({ state: { repos: { [TELESCOPE]: { releases } } } }),
      `repository ${SCHEMA} not found`,
    ));

  it.each([
    ["releases", `repos/${TELESCOPE}/releases?per_page=100`, "/releases\\?"],
    ["version file", `repos/${TELESCOPE}/releases/assets/`, "releases/assets"],
    [
      "tags",
      `repos/${SCHEMA}/git/matching-refs/tags/v?per_page=100`,
      "matching-refs",
    ],
  ])(
    "[RELEASE-017] another failure of the %s read fails",
    (_name, path, match) => {
      const r = run({
        state: state(releases, {
          fail: [{ match, status: 500, message: "x\n::error::pwn" }],
        }),
      });
      expect(r.status).toBe(1);
      expect(r.stdout).toBe("");
      expect(r.stderr).toContain(`schema-order: gh api "${path}`);
      expect(r.stderr).toContain("(HTTP 500)");
      expect(r.stderr.trimEnd()).not.toContain("\n");
    },
  );

  it.each([
    ["not JSON", "{", "the releases listing is not valid JSON: "],
    ["an object", "{}", "the releases listing is not a list of pages"],
    [
      "pages that aren't lists",
      "[{}]",
      "the releases listing is not a list of pages",
    ],
    [
      "an item that isn't an object",
      "[[null]]",
      "the releases listing holds an item that is not an object",
    ],
    [
      "a release without assets",
      '[[{"tag_name":"v1.0.0"}]]',
      "the assets of a release are not a list",
    ],
  ])("[RELEASE-017] refuses a listing that is %s", (_name, raw, message) => {
    const r = run({
      state: state(releases, {
        raw: { [`repos/${TELESCOPE}/releases`]: raw },
      }),
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`schema-order: ${message}`);
  });

  it("[RELEASE-017] refuses a tag ref that isn't a string", () => {
    const r = run({
      state: state(releases, {
        raw: { [`repos/${SCHEMA}/git/matching-refs/tags/v`]: '[[{"ref":7}]]' },
      }),
    });
    fails(r, 'a tag\'s ref must be a string, got "7"');
  });

  it("[RELEASE-014] gh gets only the variables it needs", () => {
    const r = run({
      state: state(releases),
      env: {
        ...NETWORK_TEST_ENV,
        HOME: "/nowhere",
        SECRET: "s",
        GH_REPO: "o/r",
      },
    });
    passes(r);
    expect(r.calls).toHaveLength(3);
    for (const names of r.envs)
      expect(names).toEqual(
        ["GH_TOKEN", "HOME", "PATH", ...networkNames("gh")].sort(),
      );
  });

  const entry = (over: Record<string, unknown>) =>
    JSON.stringify({
      "sf2e-schema": { repo: SCHEMA, ref: "v0.12.0", ...over },
    });
  it.each([
    ["{", "the upstreams file is not valid JSON: "],
    ["null", 'the upstreams file has no sf2e-schema release, got "undefined"'],
    ["{}", 'the upstreams file has no sf2e-schema release, got "undefined"'],
    [
      entry({ ref: "delta" }),
      'the upstreams file has no sf2e-schema release, got "delta"',
    ],
  ])("[RELEASE-017] refuses the upstreams file %s", (upstreams, message) => {
    const r = run({ upstreams });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`schema-order: ${message}`);
    expect(r.calls).toEqual([]);
  });

  it("[RELEASE-017] refuses an upstreams file it can't read", () => {
    const r = run({
      args: ["check", "--upstreams", "no\nfile", "--rebuild", "false"],
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/^schema-order: cannot read .*no\\nfile.*\n$/);
  });

  it.each([
    [
      [],
      "usage: schema-order.mjs check --upstreams <file> --rebuild <true|false>",
    ],
    [
      ["plan"],
      "usage: schema-order.mjs check --upstreams <file> --rebuild <true|false>",
    ],
    [["check", "--rebuild", "false"], "missing --upstreams"],
    [["check", "--upstreams", "f"], "missing --rebuild"],
    [
      ["check", "--upstreams", "f", "--rebuild", ""],
      '--rebuild must be true or false, got ""',
    ],
  ])("[RELEASE-017] refuses the arguments %j", (args, message) =>
    fails(run({ args }), message),
  );
});
