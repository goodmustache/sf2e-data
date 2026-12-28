// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/release.md (RELEASE-014): the environment tar gets.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

// A module this file imports can start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

const calls: { env: Record<string, string | undefined> }[] = [];
vi.mock("node:child_process", () => ({
  spawnSync: (
    _cmd: string,
    _args: string[],
    options: { env: Record<string, string | undefined> },
  ) => {
    calls.push({ env: options.env });
    return { status: 0, stderr: "" };
  },
}));
const { buildArchive } = await import("../scripts/build-archive.mjs");

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe("buildArchive environment", () => {
  it.each([
    ["set", "/usr/bin", { PATH: "/usr/bin", COPYFILE_DISABLE: "1" }],
    ["unset", undefined, { COPYFILE_DISABLE: "1" }],
  ])(
    "[RELEASE-014] passes tar PATH only when it is set (%s)",
    (_name, path, expected) => {
      const base = mkdtempSync(join(tmpdir(), "archive-env-"));
      dirs.push(base);
      const site = join(base, "site");
      mkdirSync(join(site, "v1"), { recursive: true });
      const root = join(base, "root");
      mkdirSync(root);
      for (const f of ["LICENSE", "NOTICE", "LEGAL.md", "ATTRIBUTION.md"])
        writeFileSync(join(root, f), f);
      vi.stubEnv("PATH", path);
      try {
        buildArchive({
          site,
          prefix: "sf2e-data-v1.2.3",
          root,
          out: join(base, "out", "x.tar.gz"),
        });
      } finally {
        vi.unstubAllEnvs();
      }
      const env = calls.at(-1)!.env;
      expect(
        Object.fromEntries(
          Object.entries(env).filter(([, v]) => v !== undefined),
        ),
      ).toEqual(expected);
    },
  );
});
