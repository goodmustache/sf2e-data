// SPDX-License-Identifier: Apache-2.0
// Text coverage report (DATA-043): the text blocks of each release by origin and entity type.
import { existsSync, statSync } from "node:fs";
import { errorForLog, escapeForLog } from "../scripts/cli.mjs";
import {
  loadRoot,
  rel,
  type Doc,
  type LoadedOverride,
  type LoadResult,
} from "./load.ts";
import { orderReleases } from "./order.ts";
import { textOrigins } from "./origin.ts";
import { checkMessage, type MessageName } from "./schema.ts";
import { fieldMaskErrors } from "./state.ts";

export interface CoverageBlock {
  file: string;
  /** The block's JSON path in `file`. */
  path: string;
  origin: string;
  entityType: string;
}

export interface ReleaseCoverage {
  /** `<sourceFolder>@<releaseFolder>` */
  key: string;
  /** Number of blocks by origin, then entity type. */
  counts: Record<string, Record<string, number>>;
  /** Verbatim blocks over all blocks; unset without blocks. */
  share?: number;
  /** The blocks that are not verbatim. */
  others: CoverageBlock[];
  /** Blocks in a REPLACE, a patched list or a patched message, which repeat the text they don't change. */
  repeats: number;
}

const VERBATIM = "TEXT_ORIGIN_VERBATIM_ORC";
const DEFAULT_ROOT = "sources";
const NOTES = [
  "A REPLACE, or a PATCH of a list or a whole message, repeats text it doesn't change; that text counts in both releases.",
  "100% is not the goal: paraphrased Reserved Material is correct.",
];

const typeOf = (id: unknown): string => String(id).split(".")[0]!;

/** The files with a load issue, a schema error, an unknown `fieldMask` path or a release order error. */
function brokenFiles(result: LoadResult): Set<string> {
  const broken = new Set(result.issues.map((i) => i.path));
  const check = (name: MessageName, doc: Doc): void => {
    if (checkMessage(name, doc.data).length > 0) broken.add(doc.path);
  };
  for (const source of result.sources) {
    if (!source.placeholder) check("Source", source);
    for (const release of source.releases) {
      if (!release.placeholder) check("SourceRelease", release);
      for (const e of release.entities) check("Entity", e);
      for (const o of release.overrides) {
        check("Override", o);
        const { fieldMask } = o.data;
        if (
          typeof fieldMask === "string" &&
          fieldMaskErrors(fieldMask, undefined).length > 0
        )
          broken.add(o.path);
      }
    }
  }
  for (const { path } of orderReleases(result.sources).errors) broken.add(path);
  return broken;
}

/** The blocks an override applies, and how many of them repeat text: all in a REPLACE, and in a PATCH those in a list or under a field that its mask names. */
function overrideBlocks(override: LoadedOverride): {
  blocks: CoverageBlock[];
  repeats: number;
} {
  const { op, fieldMask, targetId } = override.data;
  if (op === "OVERRIDE_OP_REMOVE") return { blocks: [], repeats: 0 };
  const all = blocksOf("Override", override, typeOf(targetId));
  if (op === "OVERRIDE_OP_REPLACE") return { blocks: all, repeats: all.length };
  const mask = typeof fieldMask === "string" ? fieldMask.split(",") : [];
  // A mask path starts at the entity and can't enter a list, so it names a block by the path without indexes.
  const blocks = all.filter(({ path }) => {
    const block = path.replaceAll(/\[\d+\]/g, "");
    return mask.some((m) => {
      const masked = `entity.${m}`;
      return (
        masked === block ||
        masked === `${block}.markdown` ||
        block.startsWith(`${masked}.`)
      );
    });
  });
  return {
    blocks,
    repeats: blocks.filter(
      ({ path }) =>
        path.includes("[") || mask.some((m) => path.startsWith(`entity.${m}.`)),
    ).length,
  };
}

const blocksOf = (
  name: MessageName,
  doc: Doc,
  entityType: string,
): CoverageBlock[] =>
  textOrigins(name, doc.data).map(({ path, origin }) => ({
    file: rel(doc.path),
    path,
    origin,
    entityType,
  }));

