// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/release.md: Bun is the runtime and package manager (RELEASE-007, RELEASE-010); and for
// docs/specs/data-pipeline.md: the git and Claude Code hooks run on Bun without tree config (DATA-022).
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { inspectPreload, PLANTED_OPTIONS, plantBunConfig, TSCONFIGS } from "./helpers/bun-stub.ts";
import { testEnv } from "./helpers/env.ts";
import { committedLock, committedPackageJson } from "./helpers/lock.ts";
import { removeTempDirs, tempDir } from "./helpers/workflow.ts";

const root = join(import.meta.dirname, "..");
const read = (path: string): string => readFileSync(join(root, path), "utf8");
const pkg = JSON.parse(committedPackageJson(root)) as {
  packageManager: string;
  engines: Record<string, string>;
  scripts: Record<string, string>;
};

const BUN_SCRIPTS: Record<string, string> = {
  validate: "bun tools/validate.ts sources",
  "validate:fixtures": "bun tools/validate.ts fixtures/sources --fixtures",
  bundle: "bun tools/bundle.ts",
  attribution: "bun tools/attribution.ts",
  "attribution:check": "bun tools/attribution.ts --check",
  test: "bun --bun vitest run",
  "spec:check": "bun scripts/spec-check.mjs",
  guard: "bun scripts/repo-guard.mjs",
  "release:check": "bun scripts/release.mjs check",
};

describe("Bun as runtime and package manager", () => {
  it("[RELEASE-007] [RELEASE-010] bunfig.toml turns off .env loading and crash reports, links in isolation and runs tools on Bun", () => {
    expect(read("bunfig.toml")).toBe('env = false\ntelemetry = false\n\n[install]\nlinker = "isolated"\n\n[run]\nbun = true\n');
  });

  it("[RELEASE-007] package.json names Bun 1.4.5 and no Node engine", () => {
    expect(pkg.packageManager).toBe("bun@1.4.5");
    expect(pkg.engines).toEqual({ bun: ">=1.4.5" });
  });

  it("[RELEASE-007] package scripts run on Bun", () => {
    for (const [name, script] of Object.entries(BUN_SCRIPTS)) expect(pkg.scripts[name], name).toBe(script);
    for (const [name, script] of Object.entries(pkg.scripts)) {
      expect(script, name).not.toContain("pnpm");
      expect(script, name).not.toMatch(/\bnode\b/);
    }
  });

  it("[RELEASE-007] every script's shebang is bun, except the one that can't be edited", () => {
    const files = ["scripts", ".claude/hooks"].flatMap((dir) =>
      readdirSync(join(root, dir))
        .filter((f) => f.endsWith(".mjs"))
        .map((f) => `${dir}/${f}`),
    );
    const checked = files.filter((f) => f !== "scripts/repo-guard.mjs" && read(f).startsWith("#!"));
    expect(checked.length).toBeGreaterThan(0);
    for (const f of checked) expect(read(f).split("\n")[0], f).toBe("#!/usr/bin/env bun");
  });

  it("[RELEASE-007] the tools have no shebang", () => {
    const files = readdirSync(join(root, "tools")).filter((f) => f.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) expect(read(`tools/${f}`).startsWith("#!"), f).toBe(false);
  });

  it("[RELEASE-007] the repository commits bun.lock and has no pnpm files", () => {
    expect(committedLock(root)).not.toBe("");
    expect(existsSync(join(root, "pnpm-lock.yaml"))).toBe(false);
    expect(existsSync(join(root, "pnpm-workspace.yaml"))).toBe(false);
  });
});

afterAll(removeTempDirs);

const PRE_TOOL_USE =
  'f=$(mktemp) || exit 2; env -u BUN_OPTIONS -u BUN_INSPECT -u BUN_INSPECT_PRELOAD -u BUN_INSPECT_CONNECT_TO bun --no-env-file --config="$f" --tsconfig-override="$f" "${CLAUDE_PROJECT_DIR}/.claude/hooks/guard-git.mjs"; s=$?; rm -f "$f"; [ "$s" -eq 0 ] || exit 2';
