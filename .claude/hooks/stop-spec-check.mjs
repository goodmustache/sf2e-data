#!/usr/bin/env bun
// Stop hook: runs the spec traceability check and surfaces failures as a
// warning. It never blocks stopping (to avoid loops); CI is the hard gate.
// spec-check runs with only PATH, HOME and, when set, DO_NOT_TRACK (DATA-022).
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// cli.mjs's errorForLog, loaded in the try below; until then, errors are quoted by a copy of its escapeForLog.
let errorForLog = (e) =>
  JSON.stringify(String(e?.message ?? e))
    .split("#")
    .join("\\u0023")
    .split("\u2028")
    .join("\\u2028")
    .split("\u2029")
    .join("\\u2029")
    .split("\u007f")
    .join("\\u007f");

async function main() {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  try {
    if (JSON.parse(input)?.stop_hook_active === true) return;
  } catch {
    // ignore malformed input
  }

  const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
  const script = join(root, "scripts", "spec-check.mjs");
  if (!existsSync(script)) return;

  // The child runs without .env, the tree's bunfig.toml and tsconfig.json, or the variables that make Bun run other code
  // (BUN_OPTIONS, BUN_INSPECT, BUN_INSPECT_PRELOAD, BUN_INSPECT_CONNECT_TO, none of which its env names): an empty file
  // outside the tree replaces both files (a tsconfig paths mapping can replace the entry script).
  const env = { PATH: process.env.PATH, HOME: process.env.HOME };
  if (process.env.DO_NOT_TRACK !== undefined) env.DO_NOT_TRACK = process.env.DO_NOT_TRACK;
  const dir = mkdtempSync(join(tmpdir(), "stop-spec-check-"));
  let res;
  try {
    const config = join(dir, "bunfig.toml");
    writeFileSync(config, "");
    res = spawnSync(
      process.execPath,
      ["--no-env-file", `--config=${config}`, `--tsconfig-override=${config}`, script, "--quiet"],
      { cwd: root, env, encoding: "utf8" },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (res.error) throw res.error;
  if (res.status !== 0) {
    const detail = (res.stdout + res.stderr).trim().split("\n").slice(0, 15).join("\n");
    process.stdout.write(
      JSON.stringify({
        systemMessage: `spec:check is failing — specs and tests are out of sync. Run the spec-gap-audit skill.\n${detail}`,
      }),
    );
  }
}

try {
  ({ errorForLog } = await import("../../scripts/cli.mjs"));
  await main();
} catch (e) {
  // Exit 1 is a non-blocking error for a Stop hook: it is shown, and stopping goes ahead.
  process.stderr.write(`stop-spec-check: ${errorForLog(e)}\n`);
  process.exit(1);
}
process.exit(0);
