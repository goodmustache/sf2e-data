// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/release.md (RELEASE-008).
import { testEnv } from "./helpers/env.ts";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { buildArchive } from "../scripts/build-archive.mjs";
import { escapeForLog } from "../scripts/cli.mjs";

// Tests here start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

const script = join(import.meta.dirname, "..", "scripts", "build-archive.mjs");
const PREFIX = "sf2e-data-v1.2.3";
const LEGAL = ["LICENSE", "NOTICE", "LEGAL.md", "ATTRIBUTION.md"];
/** A directory name part that would start a workflow command if a message printed it raw. */
const ODD = "\n::error::x";
const dirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

/** A built site (`v1/`, `index.html`, `version.json`) and a root holding the legal files, in directories whose names end in `name`. */
function fixture(name = ""): { site: string; root: string } {
  const site = join(tempDir("archive-site-"), `site${name}`);
  mkdirSync(join(site, "v1", "demo"), { recursive: true });
  writeFileSync(join(site, "v1", "index.json"), "{}");
  writeFileSync(join(site, "v1", "demo", "2026-01-01.json"), "{}");
  writeFileSync(join(site, "index.html"), "<html></html>");
  writeFileSync(join(site, "version.json"), "{}");
  const root = join(tempDir("archive-root-"), `root${name}`);
  mkdirSync(root);
  for (const f of LEGAL) writeFileSync(join(root, f), `${f}\n`);
  writeFileSync(join(root, "README.md"), "no");
  return { site, root };
}

const list = (archive: string) => {
  const r = spawnSync("tar", ["-tzf", archive], {
    encoding: "utf8",
    env: testEnv(),
  });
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
    expect(
      entries.every((e) => e.startsWith(`${PREFIX}/`) || e === `${PREFIX}/`),
    ).toBe(true);
    expect(
      entries.some(
        (e) =>
          /(^|\/)\._/.test(e) ||
          e.endsWith("index.html") ||
          e.endsWith("version.json"),
      ),
    ).toBe(false);
  });

  it.each(LEGAL)(
    "[RELEASE-008] a missing %s fails, naming the root escaped, and writes nothing",
    (missing) => {
      const { site, root } = fixture(ODD);
      rmSync(join(root, missing));
      const out = join(tempDir("archive-out-"), "x.tar.gz");
      expect(() => buildArchive({ site, prefix: PREFIX, root, out })).toThrow(
        new Error(`missing ${missing} in ${escapeForLog(root)}`),
      );
      expect(existsSync(out)).toBe(false);
    },
  );

  it("[RELEASE-008] a symlink among the legal files or the site fails, naming it escaped, and writes nothing", () => {
    const { site, root } = fixture();
    const out = join(tempDir("archive-out-"), "x.tar.gz");
    rmSync(join(root, "NOTICE"));
    symlinkSync(join(root, "LICENSE"), join(root, "NOTICE"));
    expect(() => buildArchive({ site, prefix: PREFIX, root, out })).toThrow(
      new Error("NOTICE is a symlink"),
    );
    expect(existsSync(out)).toBe(false);

    const other = fixture(ODD);
    const link = join(other.site, "v1", "link##[error]x.json");
    symlinkSync(join(other.root, "LICENSE"), link);
    expect(() =>
      buildArchive({ site: other.site, prefix: PREFIX, root: other.root, out }),
    ).toThrow(new Error(`${escapeForLog(link)} is a symlink`));
    expect(existsSync(out)).toBe(false);
  });

  it("[RELEASE-008] an AppleDouble file under v1/ fails, naming it escaped, and writes nothing", () => {
    const { site, root } = fixture();
    const base = tempDir("archive-out-");
    const apple = join(site, "v1", "demo", `._2026-01-01${ODD}.json`);
    writeFileSync(apple, "x");
    expect(() =>
      buildArchive({ site, prefix: PREFIX, root, out: join(base, "x.tar.gz") }),
    ).toThrow(new Error(`${escapeForLog(apple)} is an AppleDouble file`));
    expect(readdirSync(base)).toEqual([]);
  });

  it.each(["", ".", "..", "a/b", "-x", "a b", "../x", `x${ODD}`])(
    "[RELEASE-008] a bad prefix %j fails, naming it escaped, and writes nothing",
    (prefix) => {
      const { site, root } = fixture(ODD);
      const base = join(tempDir("archive-out-"), `out${ODD}`);
      mkdirSync(base);
      const out = join(base, "x.tar.gz");
      expect(() => buildArchive({ site, prefix, root, out })).toThrow(
        new Error(
          `prefix must be a plain file name, got ${escapeForLog(prefix)}`,
        ),
      );
      expect(readdirSync(base)).toEqual([]);
    },
  );

  it("[RELEASE-008] a site without v1/ or an existing out fails, naming it escaped, and keeps what exists", () => {
    const { site, root } = fixture(ODD);
    const base = join(tempDir("archive-out-"), `out${ODD}`);
    mkdirSync(base);
    const out = join(base, "x.tar.gz");
    expect(() =>
      buildArchive({ site: join(site, "nope"), prefix: PREFIX, root, out }),
    ).toThrow(
      new Error(
        `site has no v1 directory: ${escapeForLog(join(site, "nope", "v1"))}`,
      ),
    );
    expect(existsSync(out)).toBe(false);
    writeFileSync(out, "keep");
    expect(() => buildArchive({ site, prefix: PREFIX, root, out })).toThrow(
      new Error(`out ${escapeForLog(out)} already exists`),
    );
    expect(readdirSync(base)).toEqual(["x.tar.gz"]);
  });
});

