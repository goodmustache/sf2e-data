// SPDX-License-Identifier: Apache-2.0
// scripts/setup-claude.sh: core.hooksPath and the Claude Code plugins (DATA-022).
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { testEnv } from "./helpers/env.ts";
import { removeTempDirs, root as REPO, tempDir } from "./helpers/workflow.ts";

afterAll(removeTempDirs);

/**
 * A stub `claude` that prints `list.json` for `plugin list --json` and exits with `list-rc`,
 * and logs each `plugin install` and exits with `install-rc`.
 */
const CLAUDE_STUB = `#!/usr/bin/env bash
d=$(dirname "$0")
if [ "$1 $2 $3" = "plugin list --json" ]; then cat "$d/list.json"; exit "$(cat "$d/list-rc")"; fi
if [ "$1 $2" = "plugin install" ]; then shift 2; echo "$*" >> "$d/installs.log"; exit "$(cat "$d/install-rc")"; fi
exit 2
`;

/** Runs a copy of setup-claude.sh in a new git repository; `installed` is what `claude plugin list --json` prints (a string as is). */
function setup(installed: unknown, installRc = 0, listRc = 0) {
  const repo = tempDir("setup-claude-");
  mkdirSync(join(repo, "scripts"));
  copyFileSync(join(REPO, "scripts/setup-claude.sh"), join(repo, "scripts/setup-claude.sh"));
  execFileSync("git", ["init", "-q"], { cwd: repo, env: testEnv() });
  const bin = tempDir("setup-claude-bin-");
  writeFileSync(join(bin, "claude"), CLAUDE_STUB);
  writeFileSync(join(bin, "typescript-language-server"), "#!/bin/sh\n");
  for (const f of ["claude", "typescript-language-server"]) chmodSync(join(bin, f), 0o755);
  writeFileSync(join(bin, "list.json"), typeof installed === "string" ? installed : JSON.stringify(installed));
  writeFileSync(join(bin, "list-rc"), String(listRc));
  writeFileSync(join(bin, "install-rc"), String(installRc));
  writeFileSync(join(bin, "installs.log"), "");
  const res = spawnSync("bash", [join(repo, "scripts/setup-claude.sh")], {
    cwd: repo,
    encoding: "utf8",
    env: testEnv({ PATH: `${bin}:${process.env["PATH"]}` }),
  });
  const installs = readFileSync(join(bin, "installs.log"), "utf8").split("\n").filter(Boolean);
  const hooksPath = spawnSync("git", ["config", "--get", "core.hooksPath"], { cwd: repo, encoding: "utf8", env: testEnv() }).stdout;
  return { res, installs, hooksPath };
}

describe("setup-claude.sh", () => {
  it("[DATA-022] skips a plugin installed for the user from another marketplace and installs the rest", () => {
    const { res, installs, hooksPath } = setup([{ id: "superpowers@anthropic-plugin-directory", scope: "user" }]);
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain("superpowers is already installed for your user (superpowers@anthropic-plugin-directory); skipping.");
    expect(installs).toEqual(["typescript-lsp@claude-plugins-official --scope project"]);
    expect(hooksPath).toBe(".githooks\n");
  });

  it("[DATA-022] installs both plugins when neither is installed for the user", () => {
    const { res, installs, hooksPath } = setup([
      { id: "superpowers@claude-plugins-official", scope: "project" },
      { id: "superpowers-extra@claude-plugins-official", scope: "user" },
    ]);
    expect(res.status, res.stderr).toBe(0);
    expect(installs).toEqual([
      "superpowers@claude-plugins-official --scope project",
      "typescript-lsp@claude-plugins-official --scope project",
    ]);
    expect(hooksPath).toBe(".githooks\n");
  });

  it.each([
    ["fails", "", 1],
    ["prints text that isn't JSON", "Installed plugins:", 0],
    ["prints JSON that isn't a list", "{}", 0],
  ])("[DATA-022] installs both plugins when the plugin list %s", (_case, output, listRc) => {
    const { res, installs } = setup(output, 0, listRc);
    expect(res.status, res.stderr).toBe(0);
    expect(installs).toEqual([
      "superpowers@claude-plugins-official --scope project",
      "typescript-lsp@claude-plugins-official --scope project",
    ]);
  });

  it("[DATA-022] stops when an install fails, after setting core.hooksPath", () => {
    const { res, installs, hooksPath } = setup([], 1);
    expect(res.status).not.toBe(0);
    expect(installs).toEqual(["superpowers@claude-plugins-official --scope project"]);
    expect(hooksPath).toBe(".githooks\n");
  });
});
