// Tests for docs/specs/data-pipeline.md: the hooks are the guard-git subtree, wired into this repository (DATA-022, DATA-035, DATA-036).
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { testEnv } from "./helpers/env.ts";
import { wording } from "./helpers/wording.ts";
import { removeTempDirs, root, tempDir } from "./helpers/workflow.ts";

// Tests here start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

const read = (path: string): string => readFileSync(join(root, path), "utf8");

const settings = JSON.parse(read(".claude/settings.json")) as {
  hooks: { PreToolUse: { hooks: { command: string }[] }[] };
};
const PRE_TOOL_USE = settings.hooks.PreToolUse[0]?.hooks[0]?.command ?? "";

/** What the host needs from the working tree for the hooks to run: the subtree's entry points and the host scripts they call. */
const FILES = [
  "guard-git/guard-git.mjs",
  "guard-git/forbidden.mjs",
  "guard-git/log.mjs",
  "guard-git/githooks/pre-commit",
  "guard-git/githooks/reference-transaction",
  "scripts/repo-guard.mjs",
  "scripts/cli.mjs",
  "scripts/setup-claude.sh",
];

function git(cwd: string, ...args: string[]) {
  return spawnSync("git", args, { cwd, env: testEnv(), encoding: "utf8" });
}

/** A repository holding FILES as the working tree has them, committed without hooks, then set up by scripts/setup-claude.sh (its `claude`, `bun` and language server are stubs). */
function setUpHostRepo(): string {
  const dir = tempDir("guard-git-smoke-");
  for (const f of FILES) {
    mkdirSync(join(dir, dirname(f)), { recursive: true });
    copyFileSync(join(root, f), join(dir, f));
    chmodSync(join(dir, f), statSync(join(root, f)).mode);
  }
  writeFileSync(join(dir, "package.json"), "{}\n");
  expect(git(dir, "init", "-q").status).toBe(0);
  for (const [k, v] of [
    ["user.name", "t"],
    ["user.email", "t@example.com"],
    ["commit.gpgsign", "false"],
  ] as const)
    expect(git(dir, "config", k, v).status).toBe(0);
  expect(git(dir, "add", "-A").status).toBe(0);
  expect(git(dir, "commit", "-q", "-m", "host").status).toBe(0);
  const stubs = tempDir("guard-git-smoke-stubs-");
  for (const name of ["claude", "typescript-language-server"]) {
    writeFileSync(join(stubs, name), "#!/bin/sh\nexit 0\n");
    chmodSync(join(stubs, name), 0o755);
  }
  writeFileSync(join(stubs, "bun"), '#!/bin/sh\ndirname "$0"\n');
  chmodSync(join(stubs, "bun"), 0o755);
  const setup = spawnSync("bash", [join(dir, "scripts/setup-claude.sh")], {
    cwd: dir,
    env: testEnv({ PATH: `${stubs}${delimiter}${process.env["PATH"]}` }),
    encoding: "utf8",
  });
  expect(setup.status, setup.stderr).toBe(0);
  return dir;
}

/** The repository setUpHostRepo makes, built once; tests only copy it. */
const shared: {
  host: string;
  /** Set once the setup has finished. */
  state?: string[];
} = { host: "" };

/** The refs, config and working tree of the shared repository. */
const sharedState = (): string[] =>
  [
    ["show-ref", "--head"],
    ["config", "--local", "--list"],
    ["status", "--porcelain", "--ignored"],
  ].map((args) => git(shared.host, ...args).stdout);

beforeAll(() => {
  shared.host = setUpHostRepo();
  shared.state = sharedState();
}, 30_000);

afterAll(() => {
  try {
    if (shared.state)
      expect(sharedState(), "a test wrote to the shared repository").toEqual(
        shared.state,
      );
  } finally {
    removeTempDirs();
  }
});

/** A copy of the set-up host for one test, its index refreshed so that git reads no file in it as modified. */
function hostRepo(): string {
  const dir = tempDir("guard-git-smoke-");
  cpSync(shared.host, dir, { recursive: true });
  expect(git(dir, "update-index", "--refresh").status).toBe(0);
  return dir;
}

function claudeHook(dir: string, command: string) {
  return spawnSync("sh", ["-c", PRE_TOOL_USE], {
    cwd: dir,
    env: testEnv({ HOME: process.env["HOME"], CLAUDE_PROJECT_DIR: dir }),
    input: JSON.stringify({ tool_input: { command } }),
    encoding: "utf8",
  });
}

