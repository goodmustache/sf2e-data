// SPDX-License-Identifier: Apache-2.0
// Loads sf2e-data YAML from a data root (sources/ or fixtures/sources/).
//
// Layout (DATA-001):
//   <root>/<sourceId>/source.yaml
//   <root>/<sourceId>/<YYYY-MM-DD>/release.yaml
//   <root>/<sourceId>/<YYYY-MM-DD>/entities/<type>/<id>.yaml
//   <root>/<sourceId>/<YYYY-MM-DD>/overrides/<targetId>.yaml
//
// The record shapes below are PROVISIONAL. They mirror the proto3 JSON mapping
// (lowerCamelCase keys) of the sf2e-schema model and will be replaced by the
// generated types once sf2e-schema S1 is finalized.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { parse } from "yaml";

export const TEXT_ORIGINS = ["VERBATIM_ORC", "PARAPHRASE", "ORIGINAL"] as const;
export type TextOrigin = (typeof TEXT_ORIGINS)[number];

export const OVERRIDE_OPS = ["REPLACE", "PATCH", "REMOVE", "ADD"] as const;
export type OverrideOp = (typeof OVERRIDE_OPS)[number];

export interface Source {
  id: string;
  title: string;
  kind: string;
  productCode?: string;
  publisher: string;
  license: string;
  attribution: string;
  trademarkNotice?: string;
  authors?: string[];
}

export interface SourceRelease {
  sourceId: string;
  releaseDate: string;
  label: string;
  retrievedOn?: string;
  supersedes?: string[];
}

export interface Trait {
  name: string;
  value?: string;
}

export interface TextBlock {
  origin: TextOrigin;
  markdown: string;
  page?: number;
}

export interface Provenance {
  sourceId: string;
  releaseDate: string;
  page?: number;
}

export interface Entity {
  id: string;
  type: string;
  name: string;
  level?: number;
  traits?: Trait[];
  text: TextBlock[];
  provenance: Provenance;
}

export interface Override {
  targetId: string;
  op: OverrideOp;
  reason: string;
  entity?: Entity;
  patch?: Partial<Entity>;
}

/** A parsed YAML document plus where it came from. `data` is unvalidated. */
export interface Doc<T> {
  path: string;
  data: T;
}

export interface LoadedEntity extends Doc<Entity> {
  /** The `<type>` directory the file lives in. */
  typeDir: string;
  /** File name without the `.yaml` extension. */
  fileId: string;
}

export interface LoadedOverride extends Doc<Override> {
  fileId: string;
}

export interface LoadedRelease extends Doc<SourceRelease> {
  /** The `<YYYY-MM-DD>` folder name. */
  folder: string;
  entities: LoadedEntity[];
  overrides: LoadedOverride[];
}

export interface LoadedSource extends Doc<Source> {
  /** The `<sourceId>` folder name. */
  folder: string;
  releases: LoadedRelease[];
}

export interface LoadIssue {
  path: string;
  message: string;
}

export interface LoadResult {
  root: string;
  sources: LoadedSource[];
  /** YAML parse failures and structural problems (missing files, stray entries). */
  issues: LoadIssue[];
}

const isDir = (p: string): boolean => existsSync(p) && statSync(p).isDirectory();
const listDirs = (p: string): string[] =>
  isDir(p) ? readdirSync(p).filter((n) => !n.startsWith(".") && isDir(join(p, n))).sort() : [];
const listYaml = (p: string): string[] =>
  isDir(p) ? readdirSync(p).filter((n) => n.endsWith(".yaml") && !isDir(join(p, n))).sort() : [];

function readYaml<T>(path: string, issues: LoadIssue[]): Doc<T> | undefined {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    issues.push({ path, message: `cannot read file: ${(e as Error).message}` });
    return undefined;
  }
  try {
    const data = parse(text, { prettyErrors: true, uniqueKeys: true }) as unknown;
    if (data === null || typeof data !== "object" || Array.isArray(data)) {
      issues.push({ path, message: "YAML document must be a mapping" });
      return undefined;
    }
    return { path, data: data as T };
  } catch (e) {
    issues.push({ path, message: `YAML parse error: ${(e as Error).message.split("\n")[0]}` });
    return undefined;
  }
}

/** Walks a data root and parses every source, release, entity and override file. */
export function loadRoot(root: string): LoadResult {
  const issues: LoadIssue[] = [];
  const sources: LoadedSource[] = [];

  for (const sourceFolder of listDirs(root)) {
    const sourceDir = join(root, sourceFolder);
    const sourcePath = join(sourceDir, "source.yaml");
    if (!existsSync(sourcePath)) {
      issues.push({ path: sourcePath, message: "missing source.yaml" });
      continue;
    }
    const source = readYaml<Source>(sourcePath, issues);
    if (!source) continue;

    const releases: LoadedRelease[] = [];
    for (const releaseFolder of listDirs(sourceDir)) {
      const releaseDir = join(sourceDir, releaseFolder);
      const releasePath = join(releaseDir, "release.yaml");
      if (!existsSync(releasePath)) {
        issues.push({ path: releasePath, message: "missing release.yaml" });
        continue;
      }
      const release = readYaml<SourceRelease>(releasePath, issues);
      if (!release) continue;

      const entities: LoadedEntity[] = [];
      const entitiesDir = join(releaseDir, "entities");
      for (const typeDir of listDirs(entitiesDir)) {
        for (const file of listYaml(join(entitiesDir, typeDir))) {
          const doc = readYaml<Entity>(join(entitiesDir, typeDir, file), issues);
          if (doc) entities.push({ ...doc, typeDir, fileId: basename(file, ".yaml") });
        }
      }

      const overrides: LoadedOverride[] = [];
      for (const file of listYaml(join(releaseDir, "overrides"))) {
        const doc = readYaml<Override>(join(releaseDir, "overrides", file), issues);
        if (doc) overrides.push({ ...doc, fileId: basename(file, ".yaml") });
      }

      releases.push({ ...release, folder: releaseFolder, entities, overrides });
    }
    sources.push({ ...source, folder: sourceFolder, releases });
  }

  return { root, sources, issues };
}

/** Path relative to the current directory, for readable messages. */
export const rel = (p: string): string => relative(process.cwd(), p) || p;