const STOP =
  'f=$(mktemp) || exit 0; env -u BUN_OPTIONS -u BUN_INSPECT -u BUN_INSPECT_PRELOAD -u BUN_INSPECT_CONNECT_TO bun --no-env-file --config="$f" --tsconfig-override="$f" "${CLAUDE_PROJECT_DIR}/.claude/hooks/stop-spec-check.mjs"; s=$?; rm -f "$f"; exit $s';

const settings = JSON.parse(read(".claude/settings.json")) as {
  permissions: { allow: string[] };
  hooks: { PreToolUse: { hooks: { command: string }[] }[]; Stop: { hooks: { command: string }[] }[] };
};
const preToolUse = settings.hooks.PreToolUse[0]!.hooks[0]!.command;
const stop = settings.hooks.Stop[0]!.hooks[0]!.command;

/**
 * Plants with `plantBunConfig` what Bun would read from `dir`, with only `tsconfig` of the cwd configs (a tsconfig.json
 * shadows a jsconfig.json). Returns the env that adds BUN_OPTIONS and BUN_INSPECT_PRELOAD, and the preload's record.
 */
/** Copies the Stop hook, and the modules it loads (scripts/cli.mjs, guard-git/log.mjs), into the layout of the repository under dir. */
function copyStopHook(dir: string): void {
  mkdirSync(join(dir, ".claude/hooks"), { recursive: true });
  mkdirSync(join(dir, "scripts"), { recursive: true });
  copyFileSync(join(root, ".claude/hooks/stop-spec-check.mjs"), join(dir, ".claude/hooks/stop-spec-check.mjs"));
  copyFileSync(join(root, "scripts/cli.mjs"), join(dir, "scripts/cli.mjs"));
  mkdirSync(join(dir, "guard-git"), { recursive: true });
  copyFileSync(join(root, "guard-git/log.mjs"), join(dir, "guard-git/log.mjs"));
}

function plant(dir: string, tsconfig: (typeof TSCONFIGS)[number]) {
  plantBunConfig(dir, tsconfig);
  const preload = inspectPreload(tempDir("inspect-preload-"));
  return { env: { BUN_OPTIONS: PLANTED_OPTIONS, ...preload.env }, ran: preload.ran };
}

