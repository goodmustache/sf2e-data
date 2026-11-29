// SPDX-License-Identifier: Apache-2.0
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { generateAttribution, isAttributionCurrent } from "../attribution.ts";
import { SOURCE, tempRoot, tempTree, validTree } from "./helpers.ts";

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
