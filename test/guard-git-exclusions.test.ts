// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/data-pipeline.md: the guard-git/ subtree is outside the host's scans, spec traceability and test run (DATA-022).
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import config from "../vitest.config.ts";
import { testEnv } from "./helpers/env.ts";
import { sourceFiles } from "./helpers/regexp-scan.ts";
import { removeTempDirs, root, tempDir } from "./helpers/workflow.ts";

afterAll(removeTempDirs);

// Built from parts so that this file itself references no ID.
const HOST = `${"HOST"}-001`;
const GUARD = `${"GUARD"}-001`;
const testing = (id: string) => `it("[${id}] works", () => {});\n`;

/** A working directory with one implemented spec for HOST, tested by test/host.test.ts, and `extra` files. */
function project(extra: Record<string, string>): string {
  const dir = tempDir("exclusions-");
  const files: Record<string, string> = {
    "docs/specs/host.md": `---\nstatus: implemented\n---\n- **[${HOST}]** A requirement.\n`,
    "test/host.test.ts": testing(HOST),
    ...extra,
  };
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}
const specCheck = (cwd: string) =>
  spawnSync(process.execPath, ["--no-env-file", join(root, "scripts", "spec-check.mjs"), "--quiet"], { cwd, encoding: "utf8", env: testEnv() });

describe("the guard-git subtree is excluded [DATA-022]", () => {
  it("[DATA-022] spec-check skips guard-git/, whose GUARD IDs are not defined by a host spec", () => {
    const r = specCheck(project({ "guard-git/test/guard.test.ts": testing(GUARD) }));
    expect({ status: r.status, stdout: r.stdout }).toEqual({ status: 0, stdout: "" });
  });

  it("[DATA-022] spec-check still flags an undefined ID in a test outside guard-git/", () => {
    const r = specCheck(project({ "test/other.test.ts": testing(GUARD) }));
    expect(r.status).toBe(1);
    expect(r.stdout).toContain(`${GUARD} is referenced by`);
  });

  it("[DATA-022] no source scan reads a file under guard-git/", () => {
    expect(sourceFiles(["guard-git"], [".ts"]).length).toBeGreaterThan(0);
    for (const [dirs, extensions] of [
      [["scripts", "test", "tools/test"], [".mjs", ".ts"]],
      [["test", "tools/test"], [".ts"]],
    ] as const) {
      expect(sourceFiles([...dirs], [...extensions]).filter((f) => f.startsWith("guard-git/"))).toEqual([]);
    }
  });

  it("[DATA-022] the test run excludes guard-git/", () => {
    expect(config.test?.exclude).toEqual(["**/node_modules/**", "**/.git/**", "guard-git/**"]);
  });
});
