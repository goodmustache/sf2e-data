// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/release.md (RELEASE-005).
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, describe, expect, it, vi } from "vitest";
import { escapeForLog } from "../scripts/cli.mjs";
import { chooseSites, type Release } from "../scripts/pages.mjs";
import { NETWORK_TEST_ENV, networkNames, testEnv } from "./helpers/env.ts";
import { wording } from "./helpers/wording.ts";

// Tests here start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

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

const rel = (
  tag: string,
  assets: (string | { name: string; state: string })[],
  over: Partial<Release> = {},
): Release => ({
  tag_name: tag,
  draft: false,
  prerelease: false,
  assets: assets.map((a) =>
    typeof a === "string" ? { name: a, state: "uploaded" } : a,
  ),
  ...over,
});
const semver = (v: string, over: Partial<Release> = {}) =>
  rel(`v${v}`, ["site.tar.gz", `sf2e-data-v${v}.tar.gz`], over);
const buildNames = (sha: string, run = 1, attempt = 1) => [
  `site-${sha}-${run}-${attempt}.tar.gz`,
  `version-${sha}-${run}-${attempt}.json`,
  `sf2e-data-${sha}-${run}-${attempt}.tar.gz`,
];
const delta = (
  sha: string,
  over: Partial<Release> = {},
  run = 1,
  attempt = 1,
) => rel("delta", buildNames(sha, run, attempt), { prerelease: true, ...over });
const DSITE = `site-${A}-1-1.tar.gz`;

