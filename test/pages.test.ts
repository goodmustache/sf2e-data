// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/release.md (RELEASE-005).
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { chooseSites, type Release } from "../scripts/pages.mjs";

const script = join(import.meta.dirname, "..", "scripts", "pages.mjs");
const A = "a".repeat(40);
const B = "b".repeat(40);
const dirs: string[] = [];
const tmp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const rel = (tag: string, assets: (string | { name: string; state: string })[], over: Partial<Release> = {}): Release => ({
  tag_name: tag,
  draft: false,
  prerelease: false,
  assets: assets.map((a) => (typeof a === "string" ? { name: a, state: "uploaded" } : a)),
  ...over,
});
const semver = (v: string, over: Partial<Release> = {}) => rel(`v${v}`, ["site.tar.gz", `sf2e-data-v${v}.tar.gz`], over);
const buildNames = (sha: string, run = 1, attempt = 1) => [
  `site-${sha}-${run}-${attempt}.tar.gz`,
  `version-${sha}-${run}-${attempt}.json`,
  `sf2e-data-${sha}-${run}-${attempt}.tar.gz`,
];
const delta = (sha: string, over: Partial<Release> = {}, run = 1, attempt = 1) =>
  rel("delta", buildNames(sha, run, attempt), { prerelease: true, ...over });
const DSITE = `site-${A}-1-1.tar.gz`;