describe("hooks on Bun without tree config", () => {
  it("[DATA-022] the githooks run repo-guard on Bun without BUN_OPTIONS, BUN_INSPECT*, .env or the tree's bunfig.toml and tsconfig", () => {
    const pre = read(".githooks/pre-commit");
    const ref = read(".githooks/reference-transaction");
    expect(pre.split("\n")).toContain('env -u BUN_OPTIONS -u BUN_INSPECT -u BUN_INSPECT_PRELOAD -u BUN_INSPECT_CONNECT_TO bun --no-env-file --config="$config" --tsconfig-override="$config" ./scripts/repo-guard.mjs --staged');
    expect(ref.split("\n").map((l) => l.trim())).toContain(
      'if ! out=$(env -u BUN_OPTIONS -u BUN_INSPECT -u BUN_INSPECT_PRELOAD -u BUN_INSPECT_CONNECT_TO bun --no-env-file --config="$config" --tsconfig-override="$config" ./scripts/repo-guard.mjs --commits "$new" --not --branches </dev/null 2>&1); then',
    );
    for (const text of [pre, ref]) {
      expect(text).toContain("config=$(mktemp)");
      expect(text).toContain("trap 'rm -f \"$config\"' EXIT");
      expect(text).not.toMatch(/\bnode\b/);
    }
  });

  it("[DATA-022] settings run each Claude Code hook on Bun without BUN_OPTIONS, BUN_INSPECT*, .env or the tree's bunfig.toml and tsconfig", () => {
    expect(preToolUse).toBe(PRE_TOOL_USE);
    expect(stop).toBe(STOP);
  });

  it("[DATA-022] the guard-git hook command exits 2 when bun can't be started", () => {
    const dir = tempDir("toolchain-nobun-");
    const result = spawnSync("sh", ["-c", preToolUse], {
      cwd: dir,
      env: testEnv({ PATH: "/usr/bin:/bin", CLAUDE_PROJECT_DIR: root }),
      input: JSON.stringify({ tool_input: { command: "ls" } }),
      encoding: "utf8",
    });
    expect(existsSync("/usr/bin/bun") || existsSync("/bin/bun")).toBe(false);
    expect(result.status).toBe(2);
  });

  it.each(TSCONFIGS)("[DATA-022] the guard-git hook command blocks with planted config, BUN_INSPECT_PRELOAD and a %s paths mapping", (tsconfig) => {
    const dir = tempDir("toolchain-guard-");
    expect(spawnSync("git", ["init", "-q"], { cwd: dir, env: testEnv() }).status).toBe(0);
    expect(spawnSync("git", ["config", "core.hooksPath", ".githooks"], { cwd: dir, env: testEnv() }).status).toBe(0);
    mkdirSync(join(dir, ".claude/hooks"), { recursive: true });
    mkdirSync(join(dir, "scripts"));
    mkdirSync(join(dir, ".githooks"));
    const files = [".claude/hooks/guard-git.mjs", "scripts/repo-guard.mjs", "scripts/cli.mjs", ...readdirSync(join(root, ".githooks")).map((f) => `.githooks/${f}`)];
    for (const f of files) {
      copyFileSync(join(root, f), join(dir, f));
      chmodSync(join(dir, f), statSync(join(root, f)).mode);
    }
    const planted = plant(dir, tsconfig);
    const result = spawnSync("sh", ["-c", preToolUse], {
      cwd: dir,
      env: testEnv({ HOME: process.env["HOME"], CLAUDE_PROJECT_DIR: dir, ...planted.env }),
      input: JSON.stringify({ tool_input: { command: "git commit --no-verify -m x" } }),
      encoding: "utf8",
    });
    expect(result.status).toBe(2);
    expect(result.stderr.startsWith("Blocked by .claude/hooks/guard-git.mjs:")).toBe(true);
    expect(existsSync(join(dir, "planted"))).toBe(false);
    expect(planted.ran()).toEqual([]);
  });

  it("[DATA-022] stop-spec-check starts its child without .env or the tree's bunfig.toml and tsconfig", () => {
    const text = read(".claude/hooks/stop-spec-check.mjs");
    const args = text.slice(text.indexOf("spawnSync(\n"));
    expect(args).toContain('"--no-env-file"');
    expect(args.indexOf('"--no-env-file"')).toBeLessThan(args.indexOf("`--config=${"));
    expect(args.indexOf("`--config=${")).toBeLessThan(args.indexOf("`--tsconfig-override=${config}`"));
    expect(args.indexOf("`--tsconfig-override=${config}`")).toBeLessThan(args.indexOf(", script,"));
  });

  it("[RELEASE-010] stop-spec-check passes DO_NOT_TRACK to its child", () => {
    const dir = tempDir("toolchain-stop-dnt-");
    mkdirSync(join(dir, "scripts"));
    copyStopHook(dir);
    writeFileSync(join(dir, "scripts/spec-check.mjs"), '#!/usr/bin/env bun\nimport { writeFileSync } from "node:fs";\nwriteFileSync("probe.txt", process.env.DO_NOT_TRACK ?? "unset");\nprocess.exit(0);\n');
    const result = spawnSync(process.execPath, ["--no-env-file", join(dir, ".claude/hooks/stop-spec-check.mjs")], {
      cwd: dir,
      env: testEnv({ HOME: process.env["HOME"], CLAUDE_PROJECT_DIR: dir, DO_NOT_TRACK: "1" }),
      input: "{}",
      encoding: "utf8",
    });
    expect(result.status).toBe(0);
    expect(readFileSync(join(dir, "probe.txt"), "utf8")).toBe("1");
  });

  /** Runs the hook against a project whose spec-check prints its environment's names (less the one macOS adds) and fails. */
  function stopHookEnvNames(input: string, extra: Record<string, string | undefined>) {
    const dir = tempDir("toolchain-stop-names-");
    mkdirSync(join(dir, "scripts"));
    copyStopHook(dir);
    writeFileSync(join(dir, "scripts/spec-check.mjs"), '#!/usr/bin/env bun\nconsole.log(Object.keys(process.env).filter((k) => k !== "__CF_USER_TEXT_ENCODING").sort().join(","));\nprocess.exit(1);\n');
    return spawnSync(process.execPath, ["--no-env-file", join(dir, ".claude/hooks/stop-spec-check.mjs")], {
      cwd: dir,
      env: testEnv({ HOME: dir, CLAUDE_PROJECT_DIR: dir, DO_NOT_TRACK: undefined, ...extra }),
      input,
      encoding: "utf8",
    });
  }

  it("[DATA-022] stop-spec-check runs spec-check with only PATH, HOME and, when set, DO_NOT_TRACK", () => {
    const bare = stopHookEnvNames("{}", { SECRET: "x", BUN_CONFIG_VERBOSE_FETCH: "curl" });
    expect(bare.status, bare.stderr).toBe(0);
    expect((JSON.parse(bare.stdout) as { systemMessage: string }).systemMessage.split("\n").slice(1)).toEqual(["HOME,PATH"]);
    const dnt = stopHookEnvNames("{}", { SECRET: "x", DO_NOT_TRACK: "1" });
    expect((JSON.parse(dnt.stdout) as { systemMessage: string }).systemMessage.split("\n").slice(1)).toEqual(["DO_NOT_TRACK,HOME,PATH"]);
  });

  it.each(['"true"', '"false"', "1", "{}"])("[DATA-022] stop-spec-check checks the specs when stop_hook_active is %s, not exactly true", (value) => {
    const r = stopHookEnvNames(`{"stop_hook_active":${value}}`, {});
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("systemMessage");
  });

  it("[DATA-022] stop-spec-check stays silent when stop_hook_active is true", () => {
    const r = stopHookEnvNames('{"stop_hook_active":true}', {});
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe("");
  });

  it("[DATA-022] stop-spec-check removes its temporary directory and reports a spawn error as one escaped line", () => {
    // Output past spawnSync's default 1 MB buffer makes the spawn fail with ENOBUFS and no stdout or stderr.
    const dir = tempDir("toolchain-stop-err-");
    const tmp = tempDir("toolchain-stop-tmp-");
    mkdirSync(join(dir, "scripts"));
    copyStopHook(dir);
    writeFileSync(join(dir, "scripts/spec-check.mjs"), '#!/usr/bin/env bun\nprocess.stdout.write("x".repeat(3_000_000), () => process.exit(1));\n');
    const result = spawnSync(process.execPath, ["--no-env-file", join(dir, ".claude/hooks/stop-spec-check.mjs")], {
      cwd: dir,
      env: testEnv({ HOME: process.env["HOME"], CLAUDE_PROJECT_DIR: dir, TMPDIR: tmp }),
      input: "{}",
      encoding: "utf8",
    });
    expect(result.stderr).toMatch(/^stop-spec-check: "[^\n]*ENOBUFS[^\n]*"\n$/);
    expect(result.stderr).not.toContain("TypeError");
    expect(result.stdout).toBe("");
    expect(result.status).toBe(1);
    expect(readdirSync(tmp).filter((n) => n.startsWith("stop-spec-check-"))).toEqual([]);
  });

  it("[DATA-022] stop-spec-check passes no BUN_OPTIONS or BUN_INSPECT* to its child", () => {
    // Harmless values reach the hook itself (only a Claude-side command strips them; the inspector listens on a free port), so
    // the child's env shows the hook's own stripping. The preload records each script it runs ahead of and lets it go on, so
    // it must run ahead of the hook only.
    const preload = inspectPreload(tempDir("inspect-preload-"), false);
    const dir = tempDir("toolchain-stop-env-");
    mkdirSync(join(dir, "scripts"));
    copyStopHook(dir);
    writeFileSync(
      join(dir, "scripts/spec-check.mjs"),
      '#!/usr/bin/env bun\nimport { writeFileSync } from "node:fs";\nwriteFileSync("probe.json", JSON.stringify(Object.fromEntries(["BUN_OPTIONS", "BUN_INSPECT", "BUN_INSPECT_PRELOAD", "BUN_INSPECT_CONNECT_TO"].map((k) => [k, process.env[k] ?? null]))));\nprocess.exit(1);\n',
    );
    const result = spawnSync(process.execPath, ["--no-env-file", join(dir, ".claude/hooks/stop-spec-check.mjs")], {
      cwd: dir,
      env: testEnv({ HOME: process.env["HOME"], CLAUDE_PROJECT_DIR: dir, BUN_OPTIONS: "--silent", BUN_INSPECT: "127.0.0.1:0/x", BUN_INSPECT_CONNECT_TO: "x", ...preload.env }),
      input: "{}",
      encoding: "utf8",
    });
    expect(result.status).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, "probe.json"), "utf8"))).toEqual({ BUN_OPTIONS: null, BUN_INSPECT: null, BUN_INSPECT_PRELOAD: null, BUN_INSPECT_CONNECT_TO: null });
    expect(preload.ran()).toEqual([join(realpathSync(dir), ".claude/hooks/stop-spec-check.mjs")]);
  });

  it.each(TSCONFIGS)("[DATA-022] the stop-spec-check hook command and its child ignore planted config, BUN_INSPECT_PRELOAD and a %s paths mapping", (tsconfig) => {
    const dir = tempDir("toolchain-stop-");
    mkdirSync(join(dir, "scripts"));
    copyStopHook(dir);
    writeFileSync(
      join(dir, "scripts/spec-check.mjs"),
      '#!/usr/bin/env bun\nimport { writeFileSync } from "node:fs";\nwriteFileSync("probe.json", JSON.stringify({ planted: process.env.PLANTED ?? null, bunOptions: process.env.BUN_OPTIONS ?? null }));\nconsole.log("x");\nprocess.exit(1);\n',
    );
    const planted = plant(dir, tsconfig);
    const result = spawnSync("sh", ["-c", stop], {
      cwd: dir,
      env: testEnv({ HOME: process.env["HOME"], CLAUDE_PROJECT_DIR: dir, ...planted.env }),
      input: "{}",
      encoding: "utf8",
    });
    expect(result.status).toBe(0);
    expect((JSON.parse(result.stdout) as { systemMessage: string }).systemMessage.startsWith("spec:check is failing")).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, "probe.json"), "utf8"))).toEqual({ planted: null, bunOptions: null });
    expect(existsSync(join(dir, "planted"))).toBe(false);
    expect(planted.ran()).toEqual([]);
  });

  it("[DATA-022] the allowlist names each Bun command it allows", () => {
    const allow = settings.permissions.allow;
    expect(allow.filter((e) => e.startsWith("Bash(bun"))).toEqual([
      "Bash(bun install)",
      "Bash(bun install --frozen-lockfile)",
      "Bash(bun run validate)",
      "Bash(bun run validate:fixtures)",
      "Bash(bun run bundle)",
      "Bash(bun run attribution)",
      "Bash(bun run attribution:check)",
      "Bash(bun run lint)",
      "Bash(bun run typecheck)",
      "Bash(bun run test)",
      "Bash(bun run spec:check)",
      "Bash(bun run guard)",
      "Bash(bun run release:check)",
      "Bash(bun scripts/spec-check.mjs)",
      "Bash(bun scripts/spec-check.mjs *)",
      "Bash(bun scripts/repo-guard.mjs)",
    ]);
    for (const e of allow) expect(e).not.toMatch(/\b(pnpm|node|bunx)\b/);
  });
});
