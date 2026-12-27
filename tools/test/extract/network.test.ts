// SPDX-License-Identifier: Apache-2.0
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BUN } from "../../../test/helpers/env.ts";
import { childEnv, run } from "../../extract/spawn.ts";

// Tests here start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

const EXTRACT = join(import.meta.dirname, "..", "..", "extract");

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}

/** Whether source imports a way to start a process: `child_process`, `Bun.spawn`, `Bun.$`, the `bun` module in either quote, or Bun destructured. */
const spawnsProcess = (s: string): boolean =>
  /child_process|Bun\.spawn|Bun\.\$|\bfrom\s+["']bun["']|\b(?:require|import)\s*\(\s*["']bun["']\s*\)|=\s*Bun\b(?!\.)/.test(
    s,
  );

describe("extract tooling runs offline and spawns only through run()", () => {
  it("[EXTRACT-025] no URL under tools/extract/", () => {
    const hits = walk(EXTRACT).filter((f) =>
      /https?:\/\//.test(readFileSync(f, "latin1")),
    );
    expect(hits).toEqual([]);
  });

  it("[EXTRACT-026] run() passes argv as given and env from scratch", async () => {
    process.env["SF2E_LEAK"] = "1";
    try {
      const script =
        "console.log(JSON.stringify([process.argv.slice(1), Object.keys(process.env).sort()]))";
      const r = await run(BUN, ["--no-env-file", "-e", script, "a b#'é"]);
      expect(r.code).toBe(0);
      const [argv, keys] = JSON.parse(r.stdout) as [string[], string[]];
      expect(argv).toEqual(["a b#'é"]);
      expect(keys).toEqual(["HOME", "LANG", "PATH"]);
    } finally {
      delete process.env["SF2E_LEAK"];
    }
  });

  it("[EXTRACT-026] childEnv() is PATH, HOME and LANG=C read by name", () => {
    expect(childEnv()).toEqual({
      PATH: process.env["PATH"],
      HOME: process.env["HOME"],
      LANG: "C",
    });
  });

  it("[EXTRACT-026] run() of a missing program resolves code 127", async () => {
    const r = await run("sf2e-no-such-program-xyz", []);
    expect(r.code).toBe(127);
    expect(r.stderr).toBe("not found");
  });

  it.each([
    'import { spawn } from "bun";',
    "import { spawn } from 'bun';",
    "import * as b from 'bun';",
    "const { spawn } = Bun;",
    "const { $ } = Bun ;",
    "const { spawn } = Bun\nspawn('a');",
    "const b = Bun",
    'const b = require("bun");',
    "const b = require('bun');",
    'const b = await import("bun");',
    "const b = await import('bun');",
    'import { x } from "node:child_process";',
    "Bun.spawn(['a']);",
  ])("[EXTRACT-026] the spawn scan flags %j", (source) => {
    expect(spawnsProcess(source)).toBe(true);
  });

  it.each([
    'import { x } from "bunyan";',
    "const bundle = Bunny;",
    "const x = Bun.version;",
    "const x = Bunny",
    'const y = require("bunyan");',
  ])("[EXTRACT-026] the spawn scan allows %j", (source) => {
    expect(spawnsProcess(source)).toBe(false);
  });

  it("[EXTRACT-026] spawn appears only in spawn.ts", () => {
    const hits = walk(EXTRACT).filter(
      (f) => f.endsWith(".ts") && spawnsProcess(readFileSync(f, "utf8")),
    );
    expect(hits.map((f) => f.slice(EXTRACT.length + 1))).toEqual(["spawn.ts"]);
  });
});
