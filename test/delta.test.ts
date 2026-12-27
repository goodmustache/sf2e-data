// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/release.md (RELEASE-004 and RELEASE-005).
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import { escapeForLog } from "../scripts/cli.mjs";
import {
  latestBuild,
  needsDelta,
  parseAssetName,
  parseVersionInfo,
  uploadedNames,
} from "../scripts/delta.mjs";
import { NETWORK_TEST_ENV, networkNames, testEnv } from "./helpers/env.ts";
import { ghEnvs, writeGhStub, type GhState } from "./helpers/gh.ts";
import { committedPackageJson } from "./helpers/lock.ts";

// Tests here start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

const repoRoot = join(import.meta.dirname, "..");

const script = join(repoRoot, "scripts", "delta.mjs");
const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const info = (over: Record<string, unknown> = {}) => ({
  channel: "delta" as const,
  version: "1.2.3",
  commit: A,
  upstreams: {},
  ...over,
});

describe("parseVersionInfo [RELEASE-005]", () => {
  it("accepts delta and semver info", () => {
    expect(parseVersionInfo(JSON.stringify(info()))).toEqual(info());
    expect(
      parseVersionInfo(JSON.stringify(info({ channel: "semver" })))?.channel,
    ).toBe("semver");
  });

  it("accepts upstreams of the documented shape", () => {
    const upstreams = { data: { repo: "o/data", ref: "main", commit: B } };
    expect(
      parseVersionInfo(JSON.stringify(info({ upstreams })))?.upstreams,
    ).toEqual(upstreams);
  });

  it.each([
    ["undefined", undefined],
    ["invalid JSON", "{nope"],
    ["not an object", "[]"],
    ["wrong channel", JSON.stringify(info({ channel: "beta" }))],
    ["short commit", JSON.stringify(info({ commit: "abc123" }))],
    ["uppercase commit", JSON.stringify(info({ commit: "A".repeat(40) }))],
    ["bad version", JSON.stringify(info({ version: "01.2.3" }))],
    [
      "missing upstreams",
      JSON.stringify({ channel: "delta", version: "1.2.3", commit: A }),
    ],
    [
      "upstream without commit",
      JSON.stringify(info({ upstreams: { d: { repo: "o/d", ref: "main" } } })),
    ],
    [
      "upstream bad commit",
      JSON.stringify(
        info({ upstreams: { d: { repo: "o/d", ref: "main", commit: "x" } } }),
      ),
    ],
  ])("rejects %s", (_name, text) => {
    expect(parseVersionInfo(text)).toBeUndefined();
  });
});

const build = (
  sha: string,
  run: number | string,
  attempt: number | string,
): [string, string, string] => [
  `site-${sha}-${run}-${attempt}.tar.gz`,
  `version-${sha}-${run}-${attempt}.json`,
  `sf2e-data-${sha}-${run}-${attempt}.tar.gz`,
];

