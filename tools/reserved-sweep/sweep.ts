// SPDX-License-Identifier: Apache-2.0
// `bun run reserved:sweep [--check]`: recomputes reserved-terms.yaml from the local corpus (DATA-032).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultOut } from "../extract/outdir.ts";
import { run } from "../extract/spawn.ts";
import { CorpusError, readCorpus } from "./corpus.ts";
import { decide } from "./decide.ts";
import { formatChange, formatList, ListError, readList } from "./list.ts";

export function runSweep(opts: {
  corpus: string;
  list: string;
  check: boolean;
}): { code: 0 | 1 | 2; lines: string[] } {
  try {
    const { header, terms } = readList(opts.list);
    const { entries, changes } = decide(terms, readCorpus(opts.corpus));
    const lines = changes.map(formatChange);
    const next = formatList(header, entries);
    const differs = next !== readFileSync(opts.list, "utf8");
    if (opts.check)
      return {
        code: differs || changes.some((c) => c.op === "?") ? 1 : 0,
        lines,
      };
    if (differs) writeFileSync(opts.list, next);
    return { code: 0, lines };
  } catch (e) {
    if (e instanceof CorpusError || e instanceof ListError)
      return { code: 2, lines: [`error: ${e.message}`] };
    throw e;
  }
}

async function main(argv: string[]): Promise<number> {
  let check = false;
  let corpus: string | undefined;
  let list = join(import.meta.dirname, "..", "..", "reserved-terms.yaml");
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--check") check = true;
    else if (a === "--corpus" && i + 1 < argv.length) corpus = argv[++i];
    else if (a === "--list" && i + 1 < argv.length) list = argv[++i] ?? list;
    else {
      console.error(
        `error: unknown argument ${JSON.stringify(a)}; usage: reserved:sweep [--check] [--corpus <dir>] [--list <file>]`,
      );
      return 2;
    }
  }
  let root: string;
  try {
    root = corpus ?? (await defaultOut(process.cwd(), run));
  } catch (e) {
    console.error(`error: ${e instanceof Error ? e.message : String(e)}`);
    return 2;
  }
  const r = runSweep({ corpus: root, list, check });
  for (const l of r.lines) console.log(l);
  return r.code;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
