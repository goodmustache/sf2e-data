// SPDX-License-Identifier: Apache-2.0
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach } from "vitest";

const created: string[] = [];
const locked: string[] = [];
afterEach(() => {
  while (locked.length) chmodSync(locked.pop()!, 0o700);
  while (created.length)
    rmSync(created.pop()!, { recursive: true, force: true });
});

/** A line break and a workflow command, as a hostile file name would carry them. */
export const HOSTILE_NAME = "x\n::error::pwn";

/**
 * Links `dir/HOSTILE_NAME` to a directory this process can't list (macOS's /var/root, elsewhere a mode-000 directory
 * in `dir`), so reading it fails with EACCES. Returns the link's path. Root can list anything: check `asRoot` first.
 */
export function unreadableLink(dir: string): string {
  let target = "/var/root";
  if (process.platform !== "darwin") {
    target = join(dir, "..", "locked");
    mkdirSync(target);
    chmodSync(target, 0);
    locked.push(target);
  }
  const link = join(dir, HOSTILE_NAME);
  symlinkSync(target, link);
  return link;
}

/** True when this process runs as root, which no permission stops. */
export const asRoot = process.getuid?.() === 0;

/** Creates a temp directory populated with `files` (relative path -> contents). */
export function tempTree(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "sf2e-data-test-"));
  created.push(dir);
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), contents);
  }
  return dir;
}

/**
 * Writes `files` under `<tmp>/sources/` and returns that path (a data root).
 * A `"../reserved-terms.yaml"` key writes next to the root.
 */
export function tempRoot(files: Record<string, string>): string {
  const dir = tempTree({});
  const root = join(dir, "sources");
  mkdirSync(root, { recursive: true });
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), contents);
  }
  return root;
}

export const SOURCE = `id: demo
title: Demo Source
kind: SOURCE_KIND_RULEBOOK
publisher: Example Publisher
license: LICENSE_ORC
attribution: "Demo Source © 2026 Example Publisher, Author: A. Writer"
trademarkNotice: Demo is a trademark of Example Publisher.
authors: [A. Writer]
`;

export const RELEASE = (date: string): string => `sourceId: demo
releaseDate: "${date}"
label: Printing ${date}
`;

const BODIES: Record<string, string> = {
  feat: "feat: { level: 1, category: FEAT_CATEGORY_GENERAL }",
  trait: "trait: {}",
  item: "item: { level: 0, bulk: { kind: BULK_KIND_LIGHT } }",
  "class-feature": "classFeature: {}",
};

/** The body member line for an id prefix (`feat` -> `feat: { ... }`). */
export function bodyFor(id: string): string {
  return BODIES[id.split(".")[0]!] ?? `${id.split(".")[0]}: {}`;
}

export interface EntityOptions {
  date?: string;
  origin?: string;
  /** Replaces the derived body line (use `""` for no body). */
  body?: string;
}

export const ENTITY = (
  id: string,
  {
    date = "2026-01-01",
    origin = "TEXT_ORIGIN_ORIGINAL",
    body,
  }: EntityOptions = {},
): string => {
  const bodyLine = body ?? bodyFor(id);
  const traits = id.startsWith("feat.") ? "traits:\n  - name: general\n" : "";
  return `id: ${id}
name: Example
${traits}${bodyLine ? `${bodyLine}\n` : ""}text:
  - origin: ${origin}
    markdown: Some invented rules text.
provenance:
  sourceId: demo
  releaseDate: "${date}"
`;
};

/** A valid one-source, one-release tree; extend or overwrite paths as needed. */
export function validTree(
  extra: Record<string, string> = {},
): Record<string, string> {
  return {
    "demo/source.yaml": SOURCE,
    "demo/2026-01-01/release.yaml": RELEASE("2026-01-01"),
    "demo/2026-01-01/entities/trait/trait.general.yaml":
      ENTITY("trait.general"),
    "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY("feat.example"),
    "../reserved-terms.yaml": "[]\n",
    ...extra,
  };
}

/** A source's relation fields (MODEL-049), written as YAML lines by `relationLines`. */
export interface Relations {
  core?: boolean;
  requires?: string[];
  amends?: string;
  revises?: string[];
}

const relationLines = ({
  core,
  requires,
  amends,
  revises,
}: Relations = {}): string =>
  `${core ? "core: true\n" : ""}${requires?.length ? `requires: [${requires.join(", ")}]\n` : ""}${amends ? `amends: ${amends}\n` : ""}${revises?.length ? `revises: [${revises.join(", ")}]\n` : ""}`;

/** A valid source.yaml with the given id, kind and relations. */
export const SOURCE_OF = (
  id: string,
  kind = "SOURCE_KIND_RULEBOOK",
  relations: Relations = {},
): string =>
  SOURCE.replace("id: demo", `id: ${id}`).replace(
    "SOURCE_KIND_RULEBOOK",
    kind,
  ) + relationLines(relations);

/** A release.yaml for `sourceId` at `date`, superseding `[sourceId, date]` pairs. */
export const RELEASE_OF = (
  sourceId: string,
  date: string,
  supersedes: [string, string][] = [],
): string =>
  `sourceId: ${sourceId}
releaseDate: "${date}"
label: Printing ${date}
${supersedes.length ? "supersedes:\n" : ""}${supersedes.map(([s, d]) => `  - { sourceId: ${s}, releaseDate: "${d}" }\n`).join("")}`;

/** Files for a source with one release per `[date, supersedes]` entry. */
export function sourceTree(
  id: string,
  kind: string,
  releases: [string, [string, string][]?][],
  relations: Relations = {},
): Record<string, string> {
  const files: Record<string, string> = {
    [`${id}/source.yaml`]: SOURCE_OF(id, kind, relations),
  };
  for (const [date, sup] of releases)
    files[`${id}/${date}/release.yaml`] = RELEASE_OF(id, date, sup ?? []);
  return files;
}