describe("the host runs guard-git from the subtree", () => {
  it("[DATA-035] [DATA-036] settings, setup and the host scripts name guard-git/", () => {
    expect(PRE_TOOL_USE).toContain(
      '"${CLAUDE_PROJECT_DIR}/guard-git/guard-git.mjs"',
    );
    expect(PRE_TOOL_USE).not.toContain(".claude/hooks/guard-git.mjs");
    expect(read("scripts/setup-claude.sh")).toContain(
      "config core.hooksPath guard-git/githooks",
    );
    expect(read("scripts/repo-guard.mjs")).toContain(
      'await import("../guard-git/forbidden.mjs")',
    );
    expect(read("scripts/cli.mjs")).toContain('from "../guard-git/log.mjs"');
    expect(read("scripts/cli.d.mts")).toContain(
      'from "../guard-git/log.d.mts"',
    );
  });

  it("[DATA-036] settings ask before editing guard-git/, directly or through its links", () => {
    const { permissions } = JSON.parse(read(".claude/settings.json")) as {
      permissions: { ask: string[] };
    };
    expect(permissions.ask).toEqual([
      "Bash(git push *)",
      "Bash(bun run wf ship*)",
      "Bash(bun wf ship*)",
      "Bash(bun guard-git/wf.mjs ship*)",
      "Edit(LEGAL.md)",
      "Edit(LICENSE)",
      "Edit(NOTICE)",
      "Edit(guard-git/**)",
      "Edit(.claude/skills/spec-gap-audit/**)",
      ...readdirSync(join(root, "guard-git/agents"))
        .sort()
        .map((agent) => `Edit(.claude/agents/${agent})`),
      "Edit(scripts/cli.mjs)",
      "Edit(scripts/repo-guard.mjs)",
      "Edit(.claude/settings.json)",
    ]);
  });

  it("[DATA-036] denies a plain force-push wherever the flag stands, a push with git options that deletes remote branches or sets core.sshCommand, and the diff and log options that write a file or run a program", () => {
    const { deny } = (
      JSON.parse(read(".claude/settings.json")) as {
        permissions: { deny: string[] };
      }
    ).permissions;
    for (const rule of [
      "Bash(git push --force *)",
      "Bash(git push -f *)",
      "Bash(git push * --force)",
      "Bash(git push * --force *)",
      "Bash(git push * -f)",
      "Bash(git push * -f *)",
      "Bash(git push * +*)",
      "Bash(git * push --force)",
      "Bash(git * push --force *)",
      "Bash(git * push -f)",
      "Bash(git * push -f *)",
      "Bash(git * push * --force)",
      "Bash(git * push * --force *)",
      "Bash(git * push * -f)",
      "Bash(git * push * -f *)",
      "Bash(git * push * +*)",
      "Bash(git * push --mirror*)",
      "Bash(git * push * --mirror*)",
      "Bash(git * push --prune*)",
      "Bash(git * push * --prune*)",
      "Bash(git * push --delete*)",
      "Bash(git * push * --delete*)",
      "Bash(git * push -d *)",
      "Bash(git * push * -d)",
      "Bash(git * push * -d *)",
      "Bash(git * push * :**)",
      "Bash(git *core.sshCommand=* push)",
      "Bash(git *core.sshCommand=* push *)",
      "Bash(git *core.sshcommand=* push)",
      "Bash(git *core.sshcommand=* push *)",
      "Bash(git diff *--output*)",
      "Bash(git log *--output*)",
      "Bash(git diff *--ext-diff*)",
      "Bash(git log *--ext-diff*)",
    ])
      expect(deny, rule).toContain(rule);
    expect(deny.filter((rule) => rule.includes("--force-"))).toEqual([]);
    expect(deny.filter((rule) => rule.includes("--force*"))).toEqual([]);
    // Claude Code reads a trailing `:*` as prefix syntax, so such a rule never matches a colon.
    expect(deny.filter((rule) => rule.endsWith(":*)"))).toEqual([]);
  });

  it("[DATA-022] a commit that stages a PDF is refused, and so are the commands that would get around the hooks", () => {
    const dir = hostRepo();
    expect(git(dir, "config", "--get", "core.hooksPath").stdout).toBe(
      "guard-git/githooks\n",
    );
    writeFileSync(join(dir, "x.pdf"), "%PDF\n");
    expect(git(dir, "add", "-f", "x.pdf").status).toBe(0);
    const commit = git(dir, "commit", "-m", "pdf");
    expect(commit.status).not.toBe(0);
    expect(commit.stderr).toBe('ERROR forbidden file is staged: "x.pdf"\n');
    expect(commit.stdout).toBe("");
    expect(git(dir, "rev-list", "--count", "HEAD").stdout).toBe("1\n");

    expect(claudeHook(dir, "git status").status).toBe(0);
  });

  it.each([
    [
      "git add x.pdf",
      'Blocked by guard-git/guard-git.mjs: source PDFs / raw extraction output must never be committed: "x.pdf"\n',
    ],
    [
      "git commit -n -m x",
      "Blocked by guard-git/guard-git.mjs: `git commit --no-verify` and `-n` are not allowed: they skip the pre-commit hook that refuses PDFs and raw/ output.\n",
    ],
  ])("[DATA-022] the Claude hook blocks `%s`", (command, stderr) => {
    const result = claudeHook(hostRepo(), command);
    expect({ status: result.status, stderr: result.stderr }).toEqual({
      status: 2,
      stderr,
    });
  });

  it("[DATA-022] a package.json script named scripts/repo-guard.mjs does not stand in for the deleted guard", () => {
    const dir = hostRepo();
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ scripts: { "scripts/repo-guard.mjs": "exit 0" } }),
    );
    rmSync(join(dir, "scripts/repo-guard.mjs"));
    writeFileSync(join(dir, "x.pdf"), "%PDF\n");
    expect(git(dir, "add", "-f", "x.pdf", "package.json").status).toBe(0);
    const commit = git(dir, "commit", "-m", "pdf");
    expect(commit.status).not.toBe(0);
    expect(git(dir, "rev-list", "--count", "HEAD").stdout).toBe("1\n");
  });

  it("[DATA-022] the reference-transaction hook runs this repository's repo-guard and aborts a branch move to a commit that adds a PDF, not one to a clean commit", () => {
    const dir = hostRepo();
    expect(git(dir, "checkout", "-q", "--detach").status).toBe(0);
    /** Commits `file` on the detached HEAD without hooks, and returns the commit. */
    const commitFile = (file: string): string => {
      writeFileSync(join(dir, file), "x\n");
      expect(git(dir, "add", "-f", file).status).toBe(0);
      const commit = git(
        dir,
        "-c",
        "core.hooksPath=/dev/null",
        "commit",
        "-q",
        "-m",
        file,
      );
      expect(commit.status, commit.stderr).toBe(0);
      return git(dir, "rev-parse", "HEAD").stdout.trim();
    };
    const clean = commitFile("x.txt");
    const pdf = commitFile("x.pdf");
    expect(git(dir, "checkout", "-q", "-").status).toBe(0);

    const allowed = git(dir, "branch", "clean", clean);
    expect(allowed.status, allowed.stderr).toBe(0);
    expect(git(dir, "rev-parse", "refs/heads/clean").stdout).toBe(`${clean}\n`);

    const move = git(dir, "branch", "moved", pdf);
    expect(move.status).not.toBe(0);
    expect(move.stderr.split("\n")).toContainEqual(
      `ERROR forbidden file in commit ${pdf}: "x.pdf"`,
    );
    expect(
      git(dir, "rev-parse", "--verify", "-q", "refs/heads/moved").status,
    ).not.toBe(0);
  });
});