describe("parseAssetName [RELEASE-004]", () => {
  it("reads the kind, commit, run and attempt", () => {
    expect(parseAssetName(`site-${A}-12-3.tar.gz`)).toEqual({
      kind: "site",
      sha: A,
      run: 12,
      attempt: 3,
    });
    expect(parseAssetName(`version-${A}-12-3.json`)).toEqual({
      kind: "version",
      sha: A,
      run: 12,
      attempt: 3,
    });
    expect(parseAssetName(`sf2e-data-${A}-12-3.tar.gz`)).toEqual({
      kind: "bundle",
      sha: A,
      run: 12,
      attempt: 3,
    });
  });

  it("reads another bundle's names only when that bundle is named", () => {
    const name = `sf2e-schema-${A}-12-3.tar.gz`;
    expect(parseAssetName(name)).toBeUndefined();
    expect(parseAssetName(name, "sf2e-schema")).toEqual({
      kind: "bundle",
      sha: A,
      run: 12,
      attempt: 3,
    });
    expect(
      parseAssetName(`sf2e-data-${A}-12-3.tar.gz`, "sf2e-schema"),
    ).toBeUndefined();
    expect(parseAssetName(`site-${A}-12-3.tar.gz`, "sf2e-schema")).toEqual({
      kind: "site",
      sha: A,
      run: 12,
      attempt: 3,
    });
  });

  it("reads a semver rebuild's site, which has no commit", () => {
    expect(parseAssetName("site-12-3.tar.gz")).toEqual({
      kind: "site",
      sha: undefined,
      run: 12,
      attempt: 3,
    });
  });

  it.each([
    "site.tar.gz",
    `site-${A}.tar.gz`,
    `version-${A}.json`,
    `site-${A}-012-1.tar.gz`,
    `site-${A}-1-01.tar.gz`,
    `site-${A}-1-1.json`,
    `version-${A}-1-1.tar.gz`,
    `site-${A}-1.tar.gz`,
    `site-${A}-a-1.tar.gz`,
    `site-${A}-1-1.tar.gz.sig`,
    `site-${"A".repeat(40)}-1-1.tar.gz`,
    `site-abc-1-1.tar.gz`,
    "sf2e-data-v1.0.0.tar.gz",
    `sf2e-schema-${A}-1-1.tar.gz`,
    `sf2e-dataX${A}-1-1.tar.gz`,
    "other-1-1.tar.gz",
  ])("ignores %s", (name) => {
    expect(parseAssetName(name)).toBeUndefined();
  });
});

describe("asset names that are not strings [RELEASE-009]", () => {
  it.each([
    [null, "null"],
    [7, "7"],
    [["site-x"], "site-x"],
    [{ name: "x" }, "[object Object]"],
  ])(
    "parseAssetName throws on %j, as the workflow's jq does",
    (name, shown) => {
      expect(() => parseAssetName(name as unknown as string)).toThrow(
        new Error(`an asset name must be a string, got ${escapeForLog(shown)}`),
      );
    },
  );

  it("latestBuild throws on a name that is not a string", () => {
    expect(() =>
      latestBuild([...build(A, 1, 1), 7 as unknown as string], A),
    ).toThrow(new Error('an asset name must be a string, got "7"'));
  });
});

describe("uploadedNames [RELEASE-004]", () => {
  it("drops assets whose state is not uploaded and keeps those with a null or no state", () => {
    const assets = [
      { name: "a", state: "uploaded" },
      { name: "b", state: "starter" },
      { name: "c" },
      { name: "d", state: null },
    ];
    expect(uploadedNames(assets)).toEqual(["a", "c", "d"]);
  });

  it.each([null, "x", 7, ["a"]])(
    "[RELEASE-009] throws on an asset %j that is not an object, as the workflow's jq does",
    (a) => {
      expect(() =>
        uploadedNames([{ name: "a" }, a as unknown as { name: string }]),
      ).toThrow(
        new Error(`an asset must be an object, got ${escapeForLog(String(a))}`),
      );
    },
  );
});

