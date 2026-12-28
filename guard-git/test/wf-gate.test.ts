// SPDX-License-Identifier: Apache-2.0
// `wf gate` (GUARD-037), run on temporary repositories: a host beside sibling checkouts and their worktrees.
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { testEnv } from "./helpers/env.ts";
import { root } from "./helpers/repo.ts";
import { removeTempDirs, tempDir } from "./helpers/temp.ts";

vi.setConfig({ testTimeout: 60_000 });

afterAll(removeTempDirs);

const tmp = realpathSync(tempDir("wf-gate-tmp-"));

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, {
    cwd,
    env: testEnv({
      GIT_AUTHOR_NAME: "a",
      GIT_AUTHOR_EMAIL: "a@example.com",
      GIT_COMMITTER_NAME: "a",
      GIT_COMMITTER_EMAIL: "a@example.com",
    }),
    encoding: "utf8",
  }).trim();

function write(dir: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

/** A repository at `dir` with one commit of `files`, which origin/main names. */
function repository(dir: string, files: Record<string, string>): string {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  write(dir, files);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "c", "--allow-empty");
  git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  return dir;
}

const link = (repo: string, file: string) =>
  `[x](https://github.com/goodmustache/${repo}/blob/main/${file})\n`;

/** Exits 1 and says why when the file `<name>.fail` exists; records each run in `ran.txt`. */
const step = (
  name: string,
) => `import { appendFileSync, existsSync } from "node:fs";
appendFileSync("ran.txt", ["${name}", ...process.argv.slice(2)].join(" ") + "\\n");
if (existsSync("${name}.fail")) {
  console.log("  warn  ${name} noise is unverified");
  console.log("${name} is broken");
  process.exit(1);
}
`;

const HOST_FILES: Record<string, string> = {
  "package.json": JSON.stringify({
    name: "host",
    private: true,
    type: "module",
    scripts: {
      checks: "bun checks.mjs",
      "spec:check": "bun guard-git/spec-check.mjs --refs README.md",
      test: "bun --bun vitest run",
    },
  }),
  "checks.mjs": step("checks"),
  "scripts/repo-guard.mjs": step("guard"),
  "vitest.config.ts":
    'export default { test: { include: ["tests/**/*.test.ts"] } };\n',
  "tests/a.test.ts":
    'import { existsSync } from "node:fs";\nimport { expect, it } from "vitest";\nit("adds", () => expect(existsSync("suite.fail")).toBe(false));\n',
  "docs/specs/a.md": "# A\n",
  "README.md": "# Host\n",
  ".gitignore": "ran.txt\n*.fail\nnode_modules\n",
};

/** `<parent>/telescope` with the worktrees directory `<parent>/worktrees`. */
function host(files: Record<string, string> = {}): {
  parent: string;
  main: string;
} {
  const parent = realpathSync(tempDir("wf-gate-"));
  const main = repository(join(parent, "telescope"), {
    ...HOST_FILES,
    ...files,
  });
  mkdirSync(join(main, "guard-git"), { recursive: true });
  for (const f of ["spec-check.mjs", "log.mjs"])
    copyFileSync(join(root, f), join(main, "guard-git", f));
  symlinkSync(join(root, "node_modules"), join(main, "node_modules"));
  mkdirSync(join(parent, "worktrees"));
  return { parent, main };
}