describe("the environment of repo-guard.mjs's git [RELEASE-014]", () => {
  it("[RELEASE-014] [DATA-035] reads the index the commit is made from, named by GIT_INDEX_FILE", () => {
    const dir = hostRepo();
    const env = testEnv({
      GIT_INDEX_FILE: join(tempDir("guard-git-index-"), "index"),
    });
    const inIndex = (...args: string[]) =>
      spawnSync("git", args, { cwd: dir, env, encoding: "utf8" });
    expect(inIndex("read-tree", "HEAD").status).toBe(0);
    writeFileSync(join(dir, "x.pdf"), "%PDF\n");
    expect(inIndex("add", "-f", "x.pdf").status).toBe(0);
    expect(git(dir, "diff", "--cached", "--name-only").stdout).toBe("");
    const commit = inIndex("commit", "-m", "pdf");
    expect({ status: commit.status, stderr: commit.stderr }).toEqual({
      status: 1,
      stderr: 'ERROR forbidden file is staged: "x.pdf"\n',
    });
    expect(git(dir, "rev-list", "--count", "HEAD").stdout).toBe("1\n");
  });

  it("[RELEASE-014] [DATA-035] finds the repository through GIT_DIR and GIT_WORK_TREE", () => {
    const dir = hostRepo();
    const gitDir = join(tempDir("guard-git-gitdir-"), "repo.git");
    cpSync(join(dir, ".git"), gitDir, { recursive: true });
    rmSync(join(dir, ".git"), { recursive: true });
    const env = testEnv({ GIT_DIR: gitDir, GIT_WORK_TREE: dir });
    const apart = (...args: string[]) =>
      spawnSync("git", args, { cwd: dir, env, encoding: "utf8" });
    writeFileSync(join(dir, "x.pdf"), "%PDF\n");
    expect(apart("add", "-f", "x.pdf").status).toBe(0);
    const refused = apart("commit", "-m", "pdf");
    expect({ status: refused.status, stderr: refused.stderr }).toEqual({
      status: 1,
      stderr: 'ERROR forbidden file is staged: "x.pdf"\n',
    });
    expect(apart("rm", "-q", "--cached", "x.pdf").status).toBe(0);
    writeFileSync(join(dir, "notes.txt"), "x\n");
    expect(apart("add", "notes.txt").status).toBe(0);
    const clean = apart("commit", "-q", "-m", "notes");
    expect({ status: clean.status, stderr: clean.stderr }).toEqual({
      status: 0,
      stderr: "repo-guard: ok\n",
    });
    expect(apart("rev-list", "--count", "HEAD").stdout).toBe("2\n");
  });
});

