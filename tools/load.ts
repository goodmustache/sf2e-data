// SPDX-License-Identifier: Apache-2.0
// Loads sf2e-data YAML from a data root (sources/ or fixtures/sources/).
//
// Layout (DATA-001):
//   <root>/<sourceId>/source.yaml
//   <root>/<sourceId>/<YYYY-MM-DD>/release.yaml
//   <root>/<sourceId>/<YYYY-MM-DD>/entities/<id-prefix>/<id>.yaml
//   <root>/<sourceId>/<YYYY-MM-DD>/overrides/<targetId>.yaml
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { isMap, isScalar, isSeq, parseDocument, Scalar } from "yaml";

/** An unvalidated YAML mapping. The schema layers (tools/schema.ts) check its shape. */
export type Json = Record<string, unknown>;

/** A parsed YAML document plus where it came from. `data` is unvalidated. */
export interface Doc {
  path: string;
  data: Json;
}

export interface LoadedEntity extends Doc {
  /** The `<id-prefix>` directory the file lives in. */
  typeDir: string;
  /** File name without the `.yaml` extension. */
  fileId: string;
}

export interface LoadedOverride extends Doc {
  fileId: string;
}

export interface LoadedRelease extends Doc {
  /** The `<YYYY-MM-DD>` folder name. */
  folder: string;
  /**
   * True when release.yaml is missing or failed to load: `data` is `{}` and the
   * problem is a load issue on `path`. The release's files are still loaded.
   */
  placeholder?: boolean;
  entities: LoadedEntity[];
  overrides: LoadedOverride[];
}

export interface LoadedSource extends Doc {
  /** The `<sourceId>` folder name. */
  folder: string;
  /**
   * True when source.yaml is missing or failed to load: `data` is `{}` and the
   * problem is a load issue on `path`. The source's releases are still loaded.
   */
  placeholder?: boolean;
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

const isDir = (p: string): boolean =>
  existsSync(p) && statSync(p).isDirectory();
/** Entries of a directory, without dotfiles, sorted. */
const entries = (p: string): string[] =>
  isDir(p)
    ? readdirSync(p)
        .filter((n) => !n.startsWith("."))
        .sort()
    : [];
const listDirs = (p: string): string[] =>
  entries(p).filter((n) => isDir(join(p, n)));
const isYamlFile = (p: string): boolean => p.endsWith(".yaml") && !isDir(p);

/**
 * DATA-001: reports every entry of `dir` that `allowed` rejects, so a file in
 * the wrong place is not silently ignored. Dotfiles are skipped.
 */
function reportStrays(
  dir: string,
  allowed: (name: string) => boolean,
  expected: string,
  issues: LoadIssue[],
): void {
  for (const name of entries(dir)) {
    if (!allowed(name))
      issues.push({
        path: join(dir, name),
        message: `unexpected entry in ${expected}`,
      });
  }
}

/** The `*.yaml` files of `dir`; anything else in it is reported. */
function listYaml(dir: string, issues: LoadIssue[]): string[] {
  reportStrays(
    dir,
    (n) => isYamlFile(join(dir, n)),
    `\`${basename(dir)}/\` (expected only \`<id>.yaml\` files)`,
    issues,
  );
  return entries(dir).filter((n) => isYamlFile(join(dir, n)));
}

/** Date keys whose scalars must be quoted strings (DATA-018). */
const DATE_KEYS = new Set(["releaseDate", "retrievedOn"]);

/** Collects the JSON path of every unquoted date scalar under `node`. */
function findUnquotedDates(node: unknown, path: string, found: string[]): void {
  if (isMap(node)) {
    for (const pair of node.items) {
      const key = isScalar(pair.key)
        ? String(pair.key.value)
        : String(pair.key);
      const here = path ? `${path}.${key}` : key;
      if (DATE_KEYS.has(key) && isScalar(pair.value)) {
        const type = pair.value.type;
        if (type !== Scalar.QUOTE_DOUBLE && type !== Scalar.QUOTE_SINGLE)
          found.push(here);
      } else {
        findUnquotedDates(pair.value, here, found);
      }
    }
  } else if (isSeq(node)) {
    node.items.forEach((item, i) =>
      findUnquotedDates(item, `${path}[${i}]`, found),
    );
  }
}

function readYaml(path: string, issues: LoadIssue[]): Doc | undefined {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    issues.push({ path, message: `cannot read file: ${(e as Error).message}` });
    return undefined;
  }
  const notParsed = (e: Error): undefined => {
    issues.push({
      path,
      message: `YAML parse error: ${e.message.split("\n")[0]}`,
    });
  };
  const doc = parseDocument(text, { prettyErrors: true, uniqueKeys: true });
  const first = doc.errors[0];
  if (first) return notParsed(first);
  let data: unknown;
  try {
    data = doc.toJS();
  } catch (e) {
    // The parser resolves aliases here, not in `parseDocument`.
    return notParsed(e as Error);
  }
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    issues.push({ path, message: "YAML document must be a mapping" });
    return undefined;
  }
  const unquoted: string[] = [];
  findUnquotedDates(doc.contents, "", unquoted);
  for (const p of unquoted)
    issues.push({ path, message: `date \`${p}\` must be quoted` });
  return { path, data: data as Json };
}

