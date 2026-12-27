// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/data-pipeline.md: what repo-guard.mjs checks in a working tree (DATA-006).
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { escapeForLog } from "../scripts/cli.mjs";
import { testEnv } from "./helpers/env.ts";
import { removeTempDirs, root, tempDir } from "./helpers/workflow.ts";

// Tests here start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

afterAll(removeTempDirs);

const IDENTITY = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
};

/** Runs `script` in `cwd` with git's hooks and global configuration off. */
function sh(cwd: string, script: string) {
  return spawnSync("sh", ["-c", script], {
    cwd,
    env: testEnv(IDENTITY),
    encoding: "utf8",
  });
}

/** Runs repo-guard in `cwd`, with `vars` added to its environment. */
function guardWith(cwd: string, vars: Record<string, string>) {
  return spawnSync(
    process.execPath,
    ["--no-env-file", join(root, "scripts", "repo-guard.mjs")],
    { cwd, env: testEnv(vars), encoding: "utf8", timeout: 20000 },
  );
}

const LICENSE_CARVE_OUT =
  "`reserved-terms.yaml` is not game data and is not licensed under the ORC License. It lists Paizo proper nouns (Reserved Material) so validation can check how the game data uses them, and uses them only as descriptive references under Paizo's Community Use Policy (see LEGAL.md).";

const LICENSE_SCOPE =
  "(everything outside the `tools/` directory, except `reserved-terms.yaml` at the repository root)";

const NOTICE_SENTENCES = [
  "The game data in this repository is licensed under the ORC License (see LICENSE).",
  "reserved-terms.yaml is not game data: it lists Paizo proper nouns, used under Paizo's Community Use Policy.",
];

/** The real LICENSE with the carve-out paragraph removed, or unchanged when `keep`. */
function licenseText(keep: boolean): string {
  const license = readFileSync(join(root, "LICENSE"), "utf8");
  const start = license.indexOf("`reserved-terms.yaml` is not game data");
  const end =
    license.indexOf("(see LEGAL.md).", start) + "(see LEGAL.md).\n".length;
  expect(license.slice(start, end).replace(/\s+/g, " ").trim()).toBe(
    LICENSE_CARVE_OUT,
  );
  return keep ? license : license.slice(0, start) + license.slice(end);
}

/** The notice texts T REPO-002 lists; repo-guard fails when LEGAL.md lacks any. */
const REQUIRED_NOTICES = [
  "uses trademarks and/or copyrights owned by Paizo Inc., used under Paizo's Community Use Policy (paizo.com/licenses/communityuse)",
  "We are expressly prohibited from charging you to use or access this content.",
  "is not published, endorsed, or specifically approved by Paizo.",
  "is an unofficial, free, non-commercial community project. It is not affiliated with Paizo Inc. It does not use Paizo's trade dress, logos, or artwork.",
  "This product is licensed under the ORC License located at the Library of Congress at TX 9-307-067",
  "Reserved Material",
  "Expressly Designated Licensed Material",
  "**Free.** Access to this project is and will remain free of charge",
  "Game mechanics in this repository, whether reproduced, paraphrased or summarized",
];

