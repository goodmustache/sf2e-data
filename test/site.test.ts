// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/release.md (RELEASE-005).
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildSite } from "../scripts/build-site.mjs";

const repoRoot = join(import.meta.dirname, "..");
const script = join(repoRoot, "scripts", "build-site.mjs");
const SHA = "0123456789abcdef0123456789abcdef01234567";
const SCHEMA_SHA = "89abcdef0123456789abcdef0123456789abcdef";
const upstreams = { "sf2e-schema": { repo: "goodmustache/sf2e-schema", ref: "v0.2.0", commit: SCHEMA_SHA } };
const deltaUpstreams = { "sf2e-schema": { repo: "goodmustache/sf2e-schema", ref: "delta", commit: SCHEMA_SHA } };
const dirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

/** A repository root with the real sources, the fixtures, `package.json` and a populated `dist/`. */
function fakeRoot(): string {
  const root = tempDir("site-root-");
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "x", version: "1.2.3" }));
  cpSync(join(repoRoot, "sources"), join(root, "sources"), { recursive: true });
  cpSync(join(repoRoot, "fixtures"), join(root, "fixtures"), { recursive: true });
  cpSync(join(repoRoot, "reserved-terms.yaml"), join(root, "reserved-terms.yaml"));
  mkdirSync(join(root, "dist"));
  writeFileSync(join(root, "dist", "old.txt"), "old");
  return root;
}

const snapshot = (dir: string) => readdirSync(dir, { recursive: true }).sort();

afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe("buildSite", () => {
  it("[RELEASE-005] writes the real sources' bundles, the landing page and version.json", () => {
    const root = fakeRoot();
    const out = join(tempDir("site-out-"), "site");
    buildSite({ channel: "semver", commit: SHA, upstreams, root, out });
    expect(readdirSync(out).sort()).toEqual(["index.html", "v1", "version.json"]);
    const manifest = JSON.parse(readFileSync(join(out, "v1", "index.json"), "utf8"));
    expect(JSON.stringify(manifest)).not.toContain("fixture-core");
    expect(readdirSync(join(out, "v1")).sort()).toEqual(["index.json"]);
    expect(JSON.parse(readFileSync(join(out, "version.json"), "utf8"))).toEqual({
      channel: "semver",
      version: "1.2.3",
      commit: SHA,
      upstreams,
    });
    expect(readFileSync(join(out, "index.html"), "utf8")).toContain('href="https://github.com/goodmustache/sf2e-data"');
  });

  it("[RELEASE-005] a delta upstream's ref is delta, and a fork's repository reaches the landing page", () => {
    const out = join(tempDir("site-out-"), "site");
    buildSite({ channel: "delta", commit: SHA, upstreams: deltaUpstreams, repository: "acme/fork", root: fakeRoot(), out });
    expect(JSON.parse(readFileSync(join(out, "version.json"), "utf8")).upstreams).toEqual(deltaUpstreams);
    const html = readFileSync(join(out, "index.html"), "utf8");
    expect(html).toContain('href="https://github.com/acme/fork"');
    expect(html).not.toContain("goodmustache/sf2e-data");
  });

  it("[RELEASE-005] builds the real repository when root is omitted", () => {
    const out = join(tempDir("site-out-"), "site");
    const prev = process.cwd();
    process.chdir(repoRoot);
    try {
      buildSite({ channel: "delta", commit: SHA, upstreams: deltaUpstreams, out });
    } finally {
      process.chdir(prev);
    }
    expect(existsSync(join(out, "v1", "index.json"))).toBe(true);
  });

  it("[RELEASE-005] refuses a non-empty out and leaves it untouched", () => {
    const root = fakeRoot();
    const before = snapshot(root);
    for (const out of [root, join(root, "dist"), join(root, "sources")]) {
      expect(() => buildSite({ channel: "delta", commit: SHA, upstreams: deltaUpstreams, root, out })).toThrow(/empty/);
    }
    expect(snapshot(root)).toEqual(before);
    expect(readFileSync(join(root, "dist", "old.txt"), "utf8")).toBe("old");

    const stale = tempDir("site-out-");
    writeFileSync(join(stale, "old.txt"), "x");
    expect(() => buildSite({ channel: "delta", commit: SHA, upstreams: deltaUpstreams, root, out: stale })).toThrow(/empty/);
    expect(readdirSync(stale)).toEqual(["old.txt"]);
  });

  it("[RELEASE-005] refuses an out that is a file, or a symlink even to an empty directory", () => {
    const root = fakeRoot();
    const base = tempDir("site-out-");
    const file = join(base, "f");
    writeFileSync(file, "keep");
    expect(() => buildSite({ channel: "delta", commit: SHA, upstreams: deltaUpstreams, root, out: file })).toThrow(/empty/);
    expect(readFileSync(file, "utf8")).toBe("keep");

    const target = join(base, "target");
    mkdirSync(target);
    const link = join(base, "link");
    symlinkSync(target, link);
    expect(() => buildSite({ channel: "delta", commit: SHA, upstreams: deltaUpstreams, root, out: link })).toThrow(/symlink/);
    expect(readdirSync(target)).toEqual([]);

    const dangling = join(base, "dangling");
    symlinkSync(join(base, "nowhere"), dangling);
    expect(() => buildSite({ channel: "delta", commit: SHA, upstreams: deltaUpstreams, root, out: dangling })).toThrow(/symlink/);
    expect(existsSync(join(base, "nowhere"))).toBe(false);
  });

  it("[RELEASE-005] works when out is an existing empty directory", () => {
    const out = tempDir("site-out-");
    buildSite({ channel: "delta", commit: SHA, upstreams: deltaUpstreams, root: fakeRoot(), out });
    expect(existsSync(join(out, "version.json"))).toBe(true);
  });

  it("[RELEASE-005] writes nothing on an invalid channel, commit, upstreams or repository", () => {
    const root = fakeRoot();
    const out = join(tempDir("site-out-"), "site");
    const ok = { channel: "semver" as const, commit: SHA, upstreams, root, out };
    const bad: [string, () => void][] = [
      ["channel", () => buildSite({ ...ok, channel: "beta" as "delta" })],
      ["commit", () => buildSite({ ...ok, commit: "abc" })],
      ["commit", () => buildSite({ ...ok, commit: SHA.toUpperCase() })],
      ["upstreams", () => buildSite({ ...ok, upstreams: {} })],
      ["upstreams", () => buildSite({ ...ok, upstreams: { "sf2e-schema": { ...upstreams["sf2e-schema"], commit: "abc" } } })],
      ["upstreams", () => buildSite({ ...ok, upstreams: { "sf2e-schema": { ...upstreams["sf2e-schema"], repo: "a/b/c" } } })],
      ["upstreams", () => buildSite({ ...ok, upstreams: { "sf2e-schema": { ...upstreams["sf2e-schema"], ref: "delta" } } })],
      ["upstreams", () => buildSite({ ...ok, channel: "delta", upstreams })],
      ["upstreams", () => buildSite({ ...ok, upstreams: { other: upstreams["sf2e-schema"] } })],
      ["repository", () => buildSite({ ...ok, repository: 'a/b"><script>' })],
      ["repository", () => buildSite({ ...ok, repository: "owner/." })],
    ];
    for (const [what, call] of bad) expect(call, what).toThrow(new RegExp(what));
    expect(existsSync(out)).toBe(false);
  });
});

