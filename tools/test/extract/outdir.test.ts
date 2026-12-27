// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { testEnv } from "../../../test/helpers/env.ts";
import { defaultOut, guardOut } from "../../extract/outdir.ts";
import type { RunFn } from "../../extract/types.ts";

// Tests here start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

const REPO = join(import.meta.dirname, "..", "..", "..");

/** Runs git with the scratch environment of RELEASE-010. */
const run: RunFn = (cmd, argv) => {
  const r = spawnSync(cmd, argv, { env: testEnv(), encoding: "utf8" });
  return Promise.resolve({
    code: r.status ?? 1,
    stdout: r.stdout,
    stderr: r.stderr,
  });
};

const tmps: string[] = [];
afterEach(() => {
  for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tmp(): string {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "sf2e-extract-")));
  tmps.push(d);
  return d;
}

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", ["-C", cwd, ...args], {
    env: testEnv(),
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

function repo(ignore = "raw/\n"): string {
  const d = tmp();
  git(d, "init", "-q", "-b", "main");
  writeFileSync(join(d, ".gitignore"), ignore);
  git(
    d,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "init",
  );
  return d;
}

describe("guardOut", () => {
  it("[EXTRACT-002] raw/corpus that does not exist yet is accepted", async () => {
    const d = repo();
    expect(await guardOut(join(d, "raw", "corpus"), run)).toBe(
      join(d, "raw", "corpus"),
    );
  });

  it("[EXTRACT-002] docs/x is refused (no raw segment)", async () => {
    const d = repo();
    await expect(guardOut(join(d, "docs", "x"), run)).rejects.toThrow(
      /^refusing --out .*raw\//,
    );
  });

  it("[EXTRACT-002] raw/ in a repo that does not ignore it is refused", async () => {
    const d = repo("node_modules/\n");
    await expect(guardOut(join(d, "raw", "corpus"), run)).rejects.toThrow(
      /not ignored/,
    );
  });

  it("[EXTRACT-002] a symlink raw/corpus to an outside dir is refused", async () => {
    const d = repo();
    const outside = tmp();
    mkdirSync(join(d, "raw"));
    symlinkSync(outside, join(d, "raw", "corpus"));
    await expect(guardOut(join(d, "raw", "corpus"), run)).rejects.toThrow(
      /has no raw\/ segment/,
    );
  });

  it("[EXTRACT-002] a link docs/x to raw/y is judged by its real location", async () => {
    const d = repo();
    mkdirSync(join(d, "raw", "y"), { recursive: true });
    mkdirSync(join(d, "docs"));
    symlinkSync(join(d, "raw", "y"), join(d, "docs", "x"));
    expect(await guardOut(join(d, "docs", "x"), run)).toBe(join(d, "raw", "y"));
  });

  it("[EXTRACT-002] a path outside any repo is refused", async () => {
    const d = tmp();
    await expect(guardOut(join(d, "raw", "corpus"), run)).rejects.toThrow(
      /^refusing --out/,
    );
  });

  it("[EXTRACT-002] a git failure (run stub returns 128) is a refusal", async () => {
    const d = repo();
    const failing: RunFn = () =>
      Promise.resolve({ code: 128, stdout: "", stderr: "fatal: boom" });
    await expect(guardOut(join(d, "raw", "corpus"), failing)).rejects.toThrow(
      /exit 128/,
    );
  });
});

describe("defaultOut", () => {
  it("[EXTRACT-001] defaultOut from a linked worktree is <main>/raw/corpus", async () => {
    const d = repo();
    const linked = join(tmp(), "wt");
    git(d, "worktree", "add", "-q", linked);
    expect(await defaultOut(linked, run)).toBe(join(d, "raw", "corpus"));
    expect(await defaultOut(d, run)).toBe(join(d, "raw", "corpus"));
  });
});

describe("this repository", () => {
  it("[EXTRACT-002] raw/corpus/x.jsonl is ignored in this repo", () => {
    const r = spawnSync(
      "git",
      ["-C", REPO, "check-ignore", "-q", "raw/corpus/x.jsonl"],
      { env: testEnv() },
    );
    expect(r.status).toBe(0);
  });
});
