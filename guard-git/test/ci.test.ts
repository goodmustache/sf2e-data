// SPDX-License-Identifier: Apache-2.0
// The Bun version, the `checks` script and the CI workflow (GUARD-035).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { root } from "./helpers/repo.ts";

vi.setConfig({ testTimeout: 30_000 });

interface Job {
  "runs-on"?: string;
  "timeout-minutes"?: number;
  if?: unknown;
  needs?: unknown;
  "continue-on-error"?: unknown;
  steps: Record<string, unknown>[];
}

// Tests run under `bun --bun vitest`, so Bun's YAML parser is there without a dependency.
const { YAML } = (
  globalThis as unknown as { Bun: { YAML: { parse(text: string): unknown } } }
).Bun;

const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  scripts: Record<string, string>;
  packageManager: string;
  engines: Record<string, string>;
};
const ci = YAML.parse(
  readFileSync(join(root, ".github", "workflows", "ci.yml"), "utf8"),
) as { on: Record<string, unknown>; jobs: Record<string, Job> };

const setup = [
  { uses: "actions/checkout@v7", with: { "persist-credentials": false } },
  { uses: "oven-sh/setup-bun@v2", with: { "bun-version": "1.5.0" } },
  {
    name: "No node",
    run: `stub=\${RUNNER_TEMP:?}/no-node
mkdir -p "$stub"
printf '#!/bin/sh\\necho "node is not used here" >&2\\nexit 1\\n' > "$stub/node"
chmod +x "$stub/node"
echo "$stub" >> "$GITHUB_PATH"
`,
  },
  { run: "bun install --frozen-lockfile" },
];

describe("CI [GUARD-035]", () => {
  it("[GUARD-035] package.json pins Bun 1.5.0 as packageManager and engines", () => {
    expect(pkg.packageManager).toBe("bun@1.5.0");
    expect(pkg.engines).toEqual({ bun: ">=1.5.0" });
  });

  it("[GUARD-035] checks runs spec:check, lint and typecheck together and reports every failure", () => {
    expect(pkg.scripts.checks).toBe(
      "bun run --parallel --no-exit-on-error spec:check lint typecheck",
    );
  });

  it("[GUARD-035] CI runs on pushes to main and on pull requests", () => {
    expect(ci.on).toEqual({
      push: { branches: ["main"] },
      pull_request: null,
    });
  });

  it("[GUARD-035] CI has the jobs check and test", () => {
    expect(Object.keys(ci.jobs)).toEqual(["check", "test"]);
  });

  it.each([
    ["check", "bun run checks"],
    ["test", "bun run test"],
  ])("[GUARD-035] the %s job sets up and runs %s", (name, run) => {
    expect(ci.jobs[name]?.steps).toEqual([...setup, { run }]);
  });

  it.each(["check", "test"])(
    "[GUARD-035] the %s job has a 20-minute timeout and no needs, continue-on-error or step-level if",
    (name) => {
      const job = ci.jobs[name];
      expect(job?.["timeout-minutes"]).toBe(20);
      for (const node of [job, ...(job?.steps ?? [])])
        for (const key of ["needs", "continue-on-error"])
          expect(node).not.toHaveProperty(key);
      for (const step of job?.steps ?? [])
        expect(step).not.toHaveProperty("if");
    },
  );

  it("[GUARD-035] the check job has no if, so it runs on every trigger", () => {
    expect(ci.jobs["check"]).not.toHaveProperty("if");
  });

  it("[GUARD-035] every other job runs only on pull requests", () => {
    const others = Object.keys(ci.jobs).filter((name) => name !== "check");
    expect(others).not.toEqual([]);
    for (const name of others)
      expect(ci.jobs[name]?.if, name).toBe(
        "github.event_name == 'pull_request'",
      );
  });
});
