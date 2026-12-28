// SPDX-License-Identifier: Apache-2.0
// `wf ship` (GUARD-042) on temporary repositories with SSH signing by a throwaway key, a bare origin and a stub `gh`.
import {
  execFileSync,
  spawnSync,
  type SpawnSyncReturns,
} from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { testEnv } from "./helpers/env.ts";
import { root } from "./helpers/repo.ts";
import { removeTempDirs, tempDir } from "./helpers/temp.ts";

vi.setConfig({ testTimeout: 30_000 });

afterAll(removeTempDirs);

const GH = `import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
const dir = import.meta.dirname;
const args = process.argv.slice(2);
appendFileSync(join(dir, "calls"), JSON.stringify(args) + "\\n");
const open = JSON.parse(readFileSync(join(dir, "open.json"), "utf8"));
if (args[0] === "pr" && args[1] === "list") console.log(JSON.stringify(open));
else if (args[0] === "pr" && args[1] === "create") console.log("https://github.com/o/r/pull/9");
else process.exit(1);
`;

const GUARD = `import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
const dir = join(import.meta.dirname, "..", "..");
appendFileSync(join(dir, "guard-calls"), JSON.stringify(process.argv.slice(2)) + "\\n");
if (existsSync(join(dir, "guard-fail"))) {
  console.log("refused \\u001b[31mfile\\u001b[0m");
  process.exit(1);
}
`;

interface Setup {
  /** The directory holding the work tree, the origin, the key and the stub. */
  dir: string;
  work: string;
  env: Record<string, string>;
  git: (...args: string[]) => string;
  write: (path: string, text: string) => void;
  commit: (message: string, files: Record<string, string>) => string;
  ship: (...args: string[]) => SpawnSyncReturns<string>;
  calls: () => string[][];
}

const SPEC = `- **${"["}FIX-001]** One.\n\n- **${"["}FIX-002]** Two.\n`;

