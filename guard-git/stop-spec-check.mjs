#!/usr/bin/env bun
// SPDX-License-Identifier: Apache-2.0
// Stop hook (GUARD-015): runs the spec check beside this file and reports a failure to Claude as a system message. It never
// blocks stopping, so it can't loop; the host CI is the hard gate. The check runs with only PATH, HOME and, when set,
// DO_NOT_TRACK.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// ./log.mjs's errorForLog, loaded in the try below once stop_hook_active is known not to be true; until then, errors are
// quoted by a copy of its escapeForLog.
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
  const root = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  // The child runs without .env files, the tree's bunfig.toml and tsconfig.json, and the variables that make Bun run other
  // code (BUN_OPTIONS, BUN_INSPECT, BUN_INSPECT_PRELOAD, BUN_INSPECT_CONNECT_TO, none of which its environment holds): an
  // empty file outside the tree replaces both files, since a tsconfig `paths` mapping can replace the entry script.
  const env = { PATH: process.env.PATH, HOME: process.env.HOME };
  if (process.env.DO_NOT_TRACK !== undefined)
    env.DO_NOT_TRACK = process.env.DO_NOT_TRACK;
  const dir = mkdtempSync(join(tmpdir(), "stop-spec-check-"));
  let res;
  try {
    const empty = join(dir, "bunfig.toml");
    writeFileSync(empty, "");
    res = spawnSync(
      process.execPath,
      [
        "--no-env-file",
        `--config=${empty}`,
        `--tsconfig-override=${empty}`,
        join(import.meta.dirname, "spec-check.mjs"),
        ...process.argv.slice(2),
        "--quiet",
      ],
      { cwd: root, env, encoding: "utf8" },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (res.error) throw res.error;
  if (res.status !== 0) {
    const detail = (res.stdout + res.stderr)
      .trim()
      .split("\n")
      .slice(0, 15)
      .join("\n");
    process.stdout.write(
      JSON.stringify({
        systemMessage: `spec:check is failing — specs and tests are out of sync. Run the spec-gap-audit skill.\n${detail}`,
      }),
    );
  }
}

try {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  let active = false;
  try {
    active = JSON.parse(input)?.stop_hook_active === true;
  } catch {
    // Input that is not JSON is ignored.
  }
  if (!active) {
    ({ errorForLog } = await import("./log.mjs"));
    await main();
  }
} catch (e) {
  // Exit 1 is a non-blocking error for a Stop hook: it is shown, and stopping goes ahead.
  process.stderr.write(`stop-spec-check: ${errorForLog(e)}\n`);
  process.exit(1);
}
process.exit(0);
