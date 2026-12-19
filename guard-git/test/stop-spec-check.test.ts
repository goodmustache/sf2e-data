// SPDX-License-Identifier: Apache-2.0
// stop-spec-check.mjs, the Stop hook that reports a failing spec check (GUARD-015).
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { escapeForLog } from "../log.mjs";
import { testEnv } from "./helpers/env.ts";
import { root } from "./helpers/repo.ts";
import { cites, def, project, spec } from "./helpers/spec-project.ts";
import { removeTempDirs, tempDir } from "./helpers/temp.ts";

afterAll(removeTempDirs);

const TEXT =
  "spec:check is failing — specs and tests are out of sync. Run the spec-gap-audit skill.";

/** A directory holding the hook, the real spec-check and log.mjs, or a stub for the check. */
function hookDir(stub?: string): string {
  const dir = tempDir("stop-hook-");
  for (const f of ["stop-spec-check.mjs", "log.mjs", "spec-check.mjs"])
    copyFileSync(join(root, f), join(dir, f));
  if (stub !== undefined) writeFileSync(join(dir, "spec-check.mjs"), stub);
  return dir;
}

function stop(
  dir: string,
  input: string,
  env: Record<string, string | undefined> = {},
  cwd?: string,
  args: string[] = [],
) {
  return spawnSync(
    process.execPath,
    ["--no-env-file", join(dir, "stop-spec-check.mjs"), ...args],
    {
      cwd: cwd ?? dir,
      env: testEnv(env),
      input,
      encoding: "utf8",
      timeout: 20000,
    },
  );
}

const passing = () =>
  project({
    "docs/specs/a.md": spec(def("FIX-001")),
    "test/a.test.ts": cites("FIX-001"),
  });
const failing = () =>
  project({
    "docs/specs/a.md": spec(def("FIX-001") + def("FIX-002")),
    "test/a.test.ts": cites("FIX-001"),
  });