/** A host-like repository on branch `feat`, one unsigned commit ahead of a pushed `main`. */
function setup({ guard = true } = {}): Setup {
  const dir = tempDir("wf-ship-");
  const work = join(dir, "work");
  const stub = join(dir, "stub");
  mkdirSync(stub);
  mkdirSync(join(dir, "home"));
  writeFileSync(join(stub, "gh.mjs"), GH);
  writeFileSync(
    join(stub, "gh"),
    '#!/bin/sh\nexec bun --no-env-file "$(dirname "$0")/gh.mjs" "$@"\n',
  );
  chmodSync(join(stub, "gh"), 0o755);
  writeFileSync(join(stub, "open.json"), "[]");
  const key = join(dir, "key");
  execFileSync(
    "ssh-keygen",
    ["-q", "-t", "ed25519", "-N", "", "-C", "t", "-f", key],
    { env: testEnv() },
  );
  writeFileSync(
    join(dir, "allowed"),
    `t@example.com ${readFileSync(`${key}.pub`, "utf8")}`,
  );
  writeFileSync(
    join(dir, "gitconfig"),
    [
      "[user]",
      "name = t",
      "email = t@example.com",
      `signingkey = ${key}`,
      "[gpg]",
      "format = ssh",
      '[gpg "ssh"]',
      `allowedSignersFile = ${join(dir, "allowed")}`,
      "",
    ].join("\n"),
  );
  const env = testEnv({
    PATH: `${stub}${delimiter}${process.env["PATH"]}`,
    HOME: join(dir, "home"),
    TMPDIR: dir,
    GIT_CONFIG_GLOBAL: join(dir, "gitconfig"),
  });
  const gitIn = (cwd: string, args: string[]): string =>
    execFileSync("git", args, {
      cwd,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  gitIn(dir, ["init", "-q", "--bare", "-b", "main", "origin.git"]);
  gitIn(dir, ["clone", "-q", join(dir, "origin.git"), "work"]);
  const git = (...args: string[]): string => gitIn(work, args);
  const write = (path: string, text: string): void => {
    mkdirSync(dirname(join(work, path)), { recursive: true });
    writeFileSync(join(work, path), text);
  };
  const commit = (message: string, files: Record<string, string>): string => {
    for (const [path, text] of Object.entries(files)) write(path, text);
    git("add", "-A");
    git("commit", "-q", "--no-gpg-sign", "-m", message);
    return git("rev-parse", "HEAD");
  };
  git("checkout", "-q", "-b", "main");
  commit("base", {
    "docs/specs/a.md": SPEC,
    ...(guard ? { "scripts/repo-guard.mjs": GUARD } : {}),
  });
  git("push", "-q", "origin", "main");
  git("checkout", "-q", "-b", "feat");
  commit("work", { "file.txt": "x\n" });
  const ship = (...args: string[]) =>
    spawnSync("bun", ["--no-env-file", join(root, "wf.mjs"), "ship", ...args], {
      cwd: work,
      env,
      encoding: "utf8",
      timeout: 20_000,
    });
  const calls = (): string[][] =>
    existsSync(join(stub, "calls"))
      ? readFileSync(join(stub, "calls"), "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l) as string[])
      : [];
  return { dir, work, env, git, write, commit, ship, calls };
}

const BODY = ["Add a thing", "", "It does a thing.", "", "- One.", "- Two."];

/** A description file whose merge description is `block`. */
function description(
  s: Setup,
  block: string[] = BODY,
  { before = "Changes the thing.", after = "" } = {},
): string {
  const path = join(s.dir, "description.md");
  writeFileSync(
    path,
    `## Summary\n\n${before}\n\n## Extended merge description\n\n<!-- At most 200 words. -->\n\n\`\`\`text\n${block.join("\n")}\n\`\`\`\n${after}`,
  );
  return path;
}

const ok = (r: { status: number | null; stderr: string; stdout: string }) => {
  expect({ status: r.status, stderr: r.stderr }).toEqual({
    status: 0,
    stderr: "",
  });
  return r.stdout;
};

const failed = (
  r: { status: number | null; stderr: string; stdout: string },
  status = 1,
) => {
  expect(r.status).toBe(status);
  return r.stderr;
};

const remoteHead = (s: Setup): string =>
  s.git("ls-remote", "origin", "refs/heads/feat").split("\t")[0] ?? "";

describe("wf ship arguments [GUARD-042]", () => {
  it("[GUARD-042] prints the usage and exits 2", () => {
    const s = setup();
    for (const args of [
      [],
      ["d.md"],
      ["--title", "t"],
      ["d.md", "--title", ""],
      ["d.md", "e.md", "--title", "t"],
      ["d.md", "--title", "t", "--nope"],
    ])
      expect(failed(s.ship(...args), 2)).toContain("usage: wf ship");
  });
});

describe("wf ship paths", () => {
  it("[GUARD-036] [GUARD-042] takes the description from the top level, wherever it is run", () => {
    const s = setup();
    description(s);
    const r = spawnSync(
      "bun",
      [
        "--no-env-file",
        join(root, "wf.mjs"),
        "ship",
        "../description.md",
        "--title",
        "t",
        "--dry-run",
      ],
      {
        cwd: join(s.work, "docs", "specs"),
        env: s.env,
        encoding: "utf8",
        timeout: 20_000,
      },
    );
    ok(r);
  });
});

describe("wf ship signing and push", () => {
  const script = (path: string, ...lines: string[]): void => {
    writeFileSync(path, ["#!/bin/sh", ...lines, ""].join("\n"));
    chmodSync(path, 0o755);
  };

  it.each(["SIGINT", "SIGTERM", "SIGHUP"] as const)(
    "[GUARD-042] aborts the rebase and raises %s again when it arrives while signing",
    (signal) => {
      const s = setup();
      // A signing program that signals wf, then waits to be ended.
      const program = join(s.dir, "sign");
      script(
        program,
        'case "$*" in *"-Y sign"*)',
        "  p=$$",
        '  while p=$(ps -o ppid= -p $p | tr -d " "); [ "$p" -gt 1 ]; do',
        '    case "$(ps -o command= -p $p)" in *wf.mjs*) break;; esac',
        "  done",
        `  kill -${signal.slice(3)} $p; sleep 10;;`,
        "esac",
        'exec ssh-keygen "$@"',
      );
      s.git("config", "gpg.ssh.program", program);
      const head = s.git("rev-parse", "HEAD");
      const r = s.ship(description(s), "--title", "t");
      expect(r.signal, r.stderr).toBe(signal);
      expect(s.git("symbolic-ref", "HEAD")).toBe("refs/heads/feat");
      expect(s.git("rev-parse", "HEAD")).toBe(head);
      expect(existsSync(join(s.work, ".git", "rebase-merge"))).toBe(false);
      expect(s.git("status", "--porcelain")).toBe("");
      expect(remoteHead(s)).toBe("");
    },
  );

  it("[GUARD-042] refuses to go on when signing changed the tree", () => {
    const s = setup();
    script(
      join(s.work, ".git", "hooks", "post-rewrite"),
      '[ "$1" = rebase ] || exit 0',
      "echo y > extra",
      "git add extra",
      "git commit -q --amend --no-edit",
    );
    const head = s.git("rev-parse", "HEAD");
    const stderr = failed(s.ship(description(s), "--title", "t"));
    expect(stderr).toContain(
      `signing changed the tree; the branch was at ${head}: git reset --hard ${head}`,
    );
    expect(remoteHead(s)).toBe("");
  });

  it("[GUARD-042] shows the last lines and the log of a push the remote rejects", () => {
    const s = setup();
    script(
      join(s.dir, "origin.git", "hooks", "pre-receive"),
      "echo rejected by policy",
      "exit 1",
    );
    const stderr = failed(s.ship(description(s), "--title", "t"));
    expect(stderr).toContain("rejected by policy");
    const log = /push failed; log: (\S+)/.exec(stderr)?.[1] ?? "";
    expect(readFileSync(log, "utf8")).toContain("rejected by policy");
    expect(s.calls().filter((c) => c.includes("create"))).toEqual([]);
  });
});

describe("wf ship refusals [GUARD-042]", () => {
  it("[GUARD-042] refuses main, a detached HEAD and a dirty tree", () => {
    const s = setup();
    const d = description(s);
    s.write("untracked", "u");
    expect(failed(s.ship(d, "--title", "t"))).toContain("not clean");
    rmSync(join(s.work, "untracked"));
    s.git("checkout", "-q", "--detach");
    expect(failed(s.ship(d, "--title", "t"))).toContain("branch");
    s.git("checkout", "-q", "main");
    expect(failed(s.ship(d, "--title", "t"))).toContain("never runs on main");
    expect(remoteHead(s)).toBe("");
  });

  it("[GUARD-042] refuses when the commits it signs do not verify", () => {
    const s = setup();
    writeFileSync(join(s.dir, "allowed"), "");
    expect(failed(s.ship(description(s), "--title", "t"))).toContain(
      "not signed with a good signature",
    );
    expect(remoteHead(s)).toBe("");
  });

  it("[GUARD-042] refuses main also when a tag has its name", () => {
    const s = setup();
    s.git("checkout", "-q", "main");
    s.git("tag", "main");
    expect(failed(s.ship(description(s), "--title", "t"))).toContain(
      "never runs on main",
    );
    expect(remoteHead(s)).toBe("");
  });

  it("[GUARD-042] refuses a description whose merge description is wrong", () => {
    const s = setup();
    const long = ["Subject", "", Array(199).fill("w").join(" ")];
    const cases: [string[], string][] = [
      [["Subject."], "period"],
      [["Subject", "", "A line that is", "wrapped here."], "wrapped"],
      [["Subject", "Body on the next line."], "wrapped"],
      [["Subject", "", "- An item", "  wrapped."], "wrapped"],
      [[...long, "", "w"], "200 words"],
      [[""], "empty"],
    ];
    for (const [block, reason] of cases)
      expect(
        failed(s.ship(description(s, block), "--title", "t", "--dry-run")),
      ).toContain(reason);
    writeFileSync(join(s.dir, "none.md"), "## Summary\n\nx\n");
    expect(failed(s.ship(join(s.dir, "none.md"), "--title", "t"))).toContain(
      "Extended merge description",
    );
    expect(
      failed(
        s.ship(
          description(s, BODY, { after: "\n```text\nmore\n```\n" }),
          "--title",
          "t",
        ),
      ),
    ).toContain("one code block");
    expect(
      failed(
        s.ship(
          description(s, BODY, { after: "\nMore text.\n" }),
          "--title",
          "t",
        ),
      ),
    ).toContain("attribution");
    const early = join(s.dir, "early.md");
    writeFileSync(
      early,
      "## Extended merge description\n\nCo-Authored-By: a\n\n```text\nSubject\n```\n",
    );
    expect(failed(s.ship(early, "--title", "t"))).toContain("attribution");
    expect(failed(s.ship("missing.md", "--title", "t"))).toContain(
      "missing.md",
    );
  });

  it("[GUARD-042] accepts lists, trailers, 200 words and an attribution line", () => {
    const s = setup();
    const block = [
      "Subject",
      "",
      "1. One",
      "2. Two",
      "  - Three",
      "",
      "Closes #1.",
      "Co-Authored-By: a <a@example.com>",
    ];
    ok(
      s.ship(
        description(s, block, {
          after:
            "\n🤖 Generated with [Claude Code](https://claude.com/claude-code)\n",
        }),
        "--title",
        "t",
        "--dry-run",
      ),
    );
    ok(
      s.ship(
        description(s, ["Subject", "", Array(199).fill("w").join(" ")]),
        "--title",
        "t",
        "--dry-run",
      ),
    );
  });

  it("[GUARD-042] refuses a branch that is behind origin/main, and says how to update", () => {
    const s = setup();
    const d = description(s);
    s.git("checkout", "-q", "main");
    s.commit("moved", { "other.txt": "o\n" });
    s.git("push", "-q", "origin", "main");
    s.git("checkout", "-q", "feat");
    s.git("update-ref", "refs/remotes/origin/main", "main~1");
    expect(failed(s.ship(d, "--title", "t"))).toContain(
      "git rebase refs/remotes/origin/main",
    );
    // A branch holding a merge is updated by a merge.
    s.git("commit", "-q", "--amend", "-S", "--no-edit");
    s.git("checkout", "-q", "-b", "side", "feat~1");
    s.commit("side", { "side.txt": "s\n" });
    s.git("commit", "-q", "--amend", "-S", "--no-edit");
    s.git("checkout", "-q", "feat");
    s.git("merge", "-q", "--no-ff", "-S", "-m", "merge", "side");
    expect(failed(s.ship(d, "--title", "t"))).toContain(
      "git merge -S refs/remotes/origin/main",
    );
  });

  /** Runs the git commands an update advice prints, one per line. */
  const follow = (s: Setup, advice: string): number => {
    const commands = advice.split("\n").filter((l) => l.startsWith("git "));
    for (const command of commands) s.git(...command.split(" ").slice(1));
    return commands.length;
  };

  const moveMain = (s: Setup): void => {
    s.git("checkout", "-q", "main");
    s.commit("moved", { "other.txt": "o\n" });
    s.git("push", "-q", "origin", "main");
    s.git("checkout", "-q", "feat");
  };

  /** A signed merge on `feat`, and an unsigned commit above it. */
  const merged = (s: Setup): void => {
    s.git("checkout", "-q", "-b", "side", "main");
    s.commit("side", { "side.txt": "s\n" });
    s.git("commit", "-q", "--amend", "-S", "--no-edit");
    s.git("checkout", "-q", "feat");
    s.git("commit", "-q", "--amend", "-S", "--no-edit");
    s.git("merge", "-q", "--no-ff", "-S", "-m", "merge", "side");
    s.commit("above", { "above.txt": "a\n" });
  };

  it("[GUARD-042] advises signing before a merge, and the advice leads to a branch it ships", () => {
    const s = setup();
    merged(s);
    moveMain(s);
    const d = description(s);
    const advice = failed(s.ship(d, "--title", "t"));
    expect(failed(s.ship(d, "--title", "t", "--dry-run"))).toBe(advice);
    expect(follow(s, advice)).toBe(2);
    ok(s.ship(d, "--title", "t"));
    expect(s.git("log", "--format=%G?", "origin/main..HEAD")).not.toContain(
      "N",
    );
  });

  it("[GUARD-042] reports a commit it cannot sign before any update advice, also on --dry-run", () => {
    const s = setup();
    s.git("checkout", "-q", "-b", "side", "main");
    s.commit("side", { "side.txt": "s\n" });
    s.git("checkout", "-q", "feat");
    s.git("merge", "-q", "--no-ff", "-S", "-m", "merge", "side");
    const d = description(s);
    for (const extra of [[], ["--dry-run"]])
      expect(failed(s.ship(d, "--title", "t", ...extra))).toContain(
        "not signed",
      );
    moveMain(s);
    const stderr = failed(s.ship(d, "--title", "t", "--dry-run"));
    expect(stderr).toContain("not signed");
    expect(stderr).not.toContain("git merge");
  });

  it("[GUARD-042] reports a guard refusal on --dry-run", () => {
    const s = setup();
    writeFileSync(join(s.dir, "guard-fail"), "");
    expect(
      failed(s.ship(description(s), "--title", "t", "--dry-run")),
    ).toContain("guard failed");
  });

  it("[GUARD-042] reports on --dry-run a push that would need force, also one that signing causes", () => {
    const s = setup();
    s.git("push", "-q", "origin", "feat");
    const pushed = remoteHead(s);
    const d = description(s);
    // Signing rewrites the commit origin holds.
    expect(failed(s.ship(d, "--title", "t", "--dry-run"))).toContain(
      "signing would rewrite",
    );
    s.git("commit", "-q", "--amend", "-S", "-m", "amended");
    expect(failed(s.ship(d, "--title", "t", "--dry-run"))).toContain(
      `git push --force-with-lease=refs/heads/feat:${pushed} origin refs/heads/feat`,
    );
    expect(remoteHead(s)).toBe(pushed);
  });

  it("[GUARD-042] prints no force command on --dry-run while a commit is unsigned", () => {
    const s = setup();
    s.git("push", "-q", "origin", "feat");
    s.git("commit", "-q", "--amend", "--no-gpg-sign", "-m", "diverged");
    const d = description(s);
    const stderr = failed(s.ship(d, "--title", "t", "--dry-run"));
    expect(stderr).toContain("a real run signs first");
    expect(stderr).not.toContain("git push");
    // The real run signs, and then prints the command.
    expect(failed(s.ship(d, "--title", "t"))).toContain("git push");
    expect(s.git("log", "-1", "--format=%G?")).toBe("G");
  });

  it("[GUARD-042] resolves origin/main also when a tag has its name", () => {
    const s = setup();
    s.git("tag", "origin/main", "main");
    moveMain(s);
    expect(failed(s.ship(description(s), "--title", "t"))).toContain(
      "git rebase refs/remotes/origin/main",
    );
    expect(remoteHead(s)).toBe("");
  });

  it("[GUARD-042] reads signatures with log.showSignature set", () => {
    const s = setup();
    s.git("config", "log.showSignature", "true");
    ok(s.ship(description(s), "--title", "t"));
    expect(remoteHead(s)).toBe(s.git("rev-parse", "HEAD"));
  });

  it("[GUARD-042] refuses a branch with no commits", () => {
    const s = setup();
    s.git("checkout", "-q", "-b", "empty", "main");
    expect(failed(s.ship(description(s), "--title", "t"))).toContain(
      "no commits",
    );
  });
});

describe("wf ship requirement IDs [GUARD-042]", () => {
  it("[GUARD-042] lists the added, removed and changed IDs the description lacks", () => {
    const s = setup();
    s.commit("spec", {
      "docs/specs/a.md": `- **${"["}FIX-001]** One, changed.\n\n- **${"["}FIX-003]** New.\n`,
      "guard-git/docs/specs/b.md": `- **${"["}SUB-001]** In the subtree.\n`,
      "docs/plan.md": `- **${"["}PLAN-001]** A plan.\n`,
    });
    const stderr = failed(s.ship(description(s), "--title", "t", "--dry-run"));
    expect(stderr).toContain("FIX-001, FIX-002, FIX-003");
    expect(stderr).not.toContain("SUB-001");
    expect(stderr).not.toContain("PLAN-001");
    expect(
      failed(
        s.ship(
          description(s, BODY, { before: "FIX-001, XFIX-002, FIX-0030" }),
          "--title",
          "t",
          "--dry-run",
        ),
      ),
    ).toContain("FIX-002, FIX-003");
    ok(
      s.ship(
        description(s, BODY, {
          before: `${"["}FIX-001], FIX-002 and FIX-003.`,
        }),
        "--title",
        "t",
        "--dry-run",
      ),
    );
  });

  it("[GUARD-042] counts a change below a definition's first line, and not a move", () => {
    const s = setup();
    s.git("checkout", "-q", "main");
    s.commit("sub", {
      "docs/specs/a.md": `- **${"["}FIX-001]** One:\n  - detail.\n\n- **${"["}FIX-002]** Two.\n`,
    });
    s.git("push", "-q", "origin", "main");
    s.git("checkout", "-q", "-B", "feat", "main");
    s.commit("move", {
      "docs/specs/a.md": `- **${"["}FIX-001]** One:\n  - another detail.\n`,
      "docs/specs/b.md": `# B\n\n- **${"["}FIX-002]** Two.\n`,
    });
    const stderr = failed(s.ship(description(s), "--title", "t", "--dry-run"));
    expect(stderr).toContain("FIX-001");
    expect(stderr).not.toContain("FIX-002");
  });

  it("[GUARD-042] reads the spec file that spec:check names", () => {
    const s = setup();
    s.commit("g", {
      "package.json": JSON.stringify({
        scripts: { "spec:check": "bun spec-check.mjs --specs docs/spec.md" },
      }),
      "docs/spec.md": `- **${"["}GIT-001]** New.\n`,
    });
    expect(
      failed(s.ship(description(s), "--title", "t", "--dry-run")),
    ).toContain("GIT-001");
  });
});

describe("wf ship [GUARD-042]", () => {
  it("[GUARD-042] changes nothing on --dry-run", () => {
    const s = setup();
    const head = s.git("rev-parse", "HEAD");
    const stdout = ok(s.ship(description(s), "--title", "t", "--dry-run"));
    expect(stdout).toContain("dry run");
    expect(s.git("rev-parse", "HEAD")).toBe(head);
    expect(remoteHead(s)).toBe("");
    expect(s.calls()).toEqual([]);
    expect(stdout).toContain("guard: ok");
  });

  it("[GUARD-042] signs, guards, pushes and opens the pull request", () => {
    const s = setup();
    s.commit("second", { "file2.txt": "y\n" });
    const tree = s.git("rev-parse", "HEAD^{tree}");
    const d = description(s);
    const stdout = ok(s.ship(d, "--title", "My title"));
    expect(s.git("log", "--format=%G?", "origin/main..HEAD")).toBe("G\nG");
    expect(s.git("rev-parse", "HEAD^{tree}")).toBe(tree);
    expect(remoteHead(s)).toBe(s.git("rev-parse", "HEAD"));
    expect(s.git("rev-parse", "--abbrev-ref", "@{upstream}")).toBe(
      "origin/feat",
    );
    const guarded = readFileSync(join(s.dir, "guard-calls"), "utf8");
    expect(guarded).toBe(
      `${JSON.stringify(["--commits", `${s.git("rev-parse", "origin/main")}..${s.git("rev-parse", "HEAD")}`])}\n[]\n`,
    );
    expect(s.calls().at(-1)).toEqual([
      "pr",
      "create",
      "--title",
      "My title",
      "--body-file",
      d,
      "--base",
      "main",
      "--head",
      "feat",
    ]);
    expect(stdout).toContain("https://github.com/o/r/pull/9");
  });

  it("[GUARD-042] says it skipped a guard that the repository lacks", () => {
    const s = setup({ guard: false });
    expect(ok(s.ship(description(s), "--title", "t"))).toContain(
      "guard: skipped",
    );
  });

  it("[GUARD-042] keeps signed commits, so a later commit is pushed without force", () => {
    const s = setup();
    ok(s.ship(description(s), "--title", "t"));
    const first = s.git("rev-parse", "HEAD");
    writeFileSync(
      join(s.dir, "stub", "open.json"),
      JSON.stringify([
        {
          number: 4,
          url: "https://github.com/o/r/pull/4",
          isCrossRepository: false,
        },
      ]),
    );
    // Signatures can repeat within a second, so another committer makes a second signing change the IDs.
    s.git("config", "user.name", "Later");
    s.commit("third", { "file3.txt": "z\n" });
    const d = description(s);
    const stdout = ok(s.ship(d, "--title", "a'b"));
    expect(s.git("rev-parse", "HEAD~1")).toBe(first);
    expect(s.git("log", "--format=%G?", "origin/main..HEAD")).toBe("G\nG");
    expect(remoteHead(s)).toBe(s.git("rev-parse", "HEAD"));
    expect(stdout).toContain(`gh pr edit 4 --title 'a'\\''b' --body-file ${d}`);
    expect(stdout).toContain("https://github.com/o/r/pull/4");
    expect(s.calls().filter((c) => c[1] === "create")).toHaveLength(1);
    expect(s.calls().filter((c) => c[1] === "edit")).toEqual([]);
  });

  it("[GUARD-042] stops before a push that would need force, and prints the command", () => {
    const s = setup();
    s.git("push", "-q", "origin", "feat");
    const pushed = remoteHead(s);
    s.git("commit", "-q", "--amend", "--no-gpg-sign", "-m", "amended");
    const stderr = failed(s.ship(description(s), "--title", "t"));
    expect(stderr).toContain(
      `git push --force-with-lease=refs/heads/feat:${pushed} origin refs/heads/feat`,
    );
    expect(remoteHead(s)).toBe(pushed);
    expect(s.calls()).toEqual([]);
    // The command works with a tag of the branch's name.
    s.git("tag", "feat");
    const command = stderr.split("\n").find((l) => l.startsWith("git push"));
    s.git(...command!.split(" ").slice(1));
    expect(remoteHead(s)).toBe(s.git("rev-parse", "HEAD"));
  });

  it("[GUARD-042] never rebases across a merge", () => {
    const s = setup();
    s.git("checkout", "-q", "-b", "side", "main");
    s.commit("side", { "side.txt": "s\n" });
    s.git("commit", "-q", "--amend", "-S", "--no-edit");
    s.git("checkout", "-q", "feat");
    s.git("commit", "-q", "--amend", "-S", "--no-edit");
    s.git("merge", "-q", "--no-ff", "-S", "-m", "merge", "side");
    const merge = s.git("rev-parse", "HEAD");
    s.commit("above", { "above.txt": "a\n" });
    ok(s.ship(description(s), "--title", "t"));
    expect(s.git("rev-parse", "HEAD~1")).toBe(merge);
    expect(s.git("log", "--format=%G?", "origin/main..HEAD")).toBe(
      "G\nG\nG\nG",
    );
  });

  it("[GUARD-042] fails on an unsigned commit below a merge, and pushes nothing", () => {
    const s = setup();
    s.git("checkout", "-q", "-b", "side", "main");
    s.commit("side", { "side.txt": "s\n" });
    s.git("checkout", "-q", "feat");
    s.git("merge", "-q", "--no-ff", "-S", "-m", "merge", "side");
    const head = s.git("rev-parse", "HEAD");
    expect(failed(s.ship(description(s), "--title", "t"))).toContain(
      "not signed",
    );
    expect(s.git("rev-parse", "HEAD")).toBe(head);
    expect(remoteHead(s)).toBe("");
  });

  it("[GUARD-042] leaves the branch as it was when signing fails", () => {
    const s = setup();
    const head = s.git("rev-parse", "HEAD");
    rmSync(join(s.dir, "key"));
    rmSync(join(s.dir, "key.pub"));
    const stderr = failed(s.ship(description(s), "--title", "t"));
    expect(stderr).toContain("log:");
    expect(s.git("rev-parse", "HEAD")).toBe(head);
    expect(s.git("symbolic-ref", "--short", "HEAD")).toBe("feat");
    expect(remoteHead(s)).toBe("");
  });

  it("[GUARD-042] pushes nothing when the guard refuses, and escapes its output", () => {
    const s = setup();
    writeFileSync(join(s.dir, "guard-fail"), "");
    const stderr = failed(s.ship(description(s), "--title", "t"));
    expect(stderr).toContain('"refused file"');
    expect(stderr).toContain("log:");
    expect(remoteHead(s)).toBe("");
    expect(s.calls()).toEqual([]);
  });
});
