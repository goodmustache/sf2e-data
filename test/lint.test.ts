// SPDX-License-Identifier: Apache-2.0
// Formatting (GUARD-032).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { listedFiles, root } from "./helpers/repo.ts";

vi.setConfig({ testTimeout: 30_000 });

// The tests run under `bun --bun`, which provides `Bun` with its TOML and YAML parsers; the project does not depend on `@types/bun`.
const { TOML, YAML } = (
  globalThis as unknown as {
    Bun: {
      TOML: { parse(text: string): unknown };
      YAML: { parse(text: string): unknown };
    };
  }
).Bun;

const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  scripts: Record<string, string>;
  packageManager: string;
  [section: string]: unknown;
};

describe("formatting", () => {
  it("[GUARD-032] lint runs Oxlint and bun fmt --check together, and format is bun fmt, the Oxlint fixes, then bun fmt, with no fmt script", () => {
    expect(pkg.scripts.lint).toBe(
      "bun run --parallel --no-exit-on-error 'oxlint --type-aware' 'bun fmt --check'",
    );
    expect(pkg.scripts.format).toBe(
      "bun fmt && oxlint --type-aware --fix && bun fmt",
    );
    expect(pkg.scripts).not.toHaveProperty("fmt");
  });

  it("[GUARD-032] bunfig.toml configures bun fmt with an empty ignorePatterns and nothing else", () => {
    const bunfig = TOML.parse(
      readFileSync(join(root, "bunfig.toml"), "utf8"),
    ) as { fmt?: unknown };
    expect(bunfig.fmt).toEqual({ ignorePatterns: [] });
  });

  it("[GUARD-032] no formatter config file exists at any depth, and package.json has no prettier key", () => {
    const forbidden =
      /^(\.prettierrc.*|prettier\.config\..*|\.prettierignore|\.editorconfig|\.oxfmtrc.*|oxfmt\.config\..*)$/;
    expect(
      listedFiles().filter((f) => forbidden.test(f.split("/").at(-1)!)),
    ).toEqual([]);
    const manifests = listedFiles().filter(
      (f) => f.split("/").at(-1) === "package.json",
    );
    expect(manifests).toContain("package.json");
    for (const f of manifests)
      expect(
        JSON.parse(readFileSync(join(root, f), "utf8")),
        f,
      ).not.toHaveProperty("prettier");
  });

  it("[GUARD-032] CI sets up the Bun version packageManager pins", () => {
    const ci = YAML.parse(
      readFileSync(join(root, ".github", "workflows", "ci.yml"), "utf8"),
    ) as {
      jobs: Record<
        string,
        { steps: { uses?: string; with?: Record<string, unknown> }[] }
      >;
    };
    const setups = Object.values(ci.jobs).flatMap((j) =>
      j.steps.filter((s) => s.uses?.startsWith("oven-sh/setup-bun@")),
    );
    expect(setups.length).toBeGreaterThan(0);
    const pin = pkg.packageManager.replace(/^bun@/, "");
    for (const s of setups) expect(s.with?.["bun-version"]).toBe(pin);
  });

  it("[GUARD-032] CI's check job runs bun run checks as a plain step", () => {
    const ci = YAML.parse(
      readFileSync(join(root, ".github", "workflows", "ci.yml"), "utf8"),
    ) as {
      jobs: {
        check: {
          steps: { run?: string; if?: string; "continue-on-error"?: unknown }[];
        };
      };
    };
    const steps = ci.jobs.check.steps.filter((s) => s.run === "bun run checks");
    expect(steps).toHaveLength(1);
    expect(steps[0]).toEqual({ run: "bun run checks" });
  });

  it("[GUARD-032] no dependency section of any package.json names prettier, oxfmt, a prettier- package or @prettier/*", () => {
    const names = listedFiles()
      .filter((f) => f.split("/").at(-1) === "package.json")
      .flatMap((f) => {
        const manifest = JSON.parse(
          readFileSync(join(root, f), "utf8"),
        ) as Record<string, unknown>;
        return [
          "dependencies",
          "devDependencies",
          "peerDependencies",
          "optionalDependencies",
        ].flatMap((section) =>
          Object.keys((manifest[section] ?? {}) as Record<string, string>),
        );
      });
    expect(
      names.filter(
        (n) =>
          n === "prettier" ||
          n === "oxfmt" ||
          n.startsWith("prettier-") ||
          n.startsWith("@prettier/"),
      ),
    ).toEqual([]);
  });
});