describe("chooseSites [RELEASE-005]", () => {
  it.each([
    ["a number", 7],
    ["null", null],
    ["an array", ["v1.0.0"]],
  ])(
    "[RELEASE-009] throws on a published release whose tag_name is %s, as the workflow's jq does",
    (_n, tag) => {
      const bad = { ...semver("1.0.0"), tag_name: tag as unknown as string };
      expect(() =>
        chooseSites({ releases: [bad, delta(A)], deltaCommit: A }),
      ).toThrow(
        `a release's tag_name must be a string, got ${escapeForLog(String(tag))}`,
      );
    },
  );

  it("[RELEASE-009] skips the tag_name of a draft or prerelease", () => {
    const draft = {
      ...semver("2.0.0", { draft: true }),
      tag_name: 7 as unknown as string,
    };
    const pre = {
      ...semver("3.0.0", { prerelease: true }),
      tag_name: null as unknown as string,
    };
    expect(
      chooseSites({
        releases: [draft, pre, semver("1.0.0")],
        deltaCommit: undefined,
      }).root,
    ).toEqual({ tag: "v1.0.0", asset: "site.tar.gz" });
  });

  it.each([
    ["a number", 7],
    ["null", null],
  ])(
    "[RELEASE-009] throws on an uploaded asset whose name is %s, as the workflow's jq does",
    (_n, name) => {
      const bad = {
        ...semver("1.0.0"),
        assets: [{ name: name as unknown as string, state: "uploaded" }],
      };
      expect(() =>
        chooseSites({ releases: [bad], deltaCommit: undefined }),
      ).toThrow(
        `an asset name must be a string, got ${escapeForLog(String(name))}`,
      );
    },
  );

  it("[RELEASE-009] throws on an asset that is not an object", () => {
    const bad = {
      ...semver("1.0.0"),
      assets: [null as unknown as { name: string; state: string }],
    };
    expect(() =>
      chooseSites({ releases: [bad], deltaCommit: undefined }),
    ).toThrow(new Error('an asset must be an object, got "null"'));
  });

  it.each(["v1.0.0\n::error::x", "x\nv1.0.0", "vnext", "v1.0"])(
    "ignores a release tagged %j",
    (tag) => {
      const bad = rel(tag, ["site.tar.gz"]);
      expect(() =>
        chooseSites({ releases: [bad], deltaCommit: undefined }),
      ).toThrow(
        new Error(
          "no site to publish: no semver release with a site and no delta site",
        ),
      );
      expect(
        chooseSites({ releases: [bad, delta(A)], deltaCommit: A }).root,
      ).toEqual({ tag: "delta", asset: DSITE });
    },
  );

  it("uses semver at the root and delta at /delta/", () => {
    expect(
      chooseSites({ releases: [delta(A), semver("1.0.0")], deltaCommit: A }),
    ).toEqual({
      root: { tag: "v1.0.0", asset: "site.tar.gz" },
      delta: { tag: "delta", asset: DSITE },
    });
  });

  it("with delta only, the root is delta too", () => {
    const site = { tag: "delta", asset: DSITE };
    expect(chooseSites({ releases: [delta(A)], deltaCommit: A })).toEqual({
      root: site,
      delta: site,
    });
  });

  it("with semver only there is no delta", () => {
    expect(chooseSites({ releases: [semver("1.0.0")] })).toEqual({
      root: { tag: "v1.0.0", asset: "site.tar.gz" },
    });
  });

  it("a semver rebuild's site beats site.tar.gz", () => {
    const r = rel("v1.0.0", ["site.tar.gz", "site-100-1.tar.gz"]);
    expect(chooseSites({ releases: [r] }).root).toEqual({
      tag: "v1.0.0",
      asset: "site-100-1.tar.gz",
    });
  });

  it("uses the highest rebuilt site, comparing the run and attempt numerically", () => {
    const pick = (...names: string[]) =>
      chooseSites({ releases: [rel("v1.0.0", ["site.tar.gz", ...names])] }).root
        .asset;
    expect(pick("site-9-1.tar.gz", "site-10-1.tar.gz")).toBe(
      "site-10-1.tar.gz",
    );
    expect(
      pick("site-9-9.tar.gz", "site-9-10.tar.gz", "site-8-99.tar.gz"),
    ).toBe("site-9-10.tar.gz");
    expect(pick("site-3000000000-1.tar.gz", "site-2999999999-7.tar.gz")).toBe(
      "site-3000000000-1.tar.gz",
    );
  });

  it("a release with only a rebuilt site has a site", () => {
    const releases = [rel("v1.1.0", ["site-5-1.tar.gz"]), semver("1.0.0")];
    expect(chooseSites({ releases }).root).toEqual({
      tag: "v1.1.0",
      asset: "site-5-1.tar.gz",
    });
  });

  it("ignores a rebuilt site's malformed or delta-style names", () => {
    const names = [
      "site-05-1.tar.gz",
      "site-5.tar.gz",
      `site-${A}-5-1.tar.gz`,
      "site-5-1.tar.gz.sig",
      "site-5-1.json",
    ];
    expect(() => chooseSites({ releases: [rel("v1.0.0", names)] })).toThrow(
      new Error(
        "no site to publish: no semver release with a site and no delta site",
      ),
    );
    expect(
      chooseSites({ releases: [rel("v1.0.0", ["site.tar.gz", ...names])] }).root
        .asset,
    ).toBe("site.tar.gz");
  });

  it("ignores assets that are not uploaded", () => {
    const pending = (name: string) => ({ name, state: "starter" });
    const r = rel("v1.0.0", ["site.tar.gz", pending("site-9-1.tar.gz")]);
    expect(chooseSites({ releases: [r] }).root.asset).toBe("site.tar.gz");
    expect(() =>
      chooseSites({ releases: [rel("v1.0.0", [pending("site.tar.gz")])] }),
    ).toThrow(
      new Error(
        "no site to publish: no semver release with a site and no delta site",
      ),
    );
    const unfinished = {
      ...delta(A),
      assets: delta(A).assets.map((a) => ({ ...a, state: "starter" })),
    };
    expect(() =>
      chooseSites({ releases: [unfinished], deltaCommit: A }),
    ).toThrow(
      new Error(
        "no site to publish: no semver release with a site and no delta site",
      ),
    );
  });

  it("delta's site is the current build's, by run then attempt", () => {
    const d = rel(
      "delta",
      [
        ...buildNames(A, 9, 1),
        ...buildNames(A, 10, 1),
        ...buildNames(B, 99, 1),
      ],
      { prerelease: true },
    );
    expect(chooseSites({ releases: [d], deltaCommit: A }).delta).toEqual({
      tag: "delta",
      asset: `site-${A}-10-1.tar.gz`,
    });
  });

  it("delta falls back to the older complete build when the newer one lacks a file", () => {
    const d = rel(
      "delta",
      [...buildNames(A, 9, 1), ...buildNames(A, 10, 1).slice(0, 2)],
      { prerelease: true },
    );
    expect(chooseSites({ releases: [d], deltaCommit: A }).delta?.asset).toBe(
      `site-${A}-9-1.tar.gz`,
    );
  });

  it.each([
    ["site", 0],
    ["version", 1],
    ["bundle", 2],
  ] as const)(
    "a delta build missing its %s has no delta site",
    (_file, missing) => {
      const d = rel(
        "delta",
        buildNames(A).filter((_, i) => i !== missing),
        { prerelease: true },
      );
      expect(
        chooseSites({ releases: [d, semver("1.0.0")], deltaCommit: A }).delta,
      ).toBeUndefined();
      expect(() => chooseSites({ releases: [d], deltaCommit: A })).toThrow(
        new Error(
          "no site to publish: no semver release with a site and no delta site",
        ),
      );
    },
  );

  it("ignores old-style delta names", () => {
    const d = rel(
      "delta",
      [`site-${A}.tar.gz`, `version-${A}.json`, `sf2e-data-${A}.tar.gz`],
      { prerelease: true },
    );
    expect(() => chooseSites({ releases: [d], deltaCommit: A })).toThrow(
      new Error(
        "no site to publish: no semver release with a site and no delta site",
      ),
    );
  });

  it("falls back past a newer release without site.tar.gz", () => {
    const releases = [
      rel("v2.0.0", ["sf2e-data-v2.0.0.tar.gz"]),
      semver("1.0.0"),
    ];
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

  it('[RELEASE-005] counts only a draft or prerelease of true, as the workflow\'s jq does, so "false" is neither', () => {
    const notTrue = "false" as unknown as boolean;
    // Kills `!r.draft` (truthiness) in either filter and in the delta lookup.
    expect(
      chooseSites({
        releases: [semver("2.0.0", { draft: notTrue }), semver("1.0.0")],
      }).root.tag,
    ).toBe("v2.0.0");
    expect(
      chooseSites({
        releases: [semver("2.0.0", { prerelease: notTrue }), semver("1.0.0")],
      }).root.tag,
    ).toBe("v2.0.0");
    expect(
      chooseSites({ releases: [delta(A, { draft: notTrue })], deltaCommit: A })
        .delta,
    ).toEqual({ tag: "delta", asset: DSITE });
  });

  it.each([
    ["draft", { draft: "false" as unknown as boolean }],
    ["prerelease", { prerelease: "false" as unknown as boolean }],
  ] as const)(
    '[RELEASE-005] a release with %s of "false" is still checked for a string tag_name',
    (_flag, over) => {
      const bad = {
        ...semver("1.0.0", over),
        tag_name: 7 as unknown as string,
      };
      expect(() =>
        chooseSites({ releases: [bad, delta(A)], deltaCommit: A }),
      ).toThrow(new Error('a release\'s tag_name must be a string, got "7"'));
    },
  );

  it("finds the highest among 150 releases", () => {
    const releases = Array.from({ length: 150 }, (_, i) =>
      semver(`0.${i}.0`),
    ).reverse();
    expect(chooseSites({ releases }).root.tag).toBe("v0.149.0");
  });

  it("ignores a delta release whose assets are for another commit", () => {
    expect(
      chooseSites({ releases: [delta(B), semver("1.0.0")], deltaCommit: A })
        .delta,
    ).toBeUndefined();
    expect(() => chooseSites({ releases: [delta(B)], deltaCommit: A })).toThrow(
      new Error(
        "no site to publish: no semver release with a site and no delta site",
      ),
    );
  });

  it("ignores a draft delta release and a delta without a tag commit", () => {
    expect(() =>
      chooseSites({ releases: [delta(A, { draft: true })], deltaCommit: A }),
    ).toThrow(
      new Error(
        "no site to publish: no semver release with a site and no delta site",
      ),
    );
    expect(() => chooseSites({ releases: [delta(A)] })).toThrow(
      new Error(
        "no site to publish: no semver release with a site and no delta site",
      ),
    );
  });

  it("throws when neither site exists", () => {
    expect(() => chooseSites({ releases: [], deltaCommit: A })).toThrow(
      new Error(
        "no site to publish: no semver release with a site and no delta site",
      ),
    );
  });
});

describe("pages.mjs [RELEASE-005]", () => {
  /** A tar.gz whose root is a site containing `files` (path -> content). */
  /** An archive of `files`, whose entries are named `entries` when given, else `./<path>`. */
  function archive(
    name: string,
    files: Record<string, string>,
    entries: string[] = ["."],
  ) {
    const src = tmp("src-");
    for (const [p, c] of Object.entries(files)) {
      mkdirSync(join(src, p, ".."), { recursive: true });
      writeFileSync(join(src, p), c);
    }
    const dir = tmp("assets-");
    const file = join(dir, name);
    const r = spawnSync("tar", ["-czf", file, "-C", src, ...entries], {
      env: testEnv(),
    });
    expect(r.status).toBe(0);
    return file;
  }

  interface Setup {
    pages?: Release[][];
    ref?: string;
    assets?: Record<string, string>;
    fail?: string;
    /** Appended to the stub's download failure message. */
    noise?: string;
    /** Puts a `tar` on PATH that records its env names and runs the real one. */
    tar?: string;
  }

  function run(
    s: Setup,
    args: string[],
    env: Record<string, string | undefined> = {},
  ) {
    const dir = tmp("stub-");
    const log = join(dir, "calls.log");
    const gh = join(dir, "gh");
    const ref =
      s.ref ??
      `out(JSON.stringify({ object: { type: "commit", sha: "${A}" } }));`;
    writeFileSync(
      gh,
      `#!${process.execPath} --no-env-file
const fs = require("node:fs");
const path = require("node:path");
const a = process.argv.slice(2);
fs.writeFileSync(${JSON.stringify(join(dir, "cwd"))}, process.cwd());
const s = a.join(" ");
fs.appendFileSync(${JSON.stringify(log)}, s + "\\n");
fs.appendFileSync(${JSON.stringify(join(dir, "envs.log"))}, "gh " + Object.keys(process.env).filter((k) => k !== "__CF_USER_TEXT_ENCODING").sort().join(" ") + "\\n");
const out = (x) => process.stdout.write(x);
const fail = (x) => { process.stderr.write(x + "\\n"); process.exit(1); };
const assets = ${JSON.stringify(s.assets ?? {})};
${s.fail ?? ""}
if (a[0] === "release" && a[1] === "download") {
  const name = a[a.indexOf("--pattern") + 1];
  const dir = a[a.indexOf("--dir") + 1];
  if (!assets[name]) fail("no asset " + name + ${JSON.stringify(s.noise ?? "")});
  fs.copyFileSync(assets[name], path.join(dir, name));
} else if (s.includes("git/ref/tags/delta")) { ${ref} }
else if (s.includes("/releases?per_page=100") && s.includes("--slurp")) { out(JSON.stringify(${JSON.stringify(s.pages ?? [[]])})); }
else fail("unexpected " + s);
`,
    );
    chmodSync(gh, 0o755);
    if (s.tar !== undefined) {
      writeFileSync(
        join(dir, "tar"),
        `#!${process.execPath} --no-env-file
require("node:fs").appendFileSync(${JSON.stringify(join(dir, "envs.log"))}, "tar " + Object.keys(process.env).filter((k) => k !== "__CF_USER_TEXT_ENCODING").sort().join(" ") + "\\n");
process.exit(require("node:child_process").spawnSync(${JSON.stringify(s.tar)}, process.argv.slice(2), { stdio: "inherit" }).status ?? 1);
`,
      );
      chmodSync(join(dir, "tar"), 0o755);
    }
    const r = spawnSync(process.execPath, ["--no-env-file", script, ...args], {
      cwd: dir,
      encoding: "utf8",
      env: testEnv({
        PATH: `${dir}${delimiter}${process.env["PATH"]}`,
        GH_REPO: "o/r",
        GH_TOKEN: "t",
        ...env,
      }),
    });
    const envs = existsSync(join(dir, "envs.log"))
      ? readFileSync(join(dir, "envs.log"), "utf8").trim().split("\n")
      : [];
    return {
      ...r,
      dir,
      envs,
      cwd: existsSync(join(dir, "cwd"))
        ? readFileSync(join(dir, "cwd"), "utf8")
        : "",
      calls: existsSync(log) ? readFileSync(log, "utf8") : "",
    };
  }

  const read = (p: string) => readFileSync(p, "utf8");

  it("runs from a directory of its own, not the repository", () => {
    const r = run({ pages: [[semver("1.0.0")]] }, [
      "--out",
      join(tmp("out-"), "site"),
    ]);
    expect(realpathSync(r.cwd)).toBe(realpathSync(r.dir));
  });

  it("[RELEASE-014] gh gets only GH_REPO, GH_TOKEN, HOME and PATH, and tar only HOME and PATH", () => {
    const realTar = spawnSync("sh", ["-c", "command -v tar"], {
      encoding: "utf8",
      env: testEnv(),
    }).stdout.trim();
    const out = join(tmp("out-"), "site");
    const r = run(
      {
        pages: [[semver("1.0.0"), delta(A)]],
        assets: {
          "site.tar.gz": archive("site.tar.gz", { "index.html": "root" }),
          [DSITE]: archive("d.tar.gz", { "index.html": "delta" }),
        },
        tar: realTar,
      },
      ["--out", out],
      { HOME: tmpdir(), SECRET: "s" },
    );
    expect([r.status, r.stderr]).toEqual([0, ""]);
    expect(read(join(out, "delta", "index.html"))).toBe("delta");
    expect(r.envs.filter((e) => e.startsWith("tar ")).length).toBeGreaterThan(
      0,
    );
    expect(new Set(r.envs)).toEqual(
      new Set(["gh GH_REPO GH_TOKEN HOME PATH", "tar HOME PATH"]),
    );
  });

  it("[RELEASE-014] gh also gets the proxy, CA and host variables gh reads when set, and tar none of them", () => {
    const realTar = spawnSync("sh", ["-c", "command -v tar"], {
      encoding: "utf8",
      env: testEnv(),
    }).stdout.trim();
    const out = join(tmp("out-"), "site");
    const r = run(
      {
        pages: [[semver("1.0.0"), delta(A)]],
        assets: {
          "site.tar.gz": archive("site.tar.gz", { "index.html": "root" }),
          [DSITE]: archive("d.tar.gz", { "index.html": "delta" }),
        },
        tar: realTar,
      },
      ["--out", out],
      { HOME: tmpdir(), ...NETWORK_TEST_ENV },
    );
    expect([r.status, r.stderr]).toEqual([0, ""]);
    expect(r.envs.filter((e) => e.startsWith("tar ")).length).toBeGreaterThan(
      0,
    );
    expect(new Set(r.envs)).toEqual(
      new Set([
        `gh ${["GH_REPO", "GH_TOKEN", "HOME", "PATH", ...networkNames("gh")].sort().join(" ")}`,
        "tar HOME PATH",
      ]),
    );
  });

  it("unpacks both sites, flattening slurped pages", () => {
    const out = join(tmp("out-"), "site");
    const first = Array.from({ length: 100 }, (_, i) => semver(`0.${i}.0`));
    const second = [
      ...Array.from({ length: 49 }, (_, i) => semver(`0.${100 + i}.0`)),
      semver("0.149.0"),
      delta(A),
    ];
    const r = run(
      {
        pages: [first, second],
        assets: {
          "site.tar.gz": archive("site.tar.gz", {
            "index.html": "root",
            "version.json": "r",
          }),
          [DSITE]: archive(`site-${A}.tar.gz`, {
            "index.html": "delta",
            "v1/a.json": "{}",
          }),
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
      {
        pages: [[delta(A)]],
        assets: { [DSITE]: archive("d.tar.gz", { "index.html": "delta" }) },
      },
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
        assets: {
          "site.tar.gz": archive("site.tar.gz", { "index.html": "root" }),
        },
      },
      ["--out", out],
    );
    expect(r.status).toBe(0);
    expect(existsSync(join(out, "delta"))).toBe(false);
  });

  it("accepts an existing empty out directory", () => {
    const out = tmp("out-");
    const r = run(
      {
        pages: [[semver("1.0.0")]],
        assets: {
          "site.tar.gz": archive("site.tar.gz", { "index.html": "root" }),
        },
      },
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
    const r = run({ pages: [[]], ref: `fail("gh: Not Found (HTTP 404)");` }, [
      "--out",
      out,
    ]);
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(
      "pages: no site to publish: no semver release with a site and no delta site\n",
    );
    expect(existsSync(out)).toBe(false);
  });

  it("exits 1 with the gh error on a non-404 failure", () => {
    const out = join(tmp("out-"), "site");
    const r = run(
      {
        pages: [[semver("1.0.0")]],
        ref: `fail("gh: Server Error (HTTP 500)");`,
      },
      ["--out", out],
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(
      'pages: gh api "repos/o/r/git/ref/tags/delta" failed (exit 1): "gh: Server Error (HTTP 500)"\n',
    );
    expect(existsSync(out)).toBe(false);
  });

  it("unpacks nothing when the second download fails", () => {
    const out = join(tmp("out-"), "site");
    const r = run(
      {
        pages: [[semver("1.0.0"), delta(A)]],
        assets: {
          "site.tar.gz": archive("site.tar.gz", { "index.html": "root" }),
        },
      },
      ["--out", out],
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(
      `pages: gh "release download" failed (exit 1): "no asset ${DSITE}"\n`,
    );
    expect(existsSync(out)).toBe(false);
  });

  it("[RELEASE-009] prints a failed download's stderr escaped", () => {
    const noise = "\n::error::x";
    const r = run({ pages: [[semver("1.0.0")]], noise }, [
      "--out",
      join(tmp("out-"), "site"),
    ]);
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(
      `pages: gh "release download" failed (exit 1): ${escapeForLog(`no asset site.tar.gz${noise}`)}\n`,
    );
    for (const line of r.stderr.split("\n"))
      expect(line.startsWith("::"), line).toBe(false);
  });

  it("[RELEASE-009] prints a failed gh api call's stderr escaped", () => {
    const r = run(
      {
        pages: [[semver("1.0.0")]],
        ref: `fail("gh: Server Error (HTTP 500)\\n::error::x");`,
      },
      ["--out", join(tmp("out-"), "site")],
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(
      `pages: gh api "repos/o/r/git/ref/tags/delta" failed (exit 1): ${escapeForLog("gh: Server Error (HTTP 500)\n::error::x")}\n`,
    );
    for (const line of r.stderr.split("\n"))
      expect(line.startsWith("::"), line).toBe(false);
  });

  it("[RELEASE-005] fails when the root archive names its top-level delta entry .//delta/", () => {
    const out = join(tmp("out-"), "site");
    const root = archive(
      "site.tar.gz",
      { "index.html": "root", "delta/x.html": "x" },
      ["index.html", ".//delta/x.html"],
    );
    expect(
      spawnSync("tar", ["-tzf", root], { encoding: "utf8", env: testEnv() })
        .stdout,
    ).toContain(".//delta/x.html");
    const r = run(
      {
        pages: [[semver("1.0.0"), delta(A)]],
        assets: {
          "site.tar.gz": root,
          [DSITE]: archive("d.tar.gz", { "index.html": "delta" }),
        },
      },
      ["--out", out],
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(
      `pages: ${escapeForLog("site.tar.gz")} has a top-level "delta" entry, which would collide with the delta site\n`,
    );
    expect(existsSync(out)).toBe(false);
  });

  /** A tar.gz whose members carry exactly these names, which `tar -c` would rewrite, written as ustar by hand. */
  function namedArchive(files: Record<string, string>): string {
    const blocks: Buffer[] = [];
    for (const [name, content] of Object.entries(files)) {
      const header = Buffer.alloc(512);
      const field = (offset: number, length: number, value: string) =>
        header.write(value, offset, length, "latin1");
      field(0, 100, name);
      field(100, 8, "0000644\0");
      field(108, 8, "0000000\0");
      field(116, 8, "0000000\0");
      field(124, 12, `${content.length.toString(8).padStart(11, "0")}\0`);
      field(136, 12, "00000000000\0");
      field(148, 8, "        ");
      field(156, 1, "0");
      field(257, 8, "ustar\u000000");
      let sum = 0;
      for (const b of header) sum += b;
      field(148, 8, `${sum.toString(8).padStart(6, "0")}\0 `);
      const body = Buffer.alloc(Math.ceil(content.length / 512) * 512);
      body.write(content, "latin1");
      blocks.push(header, body);
    }
    blocks.push(Buffer.alloc(1024));
    const file = join(tmp("assets-"), "site.tar.gz");
    writeFileSync(file, gzipSync(Buffer.concat(blocks)));
    return file;
  }

  // GNU tar, as on the runner, strips leading slashes and everything through the last `..` component.
  it.each([
    "/delta/x.html",
    "//delta/x.html",
    "../delta/x.html",
    "a/../../delta/x.html",
    "a/b/../delta/x.html",
  ])(
    "[RELEASE-005] fails when the root archive names its top-level delta entry %s, which tar extracts into delta/",
    (member) => {
      const out = join(tmp("out-"), "site");
      const root = namedArchive({ "index.html": "root", [member]: "x" });
      expect(
        spawnSync("tar", ["-tzf", root], { encoding: "utf8", env: testEnv() })
          .stdout,
      ).toBe(`index.html\n${member}\n`);
      const r = run(
        {
          pages: [[semver("1.0.0"), delta(A)]],
          assets: {
            "site.tar.gz": root,
            [DSITE]: archive("d.tar.gz", { "index.html": "delta" }),
          },
        },
        ["--out", out],
      );
      // Kills dropping the leading-slash strip, or the strip through the last `..`, in hasTopLevelDelta.
      expect(r.stderr).toBe(
        `pages: ${escapeForLog("site.tar.gz")} has a top-level "delta" entry, which would collide with the delta site\n`,
      );
      expect(r.status).toBe(1);
      expect(existsSync(out)).toBe(false);
    },
  );

  it("fails when the root archive has its own top-level delta entry", () => {
    const out = join(tmp("out-"), "site");
    const r = run(
      {
        pages: [[semver("1.0.0"), delta(A)]],
        assets: {
          "site.tar.gz": archive("site.tar.gz", {
            "index.html": "root",
            "delta/x.html": "x",
          }),
          [DSITE]: archive("d.tar.gz", { "index.html": "delta" }),
        },
      },
      ["--out", out],
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toBe(
      `pages: ${escapeForLog("site.tar.gz")} has a top-level "delta" entry, which would collide with the delta site\n`,
    );
    expect(existsSync(out)).toBe(false);
  });

  it("downloads a semver release's rebuilt site", () => {
    const out = join(tmp("out-"), "site");
    const r = run(
      {
        pages: [[rel("v1.0.0", ["site.tar.gz", "site-100-2.tar.gz"])]],
        assets: {
          "site-100-2.tar.gz": archive("site-100-2.tar.gz", {
            "index.html": "rebuilt",
          }),
        },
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
    const after = {
      sha: B,
      releases: [
        [
          semver("1.0.0"),
          rel("delta", [...buildNames(A), ...buildNames(B, 2)], {
            prerelease: true,
          }),
        ],
      ],
    };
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

  it("[RELEASE-005] a release published after the listing is left for the next run", () => {
    const listed = join(tmp("state-"), "listed");
    const later = semver("1.0.0");
    const assets = {
      "site.tar.gz": archive("site.tar.gz", { "index.html": "root" }),
      [DSITE]: archive(DSITE, { "index.html": "delta" }),
    };
    // v1.0.0 is published once the releases have been listed: it is in every listing after the first.
    const publishAfterListing = `if (s.includes("/releases?per_page=100")) {
  const releases = fs.existsSync(${JSON.stringify(listed)}) ? ${JSON.stringify([[delta(A), later]])} : ${JSON.stringify([[delta(A)]])};
  fs.writeFileSync(${JSON.stringify(listed)}, "");
  out(JSON.stringify(releases));
  process.exit(0);
}`;
    const first = join(tmp("out-"), "site");
    const r = run({ fail: publishAfterListing, assets }, ["--out", first]);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(
      r.calls.split("\n").filter((c) => c.includes("/releases?per_page=100")),
    ).toHaveLength(1);
    expect(r.calls).not.toContain("release download v1.0.0");
    expect(read(join(first, "index.html"))).toBe("delta");
    expect(r.stdout).toBe(`root=delta/${DSITE}\ndelta=delta/${DSITE}\n`);

    const second = join(tmp("out-"), "site");
    const next = run({ fail: publishAfterListing, assets }, ["--out", second]);
    expect(next.stderr).toBe("");
    expect(next.status).toBe(0);
    expect(read(join(second, "index.html"))).toBe("root");
    expect(next.stdout).toBe(`root=v1.0.0/site.tar.gz\ndelta=delta/${DSITE}\n`);
  });

  describe("temporary files", () => {
    const leftovers = (dir: string) => readdirSync(dir);

    it("leaves none behind after success", () => {
      const out = join(tmp("out-"), "site");
      const scratch = tmp("tmpdir-");
      const r = run(
        {
          pages: [[semver("1.0.0")]],
          assets: {
            "site.tar.gz": archive("site.tar.gz", { "index.html": "r" }),
          },
        },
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
        {
          pages: [[semver("1.0.0"), delta(A)]],
          assets: {
            "site.tar.gz": archive("site.tar.gz", { "index.html": "r" }),
          },
        },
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

describe("pages.mjs tar failure [RELEASE-009]", () => {
  it("[RELEASE-009] prints the archive path of a failed tar through escapeForLog", () => {
    const base = mkdtempSync(join(tmpdir(), "pages-hostile-"));
    const hostileTmp = join(base, "t\n::error::x##[error]y");
    mkdirSync(hostileTmp);
    const stub = mkdtempSync(join(tmpdir(), "pages-stub-"));
    const corrupt = join(stub, "corrupt.tar.gz");
    writeFileSync(corrupt, "not an archive");
    const gh = join(stub, "gh");
    writeFileSync(
      gh,
      `#!${process.execPath} --no-env-file
const fs = require("node:fs");
const path = require("node:path");
const a = process.argv.slice(2);
const s = a.join(" ");
fs.writeFileSync(${JSON.stringify(join(stub, "cwd"))}, process.cwd());
if (a[0] === "release" && a[1] === "download") fs.copyFileSync(${JSON.stringify(corrupt)}, path.join(a[a.indexOf("--dir") + 1], a[a.indexOf("--pattern") + 1]));
else if (s.includes("git/ref/tags/delta")) process.stdout.write(JSON.stringify({ object: { type: "commit", sha: "${A}" } }));
else if (s.includes("--slurp")) process.stdout.write(JSON.stringify([[${JSON.stringify(semver("1.0.0"))}]]));
else { process.stderr.write("unexpected " + s + "\\n"); process.exit(1); }
`,
    );
    chmodSync(gh, 0o755);
    const r = spawnSync(
      process.execPath,
      ["--no-env-file", script, "--out", join(base, "site")],
      {
        cwd: base,
        encoding: "utf8",
        env: testEnv({
          PATH: `${stub}${delimiter}${process.env["PATH"]}`,
          GH_REPO: "o/r",
          GH_TOKEN: "t",
          TMPDIR: hostileTmp,
        }),
      },
    );
    const cwd = readFileSync(join(stub, "cwd"), "utf8");
    expect(realpathSync(cwd)).toBe(realpathSync(base));
    rmSync(base, { recursive: true, force: true });
    rmSync(stub, { recursive: true, force: true });
    expect(r.status, r.stderr).toBe(1);
    // Our prefix is exact; tar's exit code and its quoted report vary by implementation (bsdtar, GNU tar).
    const ours =
      /^pages: tar "-xzf [^\n]*\/site\.tar\.gz" failed \(exit [1-9]\d*\): /;
    expect(r.stderr).toMatch(ours);
    expect(r.stderr.slice(ours.exec(r.stderr)![0].length)).toMatch(
      wording('"', '"'),
    );
    expect(r.stderr).not.toContain("##[");
    for (const line of r.stderr.split("\n"))
      expect(line.startsWith("::"), line).toBe(false);
    expect(r.stderr.trimEnd().split("\n")).toHaveLength(1);
  });
});
