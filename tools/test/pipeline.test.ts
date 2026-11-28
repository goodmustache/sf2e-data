// SPDX-License-Identifier: Apache-2.0
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { generateAttribution, isAttributionCurrent } from "../attribution.ts";
import { bundle, FIXTURE_ROOT, type Manifest } from "../bundle.ts";
import { loadRoot } from "../load.ts";
import { validateRoot } from "../validate.ts";
import { ENTITY, RELEASE, SOURCE, tempTree, validTree } from "./helpers.ts";

const REPO = join(import.meta.dirname, "..", "..");
const messages = (root: string, fixtures = false): string[] => validateRoot(root, { fixtures }).map((e) => e.message);

describe("loader", () => {
  it("[DATA-001] reads sources, releases, entities and overrides from the layout", () => {
    const root = tempTree(
      validTree({
        "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
        "demo/2026-06-01/overrides/feat.example.yaml":
          "targetId: feat.example\nop: PATCH\nreason: errata\npatch:\n  level: 2\n",
      }),
    );
    const { sources, issues } = loadRoot(root);
    expect(issues).toEqual([]);
    expect(sources.map((s) => s.data.id)).toEqual(["demo"]);
    const [first, second] = sources[0]!.releases;
    expect(first!.folder).toBe("2026-01-01");
    expect(first!.entities.map((e) => [e.typeDir, e.data.id])).toEqual([["feat", "feat.example"]]);
    expect(first!.entities[0]!.path).toBe(join(root, "demo/2026-01-01/entities/feat/feat.example.yaml"));
    expect(second!.overrides.map((o) => o.data.targetId)).toEqual(["feat.example"]);
    expect(messages(root)).toEqual([]);
  });

  it("[DATA-001] loads the committed fixture source cleanly", () => {
    const { sources, issues } = loadRoot(FIXTURE_ROOT);
    expect(issues).toEqual([]);
    expect(sources.map((s) => s.folder)).toEqual(["fixture-core"]);
    expect(sources[0]!.releases.map((r) => r.folder)).toEqual(["2026-01-01", "2026-06-01"]);
    expect(validateRoot(FIXTURE_ROOT)).toEqual([]);
  });
});

describe("validation", () => {
  it("[DATA-002] fails on malformed YAML", () => {
    const root = tempTree(validTree({ "demo/2026-01-01/entities/feat/feat.broken.yaml": "id: [unclosed\nname: x\n" }));
    expect(messages(root).some((m) => m.startsWith("YAML parse error"))).toBe(true);
  });

  it("[DATA-002] fails on missing required fields", () => {
    const root = tempTree(
      validTree({ "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY("feat.example").replace("name: Example\n", "") }),
    );
    expect(messages(root)).toContain("entity is missing required field `name`");
  });

  it("[DATA-002] fails when an entity id does not match its file name", () => {
    const root = tempTree(validTree({ "demo/2026-01-01/entities/feat/feat.other-name.yaml": ENTITY("feat.example2") }));
    expect(messages(root)).toContain("entity id `feat.example2` does not match its file name `feat.other-name.yaml`");
  });

  it("[DATA-002] fails on duplicate ids within a release", () => {
    const root = tempTree(validTree({ "demo/2026-01-01/entities/spell/feat.example.yaml": ENTITY("feat.example") }));
    expect(messages(root).some((m) => m.startsWith("duplicate entity id `feat.example` in release"))).toBe(true);
  });

  it("[DATA-002] fails when the release folder does not match releaseDate", () => {
    const root = tempTree(validTree({ "demo/2026-01-01/release.yaml": RELEASE("2026-02-02") }));
    expect(messages(root)).toContain("releaseDate `2026-02-02` does not match its folder name `2026-01-01`");
  });

  it("[DATA-002] fails when an override targets an unknown id", () => {
    const root = tempTree(
      validTree({
        "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
        "demo/2026-06-01/overrides/feat.nope.yaml": "targetId: feat.nope\nop: REMOVE\nreason: gone\n",
      }),
    );
    expect(messages(root)).toContain("override targets unknown id `feat.nope` (no earlier release defines it)");
  });

  it("[DATA-003] fails when a text block has no origin or an invalid origin", () => {
    const missing = tempTree(
      validTree({ "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY("feat.example").replace("  - origin: ORIGINAL\n    markdown", "  - markdown") }),
    );
    const invalid = tempTree(validTree({ "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY("feat.example", "2026-01-01", "COPIED") }));
    for (const root of [missing, invalid]) {
      expect(messages(root).some((m) => m.includes("has invalid or missing `origin`"))).toBe(true);
    }
  });

  it("[DATA-003] accepts every allowed origin", () => {
    for (const origin of ["VERBATIM_ORC", "PARAPHRASE", "ORIGINAL"]) {
      const root = tempTree(validTree({ "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY("feat.example", "2026-01-01", origin) }));
      expect(messages(root)).toEqual([]);
    }
  });

  it("[DATA-003] checks origin inside override entities too", () => {
    const root = tempTree(
      validTree({
        "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
        "demo/2026-06-01/overrides/feat.example.yaml": `targetId: feat.example\nop: REPLACE\nreason: errata\nentity:\n${ENTITY("feat.example", "2026-06-01", "NONE").replace(/^/gm, "  ").trimEnd()}\n`,
      }),
    );
    expect(messages(root).some((m) => m.startsWith("override entity text[0] has invalid or missing `origin`"))).toBe(true);
  });
});

describe("attribution", () => {
  it("[DATA-004] fails validation when a non-fixture source lacks attribution or trademarkNotice", () => {
    const root = tempTree(
      validTree({ "demo/source.yaml": SOURCE.replace(/^attribution:.*\n/m, "").replace(/^trademarkNotice:.*\n/m, "") }),
    );
    const msgs = messages(root);
    expect(msgs).toContain("source is missing required field `attribution` (the verbatim attribution line)");
    expect(msgs).toContain("source is missing required field `trademarkNotice`");
  });

  it("[DATA-004] exempts only ORIGINAL fixture sources from trademarkNotice", () => {
    const original = SOURCE.replace("license: ORC", "license: ORIGINAL").replace(/^trademarkNotice:.*\n/m, "");
    const root = tempTree(validTree({ "demo/source.yaml": original }));
    expect(messages(root, true)).toEqual([]);
    expect(messages(root, false)).toContain("source is missing required field `trademarkNotice`");
    const orc = tempTree(validTree({ "demo/source.yaml": SOURCE.replace(/^trademarkNotice:.*\n/m, "") }));
    expect(messages(orc, true)).toContain("source is missing required field `trademarkNotice`");
  });

  it("[DATA-004] generates ATTRIBUTION.md from source attribution and trademark notices", () => {
    const root = tempTree(validTree());
    const md = generateAttribution(root);
    expect(md).toContain("- Demo Source © 2026 Example Publisher, Author: A. Writer");
    expect(md).toContain("Demo is a trademark of Example Publisher.");
    expect(md).toContain("ORC License located at the Library of Congress at TX 9-307-067");
  });

  it("[DATA-004] detects a stale ATTRIBUTION.md", () => {
    const root = tempTree(validTree());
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
    expect(first.entities.map((e: { id: string }) => e.id)).toEqual(["feat.practice-swing", "item.pocket-lantern"]);
    expect(readFileSync(join(out, "index.html"), "utf8")).toContain("Community Use Policy");
  });

  it("[DATA-005] refuses to bundle invalid data", () => {
    const root = tempTree(validTree({ "demo/2026-01-01/release.yaml": RELEASE("2026-02-02") }));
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
