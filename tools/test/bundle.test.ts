// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { assembleBundle } from "../assemble.ts";
import * as bundler from "../bundle.ts";
import { bundle, FIXTURE_ROOT, stableStringify } from "../bundle.ts";
import { loadRoot } from "../load.ts";
import { checkMessage, schemaVersion } from "../schema.ts";
import { RELEASE, SOURCE, tempRoot, tempTree, validTree } from "./helpers.ts";

type Manifest = { schemaVersion: string; sources: { id: string; releases: { path: string; sha256: string }[] }[] };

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
    const manifest = JSON.parse(readFileSync(join(out, "v1/index.json"), "utf8")) as Manifest;
    expect(manifest.sources.map((s) => s.id)).toEqual(["fixture-core"]);
    const releases = manifest.sources[0]!.releases;
    expect(releases.map((r) => r.path)).toEqual(["fixture-core/2026-01-01.json", "fixture-core/2026-06-01.json"]);
    for (const r of releases) {
      expect(r.sha256).toBe(createHash("sha256").update(readFileSync(join(out, "v1", r.path))).digest("hex"));
    }
    const first = JSON.parse(readFileSync(join(out, "v1", releases[0]!.path), "utf8"));
    expect(first.entities.map((e: { id: string }) => e.id)).toEqual(["feat.practice-swing", "item.pocket-lantern", "trait.general", "trait.tech"]);
    expect(readFileSync(join(out, "index.html"), "utf8")).toContain("Community Use Policy");
  });

  it("[DATA-005] refuses to bundle invalid data", () => {
    const root = tempRoot(validTree({ "demo/2026-01-01/release.yaml": RELEASE("2026-02-02") }));
    expect(() => bundle({ roots: [root], outDir: tempTree({}) })).toThrow(/validation failed/);
  });

  it("[DATA-005] refuses a source with no id instead of writing `id: \"undefined\"` to the manifest", () => {
    const root = tempRoot(validTree({ "demo/source.yaml": SOURCE.replace(/^id:.*\n/m, "") }));
    expect(() => bundle({ roots: [root], outDir: tempTree({}) })).toThrow(/source is missing required field `id`/);
  });

  it("[DATA-004] bundle() gives fixture mode only to FIXTURE_ROOT, never to a path that merely contains `fixtures`", () => {
    const original = SOURCE.replace("LICENSE_ORC", "LICENSE_ORIGINAL").replace(/^trademarkNotice:.*\n/m, "");
    const files = validTree({ "demo/source.yaml": original });
    const root = tempRoot(Object.fromEntries(Object.entries(files).map(([k, v]) => [k.startsWith("../") ? `../fixtures/${k.slice(3)}` : `../fixtures/sources/${k}`, v])));
    const fixtureLike = join(root, "..", "fixtures", "sources");
    expect(() => bundle({ roots: [fixtureLike], outDir: tempTree({}) })).toThrow(/trademarkNotice/);
    expect(() => bundle({ roots: [FIXTURE_ROOT], outDir: tempTree({}) })).not.toThrow();
  });

  it("[DATA-005] every bundle file is a valid ReleaseBundle and the manifest a valid Manifest", () => {
    const { out } = build();
    const manifest = JSON.parse(readFileSync(join(out, "v1/index.json"), "utf8")) as Manifest;
    expect(checkMessage("Manifest", manifest)).toEqual([]);
    const paths = manifest.sources.flatMap((s) => s.releases.map((r) => r.path));
    expect(paths.length).toBeGreaterThan(0);
    for (const p of paths) {
      expect(checkMessage("ReleaseBundle", JSON.parse(readFileSync(join(out, "v1", p), "utf8")))).toEqual([]);
    }
  });

  it("[DATA-005] the bundle body is the stable serialization of the assembled ReleaseBundle", () => {
    const { out } = build();
    const [source] = loadRoot(FIXTURE_ROOT).sources;
    for (const release of source!.releases) {
      const body = readFileSync(join(out, "v1", source!.folder, `${release.folder}.json`), "utf8");
      expect(body).toBe(stableStringify(assembleBundle(source!, release)));
    }
  });

  it("[DATA-017] schemaVersion is the pinned schema version in each bundle and the manifest", () => {
    const { out } = build();
    expect(schemaVersion()).toBe("0.1.0");
    expect(bundler).not.toHaveProperty("SCHEMA_VERSION");
    const manifest = JSON.parse(readFileSync(join(out, "v1/index.json"), "utf8")) as Manifest;
    expect(manifest.schemaVersion).toBe("0.1.0");
    for (const r of manifest.sources.flatMap((s) => s.releases)) {
      expect(JSON.parse(readFileSync(join(out, "v1", r.path), "utf8")).schemaVersion).toBe("0.1.0");
    }
  });
});
