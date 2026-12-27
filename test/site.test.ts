// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/release.md (RELEASE-005).
import { byCode } from "./helpers/sort.ts";
import { testEnv } from "./helpers/env.ts";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { buildSite } from "../scripts/build-site.mjs";
import { escapeForLog } from "../scripts/cli.mjs";
import { cupParagraph } from "./helpers/legal.ts";
import { wording } from "./helpers/wording.ts";
import { writeBundle } from "../tools/bundle.ts";

// Tests here start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

const repoRoot = join(import.meta.dirname, "..");
const script = join(repoRoot, "scripts", "build-site.mjs");
const SHA = "0123456789abcdef0123456789abcdef01234567";
const SCHEMA_SHA = "89abcdef0123456789abcdef0123456789abcdef";
const upstreams = {
  "sf2e-schema": {
    repo: "goodmustache/sf2e-schema",
    ref: "v0.2.0",
    commit: SCHEMA_SHA,
  },
};
const deltaUpstreams = {
  "sf2e-schema": {
    repo: "goodmustache/sf2e-schema",
    ref: "delta",
    commit: SCHEMA_SHA,
  },
};
const dirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

/**
 * A repository root whose `sources/` is a copy of the fixture sources (with the trademark notice a
 * published source needs), plus the fixtures, `package.json` and a populated `dist/`. Nothing is read
 * from the working tree's `sources/`.
 */
function fakeRoot(): string {
  const root = tempDir("site-root-");
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "x", version: "1.2.3" }),
  );
  cpSync(join(repoRoot, "fixtures", "sources"), join(root, "sources"), {
    recursive: true,
  });
  for (const source of readdirSync(join(root, "sources"))) {
    appendFileSync(
      join(root, "sources", source, "source.yaml"),
      "trademarkNotice: The fixture titles are invented names.\n",
    );
  }
  cpSync(join(repoRoot, "fixtures"), join(root, "fixtures"), {
    recursive: true,
  });
  cpSync(
    join(repoRoot, "fixtures", "reserved-terms.yaml"),
    join(root, "reserved-terms.yaml"),
  );
  mkdirSync(join(root, "dist"));
  writeFileSync(join(root, "dist", "old.txt"), "old");
  return root;
}

const snapshot = (dir: string) =>
  readdirSync(dir, { recursive: true, encoding: "utf8" }).sort(byCode);

/** Every file under `dir`, by relative path, with its text. */
function tree(dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const p of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (p.isFile())
      files[join(p.parentPath, p.name).slice(dir.length + 1)] = readFileSync(
        join(p.parentPath, p.name),
        "utf8",
      );
  }
  return files;
}

/** The landing page for `repository`. */
const landing = (repository = "goodmustache/sf2e-data") =>
  readFileSync(
    join(repoRoot, "tools", "site", "index.html"),
    "utf8",
  ).replaceAll("goodmustache/sf2e-data", repository);

/** The whole site: what `writeBundle` makes from `root`'s `sources/` alone, the landing page and version.json. */
function expectedSite(
  root: string,
  version: object,
  repository?: string,
): Record<string, string> {
  const out = join(tempDir("site-bundle-"), "out");
  writeBundle({ roots: [join(root, "sources")], outDir: out, repository });
  return {
    ...tree(out),
    "index.html": landing(repository),
    "version.json": `${JSON.stringify(version, null, 2)}\n`,
  };
}

const notEmpty = (out: string) =>
  new Error(`outDir "${out}" must be absent or an empty directory`);

afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe("the site footer", () => {
  it("[RELEASE-005] carries LEGAL.md's CUP paragraph verbatim", () => {
    expect(
      readFileSync(join(repoRoot, "tools", "site", "index.html"), "utf8"),
    ).toContain(`<p>${cupParagraph(repoRoot)}</p>`);
  });
});

