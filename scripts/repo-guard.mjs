#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Repository hygiene checks run in CI (zero dependencies):
//   - no source PDFs or raw extraction output are tracked
//   - required legal files exist and contain the required notices
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const errors = [];
const tracked = execFileSync("git", ["ls-files"], { encoding: "utf8" }).split("\n").filter(Boolean);

for (const f of tracked) {
  if (/\.pdf$/i.test(f) || /(^|\/)raw\//.test(f)) errors.push(`forbidden file is tracked: ${f}`);
}

for (const f of ["LICENSE", "NOTICE", "LEGAL.md"]) {
  if (!existsSync(f)) errors.push(`missing required file: ${f}`);
}

if (existsSync("LEGAL.md")) {
  const legal = readFileSync("LEGAL.md", "utf8");
  const required = [
    "uses trademarks and/or copyrights owned by Paizo Inc., used under Paizo's Community Use Policy (paizo.com/licenses/communityuse)",
    "We are expressly prohibited from charging you to use or access this content.",
    "is not published, endorsed, or specifically approved by Paizo.",
    "This product is licensed under the ORC License located at the Library of Congress at TX 9-307-067",
    "Reserved Material",
    "Expressly Designated Licensed Material",
  ];
  for (const r of required) if (!legal.includes(r)) errors.push(`LEGAL.md is missing required notice text: "${r}"`);
}

for (const e of errors) console.log(`ERROR ${e}`);
if (!errors.length) console.log("repo-guard: ok");
process.exit(errors.length ? 1 : 0);
