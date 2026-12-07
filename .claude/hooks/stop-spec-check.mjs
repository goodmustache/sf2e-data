#!/usr/bin/env bun
// Stop hook: runs the spec traceability check and surfaces failures as a
// warning. It never blocks stopping (to avoid loops); CI is the hard gate.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let input = "";
for await (const chunk of process.stdin) input += chunk;
try {
  if (JSON.parse(input)?.stop_hook_active) process.exit(0);
} catch {
  // ignore malformed input
}

const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
const script = join(root, "scripts", "spec-check.mjs");
if (!existsSync(script)) process.exit(0);

// The child runs without .env, the tree's bunfig.toml and tsconfig.json, or the variables that make Bun run other code
// (BUN_OPTIONS, BUN_INSPECT, BUN_INSPECT_PRELOAD, BUN_INSPECT_CONNECT_TO): an empty file outside the tree replaces both
// files (a tsconfig paths mapping can replace the entry script).
const dir = mkdtempSync(join(tmpdir(), "stop-spec-check-"));
const config = join(dir, "bunfig.toml");
writeFileSync(config, "");
const env = { ...process.env };
for (const name of ["BUN_OPTIONS", "BUN_INSPECT", "BUN_INSPECT_PRELOAD", "BUN_INSPECT_CONNECT_TO"]) delete env[name];
const res = spawnSync(process.execPath, ["--no-env-file", `--config=${config}`, `--tsconfig-override=${config}`, script, "--quiet"], { cwd: root, env, encoding: "utf8" });
rmSync(dir, { recursive: true, force: true });
if (res.status !== 0) {
  const detail = (res.stdout + res.stderr).trim().split("\n").slice(0, 15).join("\n");
  process.stdout.write(
    JSON.stringify({
      systemMessage: `spec:check is failing — specs and tests are out of sync. Run the spec-gap-audit skill.\n${detail}`,
    }),
  );
}
process.exit(0);