describe("buildSite", () => {
  it("[RELEASE-005] the built index.html carries LEGAL.md's CUP paragraph verbatim", () => {
    const out = join(tempDir("site-out-"), "site");
    buildSite({
      channel: "semver",
      commit: SHA,
      upstreams,
      root: fakeRoot(),
      out,
    });
    expect(readFileSync(join(out, "index.html"), "utf8")).toContain(
      `<p>${cupParagraph(repoRoot)}</p>`,
    );
  });

  it("[RELEASE-005] writes the bundles of sources/ only, the landing page and version.json", () => {
    const root = fakeRoot();
    const out = join(tempDir("site-out-"), "site");
    buildSite({ channel: "semver", commit: SHA, upstreams, root, out });
    expect(
      Object.keys(tree(out))
        .filter((p) => p.startsWith("v1/fixture-core/"))
        .sort(),
    ).toEqual([
      "v1/fixture-core/2026-01-01.json",
      "v1/fixture-core/2026-06-01.json",
      "v1/fixture-core/2027-01-01.json",
    ]);
    expect(tree(out)).toEqual(
      expectedSite(root, {
        channel: "semver",
        version: "1.2.3",
        commit: SHA,
        upstreams,
      }),
    );
  });

  it("[RELEASE-005] a delta upstream's ref is delta, and a fork's repository reaches the landing page", () => {
    const root = fakeRoot();
    const out = join(tempDir("site-out-"), "site");
    buildSite({
      channel: "delta",
      commit: SHA,
      upstreams: deltaUpstreams,
      repository: "acme/fork",
      root,
      out,
    });
    const site = tree(out);
    expect(site).toEqual(
      expectedSite(
        root,
        {
          channel: "delta",
          version: "1.2.3",
          commit: SHA,
          upstreams: deltaUpstreams,
        },
        "acme/fork",
      ),
    );
    expect(site["index.html"]).not.toContain("goodmustache/sf2e-data");
  });

  it("[RELEASE-005] builds the current directory when root is omitted", () => {
    const root = fakeRoot();
    const out = join(tempDir("site-out-"), "site");
    const prev = process.cwd();
    process.chdir(root);
    try {
      buildSite({
        channel: "delta",
        commit: SHA,
        upstreams: deltaUpstreams,
        out,
      });
    } finally {
      process.chdir(prev);
    }
    expect(tree(out)).toEqual(
      expectedSite(root, {
        channel: "delta",
        version: "1.2.3",
        commit: SHA,
        upstreams: deltaUpstreams,
      }),
    );
  });

  it.each([
    ["the repository root", (root: string) => root],
    ["dist/", (root: string) => join(root, "dist")],
    ["sources/", (root: string) => join(root, "sources")],
  ])(
    "[RELEASE-005] refuses a non-empty out (%s) and leaves it untouched",
    (_name, pick) => {
      const root = fakeRoot();
      const before = snapshot(root);
      const out = pick(root);
      expect(() =>
        buildSite({
          channel: "delta",
          commit: SHA,
          upstreams: deltaUpstreams,
          root,
          out,
        }),
      ).toThrow(notEmpty(out));
      expect(snapshot(root)).toEqual(before);
      expect(readFileSync(join(root, "dist", "old.txt"), "utf8")).toBe("old");
    },
  );

  it("[RELEASE-005] refuses a stale out directory and leaves it untouched", () => {
    const root = fakeRoot();
    const stale = tempDir("site-out-");
    writeFileSync(join(stale, "old.txt"), "x");
    expect(() =>
      buildSite({
        channel: "delta",
        commit: SHA,
        upstreams: deltaUpstreams,
        root,
        out: stale,
      }),
    ).toThrow(notEmpty(stale));
    expect(readdirSync(stale)).toEqual(["old.txt"]);
  });

  it("[RELEASE-005] refuses an out that is a file, or a symlink even to an empty directory", () => {
    const root = fakeRoot();
    const base = tempDir("site-out-");
    const file = join(base, "f");
    writeFileSync(file, "keep");
    expect(() =>
      buildSite({
        channel: "delta",
        commit: SHA,
        upstreams: deltaUpstreams,
        root,
        out: file,
      }),
    ).toThrow(notEmpty(file));
    expect(readFileSync(file, "utf8")).toBe("keep");

    const target = join(base, "target");
    mkdirSync(target);
    const link = join(base, "link");
    symlinkSync(target, link);
    expect(() =>
      buildSite({
        channel: "delta",
        commit: SHA,
        upstreams: deltaUpstreams,
        root,
        out: link,
      }),
    ).toThrow(new Error(`outDir "${link}" is a symlink`));
    expect(readdirSync(target)).toEqual([]);

    const dangling = join(base, "dangling");
    symlinkSync(join(base, "nowhere"), dangling);
    expect(() =>
      buildSite({
        channel: "delta",
        commit: SHA,
        upstreams: deltaUpstreams,
        root,
        out: dangling,
      }),
    ).toThrow(new Error(`outDir "${dangling}" is a symlink`));
    expect(existsSync(join(base, "nowhere"))).toBe(false);
  });

  it("[RELEASE-005] works when out is an existing empty directory", () => {
    const root = fakeRoot();
    const out = tempDir("site-out-");
    buildSite({
      channel: "delta",
      commit: SHA,
      upstreams: deltaUpstreams,
      root,
      out,
    });
    expect(tree(out)).toEqual(
      expectedSite(root, {
        channel: "delta",
        version: "1.2.3",
        commit: SHA,
        upstreams: deltaUpstreams,
      }),
    );
  });

  const rows: [string, (ok: Parameters<typeof buildSite>[0]) => void][] = [
    [
      'unknown channel "beta"',
      (ok) => buildSite({ ...ok, channel: "beta" as "delta" }),
    ],
    [
      'commit must be 40 lowercase hex characters, got "abc"',
      (ok) => buildSite({ ...ok, commit: "abc" }),
    ],
    [
      `commit must be 40 lowercase hex characters, got "${SHA.toUpperCase()}"`,
      (ok) => buildSite({ ...ok, commit: SHA.toUpperCase() }),
    ],
    [
      'upstreams must name exactly sf2e-schema, got ""',
      (ok) => buildSite({ ...ok, upstreams: {} }),
    ],
    [
      "upstreams sf2e-schema.commit must be 40 lowercase hex characters",
      (ok) =>
        buildSite({
          ...ok,
          upstreams: {
            "sf2e-schema": { ...upstreams["sf2e-schema"], commit: "abc" },
          },
        }),
    ],
    [
      'upstreams sf2e-schema.repo must be owner/name, got "a/b/c"',
      (ok) =>
        buildSite({
          ...ok,
          upstreams: {
            "sf2e-schema": { ...upstreams["sf2e-schema"], repo: "a/b/c" },
          },
        }),
    ],
    [
      'upstreams sf2e-schema.ref must be vX.Y.Z on semver, got "delta"',
      (ok) =>
        buildSite({
          ...ok,
          upstreams: {
            "sf2e-schema": { ...upstreams["sf2e-schema"], ref: "delta" },
          },
        }),
    ],
    [
      'upstreams sf2e-schema.ref must be delta on delta, got "v0.2.0"',
      (ok) => buildSite({ ...ok, channel: "delta", upstreams }),
    ],
    [
      'upstreams must name exactly sf2e-schema, got "other"',
      (ok) =>
        buildSite({ ...ok, upstreams: { other: upstreams["sf2e-schema"] } }),
    ],
    // Kills dropping `names.length !== 1`: sf2e-schema comes first, so only the count rejects the second name.
    [
      'upstreams must name exactly sf2e-schema, got "sf2e-schema,other"',
      (ok) =>
        buildSite({
          ...ok,
          upstreams: { ...upstreams, other: upstreams["sf2e-schema"] },
        }),
    ],
    [
      `repository must be owner/name, got ${escapeForLog('a/b"><script>')}`,
      (ok) => buildSite({ ...ok, repository: 'a/b"><script>' }),
    ],
    [
      'repository must be owner/name, got "owner/."',
      (ok) => buildSite({ ...ok, repository: "owner/." }),
    ],
  ];

  it.each(rows)(
    "[RELEASE-005] writes nothing on an invalid input: %s",
    (message, call) => {
      const root = fakeRoot();
      const out = join(tempDir("site-out-"), "site");
      const ok = {
        channel: "semver" as const,
        commit: SHA,
        upstreams,
        root,
        out,
      };
      expect(() => call(ok), message).toThrow(new Error(message));
      expect(existsSync(out)).toBe(false);
    },
  );

  it.each([
    [
      "{ nope",
      `package.json is not valid JSON: ${escapeForLog(jsonParseError)}`,
    ],
    ["null", 'package.json version must be X.Y.Z, got "undefined"'],
    [
      '{"version":["1.2.3"]}',
      'package.json version must be X.Y.Z, got "1.2.3"',
    ],
    [
      '{"version":"1.2.3\\n::error::x"}',
      `package.json version must be X.Y.Z, got ${escapeForLog("1.2.3\n::error::x")}`,
    ],
    [
      '{"version":"01.2.3"}',
      'package.json version must be X.Y.Z, got "01.2.3"',
    ],
  ])(
    "[RELEASE-005] writes nothing when package.json has no X.Y.Z version: %s",
    (text, message) => {
      const root = fakeRoot();
      writeFileSync(join(root, "package.json"), text);
      const out = join(tempDir("site-out-"), "site");
      expect(() =>
        buildSite({
          channel: "delta",
          commit: SHA,
          upstreams: deltaUpstreams,
          root,
          out,
        }),
      ).toThrow(new Error(message));
      expect(existsSync(out)).toBe(false);
    },
  );
});