describe("build-site CLI", () => {
  const env = (extra: Record<string, string> = {}) => ({ PATH: process.env.PATH ?? "", ...extra });
  function run(args: string[], cwd: string, extra: Record<string, string> = {}) {
    return spawnSync("node", [script, ...args], { cwd, env: env(extra), encoding: "utf8" });
  }
  function upstreamsFile(value: unknown = deltaUpstreams): string {
    const file = join(tempDir("site-up-"), "upstreams.json");
    writeFileSync(file, JSON.stringify(value));
    return file;
  }

  it("[RELEASE-005] builds from the current directory, with GITHUB_REPOSITORY for links", () => {
    const root = fakeRoot();
    const out = join(tempDir("site-out-"), "site");
    const r = run(["--channel", "delta", "--commit", SHA, "--upstreams", upstreamsFile(), "--out", out], root, { GITHUB_REPOSITORY: "acme/fork" });
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(join(out, "index.html"), "utf8")).toContain('href="https://github.com/acme/fork"');
    expect(JSON.parse(readFileSync(join(out, "version.json"), "utf8")).upstreams).toEqual(deltaUpstreams);
  });

  it("[RELEASE-005] treats an empty GITHUB_REPOSITORY as unset", () => {
    const out = join(tempDir("site-out-"), "site");
    const r = run(["--channel", "delta", "--commit", SHA, "--upstreams", upstreamsFile(), "--out", out], fakeRoot(), { GITHUB_REPOSITORY: "" });
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(join(out, "index.html"), "utf8")).toContain('href="https://github.com/goodmustache/sf2e-data"');
  });

  it("[RELEASE-005] fails and writes nothing on a bad option or a bad upstream file", () => {
    const root = fakeRoot();
    const out = join(tempDir("site-out-"), "site");
    const file = upstreamsFile();
    const base = ["--channel", "delta", "--commit", SHA, "--upstreams", file, "--out", out];
    const cases: string[][] = [
      base.slice(0, -2),
      [...base, "--bogus", "x"],
      ["--channel", "--commit", SHA, "--upstreams", file, "--out", out],
      ["--channel", "beta", ...base.slice(2)],
      ["--channel", "delta", "--commit", "abc", ...base.slice(4)],
      [...base.slice(0, 4), "--upstreams", join(tempDir("site-up-"), "missing.json"), "--out", out],
      [...base.slice(0, 4), "--upstreams", upstreamsFile("not an object"), "--out", out],
      [...base.slice(0, 4), "--upstreams", upstreamsFile({}), "--out", out],
    ];
    for (const args of cases) {
      const r = run(args, root);
      expect(r.status, args.join(" ")).toBe(1);
      expect(r.stdout).toBe("");
      expect(r.stderr).toContain("build-site:");
    }
    const bad = join(tempDir("site-up-"), "upstreams.json");
    writeFileSync(bad, "{ nope");
    expect(run([...base.slice(0, 4), "--upstreams", bad, "--out", out], root).status).toBe(1);
    expect(existsSync(out)).toBe(false);
  });

  it("[RELEASE-005] refuses the repository root and dist/ as out", () => {
    const root = fakeRoot();
    const before = snapshot(root);
    for (const out of [".", "dist"]) {
      const r = run(["--channel", "delta", "--commit", SHA, "--upstreams", upstreamsFile(), "--out", out], root);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("empty");
    }
    expect(snapshot(root)).toEqual(before);
  });
});
