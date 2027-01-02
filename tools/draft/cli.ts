#!/usr/bin/env bun
// SPDX-License-Identifier: Apache-2.0
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { entriesOf, readBook } from "../corpus-text.ts";
import { defaultOut, guardOut } from "../extract/outdir.ts";
import { run as spawn } from "../extract/spawn.ts";
import type { RunFn } from "../extract/types.ts";
import { ACTION } from "./action.ts";
import { ANCESTRY } from "./ancestry.ts";
import { BACKGROUND } from "./background.ts";
import { CONDITION } from "./condition.ts";
import { DEITY, PHILOSOPHY } from "./deity.ts";
import { FEAT } from "./feat.ts";
import { FEATURE } from "./feature.ts";
import { HERITAGE } from "./heritage.ts";
import { ITEM } from "./item.ts";
import { MATERIAL } from "./material.ts";
import { type DraftType, draftType, idsOf } from "./record.ts";
import { RITUAL } from "./ritual.ts";
import { SKILL } from "./skill.ts";
import { SPELL } from "./spell.ts";
import { TRAIT } from "./trait.ts";

export const TYPES: readonly DraftType[] = [
  FEAT,
  SPELL,
  TRAIT,
  CONDITION,
  FEATURE,
  ITEM,
  ANCESTRY,
  HERITAGE,
  BACKGROUND,
  DEITY,
  PHILOSOPHY,
  SKILL,
  RITUAL,
  ACTION,
  MATERIAL,
];

const USAGE = `usage: bun run draft <book> <type> [--out <dir>]
       bun run draft <book> --ids [--out <dir>]
types: ${TYPES.map(({ name }) => name).join(", ")}
Writes to <dir>/<book>/, by default raw/draft/<book>/.
A run replaces the type's earlier drafts, so copy a draft out before you edit it.`;

interface Io {
  out: (line: string) => void;
  /** The corpus, by default that of the main checkout. */
  corpus?: string;
  cwd?: string;
  run?: RunFn;
}

function argsOf(argv: string[]) {
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { ids: { type: "boolean" }, out: { type: "string" } },
    });
    const [book = "", name, ...rest] = positionals;
    const type = TYPES.find((of) => of.name === name);
    if (!/^[a-z0-9-]+$/.test(book) || rest.length > 0) return undefined;
    if (values.ids ? name !== undefined : type === undefined) return undefined;
    return { book, type, out: values.out };
  } catch {
    return undefined;
  }
}

/** Whether `path` is in the `sources/` of a data root, in this checkout or another. */
function isInDataRoot(path: string): boolean {
  const parent = dirname(path);
  if (parent === path) return false;
  // A file system can ignore the case of a name.
  const isRoot =
    basename(path).toLowerCase() === "sources" &&
    existsSync(join(parent, "reserved-terms.yaml"));
  return isRoot || isInDataRoot(parent);
}

/** Removes the records of `type` that earlier runs wrote to `target`, and nothing else. */
function removeOld(type: DraftType, target: string): void {
  for (const file of readdirSync(target, { withFileTypes: true }))
    if (
      !file.isDirectory() &&
      file.name.startsWith(`${type.name}.`) &&
      /^[a-z-]+\.[a-z0-9-]+\.yaml$/.test(file.name)
    )
      rmSync(join(target, file.name));
}

export async function main(argv: string[], io: Io): Promise<number> {
  const { out, cwd = process.cwd(), run = spawn } = io;
  const args = argsOf(argv);
  if (args === undefined) {
    out(USAGE);
    return 2;
  }
  const { book, type } = args;
  let folder: string;
  let entries;
  try {
    const root = await guardOut(args.out ?? join(cwd, "raw", "draft"), run);
    if (isInDataRoot(root))
      throw new Error(
        `refusing --out ${args.out ?? root}: ${root} is inside a data root`,
      );
    folder = join(root, book);
    entries = entriesOf(
      readBook(io.corpus ?? (await defaultOut(cwd, run)), book),
    );
  } catch (error) {
    out((error as Error).message);
    return 1;
  }
  const report = (what: string, where: string, failures: string[]): number => {
    for (const failure of failures) out(failure);
    const failed = failures.length === 0 ? "" : `, ${failures.length} failed`;
    out(`${what} in ${where}${failed}`);
    return failures.length === 0 ? 0 : 1;
  };

  const target = type === undefined ? folder : join(folder, type.name);
  // The guard judged the output folder, not where a link inside it leads.
  for (const path of new Set([folder, target]))
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
      out(`${path} links to another folder`);
      return 1;
    }
  mkdirSync(target, { recursive: true });

  if (type === undefined) {
    const ids = TYPES.map((of) => idsOf(of, entries));
    const rows = ids.flatMap((of) => of.rows);
    const file = join(folder, "ids.tsv");
    rmSync(file, { force: true });
    writeFileSync(
      file,
      [["id", "name", "type", "page"], ...rows]
        .map((row) => `${row.join("\t")}\n`)
        .join(""),
    );
    return report(
      `${rows.length} ids`,
      file,
      ids.flatMap((of) => of.failures),
    );
  }

  const { files, failures } = draftType(type, entries, book);
  removeOld(type, target);
  for (const [id, text] of files)
    writeFileSync(join(target, `${id}.yaml`), text);
  return report(`${files.size} ${type.name} records`, target, failures);
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2), {
    out: (line) => process.stdout.write(`${line}\n`),
  });
}