describe("latestBuild [RELEASE-004]", () => {
  it("returns the three names and the id of a complete build", () => {
    const [site, version, bundle] = build(A, 5, 1);
    expect(latestBuild([bundle, site, version], A)).toEqual({
      run: 5,
      attempt: 1,
      id: "5-1",
      site,
      version,
      bundle,
    });
  });

  it("completes a build with the named bundle's archive", () => {
    const names = [
      `site-${A}-5-1.tar.gz`,
      `version-${A}-5-1.json`,
      `sf2e-schema-${A}-5-1.tar.gz`,
    ];
    expect(latestBuild(names, A)).toBeUndefined();
    expect(latestBuild(names, A, "sf2e-schema")?.bundle).toBe(
      `sf2e-schema-${A}-5-1.tar.gz`,
    );
  });

  it("compares the run and attempt numerically, not as text", () => {
    const names = [...build(A, 9, 1), ...build(A, 10, 1)];
    expect(latestBuild(names, A)?.id).toBe("10-1");
    expect(latestBuild([...build(A, 4, 9), ...build(A, 4, 10)], A)?.id).toBe(
      "4-10",
    );
  });

  it("a higher run beats a higher attempt", () => {
    expect(latestBuild([...build(A, 3, 8), ...build(A, 4, 1)], A)?.id).toBe(
      "4-1",
    );
  });

  it("does not lose precision on run ids above 2^31", () => {
    const names = [...build(A, 9007199254, 1), ...build(A, 9007199255, 1)];
    expect(latestBuild(names, A)?.id).toBe("9007199255-1");
    const big = [
      ...build(A, "9007199254740993", 1),
      ...build(A, "9007199254740992", 1),
    ];
    expect(latestBuild(big, A)?.id).toBe("9007199254740993-1");
    expect(
      latestBuild([...build(A, 3000000000, 1), ...build(A, 2999999999, 5)], A)
        ?.id,
    ).toBe("3000000000-1");
  });

  it("falls back to the older complete build when a newer one is incomplete", () => {
    const newer = build(A, 7, 1).slice(0, 2);
    expect(latestBuild([...build(A, 6, 1), ...newer], A)?.id).toBe("6-1");
  });

  it("is undefined when every build is incomplete", () => {
    expect(
      latestBuild(
        [...build(A, 6, 1).slice(1), ...build(A, 7, 1).slice(0, 2)],
        A,
      ),
    ).toBeUndefined();
    expect(latestBuild([], A)).toBeUndefined();
  });

  it("only uses the commit's own assets", () => {
    expect(latestBuild(build(B, 9, 1), A)).toBeUndefined();
    expect(latestBuild([...build(A, 1, 1), ...build(B, 9, 1)], A)?.id).toBe(
      "1-1",
    );
  });

  it("does not mix names of different builds", () => {
    const [site] = build(A, 2, 1);
    const [, version] = build(A, 2, 2);
    const [, , bundle] = build(A, 2, 3);
    expect(latestBuild([site, version, bundle], A)).toBeUndefined();
  });

  it("ignores malformed and old-style names", () => {
    const old = [
      `site-${A}.tar.gz`,
      `version-${A}.json`,
      `sf2e-data-${A}.tar.gz`,
    ];
    expect(latestBuild(old, A)).toBeUndefined();
    expect(
      latestBuild([...old, ...build(A, "01", 1), ...build(A, 1, 1)], A)?.id,
    ).toBe("1-1");
  });
});

describe("needsDelta [RELEASE-004]", () => {
  const base = { head: A, deltaCommit: A, info: info(), upstreams: {} };

  it.each(["push", "workflow_dispatch"])("always builds on %s", (event) => {
    expect(needsDelta({ ...base, event })).toBe(true);
    expect(needsDelta({ event, head: A, upstreams: {} })).toBe(true);
  });

  it("does not build a current schedule", () => {
    expect(needsDelta({ ...base, event: "schedule" })).toBe(false);
  });

  it("builds a schedule when the tag is missing or not at head", () => {
    expect(
      needsDelta({ ...base, event: "schedule", deltaCommit: undefined }),
    ).toBe(true);
    expect(needsDelta({ ...base, event: "schedule", deltaCommit: B })).toBe(
      true,
    );
  });

  it("builds a schedule when version info is missing or names another commit", () => {
    expect(needsDelta({ ...base, event: "schedule", info: undefined })).toBe(
      true,
    );
    expect(
      needsDelta({ ...base, event: "schedule", info: info({ commit: B }) }),
    ).toBe(true);
  });

  it("builds a schedule when an upstream differs or is absent", () => {
    const rec = { d: { repo: "o/d", ref: "main", commit: B } };
    const sched = {
      ...base,
      event: "schedule",
      info: info({ upstreams: rec }),
    };
    expect(needsDelta({ ...sched, upstreams: { d: B } })).toBe(false);
    expect(needsDelta({ ...sched, upstreams: { d: C } })).toBe(true);
    expect(needsDelta({ ...sched, upstreams: { d: B, e: C } })).toBe(true);
  });

  it("rejects an unknown event", () => {
    expect(() => needsDelta({ ...base, event: "pull_request" })).toThrow(
      new Error('unknown event "pull_request"'),
    );
  });
});