describe("build-archive CLI", () => {
  const run = (
    args: string[],
    cwd: string,
    extra: Record<string, string> = {},
  ) =>
    spawnSync(process.execPath, ["--no-env-file", script, ...args], {
      cwd,
      env: testEnv(extra),
      encoding: "utf8",
    });

  it("[RELEASE-008] archives from the current directory", () => {
    const { site, root } = fixture();
    const out = join(tempDir("archive-out-"), "x.tar.gz");
    const r = run(["--site", site, "--prefix", PREFIX, "--out", out], root);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(list(out)).toEqual([
      "sf2e-data-v1.2.3/",
      "sf2e-data-v1.2.3/ATTRIBUTION.md",
      "sf2e-data-v1.2.3/LEGAL.md",
      "sf2e-data-v1.2.3/LICENSE",
      "sf2e-data-v1.2.3/NOTICE",
      "sf2e-data-v1.2.3/v1/",
      "sf2e-data-v1.2.3/v1/demo/",
      "sf2e-data-v1.2.3/v1/demo/2026-01-01.json",
      "sf2e-data-v1.2.3/v1/index.json",
    ]);
  });

  it("[RELEASE-008] exits 1 on a missing option or file and writes nothing", () => {
    const { site, root } = fixture();
    const out = join(tempDir("archive-out-"), "x.tar.gz");
    const usage = run(["--site", site, "--prefix", PREFIX], root);
    expect(usage.stderr).toBe("build-archive: missing --out\n");
    expect(usage.status).toBe(1);
    rmSync(join(root, "LEGAL.md"));
    const r = run(["--site", site, "--prefix", PREFIX, "--out", out], root);
    expect(r.stderr).toBe(
      `build-archive: missing LEGAL.md in ${escapeForLog(realpathSync(root))}\n`,
    );
    expect(r.status).toBe(1);
    expect(existsSync(out)).toBe(false);
  });

  it("[RELEASE-009] quotes a system error's message", () => {
    const { site, root } = fixture();
    const file = join(tempDir("archive-out-"), "file");
    writeFileSync(file, "");
    const out = join(file, "d\n::error::x", "x.tar.gz");
    let message = "";
    try {
      mkdirSync(dirname(out), { recursive: true });
    } catch (e) {
      message = (e as Error).message;
    }
    const r = run(["--site", site, "--prefix", PREFIX, "--out", out], root);
    expect(r.stderr).toBe(`build-archive: ${escapeForLog(message)}\n`);
    expect(r.status).toBe(1);
  });

  // macOS adds __CF_USER_TEXT_ENCODING to every process it starts.
  it("[RELEASE-008] runs tar with only PATH and COPYFILE_DISABLE, and a failing tar leaves no out or temporary file, its text escaped", () => {
    const { site, root } = fixture();
    const base = tempDir("archive-out-");
    const bin = tempDir("archive-bin-");
    writeFileSync(
      join(bin, "tar"),
      `#!${process.execPath} --no-env-file\nprocess.stderr.write(JSON.stringify(Object.keys(process.env).filter((k) => k !== "__CF_USER_TEXT_ENCODING").sort()) + "\\n::error::boom");\nprocess.exit(1);\n`,
      { mode: 0o755 },
    );
    const extra = {
      PATH: `${bin}${delimiter}${process.env["PATH"]}`,
      SECRET: "x",
    };
    const r = run(
      ["--site", site, "--prefix", PREFIX, "--out", join(base, "x.tar.gz")],
      root,
      extra,
    );
    expect(r.stderr).toBe(
      `build-archive: tar failed: ${escapeForLog('["COPYFILE_DISABLE","PATH"]\n::error::boom')}\n`,
    );
    expect(r.status).toBe(1);
    expect(readdirSync(base)).toEqual([]);
  });
});