describe("repo-guard without a usable guard-git/", () => {
  /** A repository holding `scripts/` and the guard-git/ files named in `files` (name -> text; `null` copies the real file). */
  function bare(files: Record<string, string | null> = {}): string {
    const dir = tempDir("guard-git-missing-");
    cpSync(join(root, "scripts"), join(dir, "scripts"), { recursive: true });
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(join(dir, "guard-git"), { recursive: true });
      if (text === null)
        cpSync(join(root, "guard-git", name), join(dir, "guard-git", name));
      else writeFileSync(join(dir, "guard-git", name), text);
    }
    expect(git(dir, "init", "-q").status).toBe(0);
    return dir;
  }
  const guard = (dir: string) =>
    spawnSync(
      process.execPath,
      ["--no-env-file", join(dir, "scripts/repo-guard.mjs"), "--staged"],
      { cwd: dir, env: testEnv(), encoding: "utf8", timeout: 20_000 },
    );

  it("[DATA-035] reports a missing guard-git/ in one line", () => {
    const dir = bare();
    const r = guard(dir);
    expect({ status: r.status, stdout: r.stdout }).toEqual({
      status: 1,
      stdout: "",
    });
    // The rest of the line is Bun's report of the module it can't find.
    expect(r.stderr).toMatch(
      wording("repo-guard: guard-git/ is missing or incomplete: "),
    );
    expect(r.stderr).toContain("guard-git/forbidden.mjs");
  });

  it("[DATA-035] reports a guard-git/forbidden.mjs that throws in one line, with no ##[ in it", () => {
    const r = guard(
      bare({
        "forbidden.mjs":
          'throw new Error("boom\\u0000\\nsecond ##[warning]x");\n',
      }),
    );
    expect({ status: r.status, stdout: r.stdout }).toEqual({
      status: 1,
      stdout: "",
    });
    expect(r.stderr).toBe(
      "repo-guard: guard-git/ is missing or incomplete: boom??second ??[warning]x\n",
    );
    expect(r.stderr).not.toContain("##[");
  });

  it("[DATA-035] reports a guard-git/forbidden.mjs without a forbidden export in one line", () => {
    const r = guard(
      bare({ "forbidden.mjs": "export const other = 1;\n", "log.mjs": null }),
    );
    expect({ status: r.status, stdout: r.stdout }).toEqual({
      status: 1,
      stdout: "",
    });
    expect(r.stderr).toBe(
      "repo-guard: guard-git/ is missing or incomplete: guard-git/forbidden.mjs has no forbidden export\n",
    );
  });

  it("[DATA-035] reports a missing guard-git/log.mjs in one line", () => {
    const dir = bare({ "forbidden.mjs": null });
    const r = guard(dir);
    expect({ status: r.status, stdout: r.stdout }).toEqual({
      status: 1,
      stdout: "",
    });
    // The rest of the line is Bun's report of the module it can't find.
    expect(r.stderr).toMatch(
      wording("repo-guard: guard-git/ is missing or incomplete: "),
    );
    expect(r.stderr).toContain("guard-git/log.mjs");
  });

  it("[DATA-035] runs as before when guard-git/ is complete", () => {
    const r = guard(bare({ "forbidden.mjs": null, "log.mjs": null }));
    expect({ status: r.status, stdout: r.stdout, stderr: r.stderr }).toEqual({
      status: 0,
      stdout: "repo-guard: ok\n",
      stderr: "",
    });
  });
});