describe("chooseSites [RELEASE-005]", () => {
  it("uses semver at the root and delta at /delta/", () => {
    expect(chooseSites({ releases: [delta(A), semver("1.0.0")], deltaCommit: A })).toEqual({
      root: { tag: "v1.0.0", asset: "site.tar.gz" },
      delta: { tag: "delta", asset: DSITE },
    });
  });

  it("with delta only, the root is delta too", () => {
    const site = { tag: "delta", asset: DSITE };
    expect(chooseSites({ releases: [delta(A)], deltaCommit: A })).toEqual({ root: site, delta: site });
  });

  it("with semver only there is no delta", () => {
    expect(chooseSites({ releases: [semver("1.0.0")] })).toEqual({ root: { tag: "v1.0.0", asset: "site.tar.gz" } });
  });

  it("a semver rebuild's site beats site.tar.gz", () => {
    const r = rel("v1.0.0", ["site.tar.gz", "site-100-1.tar.gz"]);
    expect(chooseSites({ releases: [r] }).root).toEqual({ tag: "v1.0.0", asset: "site-100-1.tar.gz" });
  });

  it("uses the highest rebuilt site, comparing the run and attempt numerically", () => {
    const pick = (...names: string[]) => chooseSites({ releases: [rel("v1.0.0", ["site.tar.gz", ...names])] }).root.asset;
    expect(pick("site-9-1.tar.gz", "site-10-1.tar.gz")).toBe("site-10-1.tar.gz");
    expect(pick("site-9-9.tar.gz", "site-9-10.tar.gz", "site-8-99.tar.gz")).toBe("site-9-10.tar.gz");
    expect(pick("site-3000000000-1.tar.gz", "site-2999999999-7.tar.gz")).toBe("site-3000000000-1.tar.gz");
  });

  it("a release with only a rebuilt site has a site", () => {
    const releases = [rel("v1.1.0", ["site-5-1.tar.gz"]), semver("1.0.0")];
    expect(chooseSites({ releases }).root).toEqual({ tag: "v1.1.0", asset: "site-5-1.tar.gz" });
  });

  it("ignores a rebuilt site's malformed or delta-style names", () => {
    const names = ["site-05-1.tar.gz", "site-5.tar.gz", `site-${A}-5-1.tar.gz`, "site-5-1.tar.gz.sig", "site-5-1.json"];
    expect(() => chooseSites({ releases: [rel("v1.0.0", names)] })).toThrow(/no site/);
    expect(chooseSites({ releases: [rel("v1.0.0", ["site.tar.gz", ...names])] }).root.asset).toBe("site.tar.gz");
  });

  it("ignores assets that are not uploaded", () => {
    const pending = (name: string) => ({ name, state: "starter" });
    const r = rel("v1.0.0", ["site.tar.gz", pending("site-9-1.tar.gz")]);
    expect(chooseSites({ releases: [r] }).root.asset).toBe("site.tar.gz");
    expect(() => chooseSites({ releases: [rel("v1.0.0", [pending("site.tar.gz")])] })).toThrow(/no site/);
    const unfinished = { ...delta(A), assets: delta(A).assets.map((a) => ({ ...a, state: "starter" })) };
    expect(() => chooseSites({ releases: [unfinished], deltaCommit: A })).toThrow(/no site/);
  });

  it("delta's site is the current build's, by run then attempt", () => {
    const d = rel("delta", [...buildNames(A, 9, 1), ...buildNames(A, 10, 1), ...buildNames(B, 99, 1)], { prerelease: true });
    expect(chooseSites({ releases: [d], deltaCommit: A }).delta).toEqual({ tag: "delta", asset: `site-${A}-10-1.tar.gz` });
  });

  it("delta falls back to the older complete build when the newer one lacks a file", () => {
    const d = rel("delta", [...buildNames(A, 9, 1), ...buildNames(A, 10, 1).slice(0, 2)], { prerelease: true });
    expect(chooseSites({ releases: [d], deltaCommit: A }).delta?.asset).toBe(`site-${A}-9-1.tar.gz`);
  });

  it("a delta build whose site is missing or whose version is missing has no delta site", () => {
    const [site, version, bundle] = buildNames(A) as [string, string, string];
    for (const names of [[version, bundle], [site, bundle], [site, version]]) {
      const d = rel("delta", names, { prerelease: true });
      expect(chooseSites({ releases: [d, semver("1.0.0")], deltaCommit: A }).delta).toBeUndefined();
      expect(() => chooseSites({ releases: [d], deltaCommit: A })).toThrow(/no site/);
    }
  });

  it("ignores old-style delta names", () => {
    const d = rel("delta", [`site-${A}.tar.gz`, `version-${A}.json`, `sf2e-data-${A}.tar.gz`], { prerelease: true });
    expect(() => chooseSites({ releases: [d], deltaCommit: A })).toThrow(/no site/);
  });

  it("falls back past a newer release without site.tar.gz", () => {
    const releases = [rel("v2.0.0", ["sf2e-data-v2.0.0.tar.gz"]), semver("1.0.0")];
    expect(chooseSites({ releases }).root.tag).toBe("v1.0.0");
  });

  it("compares versions numerically", () => {
    const releases = [semver("0.9.1"), semver("0.10.0"), semver("0.2.0")];
    expect(chooseSites({ releases }).root.tag).toBe("v0.10.0");
  });

  it("ignores drafts, prereleases and non-release tags", () => {
    const releases = [
      semver("3.0.0", { draft: true }),
      semver("2.0.0", { prerelease: true }),
      rel("v1.5", ["site.tar.gz"]),
      rel("v1.5.0-rc.1", ["site.tar.gz"]),
      rel("nightly", ["site.tar.gz"]),
      semver("1.0.0"),
    ];
    expect(chooseSites({ releases }).root.tag).toBe("v1.0.0");
  });

  it("finds the highest among 150 releases", () => {
    const releases = Array.from({ length: 150 }, (_, i) => semver(`0.${i}.0`)).reverse();
    expect(chooseSites({ releases }).root.tag).toBe("v0.149.0");
  });

  it("ignores a delta release whose assets are for another commit", () => {
    expect(chooseSites({ releases: [delta(B), semver("1.0.0")], deltaCommit: A }).delta).toBeUndefined();
    expect(() => chooseSites({ releases: [delta(B)], deltaCommit: A })).toThrow();
  });

  it("ignores a draft delta release and a delta without a tag commit", () => {
    expect(() => chooseSites({ releases: [delta(A, { draft: true })], deltaCommit: A })).toThrow();
    expect(() => chooseSites({ releases: [delta(A)] })).toThrow();
  });

  it("throws when neither site exists", () => {
    expect(() => chooseSites({ releases: [], deltaCommit: A })).toThrow(/no site/);
  });
});

