// SPDX-License-Identifier: Apache-2.0
// Builds the published bundles (DATA-005).
//
// Usage: bun tools/bundle.ts [--include-fixtures] [--out <dir>]
//
// `bun run bundle` clears the output directory first. `writeBundle` never deletes: its output
// directory must be absent or empty.
//
// Writes:
//   <out>/index.html                         landing page with the legal notices
//   <out>/v1/index.json                      manifest of every source release
//   <out>/v1/<sourceId>/<releaseDate>.json   one bundle per source release
//
// Output is deterministic: object keys are sorted, entities are sorted by id,
// overrides by targetId, and no timestamps are written.
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  realpathSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { errorForLog, escapeForLog } from "../scripts/cli.mjs";
import { validRepo } from "../scripts/upstream-request.mjs";
import { assembleBundle } from "./assemble.ts";
import { type LoadResult, loadRoot, rel } from "./load.ts";
import { schemaVersion } from "./schema.ts";
import { validateLoaded } from "./validate.ts";

export const BUNDLE_API = "v1";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);
export const REAL_ROOT = join(REPO, "sources");
export const FIXTURE_ROOT = join(REPO, "fixtures", "sources");
export const DEFAULT_REPOSITORY = "goodmustache/sf2e-data";
const LANDING_PAGE = join(HERE, "site", "index.html");

/** JSON with recursively sorted object keys, 2-space indent and a trailing newline. */
export function stableStringify(value: unknown): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (v !== null && typeof v === "object") {
      return Object.fromEntries(
        Object.keys(v)
          .sort()
          .map((k) => [k, sort((v as Record<string, unknown>)[k])]),
      );
    }
    return v;
  };
  return `${JSON.stringify(sort(value), null, 2)}\n`;
}

/** The landing page with its repository links pointing at `repository`. */
function landingPage(repository: string): string {
  return readFileSync(LANDING_PAGE, "utf8").replaceAll(
    DEFAULT_REPOSITORY,
    repository,
  );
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
  /** `owner/name` for the landing page's links. Defaults to `goodmustache/sf2e-data`. */
  repository?: string;
}

export interface BundleResult {
  manifest: Manifest;
  files: string[];
}

function checkRepository(repository: string): string {
  if (!validRepo(repository))
    throw new Error(
      `repository must be owner/name, got ${escapeForLog(repository)}`,
    );
  return repository;
}

function checkEmpty(outDir: string): void {
  let stat;
  try {
    stat = lstatSync(outDir);
  } catch {
    return;
  }
  if (stat.isSymbolicLink())
    throw new Error(`outDir ${escapeForLog(outDir)} is a symlink`);
  if (!stat.isDirectory() || readdirSync(outDir).length > 0)
    throw new Error(
      `outDir ${escapeForLog(outDir)} must be absent or an empty directory`,
    );
}

/** Validates every root and the repository, and returns the bundleable sources. Throws before anything is written. */
function prepare({ roots, repository = DEFAULT_REPOSITORY }: BundleOptions) {
  checkRepository(repository);
  const loaded: LoadResult[] = roots.map((r) => loadRoot(r));
  // Fixture mode (DATA-004) is explicit: only the committed fixture root gets it.
  const errors = loaded.flatMap((l) =>
    validateLoaded(l, { fixtures: resolve(l.root) === FIXTURE_ROOT }),
  );
  if (errors.length) {
    throw new Error(
      `validation failed:\n${errors.map((e) => `  ${escapeForLog(rel(e.path))}: ${escapeForLog(e.message)}`).join("\n")}`,
    );
  }

  // Validation fails on any placeholder; skip them anyway so nothing is bundled from `data: {}`.
  const sources = loaded
    .flatMap((l) => l.sources.filter((s) => !s.placeholder))
    .sort((a, b) => byString(a.folder, b.folder));
  for (let i = 1; i < sources.length; i++) {
    if (sources[i]!.folder === sources[i - 1]!.folder)
      throw new Error(
        `source ${escapeForLog(sources[i]!.folder)} exists in more than one root`,
      );
  }
  return sources;
}

/** Validates every root, then writes the bundles into `outDir`, which must be absent or empty. Never deletes. */
export function writeBundle(o: BundleOptions): BundleResult {
  const sources = prepare(o);
  checkEmpty(o.outDir);
  return write(sources, o);
}

/** The real path of `path`, or of its nearest existing ancestor with the rest appended. */
function realish(path: string): string {
  const abs = resolve(path);
  if (existsSync(abs)) return realpathSync(abs);
  const parent = dirname(abs);
  return parent === abs
    ? abs
    : join(realish(parent), abs.slice(parent.length + 1));
}

/** Refuses an `outDir` that is, or contains, the working directory or a root. Nothing is cleared before this passes. */
function checkClearable({ roots, outDir }: BundleOptions): void {
  const out = realish(outDir);
  for (const protectedPath of [process.cwd(), ...roots]) {
    const rest = relative(out, realish(protectedPath));
    const outside =
      rest === ".." || rest.startsWith(`..${sep}`) || isAbsolute(rest);
    if (!outside) {
      throw new Error(
        `outDir ${escapeForLog(outDir)} is or contains ${escapeForLog(protectedPath)} and would be cleared`,
      );
    }
  }
}

/** Validates every root, clears `outDir`, then writes the bundles. Throws if validation fails, before clearing. */
export function bundle(o: BundleOptions): BundleResult {
  const sources = prepare(o);
  checkClearable(o);
  rmSync(o.outDir, { recursive: true, force: true });
  return write(sources, o);
}

function write(
  sources: ReturnType<typeof prepare>,
  { outDir, repository = DEFAULT_REPOSITORY }: BundleOptions,
): BundleResult {
  const apiDir = join(outDir, BUNDLE_API);
  mkdirSync(apiDir, { recursive: true });
  const files: string[] = [];

  const manifest: Manifest = { schemaVersion: schemaVersion(), sources: [] };
  for (const source of sources) {
    const entry: ManifestSource = {
      id: String(source.data.id),
      title: String(source.data.title),
      kind: String(source.data.kind),
      license: String(source.data.license),
      releases: [],
    };
    for (const release of source.releases
      .filter((r) => !r.placeholder)
      .sort((a, b) => byString(a.folder, b.folder))) {
      const body = stableStringify(assembleBundle(source, release));
      const path = `${source.folder}/${release.folder}.json`;
      mkdirSync(join(apiDir, source.folder), { recursive: true });
      writeFileSync(join(apiDir, path), body);
      files.push(join(apiDir, path));
      entry.releases.push({
        releaseDate: release.folder,
        label: typeof release.data.label === "string" ? release.data.label : "",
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
  writeFileSync(join(outDir, "index.html"), landingPage(repository));
  files.push(join(outDir, "index.html"));
  return { manifest, files };
}

function main(argv: string[]): number {
  const outIdx = argv.indexOf("--out");
  const outDir =
    outIdx >= 0 && argv[outIdx + 1] ? argv[outIdx + 1]! : join(REPO, "dist");
  const roots = argv.includes("--include-fixtures")
    ? [REAL_ROOT, FIXTURE_ROOT]
    : [REAL_ROOT];
  try {
    const { manifest } = bundle({ roots, outDir });
    const releases = manifest.sources.reduce(
      (n, s) => n + s.releases.length,
      0,
    );
    console.log(
      `bundle: ${manifest.sources.length} source(s), ${releases} release(s) -> ${rel(outDir)}`,
    );
    return 0;
  } catch (e) {
    console.error(`bundle: ${errorForLog(e)}`);
    return 1;
  }
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
