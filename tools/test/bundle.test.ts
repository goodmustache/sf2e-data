// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { assembleBundle } from "../assemble.ts";
import * as bundler from "../bundle.ts";
import {
  bundle,
  FIXTURE_ROOT,
  stableStringify,
  writeBundle,
} from "../bundle.ts";
import { loadRoot } from "../load.ts";
import { checkMessage, schemaVersion } from "../schema.ts";
import { escapeForLog } from "../../scripts/cli.mjs";
import { testEnv } from "../../test/helpers/env.ts";
import { committedPin } from "../../test/helpers/lock.ts";
import { rel } from "../load.ts";
import { validateRoot } from "../validate.ts";
import { RELEASE, SOURCE, tempRoot, tempTree, validTree } from "./helpers.ts";

// Tests here start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

const EXPECTED =
  process.env.EXPECTED_SCHEMA_VERSION ??
  committedPin(join(import.meta.dirname, "..", "..")).tag.slice(1);
const LANDING = readFileSync(
  join(import.meta.dirname, "..", "site", "index.html"),
  "utf8",
);
const DEFAULT_REPOSITORY = "goodmustache/sf2e-data";

type Manifest = {
  schemaVersion: string;
  sources: { id: string; releases: { path: string; sha256: string }[] }[];
};

/** The error `bundle()` throws for one invalid file; the path part depends on where the temp tree lives. */
const validationFailed = (file: string, message: string) =>
  new Error(
    `validation failed:\n  ${escapeForLog(rel(file))}: ${escapeForLog(message)}`,
  );
const clearError = (outDir: string, contained: string) =>
  new Error(
    `outDir ${escapeForLog(outDir)} is or contains ${escapeForLog(contained)} and would be cleared`,
  );
const MISMATCH =
  "releaseDate `2026-02-02` does not match its folder name `2026-01-01`";
const REPOSITORY_ERROR = (repository: string) =>
  new Error(`repository must be owner/name, got ${escapeForLog(repository)}`);

const build = () => {
  const out = tempTree({});
  const result = bundle({ roots: [FIXTURE_ROOT], outDir: out });
  return { out, result };
};

