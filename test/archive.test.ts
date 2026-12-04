// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/release.md (RELEASE-008).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildArchive } from "../scripts/build-archive.mjs";

const script = join(import.meta.dirname, "..", "scripts", "build-archive.mjs");
const PREFIX = "sf2e-data-v1.2.3";
const LEGAL = ["LICENSE", "NOTICE", "LEGAL.md", "ATTRIBUTION.md"];
const dirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

/** A built site (`v1/`, `index.html`, `version.json`) and a root holding the legal files. */
function fixture(): { site: string; root: string } {
  const site = tempDir("archive-site-");
  mkdirSync(join(site, "v1", "demo"), { recursive: true });
  writeFileSync(join(site, "v1", "index.json"), "{}");
  writeFileSync(join(site, "v1", "demo", "2026-01-01.json"), "{}");
  writeFileSync(join(site, "index.html"), "<html></html>");
  writeFileSync(join(site, "version.json"), "{}");
  const root = tempDir("archive-root-");
  for (const f of LEGAL) writeFileSync(join(root, f), `${f}\n`);
  writeFileSync(join(root, "README.md"), "no");
  return { site, root };
}

const list = (archive: string) => {
  const r = spawnSync("tar", ["-tzf", archive], { encoding: "utf8" });
  expect(r.status, r.stderr).toBe(0);
  return r.stdout.split("\n").filter(Boolean).sort();
};

afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe("buildArchive", () => {
  it("[RELEASE-008] holds exactly <prefix>/v1/** and the four legal files", () => {
    const { site, root } = fixture();
    const out = join(tempDir("archive-out-"), "x.tar.gz");
    buildArchive({ site, prefix: PREFIX, root, out });
    const entries = list(out);
    expect(entries.filter((e) => !e.endsWith("/"))).toEqual(
      [
        `${PREFIX}/ATTRIBUTION.md`,
        `${PREFIX}/LEGAL.md`,
        `${PREFIX}/LICENSE`,
        `${PREFIX}/NOTICE`,
        `${PREFIX}/v1/demo/2026-01-01.json`,
        `${PREFIX}/v1/index.json`,
      ].sort(),
    );
    expect(entries.every((e) => e.startsWith(`${PREFIX}/`) || e === `${PREFIX}/`)).toBe(true);
    expect(entries.some((e) => /(^|\/)\._/.test(e) || e.endsWith("index.html") || e.endsWith("version.json"))).toBe(false);
  });

  it("[RELEASE-008] a missing legal file fails and writes nothing", () => {
    for (const missing of LEGAL) {
      const { site, root } = fixture();
      rmSync(join(root, missing));
      const out = join(tempDir("archive-out-"), "x.tar.gz");
      expect(() => buildArchive({ site, prefix: PREFIX, root, out })).toThrow(missing);
      expect(existsSync(out)).toBe(false);
    }
  });

  it("[RELEASE-008] a symlink among the legal files or the site fails and writes nothing", () => {
    const { site, root } = fixture();
    const out = join(tempDir("archive-out-"), "x.tar.gz");
    rmSync(join(root, "NOTICE"));
    symlinkSync(join(root, "LICENSE"), join(root, "NOTICE"));
    expect(() => buildArchive({ site, prefix: PREFIX, root, out })).toThrow(/symlink/);
    expect(existsSync(out)).toBe(false);

    const other = fixture();
    symlinkSync(join(other.root, "LICENSE"), join(other.site, "v1", "link.json"));
    expect(() => buildArchive({ site: other.site, prefix: PREFIX, root: other.root, out })).toThrow(/symlink/);
    expect(existsSync(out)).toBe(false);
  });

  it("[RELEASE-008] an AppleDouble file under v1/ fails and writes nothing", () => {
    const { site, root } = fixture();
    const base = tempDir("archive-out-");
    writeFileSync(join(site, "v1", "demo", "._2026-01-01.json"), "x");
    expect(() => buildArchive({ site, prefix: PREFIX, root, out: join(base, "x.tar.gz") })).toThrow(/AppleDouble/);
    expect(readdirSync(base)).toEqual([]);
  });

  it("[RELEASE-008] a failing tar leaves no out and no temporary file", () => {
    const { site, root } = fixture();
    const base = tempDir("archive-out-");
    const bin = tempDir("archive-bin-");
    writeFileSync(join(bin, "tar"), "#!/bin/sh\necho boom >&2\nexit 1\n", { mode: 0o755 });
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    try {
      expect(() => buildArchive({ site, prefix: PREFIX, root, out: join(base, "x.tar.gz") })).toThrow(/tar failed/);
    } finally {
      process.env.PATH = path;
    }
    expect(readdirSync(base)).toEqual([]);
  });

  it("[RELEASE-008] a site without v1/, an existing out or a bad prefix fails and keeps what exists", () => {
    const { site, root } = fixture();
    const base = tempDir("archive-out-");
    const out = join(base, "x.tar.gz");
    for (const prefix of ["", ".", "..", "a/b", "-x", "a b", "../x"]) {
      expect(() => buildArchive({ site, prefix, root, out })).toThrow(/prefix/);
    }
    expect(() => buildArchive({ site: join(site, "nope"), prefix: PREFIX, root, out })).toThrow(/v1/);
    expect(existsSync(out)).toBe(false);
    writeFileSync(out, "keep");
    expect(() => buildArchive({ site, prefix: PREFIX, root, out })).toThrow(/exist/);
    expect(readdirSync(base)).toEqual(["x.tar.gz"]);
  });
});

describe("build-archive CLI", () => {
  const run = (args: string[], cwd: string) => spawnSync("node", [script, ...args], { cwd, env: { PATH: process.env.PATH ?? "" }, encoding: "utf8" });

  it("[RELEASE-008] archives from the current directory", () => {
    const { site, root } = fixture();
    const out = join(tempDir("archive-out-"), "x.tar.gz");
    const r = run(["--site", site, "--prefix", PREFIX, "--out", out], root);
    expect(r.status, r.stderr).toBe(0);
    expect(list(out)).toContain(`${PREFIX}/NOTICE`);
  });

  it("[RELEASE-008] exits 1 on a missing option or file and writes nothing", () => {
    const { site, root } = fixture();
    const out = join(tempDir("archive-out-"), "x.tar.gz");
    expect(run(["--site", site, "--prefix", PREFIX], root).status).toBe(1);
    rmSync(join(root, "LEGAL.md"));
    const r = run(["--site", site, "--prefix", PREFIX, "--out", out], root);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("build-archive:");
    expect(existsSync(out)).toBe(false);
  });
});
