// SPDX-License-Identifier: Apache-2.0
// Tests for the fake binaries of test/helpers/bun-stub.ts (GUARD-001).
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import {
  PLANTED_OPTIONS,
  plantBunConfig,
  TSCONFIGS,
  writeBunStub,
} from "./helpers/bun-stub.ts";
import { testEnv } from "./helpers/env.ts";
import { removeTempDirs, tempDir } from "./helpers/temp.ts";

vi.setConfig({ testTimeout: 30_000 });

afterAll(removeTempDirs);

it.each(TSCONFIGS)(
  "[GUARD-001] a stub written by writeBunStub ignores a planted bunfig.toml, .env, %s and BUN_OPTIONS, and reports BUN_OPTIONS",
  (tsconfig) => {
    const stub = tempDir("stub-");
    const planted = tempDir("planted-");
    const temp = tempDir("temp-");
    writeBunStub(
      stub,
      "probe",
      `process.stdout.write(JSON.stringify({ planted: process.env.PLANTED ?? null, opts: process.env.STUB_BUN_OPTIONS ?? null, bun: process.env.BUN_OPTIONS ?? null, inspect: process.env.STUB_BUN_INSPECT_PRELOAD ?? null, inspectBun: process.env.BUN_INSPECT_PRELOAD ?? null }));\n`,
    );
    plantBunConfig(planted, tsconfig);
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
  },
);

it("[GUARD-001] a stub sees SHLVL, OLDPWD and _ as its caller passed them, and PWD is the shell's own", () => {
  const stub = tempDir("stub-");
  writeBunStub(
    stub,
    "probe",
    `process.stdout.write(JSON.stringify(Object.keys(process.env).filter((k) => /^(PWD|OLDPWD|SHLVL|_)$/.test(k)).map((k) => k + "=" + process.env[k])));\n`,
  );
  const set = spawnSync(join(stub, "probe"), [], {
    encoding: "utf8",
    env: testEnv({ SHLVL: "3", OLDPWD: "/old", _: "/caller" }),
  });
  expect(set.stderr).toBe("");
  expect(JSON.parse(set.stdout)).toEqual(
    expect.arrayContaining(["SHLVL=3", "OLDPWD=/old", "_=/caller"]),
  );
  const unset = spawnSync(join(stub, "probe"), [], {
    encoding: "utf8",
    env: testEnv({}),
  });
  expect(
    JSON.parse(unset.stdout).filter((v: string) => !v.startsWith("PWD=")),
  ).toEqual([]);
});
