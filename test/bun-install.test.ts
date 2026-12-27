// SPDX-License-Identifier: Apache-2.0
// What the flags of the schema install do on the real Bun (RELEASE-006). No network: the project has no dependencies.
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import { bunInstallArgs } from "../scripts/upstream.mjs";
import { plantBunConfig } from "./helpers/bun-stub.ts";
import { testEnv } from "./helpers/env.ts";

// Tests here start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

it("[RELEASE-012] Bun's install with upstream.mjs's flags reads neither a planted bunfig.toml nor a planted .env", () => {
  const temp = mkdtempSync(join(tmpdir(), "bun-install-"));
  dirs.push(temp);
  const project = join(temp, "project");
  const home = join(temp, "home");
  mkdirSync(project);
  mkdirSync(home);
  const empty = join(temp, "empty.toml");
  writeFileSync(empty, "");
  writeFileSync(
    join(project, "package.json"),
    JSON.stringify({
      name: "probe",
      private: true,
      scripts: { postinstall: `printf '%s' "\${PLANTED-unset}" > env.out` },
    }),
  );
  plantBunConfig(project);
  // An install setting `bun install` acts on: a dry run skips the postinstall, so env.out would be missing if the planted
  // bunfig.toml were read.
  appendFileSync(join(project, "bunfig.toml"), "\n[install]\ndryRun = true\n");
  const [noEnvFile, ...rest] = bunInstallArgs(false, empty);
  expect(noEnvFile).toBe("--no-env-file");
  const r = spawnSync(process.execPath, ["--no-env-file", ...rest], {
    cwd: project,
    encoding: "utf8",
    env: testEnv({ HOME: home }),
  });
  expect(r.status, r.stderr).toBe(0);
  expect(readFileSync(join(project, "env.out"), "utf8")).toBe("unset");
  expect(existsSync(join(project, "planted"))).toBe(false);
});