const jsonParseError = (() => {
  try {
    JSON.parse("{ nope");
  } catch (e) {
    return (e as Error).message;
  }
})();
type Cli = {
  out: string;
  file: string;
  missing: string;
  bad: string;
  base: string[];
};

describe("build-site CLI", () => {
  function run(
    args: string[],
    cwd: string,
    extra: Record<string, string> = {},
  ) {
    return spawnSync(process.execPath, ["--no-env-file", script, ...args], {
      cwd,
      env: testEnv(extra),
      encoding: "utf8",
    });
  }
  function upstreamsFile(value: unknown = deltaUpstreams): string {
    const file = join(tempDir("site-up-"), "upstreams.json");
    writeFileSync(file, JSON.stringify(value));
    return file;
  }

  it("[RELEASE-005] builds from the current directory, with GITHUB_REPOSITORY for links", () => {
    const root = fakeRoot();
    const out = join(tempDir("site-out-"), "site");
    const r = run(
      [
        "--channel",
        "delta",
        "--commit",
        SHA,
        "--upstreams",
        upstreamsFile(),
        "--out",
        out,
      ],
      root,
      { GITHUB_REPOSITORY: "acme/fork" },
    );
    expect(r).toMatchObject({ status: 0, stdout: "", stderr: "" });
    expect(tree(out)).toEqual(
      expectedSite(
        root,
        {
          channel: "delta",
          version: "1.2.3",
          commit: SHA,
          upstreams: deltaUpstreams,
        },
        "acme/fork",
      ),
    );
  });

  it("[RELEASE-005] treats an empty GITHUB_REPOSITORY as unset", () => {
    const root = fakeRoot();
    const out = join(tempDir("site-out-"), "site");
    const r = run(
      [
        "--channel",
        "delta",
        "--commit",
        SHA,
        "--upstreams",
        upstreamsFile(),
        "--out",
        out,
      ],
      root,
      { GITHUB_REPOSITORY: "" },
    );
    expect(r).toMatchObject({ status: 0, stdout: "", stderr: "" });
    expect(tree(out)).toEqual(
      expectedSite(root, {
        channel: "delta",
        version: "1.2.3",
        commit: SHA,
        upstreams: deltaUpstreams,
      }),
    );
  });

  it.each([
    ["missing --out", (c: Cli) => c.base.slice(0, -2), "missing --out"],
    [
      "unknown option",
      (c: Cli) => [...c.base, "--bogus", "x"],
      'unknown option "--bogus"',
    ],
    [
      "missing option value",
      (c: Cli) => [
        "--channel",
        "--commit",
        SHA,
        "--upstreams",
        c.file,
        "--out",
        c.out,
      ],
      'missing value for "--channel", got "--commit"',
    ],
    [
      "unknown channel",
      (c: Cli) => ["--channel", "beta", ...c.base.slice(2)],
      'unknown channel "beta"',
    ],
    [
      "bad commit",
      (c: Cli) => ["--channel", "delta", "--commit", "abc", ...c.base.slice(4)],
      'commit must be 40 lowercase hex characters, got "abc"',
    ],
    [
      "missing upstreams file",
      (c: Cli) => [
        ...c.base.slice(0, 4),
        "--upstreams",
        c.missing,
        "--out",
        c.out,
      ],
      (c: Cli) =>
        wording(
          `build-site: cannot read upstreams file ${escapeForLog(c.missing)}: "`,
          '"',
        ),
    ],
    [
      "upstreams not an object",
      (c: Cli) => [
        ...c.base.slice(0, 4),
        "--upstreams",
        upstreamsFile("not an object"),
        "--out",
        c.out,
      ],
      "upstreams must be an object",
    ],
    [
      "empty upstreams",
      (c: Cli) => [
        ...c.base.slice(0, 4),
        "--upstreams",
        upstreamsFile({}),
        "--out",
        c.out,
      ],
      'upstreams must name exactly sf2e-schema, got ""',
    ],
    [
      "unparsable upstreams file",
      (c: Cli) => [...c.base.slice(0, 4), "--upstreams", c.bad, "--out", c.out],
      (c: Cli) =>
        `cannot read upstreams file ${escapeForLog(c.bad)}: ${escapeForLog(jsonParseError)}`,
    ],
  ] as [
    string,
    (c: Cli) => string[],
    string | RegExp | ((c: Cli) => string | RegExp),
  ][])(
    "[RELEASE-005] fails and writes nothing on a bad option or a bad upstream file: %s",
    (_name, argsOf, expected) => {
      const root = fakeRoot();
      const out = join(tempDir("site-out-"), "site");
      const file = upstreamsFile();
      const missing = join(tempDir("site-up-"), "missing.json");
      const bad = join(tempDir("site-up-"), "upstreams.json");
      writeFileSync(bad, "{ nope");
      const c: Cli = {
        out,
        file,
        missing,
        bad,
        base: [
          "--channel",
          "delta",
          "--commit",
          SHA,
          "--upstreams",
          file,
          "--out",
          out,
        ],
      };
      const message = typeof expected === "function" ? expected(c) : expected;
      const r = run(argsOf(c), root);
      expect(r).toMatchObject({ status: 1, stdout: "" });
      if (typeof message === "string")
        expect(r.stderr).toBe(`build-site: ${message}\n`);
      else expect(r.stderr).toMatch(message);
      expect(existsSync(out)).toBe(false);
    },
  );

  it.each([".", "dist"])("[RELEASE-005] refuses %s as out", (out) => {
    const root = fakeRoot();
    const before = snapshot(root);
    const r = run(
      [
        "--channel",
        "delta",
        "--commit",
        SHA,
        "--upstreams",
        upstreamsFile(),
        "--out",
        out,
      ],
      root,
    );
    expect(r).toMatchObject({
      status: 1,
      stdout: "",
      stderr: `build-site: ${notEmpty(join(realpathSync(root), out).replace(/\/\.$/, "")).message}\n`,
    });
    expect(snapshot(root)).toEqual(before);
  });
});
