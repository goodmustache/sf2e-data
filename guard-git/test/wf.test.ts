// SPDX-License-Identifier: Apache-2.0
// The `wf` entry point (GUARD-036), run from a copy whose command modules are fakes.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { testEnv } from "./helpers/env.ts";
import { root } from "./helpers/repo.ts";
import { removeTempDirs, tempDir } from "./helpers/temp.ts";

vi.setConfig({ testTimeout: 30_000 });

afterAll(removeTempDirs);

const COMMANDS = [
  "gate",
  "t",
  "show",
  "mutate",
  "commit",
  "ship",
  "land",
  "ci-fail",
  "wt",
];

/** A copy of the entry point, with a `gate` that reports `ctx`, a `t` that throws and no other command module. */
const tool = tempDir("wf-tool-");
mkdirSync(join(tool, "wf"));
for (const f of ["wf.mjs", "log.mjs", "wf/run.mjs"])
  copyFileSync(join(root, f), join(tool, f));
writeFileSync(
  join(tool, "wf", "gate.mjs"),
  `export const usage = "usage: wf gate [--no-test]";
export async function run(args, { root, cwd, out, err }) {
  out(JSON.stringify({ args, root, cwd }));
  err("to stderr");
  return 4;
}
`,
);
writeFileSync(
  join(tool, "wf", "test.mjs"),
  `export const usage = "usage: wf t";
export async function run() { throw new Error("broke here"); }
`,
);

writeFileSync(
  join(tool, "wf", "wt.mjs"),
  `export const usage = "usage: wf wt";
export async function run([kind]) { if (kind === "gate-text") return "0"; }
`,
);

const repo = realpathSync(tempDir("wf-repo-"));
spawnSync("git", ["init", "-q"], { cwd: repo, env: testEnv() });
mkdirSync(join(repo, "sub"));

function wf(
  args: string[],
  cwd: string = join(repo, "sub"),
): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(
    process.execPath,
    ["--no-env-file", join(tool, "wf.mjs"), ...args],
    {
      cwd,
      env: testEnv({ GIT_CEILING_DIRECTORIES: realpathSync(tool) }),
      encoding: "utf8",
    },
  );
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

describe("wf [GUARD-036]", () => {
  it.each([[[]], [["--help"]]])(
    "[GUARD-036] lists the commands for %j and exits 0",
    (args) => {
      const r = wf(args);
      expect(r.status).toBe(0);
      expect(r.stderr).toBe("");
      for (const name of COMMANDS)
        expect(r.stdout).toContain(`\n  ${name.padEnd(8)}  `);
    },
  );

  it("[GUARD-036] prints the list on stderr and exits 2 for an unknown command", () => {
    for (const name of ["nope", "toString", "__proto__"]) {
      const r = wf([name]);
      expect(r.status, name).toBe(2);
      expect(r.stdout).toBe("");
      expect(r.stderr).toContain("\n  gate      ");
    }
  });

  it("[GUARD-036] runs a command with its arguments and ctx, and exits with its code", () => {
    const r = wf(["gate", "--no-test", "x"]);
    expect(r.status).toBe(4);
    expect(JSON.parse(r.stdout)).toEqual({
      args: ["--no-test", "x"],
      root: repo,
      cwd: join(repo, "sub"),
    });
    expect(r.stderr).toBe("to stderr\n");
  });

  it("[GUARD-036] prints a command's usage for --help, outside a repository too", () => {
    const r = wf(["gate", "--help"], tool);
    expect(r).toEqual({
      status: 0,
      stdout: "usage: wf gate [--no-test]\n",
      stderr: "",
    });
  });

  it("[GUARD-036] prints one line for a thrown error and exits 1", () => {
    expect(wf(["t"])).toEqual({
      status: 1,
      stdout: "",
      stderr: "broke here\n",
    });
    const outside = wf(["gate"], tool);
    expect(outside.status).toBe(1);
    expect(outside.stderr.trimEnd().split("\n")).toHaveLength(1);
    expect(outside.stderr).toContain("git rev-parse --show-toplevel");
  });

  it.each(["gate-nothing", "gate-text"])(
    "[GUARD-036] fails a command that returns no exit code (%s)",
    (kind) => {
      const r = wf(["wt", kind]);
      expect(r.status).toBe(1);
      expect(r.stderr).toBe("wf wt: run returned no exit code\n");
    },
  );

  it("[GUARD-036] says that a command's module isn't there and exits 2", () => {
    const r = wf(["ship"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toBe("wf ship is not available: wf/ship.mjs is missing\n");
  });

  it("[GUARD-036] package.json has the script wf", () => {
    const { scripts } = JSON.parse(
      readFileSync(join(root, "package.json"), "utf8"),
    ) as { scripts: Record<string, string> };
    expect(scripts["wf"]).toBe("bun wf.mjs");
  });
});