function gate(cwd: string, ...args: string[]) {
  const r = spawnSync(
    process.execPath,
    ["--no-env-file", join(root, "wf.mjs"), "gate", ...args],
    { cwd, env: testEnv({ TMPDIR: tmp }), encoding: "utf8" },
  );
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

const ran = (dir: string): string[] =>
  readFileSync(join(dir, "ran.txt"), "utf8").trimEnd().split("\n");

const stepLines = (stdout: string): string[] =>
  stdout.split("\n").filter((l) => /^[\w: ]+: (exit \d+|skipped)/.test(l));

describe("wf gate [GUARD-037]", () => {
  it("[GUARD-037] runs checks, the guard on the branch commits and the tree, then the suite", () => {
    const { main } = host();
    const base = git(main, "rev-parse", "HEAD");
    git(main, "commit", "-q", "-m", "d", "--allow-empty");
    const head = git(main, "rev-parse", "HEAD");
    // A tag of that name is not the remote's main.
    git(main, "tag", "origin/main");
    const r = gate(main);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(ran(main)).toEqual([
      "checks",
      `guard --commits ${base}..${head}`,
      "guard",
    ]);
    expect(stepLines(r.stdout)).toEqual([
      "checks: exit 0",
      "guard commits: exit 0",
      "guard tree: exit 0",
      expect.stringMatching(/^spec:check siblings: skipped \(/),
      "suite: exit 0",
    ]);
    expect(r.stdout).toContain("Tests  1 passed (1)");
    for (const name of ["telescope", "sf2e-schema", "sf2e-data", "guard-git"])
      if (name !== "telescope")
        expect(r.stdout).toContain(`sibling ${name}: not found`);
    const [, logs] = /^logs: (.+)$/m.exec(r.stdout) ?? [];
    expect(existsSync(join(logs ?? "", "checks.log"))).toBe(true);
  });

  it("[GUARD-037] runs every step when some fail, showing their output without warnings", () => {
    const { main } = host();
    for (const name of ["checks", "guard", "suite"])
      writeFileSync(join(main, `${name}.fail`), "");
    const r = gate(main);
    expect(r.status).toBe(1);
    expect(ran(main)).toHaveLength(3);
    expect(stepLines(r.stdout)).toEqual([
      "checks: exit 1",
      "guard commits: exit 1",
      "guard tree: exit 1",
      expect.stringMatching(/^spec:check siblings: skipped/),
      "suite: exit 1",
    ]);
    expect(r.stdout).toContain('  "checks is broken"');
    expect(r.stdout).toContain('  "guard is broken"');
    expect(r.stdout).toContain("FAIL  tests/a.test.ts > adds");
    expect(r.stdout).not.toContain("noise is unverified");
  });

  it("[GUARD-037] keeps the repository's .env from the scripts it starts", () => {
    const { main } = host({
      "scripts/repo-guard.mjs":
        "if (process.env.WF_DOTENV !== undefined) process.exit(3);\n",
    });
    writeFileSync(join(main, ".env"), "WF_DOTENV=1\n");
    const r = gate(main, "--no-test");
    expect(r.stdout).toContain("guard tree: exit 0");
  });

  it("[GUARD-037] skips the suite for --no-test and says so", () => {
    const { main } = host();
    const r = gate(main, "--no-test");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("suite: skipped (--no-test)");
  });

  it("[GUARD-037] skips the guard where the repository has none and says so", () => {
    const { main } = host();
    git(main, "rm", "-q", "scripts/repo-guard.mjs");
    const r = gate(main, "--no-test");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("guard: skipped (no scripts/repo-guard.mjs)");
  });

  it("[GUARD-037] fails the commit guard without origin/main and runs the other steps", () => {
    const { main } = host();
    git(main, "update-ref", "-d", "refs/remotes/origin/main");
    const r = gate(main, "--no-test");
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("guard commits: exit 1");
    expect(r.stdout).toContain("origin/main");
    expect(ran(main)).toEqual(["checks", "guard"]);
  });

  it("[GUARD-037] checks links against the worktree of the same slug, else origin/main", () => {
    const { parent, main } = host({
      "README.md":
        link("sf2e-schema", "only-in-worktree.md") +
        link("sf2e-data", "only-on-main.md"),
    });
    const schema = repository(join(parent, "sf2e-schema"), { "a.md": "a\n" });
    git(
      schema,
      "worktree",
      "add",
      "-q",
      "-b",
      "s1",
      join(parent, "worktrees", "sf2e-schema-s1"),
    );
    write(join(parent, "worktrees", "sf2e-schema-s1"), {
      "only-in-worktree.md": "w\n",
    });
    const data = repository(join(parent, "sf2e-data"), {
      "only-on-main.md": "m\n",
    });
    git(data, "rm", "-q", "only-on-main.md");
    git(data, "commit", "-q", "-m", "gone");
    write(data, { "uncommitted.md": "u\n" });
    const sha = git(data, "rev-parse", "origin/main");
    git(data, "tag", "origin/main");
    const worktree = join(parent, "worktrees", "telescope-s1");
    git(main, "worktree", "add", "-q", "-b", "s1", worktree);
    mkdirSync(join(worktree, "guard-git"));
    for (const f of ["spec-check.mjs", "log.mjs"])
      copyFileSync(join(root, f), join(worktree, "guard-git", f));
    const before = git(data, "status", "--porcelain");

    const r = gate(worktree, "--no-test");
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain("spec:check siblings: exit 0");
    expect(r.stdout).toContain(
      `sibling sf2e-schema: worktree ${join(parent, "worktrees", "sf2e-schema-s1")}`,
    );
    expect(r.stdout).toContain(
      `sibling sf2e-data: origin/main ${sha.slice(0, 12)} of ${data}`,
    );
    expect(r.stdout).toContain("sibling guard-git: not found");
    expect(r.stdout).not.toContain("sibling telescope");
    expect(git(data, "status", "--porcelain")).toBe(before);

    // The main checkout has no slug, so both siblings are read at origin/main.
    const fromMain = gate(main, "--no-test");
    expect(fromMain.status).toBe(1);
    expect(fromMain.stdout).toContain("spec:check siblings: exit 1");
    expect(fromMain.stdout).toContain("only-in-worktree.md");
    expect(fromMain.stdout).not.toContain("only-on-main.md");
  });

  it.each([
    ["no spec:check script", { test: "bun --bun vitest run" }],
    ["no sibling found", undefined],
  ])("[GUARD-037] skips the sibling check with %s", (reason, scripts) => {
    const { main } = host(
      scripts === undefined
        ? {}
        : {
            "package.json": JSON.stringify({
              type: "module",
              scripts: { checks: "bun checks.mjs", ...scripts },
            }),
          },
    );
    const r = gate(main, "--no-test");
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toContain(`spec:check siblings: skipped (${reason})`);
  });

  it("[GUARD-037] fails the sibling check for a spec:check script it cannot take options from", () => {
    const { parent, main } = host({
      "package.json": JSON.stringify({
        scripts: {
          checks: "true",
          "spec:check": "bun guard-git/spec-check.mjs --refs 'a b' && true",
        },
      }),
    });
    repository(join(parent, "sf2e-data"), { "a.md": "a\n" });
    const r = gate(main, "--no-test");
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("spec:check siblings: exit 1");
    expect(r.stdout).toContain("cannot take the options");
  });

  it("[GUARD-037] prints the usage and exits 2 for a bad argument", () => {
    const { main } = host();
    for (const args of [["--nope"], ["extra"]]) {
      const r = gate(main, ...args);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("usage: wf gate [--no-test]");
    }
  });
});