describe("bundling", () => {
  it("[DATA-005] produces byte-identical output when run twice", () => {
    const a = tempTree({});
    const b = tempTree({});
    const first = bundle({ roots: [FIXTURE_ROOT], outDir: a });
    bundle({ roots: [FIXTURE_ROOT], outDir: b });
    expect(first.files.length).toBeGreaterThan(0);
    for (const file of first.files) {
      expect(readFileSync(file.replace(a, b))).toEqual(readFileSync(file));
    }
  });

  it("[DATA-005] manifest lists every release with its path and sha256", () => {
    const { out } = build();
    const manifest = JSON.parse(
      readFileSync(join(out, "v1/index.json"), "utf8"),
    ) as Manifest;
    expect(manifest.sources.map((s) => s.id)).toEqual([
      "fixture-book",
      "fixture-core",
      "fixture-errata",
      "fixture-remaster",
    ]);
    const releases = manifest.sources.flatMap((s) => s.releases);
    expect(releases.map((r) => r.path)).toEqual([
      "fixture-book/2026-03-01.json",
      "fixture-core/2026-01-01.json",
      "fixture-core/2026-06-01.json",
      "fixture-core/2027-01-01.json",
      "fixture-errata/2026-09-01.json",
      "fixture-remaster/2028-01-01.json",
    ]);
    for (const r of releases) {
      expect(r.sha256).toBe(
        createHash("sha256")
          .update(readFileSync(join(out, "v1", r.path)))
          .digest("hex"),
      );
    }
    const first = JSON.parse(
      readFileSync(join(out, "v1", releases[1]!.path), "utf8"),
    );
    expect(first.entities.map((e: { id: string }) => e.id)).toEqual([
      "feat.practice-swing",
      "item.pocket-lantern",
      "trait.general",
      "trait.tech",
    ]);
    expect(readFileSync(join(out, "index.html"), "utf8")).toBe(LANDING);
  });

  it("[DATA-005] refuses to bundle invalid data", () => {
    const root = tempRoot(
      validTree({ "demo/2026-01-01/release.yaml": RELEASE("2026-02-02") }),
    );
    expect(() => bundle({ roots: [root], outDir: tempTree({}) })).toThrow(
      validationFailed(join(root, "demo/2026-01-01/release.yaml"), MISMATCH),
    );
  });

  it('[DATA-005] refuses a source with no id instead of writing `id: "undefined"` to the manifest', () => {
    const root = tempRoot(
      validTree({ "demo/source.yaml": SOURCE.replace(/^id:.*\n/m, "") }),
    );
    expect(() => bundle({ roots: [root], outDir: tempTree({}) })).toThrow(
      validationFailed(
        join(root, "demo/source.yaml"),
        "source is missing required field `id`",
      ),
    );
  });

  it("[DATA-004] bundle() gives fixture mode only to FIXTURE_ROOT, never to a path that merely contains `fixtures`", () => {
    const original = SOURCE.replace("LICENSE_ORC", "LICENSE_ORIGINAL").replace(
      /^trademarkNotice:.*\n/m,
      "",
    );
    const files = validTree({ "demo/source.yaml": original });
    const root = tempRoot(
      Object.fromEntries(
        Object.entries(files).map(([k, v]) => [
          k.startsWith("../")
            ? `../fixtures/${k.slice(3)}`
            : `../fixtures/sources/${k}`,
          v,
        ]),
      ),
    );
    const fixtureLike = join(root, "..", "fixtures", "sources");
    expect(() =>
      bundle({ roots: [fixtureLike], outDir: tempTree({}) }),
    ).toThrow(
      validationFailed(
        join(fixtureLike, "demo/source.yaml"),
        "source is missing required field `trademarkNotice`",
      ),
    );
    expect(() =>
      bundle({ roots: [FIXTURE_ROOT], outDir: tempTree({}) }),
    ).not.toThrow();
  });

  it("[DATA-005] every bundle file is a valid ReleaseBundle and the manifest a valid Manifest", () => {
    const { out } = build();
    const manifest = JSON.parse(
      readFileSync(join(out, "v1/index.json"), "utf8"),
    ) as Manifest;
    expect(checkMessage("Manifest", manifest)).toEqual([]);
    const paths = manifest.sources.flatMap((s) =>
      s.releases.map((r) => r.path),
    );
    expect(paths.length).toBeGreaterThan(0);
    for (const p of paths) {
      expect(
        checkMessage(
          "ReleaseBundle",
          JSON.parse(readFileSync(join(out, "v1", p), "utf8")),
        ),
      ).toEqual([]);
    }
  });

  it("[DATA-005] the bundle body is the stable serialization of the assembled ReleaseBundle", () => {
    const { out } = build();
    const [source] = loadRoot(FIXTURE_ROOT).sources;
    expect(source!.releases.length).toBeGreaterThan(0);
    for (const release of source!.releases) {
      const body = readFileSync(
        join(out, "v1", source!.folder, `${release.folder}.json`),
        "utf8",
      );
      expect(body).toBe(stableStringify(assembleBundle(source!, release)));
    }
  });

  it("[DATA-017] schemaVersion is the pinned schema version in each bundle and the manifest", () => {
    const { out } = build();
    expect(schemaVersion()).toBe(EXPECTED);
    expect(bundler).not.toHaveProperty("SCHEMA_VERSION");
    const manifest = JSON.parse(
      readFileSync(join(out, "v1/index.json"), "utf8"),
    ) as Manifest;
    expect(manifest.schemaVersion).toBe(EXPECTED);
    const releases = manifest.sources.flatMap((s) => s.releases);
    expect(releases.length).toBeGreaterThan(0);
    for (const r of releases) {
      expect(
        JSON.parse(readFileSync(join(out, "v1", r.path), "utf8")).schemaVersion,
      ).toBe(EXPECTED);
    }
  });
});

