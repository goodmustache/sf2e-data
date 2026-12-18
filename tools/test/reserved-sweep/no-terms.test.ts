// SPDX-License-Identifier: Apache-2.0
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { parseReservedTerms } from "../../reserved.ts";
import { findWord } from "../../reserved-sweep/text.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)],
  );

it("[DATA-032] tools/ names no listed term", () => {
  const path = join(root, "reserved-terms.yaml");
  const { terms, issues } = parseReservedTerms(
    readFileSync(path, "utf8"),
    path,
  );
  expect(issues).toEqual([]);
  const hits: string[] = [];
  for (const dir of ["tools/reserved-sweep", "tools/test/reserved-sweep"]) {
    for (const f of files(join(root, dir))) {
      const text = readFileSync(f, "utf8");
      for (const t of terms)
        if (findWord(text.toLowerCase(), t.term.toLowerCase(), 0) >= 0)
          hits.push(`${f.slice(root.length + 1)}: ${t.term}`);
    }
  }
  expect(hits).toEqual([]);
});
