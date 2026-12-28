// SPDX-License-Identifier: Apache-2.0
// The Dependabot configuration (GUARD-030).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { root } from "./helpers/repo.ts";

vi.setConfig({ testTimeout: 30_000 });

interface Group {
  patterns?: string[];
  "exclude-patterns"?: string[];
  "update-types"?: string[];
}
interface Update {
  "package-ecosystem": string;
  directory: string;
  schedule: { interval: string };
  cooldown: { "default-days": number };
  "commit-message": { prefix: string };
  assignees?: string[];
  groups: Record<string, Group>;
  ignore?: unknown;
}

// Tests run under `bun --bun vitest`, so Bun's YAML parser is there without a dependency.
const { YAML } = (
  globalThis as unknown as { Bun: { YAML: { parse(text: string): unknown } } }
).Bun;

const FILE = join(root, ".github", "dependabot.yml");
const text = existsSync(FILE) ? readFileSync(FILE, "utf8") : "";
const config = (YAML.parse(text) ?? {}) as {
  version?: number;
  updates?: Update[];
};
const updates = config.updates ?? [];
const entry = (ecosystem: string): Update | undefined =>
  updates.find((u) => u["package-ecosystem"] === ecosystem);

const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};
const dependencies = Object.keys({
  ...pkg.dependencies,
  ...pkg.devDependencies,
});

describe("Dependabot [GUARD-030]", () => {
  it("[GUARD-030] updates bun and github-actions at the top level only", () => {
    expect(config.version).toBe(2);
    expect(updates.map((u) => [u["package-ecosystem"], u.directory])).toEqual([
      ["bun", "/"],
      ["github-actions", "/"],
    ]);
  });

  it("[GUARD-030] checks weekly with a 7-day cooldown and a commit prefix per ecosystem", () => {
    for (const u of updates) {
      expect(u.schedule, u["package-ecosystem"]).toEqual({
        interval: "weekly",
      });
      expect(u.cooldown, u["package-ecosystem"]).toEqual({ "default-days": 7 });
    }
    expect(entry("bun")?.["commit-message"]).toEqual({ prefix: "deps" });
    expect(entry("github-actions")?.["commit-message"]).toEqual({
      prefix: "ci",
    });
  });

  it.each(["bun", "github-actions"])(
    "[GUARD-030] assigns %s update PRs to XenoPhex",
    (ecosystem) => {
      expect(entry(ecosystem)?.assignees).toEqual(["XenoPhex"]);
    },
  );

  it("[GUARD-030] groups oxlint by exact name with majors, then every other minor and patch update", () => {
    expect(entry("bun")?.groups).toEqual({
      oxlint: {
        patterns: ["oxlint", "tsrs"],
        "update-types": ["major", "minor", "patch"],
      },
      "bun-minor-and-patch": { "update-types": ["minor", "patch"] },
    });
    expect(Object.keys(entry("bun")?.groups ?? {})).toEqual([
      "oxlint",
      "bun-minor-and-patch",
    ]);
    expect(entry("github-actions")?.groups).toEqual({
      "actions-minor-and-patch": { "update-types": ["minor", "patch"] },
    });
  });

  it("[GUARD-030] ignores nothing", () => {
    for (const u of updates)
      expect(u.ignore, u["package-ecosystem"]).toBeUndefined();
  });

  it("[GUARD-030] names in groups are exact dependency names of package.json", () => {
    const names = Object.values(entry("bun")?.groups ?? {}).flatMap((g) => [
      ...(g.patterns ?? []),
      ...(g["exclude-patterns"] ?? []),
    ]);
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      expect(name, name).not.toContain("*");
      expect(dependencies, name).toContain(name);
    }
  });

  it("[GUARD-030] is printable ASCII", () => {
    expect(text).not.toBe("");
    const bad = text
      .split("\n")
      .flatMap((line, i) =>
        /[^\x20-\x7e]/.test(line) ? [`${i + 1}: ${JSON.stringify(line)}`] : [],
      );
    expect(bad).toEqual([]);
  });
});