/** Walks a data root and parses every source, release, entity and override file. */
export function loadRoot(root: string): LoadResult {
  const issues: LoadIssue[] = [];
  const sources: LoadedSource[] = [];

  reportStrays(
    root,
    (n) => n === "README.md" || isDir(join(root, n)),
    "the data root (expected source folders and `README.md`)",
    issues,
  );
  for (const sourceFolder of listDirs(root)) {
    const sourceDir = join(root, sourceFolder);
    const sourcePath = join(sourceDir, "source.yaml");
    // A missing or broken source.yaml leaves a placeholder, so its releases still load (and are skipped).
    let source: Doc | undefined;
    if (existsSync(sourcePath)) source = readYaml(sourcePath, issues);
    else issues.push({ path: sourcePath, message: "missing source.yaml" });
    const sourcePlaceholder = !source;

    reportStrays(
      sourceDir,
      (n) => n === "source.yaml" || isDir(join(sourceDir, n)),
      "a source folder (expected `source.yaml` and release folders)",
      issues,
    );
    const releases: LoadedRelease[] = [];
    for (const releaseFolder of listDirs(sourceDir)) {
      const releaseDir = join(sourceDir, releaseFolder);
      reportStrays(
        releaseDir,
        (n) =>
          (n === "release.yaml" && !isDir(join(releaseDir, n))) ||
          ((n === "entities" || n === "overrides") &&
            isDir(join(releaseDir, n))),
        "a release folder (expected `release.yaml`, `entities/` and `overrides/`)",
        issues,
      );
      const releasePath = join(releaseDir, "release.yaml");
      // Likewise a missing or broken release.yaml: its entities and overrides still load.
      let release: Doc | undefined;
      if (existsSync(releasePath)) release = readYaml(releasePath, issues);
      else issues.push({ path: releasePath, message: "missing release.yaml" });

      const entities: LoadedEntity[] = [];
      const entitiesDir = join(releaseDir, "entities");
      reportStrays(
        entitiesDir,
        (n) => isDir(join(entitiesDir, n)),
        "`entities/` (expected only `<id-prefix>/` folders)",
        issues,
      );
      for (const typeDir of listDirs(entitiesDir)) {
        for (const file of listYaml(join(entitiesDir, typeDir), issues)) {
          const doc = readYaml(join(entitiesDir, typeDir, file), issues);
          if (doc)
            entities.push({ ...doc, typeDir, fileId: basename(file, ".yaml") });
        }
      }

      const overrides: LoadedOverride[] = [];
      for (const file of listYaml(join(releaseDir, "overrides"), issues)) {
        const doc = readYaml(join(releaseDir, "overrides", file), issues);
        if (doc) overrides.push({ ...doc, fileId: basename(file, ".yaml") });
      }

      releases.push({
        ...(release ?? { path: releasePath, data: {} }),
        folder: releaseFolder,
        ...(release ? {} : { placeholder: true }),
        entities,
        overrides,
      });
    }
    sources.push({
      ...(source ?? { path: sourcePath, data: {} }),
      folder: sourceFolder,
      ...(sourcePlaceholder ? { placeholder: true } : {}),
      releases,
    });
  }

  return { root, sources, issues };
}

/** Path relative to the current directory, for readable messages. */
export const rel = (p: string): string => relative(process.cwd(), p) || p;