describe("pages.mjs [RELEASE-005]", () => {
  /** A tar.gz whose root is a site containing `files` (path -> content). */
  function archive(name: string, files: Record<string, string>) {
    const src = tmp("src-");
    for (const [p, c] of Object.entries(files)) {
      mkdirSync(join(src, p, ".."), { recursive: true });
      writeFileSync(join(src, p), c);
    }
    const dir = tmp("assets-");
    const file = join(dir, name);
    const r = spawnSync("tar", ["-czf", file, "-C", src, "."]);
    expect(r.status).toBe(0);
    return file;
  }

  interface Setup {
    pages?: Release[][];
    ref?: string;
    assets?: Record<string, string>;
    fail?: string;
  }

  function run(s: Setup, args: string[], env: Record<string, string | undefined> = {}) {
    const dir = tmp("stub-");
    const log = join(dir, "calls.log");
    const gh = join(dir, "gh");
    const ref = s.ref ?? `out(JSON.stringify({ object: { type: "commit", sha: "${A}" } }));`;
    writeFileSync(
      gh,
      `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const a = process.argv.slice(2);
const s = a.join(" ");
fs.appendFileSync(${JSON.stringify(log)}, s + "\\n");
const out = (x) => process.stdout.write(x);
const fail = (x) => { process.stderr.write(x + "\\n"); process.exit(1); };
const assets = ${JSON.stringify(s.assets ?? {})};
${s.fail ?? ""}
if (a[0] === "release" && a[1] === "download") {
  const name = a[a.indexOf("--pattern") + 1];
  const dir = a[a.indexOf("--dir") + 1];
  if (!assets[name]) fail("no asset " + name);
  fs.copyFileSync(assets[name], path.join(dir, name));
} else if (s.includes("git/ref/tags/delta")) { ${ref} }
else if (s.includes("/releases?per_page=100") && s.includes("--slurp")) { out(JSON.stringify(${JSON.stringify(s.pages ?? [[]])})); }
else fail("unexpected " + s);
`,
    );
    chmodSync(gh, 0o755);
    const r = spawnSync("node", [script, ...args], {
      encoding: "utf8",
      env: { PATH: `${dir}${delimiter}${process.env.PATH}`, GH_REPO: "o/r", GH_TOKEN: "t", ...env },
    });
    return { ...r, calls: existsSync(log) ? readFileSync(log, "utf8") : "" };
  }

  const read = (p: string) => readFileSync(p, "utf8");

  it("unpacks both sites, flattening slurped pages", () => {
    const out = join(tmp("out-"), "site");
    const first = Array.from({ length: 100 }, (_, i) => semver(`0.${i}.0`));
    const second = [...Array.from({ length: 49 }, (_, i) => semver(`0.${100 + i}.0`)), semver("0.149.0"), delta(A)];
    const r = run(
      {
        pages: [first, second],
        assets: {
          "site.tar.gz": archive("site.tar.gz", { "index.html": "root", "version.json": "r" }),
          [DSITE]: archive(`site-${A}.tar.gz`, { "index.html": "delta", "v1/a.json": "{}" }),
        },
      },
      ["--out", out],
    );
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(read(join(out, "index.html"))).toBe("root");
    expect(read(join(out, "delta", "index.html"))).toBe("delta");
    expect(read(join(out, "delta", "v1", "a.json"))).toBe("{}");
    expect(r.calls).toContain("release download v0.149.0");
    expect(r.stdout).toContain("v0.149.0");
  });

  it("with delta only, serves it at the root and /delta/", () => {
    const out = join(tmp("out-"), "site");
    const r = run(
      { pages: [[delta(A)]], assets: { [DSITE]: archive("d.tar.gz", { "index.html": "delta" }) } },
      ["--out", out],
    );
    expect(r.status).toBe(0);
    expect(read(join(out, "index.html"))).toBe("delta");
    expect(read(join(out, "delta", "index.html"))).toBe("delta");
  });

  it("with semver only, has no delta directory and a missing delta ref is not an error", () => {
    const out = join(tmp("out-"), "site");
    const r = run(
      {
        pages: [[semver("1.0.0")]],
        ref: `fail("gh: Not Found (HTTP 404)");`,
        assets: { "site.tar.gz": archive("site.tar.gz", { "index.html": "root" }) },
      },
      ["--out", out],
    );
    expect(r.status).toBe(0);
    expect(existsSync(join(out, "delta"))).toBe(false);
  });

  it("accepts an existing empty out directory", () => {
    const out = tmp("out-");
    const r = run(
      { pages: [[semver("1.0.0")]], assets: { "site.tar.gz": archive("site.tar.gz", { "index.html": "root" }) } },
      ["--out", out],
    );
    expect(r.status).toBe(0);
    expect(read(join(out, "index.html"))).toBe("root");
  });

  it("refuses a non-empty out directory and leaves it unchanged", () => {
    const out = tmp("out-");
    writeFileSync(join(out, "keep"), "x");
    const r = run({ pages: [[semver("1.0.0")]] }, ["--out", out]);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(readdirSync(out)).toEqual(["keep"]);
  });

  it("exits 1 when neither site exists", () => {
    const out = join(tmp("out-"), "site");
    const r = run({ pages: [[]], ref: `fail("gh: Not Found (HTTP 404)");` }, ["--out", out]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/no site/);
    expect(existsSync(out)).toBe(false);
  });

  it("exits 1 with the gh error on a non-404 failure", () => {
    const out = join(tmp("out-"), "site");
    const r = run({ pages: [[semver("1.0.0")]], ref: `fail("gh: Server Error (HTTP 500)");` }, ["--out", out]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("HTTP 500");
    expect(existsSync(out)).toBe(false);
  });

  it("unpacks nothing when the second download fails", () => {
    const out = join(tmp("out-"), "site");
    const r = run(
      {
        pages: [[semver("1.0.0"), delta(A)]],
        assets: { "site.tar.gz": archive("site.tar.gz", { "index.html": "root" }) },
      },
      ["--out", out],
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("no asset");
    expect(existsSync(out)).toBe(false);
  });

  it("fails when the root archive has its own top-level delta entry", () => {
    const out = join(tmp("out-"), "site");
    const r = run(
      {
        pages: [[semver("1.0.0"), delta(A)]],
        assets: {
          "site.tar.gz": archive("site.tar.gz", { "index.html": "root", "delta/x.html": "x" }),
          [DSITE]: archive("d.tar.gz", { "index.html": "delta" }),
        },
      },
      ["--out", out],
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/delta/);
    expect(existsSync(out)).toBe(false);
  });

  it("downloads a semver release's rebuilt site", () => {
    const out = join(tmp("out-"), "site");
    const r = run(
      {
        pages: [[rel("v1.0.0", ["site.tar.gz", "site-100-2.tar.gz"])]],
        assets: { "site-100-2.tar.gz": archive("site-100-2.tar.gz", { "index.html": "rebuilt" }) },
      },
      ["--out", out],
    );
    expect(r.stderr).toBe("");
    expect(read(join(out, "index.html"))).toBe("rebuilt");
    expect(r.stdout).toContain("v1.0.0/site-100-2.tar.gz");
  });

  it("reads the delta tag before the releases, so a publish in between leaves a delta site", () => {
    const out = join(tmp("out-"), "site");
    const state = join(tmp("state-"), "published");
    // B is published between the first request and the second. Pruning keeps A's build, as the one before.
    const before = { sha: A, releases: [[semver("1.0.0"), delta(A)]] };
    const after = { sha: B, releases: [[semver("1.0.0"), rel("delta", [...buildNames(A), ...buildNames(B, 2)], { prerelease: true })]] };
    const r = run(
      {
        ref: "",
        fail: `if (a[0] === "api") {
  const now = fs.existsSync(${JSON.stringify(state)}) ? ${JSON.stringify(after)} : ${JSON.stringify(before)};
  fs.writeFileSync(${JSON.stringify(state)}, "");
  out(JSON.stringify(s.includes("git/ref/tags/delta") ? { object: { type: "commit", sha: now.sha } } : now.releases));
  process.exit(0);
}`,
        assets: {
          "site.tar.gz": archive("site.tar.gz", { "index.html": "root" }),
          [DSITE]: archive(DSITE, { "index.html": "delta A" }),
        },
      },
      ["--out", out],
    );
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    const requests = r.calls.split("\n").filter((c) => c.startsWith("api "));
    expect(requests).toHaveLength(2);
    expect(requests[0]).toContain("git/ref/tags/delta");
    expect(requests[1]).toContain("/releases?per_page=100");
    expect(read(join(out, "delta", "index.html"))).toBe("delta A");
  });

  describe("temporary files", () => {
    const leftovers = (dir: string) => readdirSync(dir);

    it("leaves none behind after success", () => {
      const out = join(tmp("out-"), "site");
      const scratch = tmp("tmpdir-");
      const r = run(
        { pages: [[semver("1.0.0")]], assets: { "site.tar.gz": archive("site.tar.gz", { "index.html": "r" }) } },
        ["--out", out],
        { TMPDIR: scratch },
      );
      expect(r.status).toBe(0);
      expect(leftovers(scratch)).toEqual([]);
    });

    it("leaves none behind after a failure", () => {
      const out = join(tmp("out-"), "site");
      const scratch = tmp("tmpdir-");
      // The delta download fails after the root archive was downloaded into the temporary directory.
      const r = run(
        { pages: [[semver("1.0.0"), delta(A)]], assets: { "site.tar.gz": archive("site.tar.gz", { "index.html": "r" }) } },
        ["--out", out],
        { TMPDIR: scratch },
      );
      expect(r.status).toBe(1);
      expect(r.calls).toContain("release download v1.0.0");
      expect(leftovers(scratch)).toEqual([]);
    });
  });

  it.each([
    ["a missing value", ["--out"]],
    ["a flag as a value", ["--out", "--bogus"]],
    ["an unknown flag", ["--out", "x", "--bogus", "y"]],
  ])("exits 1 on %s without calling gh", (_n, args) => {
    const r = run({}, args);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.calls).toBe("");
  });

  it.each([
    ["missing --out", [], {}],
    ["missing GH_REPO", ["--out", "x"], { GH_REPO: "" }],
  ])("exits 1 on %s", (_n, args, env) => {
    const r = run({}, args, env);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
  });
});