/** The coverage of each release, in release order. Throws when a file didn't load or doesn't fit the schema, or the releases have no order. */
export function coverageOf(result: LoadResult): ReleaseCoverage[] {
  const broken = brokenFiles(result);
  // Only the paths: the messages can copy text of a block.
  if (broken.size > 0)
    throw new Error(
      [
        "cannot count the text, because these files have errors:",
        ...[...broken].map((path) => `  ${escapeForLog(rel(path))}`),
        `\`bun tools/validate.ts ${escapeForLog(rel(result.root))}\` shows the reasons.`,
      ].join("\n"),
    );
  return orderReleases(result.sources).order.map(({ key, release }) => {
    const overrides = release.overrides.map(overrideBlocks);
    const blocks = [
      ...release.entities.flatMap((e) =>
        blocksOf("Entity", e, typeOf(e.data.id)),
      ),
      ...overrides.flatMap((o) => o.blocks),
    ];
    const counts = new Map<string, Map<string, number>>();
    for (const { origin, entityType } of blocks) {
      const types = counts.get(origin) ?? new Map<string, number>();
      counts.set(
        origin,
        types.set(entityType, (types.get(entityType) ?? 0) + 1),
      );
    }
    const others = blocks.filter((b) => b.origin !== VERBATIM);
    return {
      key,
      counts: Object.fromEntries(
        [...counts].map(([origin, types]) => [
          origin,
          Object.fromEntries(types),
        ]),
      ),
      ...(blocks.length > 0 && {
        share: (blocks.length - others.length) / blocks.length,
      }),
      others,
      repeats: overrides.reduce((n, o) => n + o.repeats, 0),
    };
  });
}

function describeRelease(r: ReleaseCoverage): string[] {
  const total = Object.values(r.counts)
    .flatMap((types) => Object.values(types))
    .reduce((a, b) => a + b, 0);
  if (total === 0) return [`${escapeForLog(r.key)}: no text blocks`];
  const verbatim = total - r.others.length;
  // Rounded down, so only a fully verbatim release shows 100%.
  const percent = Math.floor((verbatim * 1000) / total) / 10;
  return [
    `${escapeForLog(r.key)}: ${verbatim} of ${total} text blocks verbatim (${percent}%)`,
    ...Object.entries(r.counts).map(
      ([origin, types]) =>
        `  ${origin}: ${Object.entries(types)
          .map(([type, n]) => `${escapeForLog(type)} ${n}`)
          .join(", ")}`,
    ),
    ...(r.repeats > 0
      ? [
          `  ${r.repeats} of these blocks in a REPLACE, a patched list or a patched message`,
        ]
      : []),
    ...r.others.map((b) => `  - ${escapeForLog(b.file)} ${b.path} ${b.origin}`),
  ];
}

/** `value` as indented JSON whose strings are safe in a log, as `escapeForLog` makes them. */
const jsonForLog = (value: unknown): string =>
  JSON.stringify(value, null, 2)
    .split("#")
    .join("\\u0023")
    .split("\u2028")
    .join("\\u2028")
    .split("\u2029")
    .join("\\u2029")
    .split("\u007f")
    .join("\\u007f");

function main(argv: string[]): number {
  const roots = argv.filter((a) => a !== "--json");
  if (roots.length > 1 || roots.some((a) => a.startsWith("-"))) {
    console.error("usage: bun run coverage [<root>] [--json]");
    return 2;
  }
  const root = roots[0] ?? DEFAULT_ROOT;
  try {
    if (!existsSync(root) || !statSync(root).isDirectory())
      throw new Error(`${escapeForLog(rel(root))} is not a directory`);
    const releases = coverageOf(loadRoot(root));
    if (argv.includes("--json"))
      console.log(jsonForLog({ notes: NOTES, releases }));
    else if (releases.length === 0)
      console.log(`coverage ${escapeForLog(rel(root))}: no releases`);
    else
      console.log([...releases.flatMap(describeRelease), ...NOTES].join("\n"));
    return 0;
  } catch (e) {
    console.error(`coverage: ${errorForLog(e)}`);
    return 2;
  }
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