const NOT_FOUND = `fail("gh: Not Found (HTTP 404)");`;

describe("delta.mjs plan [RELEASE-004]", () => {
  const SCHEMA = "goodmustache/sf2e-schema";
  /** The schema's `delta` commit recorded in the current build's version file. */
  const U = "e".repeat(40);

  interface Options {
    /** The schema's `delta` commit, or null when its tag is missing. */
    upstream?: string | null;
    /** Answer for the schema's tag instead of `upstream`. */
    upstreamAnswer?: string;
    env?: Record<string, string>;
  }

  /**
   * A stub `gh` that logs its argv and answers this repository (o/r) from a JS function body. The
   * schema repository's `delta` tag is answered from `upstream`; any other repository fails.
   */
  function run(answer: string, args: string[], opts: Options = {}) {
    const dir = mkdtempSync(join(tmpdir(), "delta-"));
    dirs.push(dir);
    const log = join(dir, "calls.log");
    const gh = join(dir, "gh");
    const schemaRepo = opts.env?.["SF2E_SCHEMA_REPO"] || SCHEMA;
    const upstream = opts.upstream === undefined ? U : opts.upstream;
    const upstreamAnswer =
      opts.upstreamAnswer ??
      (upstream === null
        ? NOT_FOUND
        : `out(JSON.stringify({ object: { type: "commit", sha: "${upstream}" } }));`);
    writeFileSync(
      gh,
      `#!${process.execPath} --no-env-file
const fs = require("node:fs");
const a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, a.join(" ") + "\\n");
fs.appendFileSync(${JSON.stringify(join(dir, "envs.log"))}, Object.keys(process.env).filter((k) => k !== "__CF_USER_TEXT_ENCODING").sort().join(" ") + "\\n");
const out = (s) => process.stdout.write(s);
const fail = (s) => { process.stderr.write(s + "\\n"); process.exit(1); };
const path = a[1] || "";
if (path.startsWith(${JSON.stringify(`repos/${schemaRepo}/`)})) {
  if (!/\\/git\\/(ref\\/tags\\/delta|tags\\/[0-9a-f]{40})$/.test(path)) fail("unexpected " + a.join(" "));
  ${upstreamAnswer}
} else if (path.startsWith("repos/o/r/")) {
${answer}
} else fail("unexpected repository " + a.join(" "));
`,
    );
    chmodSync(gh, 0o755);
    writeFileSync(join(dir, "package.json"), committedPackageJson(repoRoot));
    const r = spawnSync(
      process.execPath,
      ["--no-env-file", script, "plan", ...args],
      {
        cwd: dir,
        encoding: "utf8",
        env: testEnv({
          PATH: `${dir}${delimiter}${process.env["PATH"]}`,
          GH_REPO: "o/r",
          GH_TOKEN: "t",
          ...opts.env,
        }),
      },
    );
    const calls = existsSync(log) ? readFileSync(log, "utf8") : "";
    /** The calls made for one repository, in order. */
    const callsFor = (repo: string) =>
      calls
        .split("\n")
        .filter((l) => l.split(" ")[1]?.startsWith(`repos/${repo}/`))
        .map((l) => l.split(" ")[1]);
    const envs = existsSync(join(dir, "envs.log"))
      ? readFileSync(join(dir, "envs.log"), "utf8").trim().split("\n")
      : [];
    return { ...r, calls, callsFor, envs };
  }

  const REF = (type: string, sha: string) =>
    `out(JSON.stringify({ object: { type: "${type}", sha: "${sha}" } }));`;

  it("[RELEASE-011] --head is escaped in the error", () => {
    const r = run(`fail("must not be called");`, [
      "--event",
      "push",
      "--head",
      "a\nb\x1b[31m",
    ]);
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(
      String.raw`delta: --head must be 40 hex characters, got "a\nb\u001b[31m"` +
        "\n",
    );
  });

  it.each(["push", "workflow_dispatch"])(
    "%s builds without calling gh",
    (event) => {
      const r = run(`fail("must not be called");`, [
        "--event",
        event,
        "--head",
        A,
      ]);
      expect(r.status).toBe(0);
      expect(r.stdout).toBe("build=true\n");
      expect(r.calls).toBe("");
    },
  );

  it("a 404 for the ref builds", () => {
    const r = run(NOT_FOUND, ["--event", "schedule", "--head", A]);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("build=true\n");
    expect(r.calls).toContain("repos/o/r/git/ref/tags/delta");
  });

  it("a 404 for the release builds", () => {
    const r = run(
      `if (a.join(" ").includes("git/ref/")) { ${REF("commit", A)} } else { ${NOT_FOUND} }`,
      ["--event", "schedule", "--head", A],
    );
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("build=true\n");
  });

  type Asset = { id: number; name: string; state?: string };
  const asset = (id: number, name: string, state = "uploaded"): Asset => ({
    id,
    name,
    state,
  });
  const buildAssets = (
    sha: string,
    run: number,
    attempt: number,
    first: number,
  ): Asset[] =>
    build(sha, run, attempt).map((name, i) => asset(first + i, name));

  /** A stub for a delta tag at A whose release 7 lists `assets` (one array per page) and serves `versions` by asset id. */
  const release = (
    assets: Asset[][],
    versions: Record<number, string> = {},
    refType = "commit",
  ) =>
    `const s = a.join(" ");
if (s.includes("git/ref/")) { ${REF(refType, A)} }
else if (s.includes("git/tags/")) { out(JSON.stringify({ object: { type: "commit", sha: "${A}" } })); }
else if (s.includes("releases/tags/delta")) { out(JSON.stringify({ id: 7 })); }
else if (s.includes("releases/7/assets")) { out(${JSON.stringify(JSON.stringify(assets))}); }
else if (s.includes("releases/assets/")) {
  const v = ${JSON.stringify(versions)}[s.split("releases/assets/")[1].split(" ")[0]];
  if (v === undefined) fail("unexpected " + s);
  out(v);
}
else fail("unexpected " + s);`;
  const schedule = ["--event", "schedule", "--head", A];

  it("[RELEASE-014] gh gets only GH_REPO, GH_TOKEN, HOME and PATH", () => {
    const r = run(release([[]]), schedule, {
      env: { HOME: tmpdir(), SECRET: "s" },
    });
    expect([r.status, r.stderr]).toEqual([0, ""]);
    expect(r.callsFor(SCHEMA).length).toBeGreaterThan(0);
    expect(r.callsFor("o/r").length).toBeGreaterThan(0);
    expect(new Set(r.envs)).toEqual(new Set(["GH_REPO GH_TOKEN HOME PATH"]));
  });

  it("[RELEASE-014] gh also gets the proxy, CA and host variables gh reads when set, and nothing else", () => {
    const r = run(release([[]]), schedule, {
      env: { HOME: tmpdir(), ...NETWORK_TEST_ENV },
    });
    expect([r.status, r.stderr]).toEqual([0, ""]);
    expect(r.envs.length).toBeGreaterThan(0);
    expect(new Set(r.envs)).toEqual(
      new Set([
        ["GH_REPO", "GH_TOKEN", "HOME", "PATH", ...networkNames("gh")]
          .sort()
          .join(" "),
      ]),
    );
  });
  /** Version info of a build of A made with the schema's `delta` at U. */
  const currentInfo = JSON.stringify(
    info({
      upstreams: { "sf2e-schema": { repo: SCHEMA, ref: "delta", commit: U } },
    }),
  );

  it("a release without the commit's build builds, after listing the release's assets", () => {
    const r = run(release([[asset(1, `version-${B}-1-1.json`)]]), schedule);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("build=true\n");
    expect(r.calls).toContain("repos/o/r/releases/7/assets");
    expect(r.calls).not.toContain("releases/assets/");
  });

  it("an empty asset list builds", () => {
    const r = run(release([[]]), schedule);
    expect(r.stdout).toBe("build=true\n");
    expect(r.calls).toContain("repos/o/r/releases/7/assets");
  });

  it("a build without its site builds", () => {
    const assets = buildAssets(A, 4, 1, 10).filter(
      (x) => !x.name.startsWith("site-"),
    );
    const r = run(release([assets], { 11: currentInfo }), schedule);
    expect(r.stdout).toBe("build=true\n");
  });

  it("a build without its version file builds", () => {
    const assets = buildAssets(A, 4, 1, 10).filter(
      (x) => !x.name.startsWith("version-"),
    );
    expect(run(release([assets]), schedule).stdout).toBe("build=true\n");
  });

  it("assets that are not uploaded do not count", () => {
    const assets = buildAssets(A, 4, 1, 10).map((x) =>
      x.name.startsWith("site-") ? { ...x, state: "starter" } : x,
    );
    const r = run(release([assets], { 11: currentInfo }), schedule);
    expect(r.stdout).toBe("build=true\n");
  });

  it("reads the version file of the current build, across pages", () => {
    const older = buildAssets(A, 9, 1, 10);
    const newer = buildAssets(A, 10, 1, 20);
    const r = run(
      release([older, newer], { 21: currentInfo, 11: "{nope" }),
      schedule,
    );
    expect(r.stdout).toBe("build=false\n");
    expect(r.calls).toContain("releases/assets/21");
    expect(r.calls).not.toContain("releases/assets/11");
  });

  it("falls back to the older complete build when the newer one is incomplete", () => {
    const older = buildAssets(A, 9, 1, 10);
    const newer = buildAssets(A, 10, 1, 20).slice(0, 2);
    const r = run(
      release([[...older, ...newer]], { 11: currentInfo, 21: "{nope" }),
      schedule,
    );
    expect(r.stdout).toBe("build=false\n");
    expect(r.calls).toContain("releases/assets/11");
  });

  it("a version file that does not parse builds", () => {
    const r = run(
      release([buildAssets(A, 4, 1, 10)], { 11: "{nope" }),
      schedule,
    );
    expect(r.stdout).toBe("build=true\n");
  });

  const current = (infoJson: string, refType = "commit") =>
    release([buildAssets(A, 4, 1, 54)], { 55: infoJson }, refType);

  it("a current delta does not build", () => {
    const r = run(current(currentInfo), ["--event", "schedule", "--head", A]);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("build=false\n");
    expect(r.calls).toContain("releases/assets/55");
  });

  it("peels an annotated tag to its commit", () => {
    const r = run(current(currentInfo, "tag"), [
      "--event",
      "schedule",
      "--head",
      A,
    ]);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("build=false\n");
    expect(r.calls).toContain("git/tags/");
  });

  it("a tag at another commit builds", () => {
    const r = run(current(currentInfo), ["--event", "schedule", "--head", B]);
    expect(r.stdout).toBe("build=true\n");
  });

  it("a current delta reads the schema's delta tag, then this repository's", () => {
    const r = run(current(currentInfo), schedule);
    expect(r.stdout).toBe("build=false\n");
    expect(r.callsFor(SCHEMA)).toEqual([`repos/${SCHEMA}/git/ref/tags/delta`]);
    expect(r.callsFor("o/r")[0]).toBe("repos/o/r/git/ref/tags/delta");
  });

  it("a moved schema delta builds", () => {
    const r = run(current(currentInfo), schedule, { upstream: C });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("build=true\n");
    expect(r.callsFor(SCHEMA)).toEqual([`repos/${SCHEMA}/git/ref/tags/delta`]);
  });

  it("a build recorded without the schema upstream builds", () => {
    const r = run(current(JSON.stringify(info())), schedule);
    expect(r.stdout).toBe("build=true\n");
  });

  it("a missing schema delta tag builds", () => {
    const r = run(current(currentInfo), schedule, { upstream: null });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("build=true\n");
    expect(r.callsFor(SCHEMA)).toEqual([`repos/${SCHEMA}/git/ref/tags/delta`]);
  });

  it("peels an annotated schema delta tag", () => {
    const T = "f".repeat(40);
    const upstreamAnswer = `const type = path.endsWith("/git/ref/tags/delta") ? "tag" : "commit";
  out(JSON.stringify({ object: { type, sha: type === "tag" ? "${T}" : "${U}" } }));`;
    const r = run(current(currentInfo), schedule, { upstreamAnswer });
    expect(r.stdout).toBe("build=false\n");
    expect(r.callsFor(SCHEMA)).toEqual([
      `repos/${SCHEMA}/git/ref/tags/delta`,
      `repos/${SCHEMA}/git/tags/${T}`,
    ]);
  });

  it("reads the schema from SF2E_SCHEMA_REPO, and ignores SF2E_SCHEMA_VERSION", () => {
    const env = { SF2E_SCHEMA_REPO: "u/s", SF2E_SCHEMA_VERSION: "nope" };
    const moved = run(current(currentInfo), schedule, { env, upstream: C });
    expect(moved.stdout).toBe("build=true\n");
    expect(moved.callsFor("u/s")).toEqual(["repos/u/s/git/ref/tags/delta"]);
    expect(moved.callsFor(SCHEMA)).toEqual([]);
    const same = run(current(currentInfo), schedule, { env });
    expect(same.stdout).toBe("build=false\n");
  });

  it.each([["a/b/c"], ["../x"], ["owner/."], ["o/r\n::error::x"], ["o/r%0A"]])(
    "rejects SF2E_SCHEMA_REPO %j before any gh call",
    (repo) => {
      const r = run(current(currentInfo), schedule, {
        env: { SF2E_SCHEMA_REPO: repo },
      });
      expect(r.status).toBe(1);
      expect(r.stdout).toBe("");
      expect(r.calls).toBe("");
      expect(r.stderr).not.toContain("\n::");
    },
  );

  it("a 500 for the schema's tag exits 1", () => {
    const r = run(current(currentInfo), schedule, {
      upstreamAnswer: `fail("gh: Server Error (HTTP 500)");`,
    });
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toBe(
      'delta: gh api "repos/goodmustache/sf2e-schema/git/ref/tags/delta" failed (exit 1): "gh: Server Error (HTTP 500)"\n',
    );
  });

  it("unreadable version info builds", () => {
    const r = run(current("{nope"), ["--event", "schedule", "--head", A]);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("build=true\n");
  });

  it("[RELEASE-009] prints the gh error escaped", () => {
    const r = run(`fail("gh: Server Error (HTTP 500)\\n::error::x");`, [
      "--event",
      "schedule",
      "--head",
      A,
    ]);
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(
      `delta: gh api "repos/o/r/git/ref/tags/delta" failed (exit 1): ${escapeForLog("gh: Server Error (HTTP 500)\n::error::x")}\n`,
    );
  });

  it("a 500 exits 1 with the gh error on stderr and nothing on stdout", () => {
    const r = run(`fail("gh: Server Error (HTTP 500)");`, [
      "--event",
      "schedule",
      "--head",
      A,
    ]);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toBe(
      'delta: gh api "repos/o/r/git/ref/tags/delta" failed (exit 1): "gh: Server Error (HTTP 500)"\n',
    );
  });

  it("an authentication failure exits 1", () => {
    const r = run(`fail("gh: Bad credentials (HTTP 401)");`, [
      "--event",
      "schedule",
      "--head",
      A,
    ]);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
  });

  it("a 500 on a later call exits 1", () => {
    const r = run(
      `if (a.join(" ").includes("git/ref/")) { ${REF("commit", A)} } else fail("gh: Server Error (HTTP 502)");`,
      ["--event", "schedule", "--head", A],
    );
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
  });

  it.each([
    ["missing --event", ["--head", A]],
    ["missing --head", ["--event", "push"]],
    ["short --head", ["--event", "push", "--head", "abc"]],
    ["uppercase --head", ["--event", "push", "--head", "A".repeat(40)]],
    ["unknown event", ["--event", "pull_request", "--head", A]],
    ["a missing value", ["--event", "push", "--head"]],
    ["a flag as a value", ["--event", "--head", A]],
    ["an unknown flag", ["--event", "push", "--head", A, "--bogus", "x"]],
  ])("exits 1 on %s", (_n, args) => {
    const r = run(`fail("must not be called");`, args);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
  });
});