describe("landing page and output directory", () => {
  const hrefs = (html: string) =>
    [...html.matchAll(/href="(https:\/\/github\.com[^"]*)"/g)].map((m) => m[1]);

  it("[DATA-005] the landing page names goodmustache/sf2e-data by default", () => {
    const { out } = build();
    expect(readFileSync(join(out, "index.html"), "utf8")).toBe(LANDING);
    expect(hrefs(LANDING)).toHaveLength(3);
  });

  it("[DATA-005] a fork's repository changes only the three links and the visible one", () => {
    const out = tempTree({});
    writeBundle({
      roots: [FIXTURE_ROOT],
      outDir: out,
      repository: "acme/fork",
    });
    const html = readFileSync(join(out, "index.html"), "utf8");
    expect(hrefs(html)).toEqual([
      "https://github.com/acme/fork",
      "https://github.com/acme/fork/blob/main/ATTRIBUTION.md",
      "https://github.com/acme/fork/blob/main/LEGAL.md",
    ]);
    expect(html.replace(/\s+/g, "")).toContain(">github.com/acme/fork</a>");
    expect(html).not.toContain(DEFAULT_REPOSITORY);
    expect(html.replaceAll("acme/fork", DEFAULT_REPOSITORY)).toBe(LANDING);
  });

  it.each([
    "acme",
    "a/b/c",
    "../x",
    "owner/.",
    'a/b"><script>',
    "a b/c",
    "a/b\n",
  ])(
    "[DATA-005] a malformed repository %j throws before anything is written",
    (repository) => {
      const out = tempTree({});
      expect(() =>
        writeBundle({ roots: [FIXTURE_ROOT], outDir: out, repository }),
      ).toThrow(REPOSITORY_ERROR(repository));
      expect(readdirSync(out)).toEqual([]);
    },
  );

  it("[DATA-005] writeBundle needs an absent or empty outDir and deletes nothing", () => {
    const out = tempTree({ "keep.txt": "keep" });
    expect(() => writeBundle({ roots: [FIXTURE_ROOT], outDir: out })).toThrow(
      new Error(
        `outDir ${escapeForLog(out)} must be absent or an empty directory`,
      ),
    );
    expect(readdirSync(out)).toEqual(["keep.txt"]);
    const file = join(out, "keep.txt");
    expect(() => writeBundle({ roots: [FIXTURE_ROOT], outDir: file })).toThrow(
      new Error(
        `outDir ${escapeForLog(file)} must be absent or an empty directory`,
      ),
    );
    expect(readFileSync(file, "utf8")).toBe("keep");
    const fresh = join(tempTree({}), "new", "dir");
    writeBundle({ roots: [FIXTURE_ROOT], outDir: fresh });
    expect(existsSync(join(fresh, "v1", "index.json"))).toBe(true);
  });

  it("[DATA-005] writeBundle validates before writing", () => {
    const root = tempRoot(
      validTree({ "demo/2026-01-01/release.yaml": RELEASE("2026-02-02") }),
    );
    const out = tempTree({});
    expect(() => writeBundle({ roots: [root], outDir: out })).toThrow(
      validationFailed(join(root, "demo/2026-01-01/release.yaml"), MISMATCH),
    );
    expect(readdirSync(out)).toEqual([]);
  });

  it("[DATA-005] bundle() clears outDir and rebuilds, but not when validation fails", () => {
    const out = tempTree({ "stale.txt": "x" });
    mkdirSync(join(out, "old"));
    writeFileSync(join(out, "old", "a"), "x");
    bundle({ roots: [FIXTURE_ROOT], outDir: out });
    expect(readdirSync(out).sort()).toEqual(["index.html", "v1"]);

    const bad = tempRoot(
      validTree({ "demo/2026-01-01/release.yaml": RELEASE("2026-02-02") }),
    );
    const kept = tempTree({ "stale.txt": "x" });
    expect(() => bundle({ roots: [bad], outDir: kept })).toThrow(
      validationFailed(join(bad, "demo/2026-01-01/release.yaml"), MISMATCH),
    );
    expect(readdirSync(kept)).toEqual(["stale.txt"]);
  });

  it("[DATA-005] bundle() rejects a malformed repository without clearing outDir", () => {
    const kept = tempTree({ "stale.txt": "x" });
    expect(() =>
      bundle({ roots: [FIXTURE_ROOT], outDir: kept, repository: "nope" }),
    ).toThrow(REPOSITORY_ERROR("nope"));
    expect(readdirSync(kept)).toEqual(["stale.txt"]);
  });

  /** `<tmp>/proj/repo` holding `sources/` (the data root) and a sentinel file; every path is inside a mkdtemp directory. */
  const sandbox = (extra: Record<string, string> = {}) => {
    const files: Record<string, string> = { "proj/repo/keep.txt": "keep" };
    for (const [k, v] of Object.entries({ ...validTree({}), ...extra })) {
      files[
        k.startsWith("../")
          ? `proj/repo/${k.slice(3)}`
          : `proj/repo/sources/${k}`
      ] = v;
    }
    const base = tempTree(files);
    return {
      base,
      proj: join(base, "proj"),
      repo: join(base, "proj", "repo"),
      root: join(base, "proj", "repo", "sources"),
    };
  };
  const intact = (repo: string) => {
    expect(readFileSync(join(repo, "keep.txt"), "utf8")).toBe("keep");
    expect(existsSync(join(repo, "sources", "demo", "source.yaml"))).toBe(true);
  };

  it.each(["repo", "root", "proj"] as const)(
    "[DATA-005] bundle() refuses an outDir that is or contains a root (%s), and deletes nothing",
    (which) => {
      const { proj, repo, root } = sandbox();
      const outDir = { repo, root, proj }[which];
      expect(() => bundle({ roots: [root], outDir })).toThrow(
        clearError(outDir, root),
      );
      intact(repo);
    },
  );

  it.each([".", "..", "cwd", "proj", "sources"] as const)(
    "[DATA-005] bundle() refuses an outDir that is or contains the working directory (%s), and deletes nothing",
    (which) => {
      const { proj, repo, root } = sandbox();
      const cwd = process.cwd();
      process.chdir(repo);
      try {
        const outDir = {
          ".": ".",
          "..": "..",
          cwd: process.cwd(),
          proj,
          sources: "sources",
        }[which];
        const contained = which === "sources" ? root : process.cwd();
        expect(() =>
          bundle({
            roots: [which === "sources" ? root : FIXTURE_ROOT],
            outDir,
          }),
        ).toThrow(clearError(outDir, contained));
        intact(repo);
      } finally {
        process.chdir(cwd);
      }
    },
  );

  it("[DATA-005] bundle() refuses an outDir that holds a root named like `..data`, and still clears a sibling", () => {
    const base = tempTree({ "out/keep.txt": "keep", "other/stale.txt": "x" });
    const odd = join(base, "out", "..data");
    const files = validTree({});
    for (const [k, v] of Object.entries(files)) {
      const path = join(odd, k);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, v);
    }
    expect(() => bundle({ roots: [odd], outDir: join(base, "out") })).toThrow(
      clearError(join(base, "out"), odd),
    );
    expect(readFileSync(join(base, "out", "keep.txt"), "utf8")).toBe("keep");
    expect(existsSync(join(odd, "demo", "source.yaml"))).toBe(true);
    bundle({ roots: [FIXTURE_ROOT], outDir: join(base, "other") });
    expect(existsSync(join(base, "other", "stale.txt"))).toBe(false);
  });

  it("[DATA-005] bundle() refuses an outDir that reaches a root through a symlink", () => {
    const { repo, root } = sandbox();
    const alias = join(tempTree({}), "alias");
    symlinkSync(repo, alias);
    expect(() => bundle({ roots: [root], outDir: alias })).toThrow(
      clearError(alias, root),
    );
    intact(repo);
  });

  it("[DATA-021] bundle() quotes each path and message of its errors through escapeForLog", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-01-01/entities/feat/feat.x\n##[error]y.yaml": "id: x\n",
      }),
    );
    const errors = validateRoot(root, { fixtures: false });
    expect(errors).toHaveLength(1);
    const lines = errors.map(
      (e) => `  ${escapeForLog(rel(e.path))}: ${escapeForLog(e.message)}`,
    );
    expect(() =>
      bundle({ roots: [root], outDir: join(tempTree({}), "out") }),
    ).toThrow(new Error(`validation failed:\n${lines.join("\n")}`));
    const repository = "a#b";
    expect(() =>
      bundle({
        roots: [FIXTURE_ROOT],
        outDir: join(tempTree({}), "out"),
        repository,
      }),
    ).toThrow(
      new Error(
        `repository must be owner/name, got ${escapeForLog(repository)}`,
      ),
    );
    const base = tempTree({ "full\n::error::x/stale.txt": "x" });
    const full = join(base, "full\n::error::x");
    expect(() => writeBundle({ roots: [FIXTURE_ROOT], outDir: full })).toThrow(
      new Error(
        `outDir ${escapeForLog(full)} must be absent or an empty directory`,
      ),
    );
    const link = join(base, "link\n##[error]x");
    symlinkSync(full, link);
    expect(() => writeBundle({ roots: [FIXTURE_ROOT], outDir: link })).toThrow(
      new Error(`outDir ${escapeForLog(link)} is a symlink`),
    );
    const odd = join(base, "root\n::error::x");
    for (const [k, v] of Object.entries(validTree({}))) {
      mkdirSync(dirname(join(odd, k)), { recursive: true });
      writeFileSync(join(odd, k), v);
    }
    expect(() => bundle({ roots: [odd], outDir: base })).toThrow(
      new Error(
        `outDir ${escapeForLog(base)} is or contains ${escapeForLog(odd)} and would be cleared`,
      ),
    );
  });

  it("[DATA-021] bundle() quotes a source folder that two roots share", () => {
    const roots = [tempRoot(validTree()), tempRoot(validTree())];
    expect(() => bundle({ roots, outDir: join(tempTree({}), "out") })).toThrow(
      new Error(`source ${escapeForLog("demo")} exists in more than one root`),
    );
  });

  it("[DATA-021] the bundle CLI quotes a system error's message", () => {
    const file = join(tempTree({ file: "x" }), "file");
    const out = join(file, "out\n::error::x");
    let message = "";
    try {
      bundle({ roots: [bundler.REAL_ROOT], outDir: out });
    } catch (e) {
      message = (e as Error).message;
    }
    // The runtime words the rest; it names the path.
    expect(message).toContain(out);
    const r = spawnSync(
      process.execPath,
      ["--no-env-file", "tools/bundle.ts", "--out", out],
      {
        cwd: join(import.meta.dirname, "..", ".."),
        encoding: "utf8",
        env: testEnv(),
      },
    );
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toBe(`bundle: ${escapeForLog(message)}\n`);
  });
});
