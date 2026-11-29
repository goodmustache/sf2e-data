// SPDX-License-Identifier: Apache-2.0
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { generateAttribution, isAttributionCurrent } from "../attribution.ts";
import { bundle, FIXTURE_ROOT, type Manifest } from "../bundle.ts";
import { RELEASE, SOURCE, tempRoot, tempTree, validTree } from "./helpers.ts";

const REPO = join(import.meta.dirname, "..", "..");

describe("attribution", () => {
  it("[DATA-004] generates ATTRIBUTION.md from source attribution and trademark notices", () => {
    const root = tempRoot(validTree());
    const md = generateAttribution(root);
    expect(md).toContain("- Demo Source © 2026 Example Publisher, Author: A. Writer");
    expect(md).toContain("Demo is a trademark of Example Publisher.");
    expect(md).toContain("ORC License located at the Library of Congress at TX 9-307-067");
  });

  it("[DATA-004] a source whose source.yaml is broken or missing is left out, not crashed on", () => {
    const root = tempRoot({ ...validTree(), "other/source.yaml": "title: [\n", "other/2026-01-01/release.yaml": "sourceId: other\nreleaseDate: \"2026-01-01\"\n" });
    const md = generateAttribution(root);
    expect(md).toContain("- Demo Source © 2026 Example Publisher, Author: A. Writer");
    expect(md).not.toContain("missing attribution");
  });

  it("[DATA-004] detects a stale ATTRIBUTION.md", () => {
    const root = tempRoot(validTree());
    const file = join(tempTree({}), "ATTRIBUTION.md");
    writeFileSync(file, generateAttribution(root));
    expect(isAttributionCurrent(root, file)).toBe(true);
    writeFileSync(join(root, "demo/source.yaml"), SOURCE.replace("Author: A. Writer", "Author: B. Writer"));
    expect(isAttributionCurrent(root, file)).toBe(false);
  });

  it("[DATA-004] the committed ATTRIBUTION.md is current", () => {
    const res = spawnSync(process.execPath, ["tools/attribution.ts", "--check"], { cwd: REPO, encoding: "utf8" });
    expect(res.stdout).toContain("up to date");
    expect(res.status).toBe(0);
  });
});

describe("bundling", () => {
  it("[DATA-005] produces byte-identical output when run twice", () => {
    const a = tempTree({});
    const b = tempTree({});
    const first = bundle({ roots: [FIXTURE_ROOT], outDir: a });
    bundle({ roots: [FIXTURE_ROOT], outDir: b });
    expect(first.files.length).toBeGreaterThan(0);
    for (const file of first.files) {
      expect(readFileSync(file.replace(a, b))).toEqual(readFileSync(file));
    }
  });

  it("[DATA-005] manifest lists every release with its path and sha256", () => {
    const out = tempTree({});
    bundle({ roots: [FIXTURE_ROOT], outDir: out });
    const manifest = JSON.parse(readFileSync(join(out, "v1/index.json"), "utf8")) as Manifest;
    expect(manifest.sources.map((s) => s.id)).toEqual(["fixture-core"]);
    const releases = manifest.sources[0]!.releases;
    expect(releases.map((r) => r.path)).toEqual(["fixture-core/2026-01-01.json", "fixture-core/2026-06-01.json"]);
    for (const r of releases) {
      expect(r.sha256).toBe(createHash("sha256").update(readFileSync(join(out, "v1", r.path))).digest("hex"));
    }
    const first = JSON.parse(readFileSync(join(out, "v1", releases[0]!.path), "utf8"));
    expect(first.entities.map((e: { id: string }) => e.id)).toEqual(["feat.practice-swing", "item.pocket-lantern", "trait.general", "trait.tech"]);
    expect(readFileSync(join(out, "index.html"), "utf8")).toContain("Community Use Policy");
  });

  it("[DATA-005] refuses to bundle invalid data", () => {
    const root = tempRoot(validTree({ "demo/2026-01-01/release.yaml": RELEASE("2026-02-02") }));
    expect(() => bundle({ roots: [root], outDir: tempTree({}) })).toThrow(/validation failed/);
  });
});

describe("repository hygiene", () => {
  it("[DATA-006] repo-guard passes on this repository", () => {
    const res = spawnSync(process.execPath, [join(REPO, "scripts/repo-guard.mjs")], { cwd: REPO, encoding: "utf8" });
    expect(res.stdout).toContain("repo-guard: ok");
    expect(res.status).toBe(0);
  });

  it("[DATA-006] repo-guard fails when a PDF or raw/ file is tracked", () => {
    for (const bad of ["book.pdf", "raw/extract.txt"]) {
      const dir = tempTree({ [bad]: "x" });
      for (const f of ["LICENSE", "NOTICE", "LEGAL.md"]) copyFileSync(join(REPO, f), join(dir, f));
      execFileSync("git", ["init", "-q"], { cwd: dir });
      // Ignore the user's global excludes so the forbidden file is really tracked.
      execFileSync("git", ["-c", "core.excludesFile=/dev/null", "add", "-A"], { cwd: dir });
      const res = spawnSync(process.execPath, [join(REPO, "scripts/repo-guard.mjs")], { cwd: dir, encoding: "utf8" });
      expect(res.stdout).toContain(`forbidden file is tracked: ${bad}`);
      expect(res.status).toBe(1);
    }
  });
});
