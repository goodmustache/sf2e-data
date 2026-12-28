// SPDX-License-Identifier: Apache-2.0
// Tests for docs/spec.md: what the git hooks pass to Bun, observed through a recording `bun` stub (GUARD-001).
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { testEnv } from "./helpers/env.ts";
import { root } from "./helpers/repo.ts";
import { removeTempDirs, tempDir } from "./helpers/temp.ts";

vi.setConfig({ testTimeout: 30_000 });

afterAll(removeTempDirs);

const STRIPPED = [
  "BUN_OPTIONS",
  "BUN_INSPECT",
  "BUN_INSPECT_PRELOAD",
  "BUN_INSPECT_CONNECT_TO",
] as const;
const HOOKS = ["pre-commit", "reference-transaction"] as const;
const FLAGS = ["--no-env-file", "--config=", "--tsconfig-override="] as const;
const SHA = "1".repeat(40);

/** Runs a copy of a hook (rewritten by `edit`) in a scratch repo with a stub `bun` first on PATH that records its argv and env names. */
function run(hook: string, edit: (text: string) => string = (t) => t) {
  const dir = tempDir("githook-bun-env-");
  const bin = tempDir("githook-bun-stub-");
  expect(
    spawnSync("git", ["init", "-q"], { cwd: dir, env: testEnv() }).status,
  ).toBe(0);
  mkdirSync(join(dir, "guard-git", "githooks"), { recursive: true });
  for (const h of HOOKS) {
    const f = join("guard-git", "githooks", h);
    const source = join(root, "githooks", h);
    writeFileSync(join(dir, f), edit(readFileSync(source, "utf8")));
    chmodSync(join(dir, f), statSync(source).mode);
  }
  const record = join(bin, "record");
  writeFileSync(
    join(bin, "bun"),
    `#!/bin/sh\n{ for a in "$@"; do printf 'ARG %s\\n' "$a"; done; env | sed -n 's/^\\([A-Za-z_][A-Za-z_0-9]*\\)=.*/ENV \\1/p'; } > '${record}'\nexit 0\n`,
  );
  chmodSync(join(bin, "bun"), 0o755);
  const env = testEnv({
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: dir,
    BUN_OPTIONS: "--preload=/nonexistent",
    BUN_INSPECT: "127.0.0.1:0/x",
    BUN_INSPECT_PRELOAD: "/nonexistent",
    BUN_INSPECT_CONNECT_TO: "x",
  });
  const args =
    hook === "pre-commit"
      ? ["guard-git/githooks/pre-commit"]
      : ["guard-git/githooks/reference-transaction", "prepared"];
  const input =
    hook === "pre-commit" ? "" : `${"0".repeat(40)} ${SHA} refs/heads/main\n`;
  const result = spawnSync("sh", args, {
    cwd: dir,
    env,
    input,
    encoding: "utf8",
  });
  expect(result.status, result.stderr).toBe(0);
  const lines = readFileSync(record, "utf8").split("\n");
  return {
    env: lines.filter((l) => l.startsWith("ENV ")).map((l) => l.slice(4)),
    args: lines.filter((l) => l.startsWith("ARG ")).map((l) => l.slice(4)),
  };
}

/** `hook` with `part` removed, or, when `wholeWord` is set, through the end of the word it starts. */
const mutate = (hook: string, part: string, wholeWord = false) =>
  run(hook, (t) => {
    const start = t.indexOf(part);
    let end = start + part.length;
    while (
      wholeWord &&
      start >= 0 &&
      end < t.length &&
      !/\s/.test(t.charAt(end))
    )
      end++;
    const mutant = start < 0 ? t : t.slice(0, start) + t.slice(end);
    expect(mutant).not.toBe(t);
    return mutant;
  });

describe("git hooks start Bun cleanly [GUARD-001]", () => {
  it.each(HOOKS)(
    "[GUARD-001] %s passes none of BUN_OPTIONS, BUN_INSPECT, BUN_INSPECT_PRELOAD or BUN_INSPECT_CONNECT_TO to Bun",
    (hook) => {
      const seen = run(hook);
      expect(seen.env).toContain("PATH");
      for (const name of STRIPPED) expect(seen.env).not.toContain(name);
    },
  );

  it.each(HOOKS)(
    "[GUARD-001] %s runs Bun without .env and with an empty config and tsconfig outside the tree",
    (hook) => {
      const { args } = run(hook);
      expect(args[0]).toBe("--no-env-file");
      expect(args[1]).toMatch(/^--config=\/.+/);
      expect(args[2]).toBe(
        `--tsconfig-override=${args[1]!.slice("--config=".length)}`,
      );
      expect(args[3]).toBe("./scripts/repo-guard.mjs");
    },
  );

  it.each(HOOKS.flatMap((h) => STRIPPED.map((n) => [h, n] as const)))(
    "[GUARD-001] the detector catches a copy of %s that no longer strips %s",
    (hook, name) => {
      expect(mutate(hook, ` -u ${name}`).env).toContain(name);
    },
  );

  it.each(HOOKS.flatMap((h) => FLAGS.map((f) => [h, f] as const)))(
    "[GUARD-001] the detector catches a copy of %s that no longer passes %s",
    (hook, flag) => {
      const seen = mutate(hook, ` ${flag}`, true);
      expect(seen.args.some((a) => a.startsWith(flag))).toBe(false);
    },
  );
});
