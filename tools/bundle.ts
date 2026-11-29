// SPDX-License-Identifier: Apache-2.0
// Builds the published bundles (DATA-005).
//
// Usage: node tools/bundle.ts [--include-fixtures] [--out <dir>]
//
// Writes:
//   <out>/index.html                         landing page with the legal notices
//   <out>/v1/index.json                      manifest of every source release
//   <out>/v1/<sourceId>/<releaseDate>.json   one bundle per source release
//
// Output is deterministic: object keys are sorted, entities are sorted by id,
// overrides by targetId, and no timestamps are written.
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assembleBundle } from "./assemble.ts";
import { type LoadResult, loadRoot, rel } from "./load.ts";
import { schemaVersion } from "./schema.ts";
import { validateLoaded } from "./validate.ts";

/** Version of the bundle/manifest format. Will track the pinned sf2e-schema version. */
export const SCHEMA_VERSION = schemaVersion();
export const BUNDLE_API = "v1";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);
export const REAL_ROOT = join(REPO, "sources");
export const FIXTURE_ROOT = join(REPO, "fixtures", "sources");
const LANDING_PAGE = join(HERE, "site", "index.html");

/** JSON with recursively sorted object keys, 2-space indent and a trailing newline. */
export function stableStringify(value: unknown): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (v !== null && typeof v === "object") {
      return Object.fromEntries(
        Object.keys(v as object)
          .sort()
          .map((k) => [k, sort((v as Record<string, unknown>)[k])]),
      );
    }
    return v;
  };
  return `${JSON.stringify(sort(value), null, 2)}\n`;
}

const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export interface ManifestRelease {
  releaseDate: string;
  label: string;
  path: string;
  sha256: string;
  entityCount: number;
  overrideCount: number;
}

export interface ManifestSource {
  id: string;
  title: string;
  kind: string;
  license: string;
  releases: ManifestRelease[];
}

export interface Manifest {
  schemaVersion: string;
  sources: ManifestSource[];
}

export interface BundleOptions {
  roots: string[];
  outDir: string;
}

export interface BundleResult {
  manifest: Manifest;
  files: string[];
}

/** Validates every root, then writes the bundles. Throws if validation fails. */
export function bundle({ roots, outDir }: BundleOptions): BundleResult {
  const loaded: LoadResult[] = roots.map((r) => loadRoot(r));
  // Fixture mode (DATA-004) is explicit: only the committed fixture root gets it.
  const errors = loaded.flatMap((l) => validateLoaded(l, { fixtures: resolve(l.root) === FIXTURE_ROOT }));
  if (errors.length) {
    throw new Error(`validation failed:\n${errors.map((e) => `  ${rel(e.path)}: ${e.message}`).join("\n")}`);
  }

  // Validation fails on any placeholder; skip them anyway so nothing is bundled from `data: {}`.
  const sources = loaded.flatMap((l) => l.sources.filter((s) => !s.placeholder)).sort((a, b) => byString(a.folder, b.folder));
  for (let i = 1; i < sources.length; i++) {
    if (sources[i]!.folder === sources[i - 1]!.folder) throw new Error(`source \`${sources[i]!.folder}\` exists in more than one root`);
  }

  const apiDir = join(outDir, BUNDLE_API);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(apiDir, { recursive: true });
  const files: string[] = [];

  const manifest: Manifest = { schemaVersion: SCHEMA_VERSION, sources: [] };
  for (const source of sources) {
    const entry: ManifestSource = {
      id: String(source.data.id),
      title: String(source.data.title),
      kind: String(source.data.kind),
      license: String(source.data.license),
      releases: [],
    };
    for (const release of source.releases.filter((r) => !r.placeholder).sort((a, b) => byString(a.folder, b.folder))) {
      const body = stableStringify(assembleBundle(source, release));
      const path = `${source.folder}/${release.folder}.json`;
      mkdirSync(join(apiDir, source.folder), { recursive: true });
      writeFileSync(join(apiDir, path), body);
      files.push(join(apiDir, path));
      entry.releases.push({
        releaseDate: release.folder,
        label: String(release.data.label ?? ""),
        path,
        sha256: createHash("sha256").update(body).digest("hex"),
        entityCount: release.entities.length,
        overrideCount: release.overrides.length,
      });
    }
    manifest.sources.push(entry);
  }

  writeFileSync(join(apiDir, "index.json"), stableStringify(manifest));
  files.push(join(apiDir, "index.json"));
  copyFileSync(LANDING_PAGE, join(outDir, "index.html"));
  files.push(join(outDir, "index.html"));
  return { manifest, files };
}

function main(argv: string[]): number {
  const outIdx = argv.indexOf("--out");
  const outDir = outIdx >= 0 && argv[outIdx + 1] ? argv[outIdx + 1]! : join(REPO, "dist");
  const roots = argv.includes("--include-fixtures") ? [REAL_ROOT, FIXTURE_ROOT] : [REAL_ROOT];
  try {
    const { manifest } = bundle({ roots, outDir });
    const releases = manifest.sources.reduce((n, s) => n + s.releases.length, 0);
    console.log(`bundle: ${manifest.sources.length} source(s), ${releases} release(s) -> ${rel(outDir)}`);
    return 0;
  } catch (e) {
    console.error(`bundle: ${(e as Error).message}`);
    return 1;
  }
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
