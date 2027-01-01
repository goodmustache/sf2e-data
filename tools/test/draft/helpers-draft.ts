// SPDX-License-Identifier: Apache-2.0
import { parse } from "yaml";
import { type CorpusEntry, entriesOf } from "../../corpus-text.ts";
import { type Drafts, type DraftType, draftType } from "../../draft/record.ts";
import type { Block } from "../../extract/types.ts";
import { block } from "../extract/helpers-corpus.ts";

export type Line = Partial<Block> & Pick<Block, "kind">;

/** A printed entry: its heading, then `lines`. Every block has the entry's page unless it gives its own. */
export function printed(
  headings: string[],
  over: Partial<Block>,
  ...lines: Line[]
): Block[] {
  const page = over.page ?? "3";
  const entry = `b/${headings.join("/").toLowerCase().replaceAll(" ", "-")}@p${page}`;
  return [{ kind: "heading" as const, text: headings.at(-1)! }, ...lines].map(
    (line, i) =>
      block({
        id: `${entry}#${line.kind}-${i}`,
        entry,
        headings,
        ...over,
        ...line,
      }),
  );
}

export const rules = (...texts: string[]): Line[] =>
  texts.map((text) => ({ kind: "rules", text }));

export const traits = (...of: string[]): Line => ({
  kind: "trait-line",
  text: of.join(" "),
  traits: of,
});

export const draftOf = (type: DraftType, ...blocks: Block[][]): Drafts =>
  draftType(type, entriesOf(blocks.flat()), "test-book");

/** The records of `type` in `blocks`, as an author reads them back. */
export function recordsOf(
  type: DraftType,
  ...blocks: Block[][]
): Record<string, unknown>[] {
  const { files, failures } = draftOf(type, ...blocks);
  if (failures.length > 0) throw new Error(failures.join("\n"));
  return [...files.values()].map(
    (text) => parse(text) as Record<string, unknown>,
  );
}

export const namesOf = (entries: CorpusEntry[][]): string[][] =>
  entries.map((of) => of.map(({ name }) => name));
