// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/data-pipeline.md: guard-git/ is the tree of a guard-git tag (DATA-024).
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NETWORK_TEST_ENV, networkNames, testEnv } from "./helpers/env.ts";
import { gitWrapper } from "./helpers/git-wrapper.ts";
import { removeTempDirs, root, tempDir } from "./helpers/workflow.ts";
import { DEFAULT_REMOTE } from "../scripts/guard-git-drift.mjs";

vi.setConfig({ testTimeout: 30_000 });

const script = join(root, "scripts", "guard-git-drift.mjs");
const IDENTITY = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
};

function git(dir: string, ...args: string[]): string {
  const r = spawnSync(
    "git",
    ["-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args],
    {
      cwd: dir,
      encoding: "utf8",
      env: testEnv(IDENTITY),
    },
  );
  expect(r.status, r.stderr).toBe(0);
  return r.stdout.trim();
}

/** Commits `text` as `file` in `dir` and returns the commit. */
function commit(dir: string, file: string, text: string): string {
  mkdirSync(join(dir, file, ".."), { recursive: true });
  writeFileSync(join(dir, file), text);
  git(dir, "add", "-f", file);
  git(dir, "commit", "-q", "-m", `edit ${file}`);
  return git(dir, "rev-parse", "HEAD");
}

/** Commits a change to the upstream `dir` and tags it `tag`; returns the commit. */
function release(dir: string, tag: string): string {
  const sha = commit(dir, "guard.mjs", `${tag}\n`);
  git(dir, "tag", tag);
  return sha;
}

/** A host with a file of its own and `guard-git/` added from `ref` of the upstream. */
function host(url: string, ref: string) {
  const dir = tempDir("guard-git-host-");
  git(dir, "init", "-q", "-b", "main");
  commit(dir, "README.md", "host\n");
  git(dir, "subtree", "add", "--prefix", "guard-git", "--squash", url, ref);
  return dir;
}

/** What most tests start from, built once: the upstream with v0.1.0 at its first commit, and a host that added it. */
const shared: {
  upstream: string;
  host: string;
  v1: string;
  /** Set once the setup has finished. */
  state?: string[];
} = { upstream: "", host: "", v1: "" };

/** The refs, config and working tree of each shared repository, which tests only copy. */
function sharedState(): string[] {
  return [shared.upstream, shared.host].flatMap((dir) => [
    git(dir, "show-ref", "--head"),
    git(dir, "config", "--local", "--list"),
    git(dir, "status", "--porcelain", "--ignored"),
  ]);
}

beforeAll(() => {
  shared.upstream = tempDir("guard-git-upstream-");
  git(shared.upstream, "init", "-q", "-b", "main");
  shared.v1 = release(shared.upstream, "v0.1.0");
  shared.host = host(`file://${shared.upstream}`, "v0.1.0");
  shared.state = sharedState();
}, 30_000);

afterAll(() => {
  try {
    if (shared.state)
      expect(sharedState(), "a test wrote to a shared repository").toEqual(
        shared.state,
      );
  } finally {
    removeTempDirs();
  }
});

/** A copy of the repository `from`, its index refreshed so that git reads no file in it as modified. */
function copyRepo(from: string, prefix: string): string {
  const dir = tempDir(prefix);
  cpSync(from, dir, { recursive: true });
  git(dir, "update-index", "--refresh");
  return dir;
}

/** A guard-git upstream of the test's own with v0.1.0 at its first commit, as a `file://` URL. */
function upstream() {
  const dir = copyRepo(shared.upstream, "guard-git-upstream-");
  return { dir, url: `file://${dir}`, v1: shared.v1 };
}

/** A host of the test's own with `guard-git/` added from v0.1.0. */
const taggedHost = (): string => copyRepo(shared.host, "guard-git-host-");

function drift(dir: string, remote: string) {
  return spawnSync(
    process.execPath,
    ["--no-env-file", script, "--remote", remote],
    {
      cwd: dir,
      encoding: "utf8",
      env: testEnv(),
      timeout: 20_000,
    },
  );
}

function pull(dir: string, url: string, ref: string) {
  git(dir, "subtree", "pull", "--prefix", "guard-git", "--squash", url, ref);
}

/** The exact stderr for the tree of guard-git/ not being the tree of upstream commit `split`. */
function mismatch(split: string): string {
  return `guard-git-drift: guard-git/ differs from the tree of ${split}\n`;
}

describe("guard-git drift check [DATA-024]", () => {
  it("[DATA-024] passes when guard-git/ is the tree of a tagged upstream commit", () => {
    const up = upstream();
    const dir = taggedHost();
    expect(drift(dir, up.url)).toMatchObject({
      status: 0,
      stdout: "guard-git-drift: ok\n",
      stderr: "",
    });
  });

  it("[DATA-024] uses the newest subtree squash", () => {
    const up = upstream();
    const dir = taggedHost();
    release(up.dir, "v0.2.0");
    pull(dir, up.url, "v0.2.0");
    expect(drift(dir, up.url)).toMatchObject({
      status: 0,
      stdout: "guard-git-drift: ok\n",
      stderr: "",
    });
  });

  it("[DATA-024] uses the newest squash, not the oldest or the highest tag, after a pull back", () => {
    const up = upstream();
    const dir = taggedHost();
    release(up.dir, "v0.2.0");
    release(up.dir, "v0.3.0");
    pull(dir, up.url, "v0.3.0");
    pull(dir, up.url, "v0.2.0");
    expect(git(dir, "rev-parse", "HEAD:guard-git")).toBe(
      git(up.dir, "rev-parse", "v0.2.0^{tree}"),
    );
    expect(drift(dir, up.url)).toMatchObject({
      status: 0,
      stdout: "guard-git-drift: ok\n",
      stderr: "",
    });
  });

  it("[DATA-024] fails when guard-git/ is the older tag's tree after a newer squash", () => {
    const up = upstream();
    const dir = taggedHost();
    release(up.dir, "v0.2.0");
    pull(dir, up.url, "v0.2.0");
    commit(dir, "guard-git/guard.mjs", "v0.1.0\n");
    expect(git(dir, "rev-parse", "HEAD:guard-git")).toBe(
      git(up.dir, "rev-parse", "v0.1.0^{tree}"),
    );
    const r = drift(dir, up.url);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toBe(mismatch(git(up.dir, "rev-parse", "v0.2.0")));
  });

  it("[DATA-024] fails when a file under guard-git/ was edited", () => {
    const up = upstream();
    const dir = taggedHost();
    commit(dir, "guard-git/guard.mjs", "edited\n");
    const r = drift(dir, up.url);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toBe(mismatch(up.v1));
  });

  it("[DATA-024] fails when a file was added under guard-git/", () => {
    const up = upstream();
    const dir = taggedHost();
    commit(dir, "guard-git/extra.mjs", "extra\n");
    const r = drift(dir, up.url);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toBe(mismatch(up.v1));
  });

  it("[DATA-024] fails when the squashed upstream commit is not reachable from a v* tag", () => {
    const up = upstream();
    git(up.dir, "checkout", "-q", "-b", "dev");
    const untagged = commit(up.dir, "guard.mjs", "untagged\n");
    const dir = host(up.url, "dev");
    const r = drift(dir, up.url);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toBe(
      `guard-git-drift: ${untagged} is not reachable from a v* tag at ${JSON.stringify(up.url)}\n`,
    );
  });

  it("[DATA-024] fails when no commit has a git-subtree-dir: guard-git trailer", () => {
    const up = upstream();
    const dir = tempDir("guard-git-host-");
    git(dir, "init", "-q", "-b", "main");
    commit(dir, "guard-git/guard.mjs", "one\n");
    const r = drift(dir, up.url);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toBe(
      "guard-git-drift: no commit has a git-subtree-dir: guard-git trailer\n",
    );
  });

  it("[DATA-024] fails when the subtree commit has no git-subtree-split trailer", () => {
    const up = upstream();
    const dir = tempDir("guard-git-host-");
    git(dir, "init", "-q", "-b", "main");
    commit(dir, "guard-git/guard.mjs", "one\n");
    git(
      dir,
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "Squashed\n\ngit-subtree-dir: guard-git\n",
    );
    const r = drift(dir, up.url);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toBe(
      "guard-git-drift: the newest git-subtree-dir: guard-git commit has no git-subtree-split trailer\n",
    );
  });

  it("[DATA-024] fails when the remote can't be reached", () => {
    const dir = taggedHost();
    const r = drift(dir, `file://${join(dir, "no-such-repository")}`);
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    // Our prefix is exact; the quoted remainder is git's own text.
    const remote = join(dir, "no-such-repository");
    const prefix = `guard-git-drift: git fetch "file://${remote}" failed: "`;
    expect(r.stderr.startsWith(prefix)).toBe(true);
    expect(r.stderr.endsWith('"\n')).toBe(true);
    expect(r.stderr.split("\n")).toHaveLength(2);
  });

  it.each([
    [
      "a remote that could be an option",
      ["--remote", "-x"],
      'guard-git-drift: the remote "-x" starts with a dash\n',
    ],
    [
      "an unknown argument",
      ["extra"],
      'guard-git-drift: unexpected argument "extra"\n',
    ],
  ])("[DATA-024] refuses %s", (_name, args, stderr) => {
    const dir = taggedHost();
    const r = spawnSync(process.execPath, ["--no-env-file", script, ...args], {
      cwd: dir,
      encoding: "utf8",
      env: testEnv(),
      timeout: 20_000,
    });
    expect({ status: r.status, stdout: r.stdout, stderr: r.stderr }).toEqual({
      status: 1,
      stdout: "",
      stderr,
    });
  });

  it("[DATA-024] defaults to the goodmustache/guard-git remote", () => {
    expect(DEFAULT_REMOTE).toBe("https://github.com/goodmustache/guard-git");
  });
});

describe("the environment of guard-git-drift.mjs's git [RELEASE-014]", () => {
  it("[RELEASE-014] gives each git call exactly PATH, GIT_NO_REPLACE_OBJECTS=1 and GIT_TERMINAL_PROMPT=0, not HOME", () => {
    const up = upstream();
    const dir = taggedHost();
    const wrapperDirs: string[] = [];
    try {
      const w = gitWrapper(wrapperDirs);
      const r = spawnSync(
        process.execPath,
        ["--no-env-file", script, "--remote", up.url],
        {
          cwd: dir,
          encoding: "utf8",
          env: testEnv({
            PATH: w.path,
            HOME: tempDir("guard-git-home-"),
            SECRET: "s",
          }),
          timeout: 20_000,
        },
      );
      expect(r).toMatchObject({
        status: 0,
        stdout: "guard-git-drift: ok\n",
        stderr: "",
      });
      const calls = w.calls();
      expect(calls.length).toBeGreaterThan(0);
      expect(calls.map((c) => c.env)).toEqual(
        calls.map(() => [
          "GIT_NO_REPLACE_OBJECTS",
          "GIT_TERMINAL_PROMPT",
          "PATH",
        ]),
      );
      expect(calls.map((c) => c.values)).toEqual(
        calls.map(() => ({
          GIT_NO_REPLACE_OBJECTS: "1",
          GIT_TERMINAL_PROMPT: "0",
        })),
      );
    } finally {
      for (const d of wrapperDirs) rmSync(d, { recursive: true, force: true });
    }
  });

  it("[RELEASE-014] also gives each git call the proxy variables and git's CA variables when set, and no other network name", () => {
    const up = upstream();
    const dir = taggedHost();
    const wrapperDirs: string[] = [];
    try {
      const w = gitWrapper(wrapperDirs);
      const r = spawnSync(
        process.execPath,
        ["--no-env-file", script, "--remote", up.url],
        {
          cwd: dir,
          encoding: "utf8",
          env: testEnv({ PATH: w.path, ...NETWORK_TEST_ENV }),
          timeout: 20_000,
        },
      );
      expect(r).toMatchObject({
        status: 0,
        stdout: "guard-git-drift: ok\n",
        stderr: "",
      });
      const calls = w.calls();
      expect(calls.length).toBeGreaterThan(0);
      expect(calls.map((c) => c.env)).toEqual(
        calls.map(() =>
          [
            "GIT_NO_REPLACE_OBJECTS",
            "GIT_TERMINAL_PROMPT",
            "PATH",
            ...networkNames("git"),
          ].sort(),
        ),
      );
    } finally {
      for (const d of wrapperDirs) rmSync(d, { recursive: true, force: true });
    }
  });
});