describe("tagObject [RELEASE-011]", () => {
  const T = "f".repeat(40);
  const annotated: GhState = {
    repos: {
      "o/r": {
        refs: { "tags/v1.0.0": { type: "tag", sha: T } },
        tags: { [T]: { type: "commit", sha: C } },
      },
    },
  };
  const lightweight: GhState = {
    repos: { "o/r": { refs: { "tags/v1.0.0": { type: "commit", sha: C } } } },
  };

  /** Calls delta.mjs's `name` for o/r's v1.0.0 in a child whose PATH starts with the stub `gh`. */
  function call(name: "tagObject" | "tagCommit", state: GhState) {
    const stub = mkdtempSync(join(tmpdir(), "gh-"));
    dirs.push(stub);
    writeGhStub(stub, state);
    const code = `import * as delta from ${JSON.stringify(pathToFileURL(script).href)};
process.stdout.write(JSON.stringify(delta[${JSON.stringify(name)}]("o/r", "v1.0.0", process.env) ?? null));`;
    const r = spawnSync(process.execPath, ["--no-env-file", "-e", code], {
      encoding: "utf8",
      env: testEnv({
        PATH: `${stub}${delimiter}${process.env["PATH"]}`,
        GH_TOKEN: "t",
      }),
    });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    return JSON.parse(r.stdout) as unknown;
  }

  it("[RELEASE-011] tagObject returns an annotated tag's object and its commit", () => {
    expect(call("tagObject", annotated)).toEqual({ object: T, commit: C });
  });

  it("[RELEASE-011] tagObject returns a lightweight tag's commit twice", () => {
    expect(call("tagObject", lightweight)).toEqual({ object: C, commit: C });
  });

  it("[RELEASE-014] tagObject gives gh the proxy, CA and host variables gh reads of the env it is passed", () => {
    const stub = mkdtempSync(join(tmpdir(), "gh-"));
    dirs.push(stub);
    writeGhStub(stub, lightweight);
    const code = `import { tagObject } from ${JSON.stringify(pathToFileURL(script).href)};
tagObject("o/r", "v1.0.0", JSON.parse(process.argv[1]));`;
    const env = {
      PATH: `${stub}${delimiter}${process.env["PATH"]}`,
      GH_TOKEN: "t",
      ...NETWORK_TEST_ENV,
    };
    const r = spawnSync(
      process.execPath,
      ["--no-env-file", "-e", code, JSON.stringify(env)],
      { encoding: "utf8", env: testEnv() },
    );
    expect([r.status, r.stderr]).toEqual([0, ""]);
    expect(ghEnvs(stub)).toEqual([
      ["GH_TOKEN", "PATH", ...networkNames("gh")].sort(),
    ]);
  });

  it("[RELEASE-011] tagCommit returns the commit an annotated or lightweight tag names", () => {
    expect(call("tagCommit", annotated)).toBe(C);
    expect(call("tagCommit", lightweight)).toBe(C);
  });
});
