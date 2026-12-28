// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/release.md (RELEASE-014): the variables a shell script under scripts/ reads.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { root } from "./helpers/workflow.js";
import { shellScriptEnvReads } from "../guard-git/shell-env.mjs";

// A module this file imports can start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

describe("environment reads of shell scripts [RELEASE-014]", () => {
  const shellScripts = readdirSync(join(root, "scripts")).filter((f) =>
    f.endsWith(".sh"),
  );

  it("[RELEASE-014] every shell script is checked", () => {
    expect(shellScripts).toContain("setup-claude.sh");
  });

  it.each(shellScripts)(
    "[RELEASE-014] scripts/%s reads only the variables it may",
    (file) => {
      const allowed =
        file === "setup-claude.sh"
          ? ["BUN_INSTALL", "BUN_INSTALL_GLOBAL_DIR", "HOME", "PATH"]
          : [];
      expect(
        shellScriptEnvReads(readFileSync(join(root, "scripts", file), "utf8")),
      ).toEqual(allowed);
    },
  );
});
