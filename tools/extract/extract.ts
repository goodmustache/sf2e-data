// SPDX-License-Identifier: Apache-2.0
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadConfig } from "./config.ts";
import { defaultOut, mainRoot } from "./outdir.ts";
import { build, realDeps } from "./runner.ts";
import { run } from "./spawn.ts";

const USAGE =
  "usage: bun run extract [--pdfs <dir>] [--out <dir>] [--force] [--tessdata <dir>]";

async function main(argv: string[]): Promise<0 | 1> {
  const { values } = parseArgs({
    args: argv,
    options: {
      pdfs: { type: "string" },
      out: { type: "string" },
      force: { type: "boolean", default: false },
      tessdata: { type: "string", default: "/opt/homebrew/share/tessdata" },
      help: { type: "boolean", default: false },
    },
    strict: true,
  });
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  const here = resolve(import.meta.dirname, "..", "..");
  const defaultPdfs = async (): Promise<string> =>
    resolve(await mainRoot(here, run), "..", "Starfinder PDFs");
  const pdfs =
    values.pdfs === undefined ? await defaultPdfs() : resolve(values.pdfs);
  const skipRoot =
    values.pdfs === undefined
      ? pdfs
      : await defaultPdfs().catch(() => undefined);
  const out =
    values.out === undefined
      ? await defaultOut(here, run)
      : resolve(values.out);
  const { exitCode } = await build({
    pdfs,
    out,
    force: values.force,
    tessdata: values.tessdata,
    config: loadConfig(),
    run,
    log: (l) => console.log(l),
    deps: realDeps(),
    ...(skipRoot === undefined ? {} : { skipRoot }),
  });
  return exitCode;
}

if (import.meta.main) {
  try {
    process.exit(await main(process.argv.slice(2)));
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    console.error(USAGE);
    process.exit(1);
  }
}
