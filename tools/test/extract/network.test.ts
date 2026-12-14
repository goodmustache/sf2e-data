// SPDX-License-Identifier: Apache-2.0
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { childEnv, run } from "../../extract/spawn.ts";

const EXTRACT = join(import.meta.dirname, "..", "..", "extract");

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}

describe("extract tooling runs offline and spawns only through run()", () => {
  it("[EXTRACT-025] no URL under tools/extract/", () => {
    const hits = walk(EXTRACT).filter((f) => /https?:\/\//.test(readFileSync(f, "latin1")));
    expect(hits).toEqual([]);
  });

  it("[EXTRACT-026] run() passes argv as given and env from scratch", async () => {
    process.env["SF2E_LEAK"] = "1";
    try {
      const script = "console.log(JSON.stringify([process.argv.slice(1), Object.keys(process.env).sort()]))";
      const r = await run(process.execPath, ["--no-env-file", "-e", script, "a b#'é"]);
      expect(r.code).toBe(0);
      const [argv, keys] = JSON.parse(r.stdout) as [string[], string[]];
      expect(argv).toEqual(["a b#'é"]);
      expect(keys).toEqual(["HOME", "LANG", "PATH"]);
    } finally {
      delete process.env["SF2E_LEAK"];
    }
  });

  it("[EXTRACT-026] childEnv() is PATH, HOME and LANG=C read by name", () => {
    expect(childEnv()).toEqual({ PATH: process.env["PATH"], HOME: process.env["HOME"], LANG: "C" });
  });

  it("[EXTRACT-026] run() of a missing program resolves code 127", async () => {
    const r = await run("sf2e-no-such-program-xyz", []);
    expect(r.code).toBe(127);
    expect(r.stderr).toBe("not found");
  });

  it("[EXTRACT-026] spawn appears only in spawn.ts", () => {
    const spawning = (f: string): boolean => /child_process|Bun\.spawn|Bun\.\$|\bfrom "bun"/.test(readFileSync(f, "utf8"));
    const hits = walk(EXTRACT).filter((f) => f.endsWith(".ts") && spawning(f));
    expect(hits.map((f) => f.slice(EXTRACT.length + 1))).toEqual(["spawn.ts"]);
  });
});