describe("repo-guard", () => {
  it("[DATA-016] fails when LICENSE lacks the reserved-terms carve-out", () => {
    const dir = tempDir("repo-guard-license-");
    writeFileSync(join(dir, "LICENSE"), licenseText(false));
    expect(sh(dir, "git init -q -b main && git add -A")).toMatchObject({
      status: 0,
    });
    const r = guardWith(dir, {});
    expect(r.status, r.stderr).toBe(1);
    const lines = r.stdout.split("\n");
    expect(lines).toContain(
      "ERROR LICENSE is missing the reserved-terms.yaml carve-out paragraph",
    );
    expect(lines).not.toContain(
      "ERROR LICENSE is missing the reserved-terms.yaml scope clause",
    );
  });

  it("[DATA-016] fails with its own message when LICENSE lacks the scope clause", () => {
    const dir = tempDir("repo-guard-license-");
    const license = licenseText(true);
    expect(license.replace(/\s+/g, " ")).toContain(LICENSE_SCOPE);
    writeFileSync(
      join(dir, "LICENSE"),
      license
        .replace(/\s+/g, " ")
        .replace(LICENSE_SCOPE, "(everything outside the `tools/` directory)"),
    );
    expect(sh(dir, "git init -q -b main && git add -A")).toMatchObject({
      status: 0,
    });
    const r = guardWith(dir, {});
    expect(r.status, r.stderr).toBe(1);
    const lines = r.stdout.split("\n");
    expect(lines).toContain(
      "ERROR LICENSE is missing the reserved-terms.yaml scope clause",
    );
    expect(lines).not.toContain(
      "ERROR LICENSE is missing the reserved-terms.yaml carve-out paragraph",
    );
  });

  it("[DATA-016] prints both LICENSE messages when LICENSE lacks the paragraph and the clause", () => {
    const dir = tempDir("repo-guard-license-");
    writeFileSync(
      join(dir, "LICENSE"),
      licenseText(false)
        .replace(/\s+/g, " ")
        .replace(LICENSE_SCOPE, "(everything outside the `tools/` directory)"),
    );
    expect(sh(dir, "git init -q -b main && git add -A")).toMatchObject({
      status: 0,
    });
    const r = guardWith(dir, {});
    expect(r.status, r.stderr).toBe(1);
    const lines = r.stdout.split("\n");
    expect(lines).toContain(
      "ERROR LICENSE is missing the reserved-terms.yaml carve-out paragraph",
    );
    expect(lines).toContain(
      "ERROR LICENSE is missing the reserved-terms.yaml scope clause",
    );
  });

  it("[DATA-016] accepts the carve-out in the real LICENSE", () => {
    const dir = tempDir("repo-guard-license-");
    writeFileSync(join(dir, "LICENSE"), licenseText(true));
    expect(sh(dir, "git init -q -b main && git add -A")).toMatchObject({
      status: 0,
    });
    expect(guardWith(dir, {}).stdout).not.toContain("carve-out");
  });

  it.each(NOTICE_SENTENCES)(
    "[DATA-016] fails when NOTICE lacks the sentence %j",
    (sentence) => {
      const dir = tempDir("repo-guard-notice-");
      const notice = readFileSync(join(root, "NOTICE"), "utf8").replace(
        /\s+/g,
        " ",
      );
      expect(notice).toContain(sentence);
      writeFileSync(join(dir, "NOTICE"), notice.replace(sentence, ""));
      writeFileSync(join(dir, "LICENSE"), licenseText(true));
      expect(sh(dir, "git init -q -b main && git add -A")).toMatchObject({
        status: 0,
      });
      const r = guardWith(dir, {});
      expect(r.status, r.stderr).toBe(1);
      expect(r.stdout).toContain(
        "NOTICE is missing the game-data and reserved-terms.yaml statements",
      );
    },
  );

  it.each(REQUIRED_NOTICES)(
    "[DATA-031] fails when LEGAL.md lacks the notice line %j",
    (notice) => {
      const dir = tempDir("repo-guard-legal-");
      const legal = readFileSync(join(root, "LEGAL.md"), "utf8");
      expect(legal).toContain(notice);
      writeFileSync(join(dir, "LEGAL.md"), legal.replaceAll(notice, ""));
      writeFileSync(join(dir, "LICENSE"), licenseText(true));
      writeFileSync(join(dir, "NOTICE"), "x");
      expect(sh(dir, "git init -q -b main && git add -A")).toMatchObject({
        status: 0,
      });
      const r = guardWith(dir, {});
      expect(r.status, r.stderr).toBe(1);
      expect(r.stdout.split("\n")).toContain(
        `ERROR LEGAL.md is missing required notice text: ${escapeForLog(notice)}`,
      );
    },
  );

  it("[DATA-031] passes with every required notice present", () => {
    const dir = tempDir("repo-guard-legal-");
    writeFileSync(
      join(dir, "LEGAL.md"),
      readFileSync(join(root, "LEGAL.md"), "utf8"),
    );
    writeFileSync(join(dir, "LICENSE"), licenseText(true));
    writeFileSync(
      join(dir, "NOTICE"),
      readFileSync(join(root, "NOTICE"), "utf8"),
    );
    expect(sh(dir, "git init -q -b main && git add -A")).toMatchObject({
      status: 0,
    });
    expect(guardWith(dir, {})).toMatchObject({
      status: 0,
      stdout: "repo-guard: ok\n",
    });
  });

  it("[DATA-006] reads paths relative to the directory it runs in within GIT_WORK_TREE", () => {
    const dir = tempDir("repo-guard-");
    expect(
      sh(
        dir,
        "git init -q -b main && mkdir sub && echo x > sub/y.pdf && echo x > x.pdf && git add -f sub/y.pdf x.pdf",
      ),
    ).toMatchObject({ status: 0 });
    // The git dir lives outside the work tree, so repo-guard finds the repository only through GIT_DIR.
    const gitDir = join(tempDir("repo-guard-gitdir-"), "repo.git");
    expect(sh(dir, `mv .git '${gitDir}'`)).toMatchObject({ status: 0 });
    const r = guardWith(join(dir, "sub"), {
      GIT_DIR: gitDir,
      GIT_WORK_TREE: dir,
    });
    expect(r.status, r.stderr).toBe(1);
    // The temporary repository has no legal files, so the legal checks fail too.
    expect(r.stdout).toBe(
      [
        'ERROR forbidden file is tracked: "y.pdf"',
        "ERROR missing required file: LICENSE",
        "ERROR missing required file: NOTICE",
        "ERROR missing required file: LEGAL.md",
        "",
      ].join("\n"),
    );
  });
});
