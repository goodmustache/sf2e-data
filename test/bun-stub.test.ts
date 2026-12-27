// SPDX-License-Identifier: Apache-2.0
// Tests for the fake binaries of test/helpers/bun-stub.ts (RELEASE-010).
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import {
  PLANTED_OPTIONS,
  plantBunConfig,
  writeBunStub,
} from "./helpers/bun-stub.ts";
import { testEnv } from "./helpers/env.ts";

// Tests here start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

it.each(["tsconfig.json", "jsconfig.json"] as const)(
  "[RELEASE-010] plantBunConfig plants %s alone when asked for it, and both by default",
  (tsconfig) => {
    const only = tempDir("plant-one-");
    plantBunConfig(only, tsconfig);
    const other =
      tsconfig === "tsconfig.json" ? "jsconfig.json" : "tsconfig.json";
    expect(existsSync(join(only, tsconfig))).toBe(true);
    expect(existsSync(join(only, other))).toBe(false);
    const both = tempDir("plant-both-");
    plantBunConfig(both);
    expect(existsSync(join(both, "tsconfig.json"))).toBe(true);
    expect(existsSync(join(both, "jsconfig.json"))).toBe(true);
  },
);

it("[RELEASE-010] a stub written by writeBunStub ignores a planted bunfig.toml, .env, tsconfig.json and BUN_OPTIONS, and reports BUN_OPTIONS", () => {
  const stub = tempDir("stub-");
  const planted = tempDir("planted-");
  const temp = tempDir("temp-");
  writeBunStub(
    stub,
    "probe",
    `process.stdout.write(JSON.stringify({ planted: process.env.PLANTED ?? null, opts: process.env.STUB_BUN_OPTIONS ?? null, bun: process.env.BUN_OPTIONS ?? null, inspect: process.env.STUB_BUN_INSPECT_PRELOAD ?? null, inspectBun: process.env.BUN_INSPECT_PRELOAD ?? null }));\n`,
  );
  plantBunConfig(planted);
  const inspectMarker = join(temp, "inspect-marker");
  const inspectPreload = join(temp, "inspect.js");
  writeFileSync(
    inspectPreload,
    `require("node:fs").writeFileSync(${JSON.stringify(inspectMarker)}, "ran");\n`,
  );
  const r = spawnSync(join(stub, "probe"), [], {
    cwd: planted,
    encoding: "utf8",
    env: testEnv({
      BUN_OPTIONS: PLANTED_OPTIONS,
      BUN_INSPECT_PRELOAD: inspectPreload,
    }),
  });
  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
  expect(JSON.parse(r.stdout)).toEqual({
    planted: null,
    opts: PLANTED_OPTIONS,
    bun: null,
    inspect: inspectPreload,
    inspectBun: null,
  });
  expect(existsSync(join(planted, "planted"))).toBe(false);
  expect(existsSync(inspectMarker)).toBe(false);
});

it("[RELEASE-010] writeBunStub writes a #!/bin/dash shim", () => {
  const stub = tempDir("stub-");
  writeBunStub(stub, "probe", "");
  expect(readFileSync(join(stub, "probe"), "utf8").split("\n")[0]).toBe(
    "#!/bin/dash",
  );
});