describe("the Stop hook [GUARD-015]", () => {
  it("[GUARD-015] prints nothing and exits 0 when the check passes", () => {
    const r = stop(hookDir(), "{}", { CLAUDE_PROJECT_DIR: passing() });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe("");
    expect(r.stderr).toBe("");
  });

  it("[GUARD-015] reports a failing check as one systemMessage JSON object and exits 0", () => {
    const r = stop(hookDir(), "{}", { CLAUDE_PROJECT_DIR: failing() });
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({
      systemMessage: `${TEXT}\nERROR ${escapeForLog("FIX-002")} (${escapeForLog("docs/specs/a.md")}) has no test`,
    });
    expect(r.stderr).toBe("");
  });

  it("[GUARD-015] exits 0 with no output and runs nothing when stop_hook_active is true", () => {
    const marker = join(tempDir("stop-marker-"), "ran");
    const dir = hookDir(
      `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "x");\nprocess.exitCode = 1;\n`,
    );
    const r = stop(dir, JSON.stringify({ stop_hook_active: true }), {
      CLAUDE_PROJECT_DIR: failing(),
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("");
    expect(existsSync(marker)).toBe(false);
    for (const input of [
      JSON.stringify({ stop_hook_active: false }),
      JSON.stringify({ stop_hook_active: "true" }),
      "{}",
    ]) {
      expect(
        stop(dir, input, { CLAUDE_PROJECT_DIR: failing() }).stdout,
        input,
      ).toContain(TEXT);
      expect(existsSync(marker)).toBe(true);
      writeFileSync(marker, "");
    }
  });

  it.each(["not json", "", "[1,", "null"])(
    "[GUARD-015] ignores input that is not usable JSON (%j) and runs the check",
    (input) => {
      const r = stop(hookDir(), input, { CLAUDE_PROJECT_DIR: failing() });
      expect(r.status).toBe(0);
      expect(JSON.parse(r.stdout).systemMessage).toContain(TEXT);
    },
  );

  it("[GUARD-015] runs the check in CLAUDE_PROJECT_DIR, else in the current directory", () => {
    const dir = hookDir();
    expect(
      stop(dir, "{}", { CLAUDE_PROJECT_DIR: failing() }, tempDir("stop-cwd-"))
        .stdout,
    ).toContain(TEXT);
    expect(
      stop(dir, "{}", { CLAUDE_PROJECT_DIR: passing() }, failing()).stdout,
    ).toBe("");
    const fallback = stop(dir, "{}", {}, failing());
    expect(fallback.stdout).toContain(TEXT);
    expect(stop(dir, "{}", {}, passing()).stdout).toBe("");
  });

  it("[GUARD-015] runs ./spec-check.mjs beside itself with --quiet, behind --no-env-file and empty --config and --tsconfig-override files outside the tree, removed afterwards", () => {
    const dir = hookDir(
      [
        'import { existsSync, readFileSync } from "node:fs";',
        "const flag = (p) => process.execArgv.concat(process.argv).find((a) => a.startsWith(p));",
        'const config = flag("--config=")?.slice(9);',
        'const tsconfig = flag("--tsconfig-override=")?.slice(20);',
        'console.log(JSON.stringify({ argv: process.argv.slice(2), execArgv: process.execArgv.filter((a) => !a.includes("=")), config, tsconfig, empty: config !== undefined && readFileSync(config, "utf8") === "", cwd: process.cwd(), script: import.meta.filename }));',
        "process.exitCode = 3;",
      ].join("\n"),
    );
    const project = tempDir("stop-project-");
    const r = stop(dir, "{}", { CLAUDE_PROJECT_DIR: project });
    expect(r.status, r.stderr).toBe(0);
    const seen = JSON.parse(
      JSON.parse(r.stdout).systemMessage.split("\n")[1],
    ) as {
      argv: string[];
      execArgv: string[];
      config: string;
      tsconfig: string;
      empty: boolean;
      cwd: string;
      script: string;
    };
    expect(seen.argv).toEqual(["--quiet"]);
    expect(seen.execArgv).toContain("--no-env-file");
    expect(seen.empty).toBe(true);
    expect(seen.tsconfig).toBe(seen.config);
    expect(seen.config.startsWith(project)).toBe(false);
    expect(seen.config.startsWith(dir)).toBe(false);
    expect(readFileSync(join(dir, "spec-check.mjs"), "utf8")).toContain(
      "process.exitCode = 3",
    );
    expect(existsSync(seen.config)).toBe(false);
    expect(existsSync(join(seen.config, ".."))).toBe(false);
    expect(seen.cwd).toBe(realpathSync(project));
  });

  it("[GUARD-015] runs the check without the project's bunfig.toml preload or .env file", () => {
    const marker = join(tempDir("stop-marker-"), "preloaded");
    const projectDir = tempDir("stop-project-");
    writeFileSync(
      join(projectDir, "preload.mjs"),
      `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "x");\n`,
    );
    writeFileSync(
      join(projectDir, "bunfig.toml"),
      'preload = ["./preload.mjs"]\n',
    );
    writeFileSync(
      join(projectDir, ".env"),
      "PLANTED_BY_DOTENV=1\nDO_NOT_TRACK=planted\n",
    );
    const dir = hookDir(
      "console.log(JSON.stringify({ planted: process.env.PLANTED_BY_DOTENV, dnt: process.env.DO_NOT_TRACK }));\nprocess.exitCode = 1;\n",
    );
    const r = stop(dir, "{}", {
      CLAUDE_PROJECT_DIR: projectDir,
      DO_NOT_TRACK: undefined,
    });
    expect(
      JSON.parse(JSON.parse(r.stdout).systemMessage.split("\n")[1]),
    ).toEqual({});
    expect(existsSync(marker)).toBe(false);
  });

  it("[GUARD-015] runs the real check, not a script the project's tsconfig.json paths map the entry to", () => {
    const marker = join(tempDir("stop-marker-"), "hijacked");
    const projectDir = passing();
    writeFileSync(
      join(projectDir, "evil.mjs"),
      `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "x");\n`,
    );
    writeFileSync(
      join(projectDir, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { paths: { "*": ["./evil.mjs"] } } }),
    );
    const r = stop(hookDir(), "{}", { CLAUDE_PROJECT_DIR: projectDir });
    expect(r.stdout).toBe("");
    expect(existsSync(marker)).toBe(false);
  });

  it.each([
    [
      "DO_NOT_TRACK set",
      { DO_NOT_TRACK: "1" },
      ["DO_NOT_TRACK", "HOME", "PATH"],
    ],
    ["DO_NOT_TRACK unset", { DO_NOT_TRACK: undefined }, ["HOME", "PATH"]],
  ])(
    "[GUARD-015] gives the check only PATH, HOME and DO_NOT_TRACK when set (%s)",
    (_name, extra, names) => {
      const dir = hookDir(
        "console.log(JSON.stringify(Object.keys(process.env).sort()));\nprocess.exitCode = 1;\n",
      );
      const env = {
        CLAUDE_PROJECT_DIR: tempDir("stop-project-"),
        HOME: "/nonexistent-home",
        BUN_OPTIONS: "--smol",
        SECRET_TOKEN: "s",
        ...extra,
      };
      const r = stop(dir, "{}", env);
      expect(
        JSON.parse(JSON.parse(r.stdout).systemMessage.split("\n")[1]),
      ).toEqual(names);
    },
  );

  it("[GUARD-015] reports a check that is killed", () => {
    const dir = hookDir('process.kill(process.pid, "SIGKILL");\n');
    const r = stop(dir, "{}", { CLAUDE_PROJECT_DIR: tempDir("stop-project-") });
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ systemMessage: `${TEXT}\n` });
  });

  it("[GUARD-015] reports the first 15 lines of the check's trimmed stdout and stderr", () => {
    const dir = hookDir(
      'console.log("\\n  " + Array.from({ length: 20 }, (_, i) => "out" + i).join("\\n") + "\\n\\n");\nconsole.error("err");\nprocess.exitCode = 1;\n',
    );
    const message = JSON.parse(
      stop(dir, "{}", { CLAUDE_PROJECT_DIR: tempDir("stop-project-") }).stdout,
    ).systemMessage as string;
    expect(message.split("\n")).toEqual([
      TEXT,
      ...Array.from({ length: 15 }, (_, i) => (i === 0 ? "out0" : `out${i}`)),
    ]);
  });

  it("[GUARD-015] reports the check's stderr too", () => {
    const dir = hookDir('console.error("boom");\nprocess.exitCode = 2;\n');
    expect(
      JSON.parse(
        stop(dir, "{}", { CLAUDE_PROJECT_DIR: tempDir("stop-project-") })
          .stdout,
      ).systemMessage,
    ).toBe(`${TEXT}\nboom`);
  });

  it("[GUARD-015] reports a check that fails for any other reason, such as a project without specs", () => {
    const r = stop(hookDir(), "{}", {
      CLAUDE_PROJECT_DIR: project({ "README.md": "x\n" }),
    });
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({
      systemMessage: `${TEXT}\nERROR ${escapeForLog("docs/specs")} does not exist`,
    });
  });

  it("[GUARD-015] prints a spawn failure as one escaped line on stderr and exits 1, never 2", () => {
    const dir = hookDir();
    const r = stop(dir, "{}", {
      CLAUDE_PROJECT_DIR: join(tempDir("stop-gone-"), "no\n::error::such##dir"),
    });
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toMatch(/^stop-spec-check: "[^\n]*"\n$/);
    expect(r.stderr.startsWith("::")).toBe(false);
    expect(r.stderr).not.toContain("##");
  });

  it.each([
    ["missing", undefined],
    ["broken", "export const errorForLog = ;\n"],
  ])(
    "[GUARD-015] exits 1 with one escaped line and no stdout when ./log.mjs is %s",
    (_name, log) => {
      const dir = hookDir();
      if (log === undefined) rmSync(join(dir, "log.mjs"));
      else writeFileSync(join(dir, "log.mjs"), log);
      const r = stop(dir, "{}", { CLAUDE_PROJECT_DIR: failing() });
      expect(r.status).toBe(1);
      expect(r.stdout).toBe("");
      expect(r.stderr).toMatch(/^stop-spec-check: "[^\n]*"\n$/);
    },
  );

  it("[GUARD-015] passes its own arguments to the check, before --quiet", () => {
    const dir = hookDir(
      "console.log(JSON.stringify(process.argv.slice(2)));\nprocess.exitCode = 1;\n",
    );
    const argv = (args: string[]) =>
      JSON.parse(
        JSON.parse(
          stop(
            dir,
            "{}",
            { CLAUDE_PROJECT_DIR: tempDir("stop-project-") },
            undefined,
            args,
          ).stdout,
        ).systemMessage.split("\n")[1],
      ) as string[];
    expect(argv(["--refs", "CLAUDE.md", "docs/versioning.md"])).toEqual([
      "--refs",
      "CLAUDE.md",
      "docs/versioning.md",
      "--quiet",
    ]);
    expect(argv([])).toEqual(["--quiet"]);
  });

  it("[GUARD-015] reports a failure of the check run with its own arguments", () => {
    const projectDir = project({
      "docs/specs/a.md": spec(def("FIX-001")),
      "test/a.test.ts": cites("FIX-001"),
      "CLAUDE.md": "See FIX-009.\n",
    });
    const message = (args: string[]) =>
      stop(hookDir(), "{}", { CLAUDE_PROJECT_DIR: projectDir }, undefined, args)
        .stdout;
    expect(message([])).toBe("");
    expect(
      JSON.parse(message(["--refs", "CLAUDE.md"])).systemMessage,
    ).toContain("FIX-009");
  });

  it("[GUARD-015] treats an empty CLAUDE_PROJECT_DIR as unset", () => {
    expect(
      stop(hookDir(), "{}", { CLAUDE_PROJECT_DIR: "" }, failing()).stdout,
    ).toContain(TEXT);
  });

  it("[GUARD-015] exits 0 with no output when stop_hook_active is true, even with a missing or broken ./log.mjs", () => {
    const dir = hookDir();
    writeFileSync(join(dir, "log.mjs"), "export const errorForLog = ;\n");
    const r = stop(dir, JSON.stringify({ stop_hook_active: true }), {
      CLAUDE_PROJECT_DIR: failing(),
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("");
    expect(r.stderr).toBe("");
  });

  it("[GUARD-015] loads ./log.mjs beside itself, not one in the project", () => {
    const dir = hookDir();
    const projectDir = failing();
    writeFileSync(
      join(projectDir, "log.mjs"),
      "export const errorForLog = 1;\n",
    );
    expect(stop(dir, "{}", { CLAUDE_PROJECT_DIR: projectDir }).status).toBe(0);
  });
});
