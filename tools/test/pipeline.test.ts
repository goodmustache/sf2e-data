// SPDX-License-Identifier: Apache-2.0
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { generateAttribution, isAttributionCurrent } from "../attribution.ts";
import { escapeForLog } from "../../scripts/cli.mjs";
import { testEnv } from "../../test/helpers/env.ts";
import { quoted, wording } from "../../test/helpers/wording.ts";
import {
  asRoot,
  HOSTILE_NAME,
  RELEASE_OF,
  SOURCE,
  SOURCE_OF,
  tempRoot,
  tempTree,
  unreadableLink,
  validTree,
} from "./helpers.ts";
import { committedPackageJson } from "../../test/helpers/lock.ts";
import { BAD_SHAS } from "../../test/helpers/workflow.ts";
import { gitWrapper } from "../../test/helpers/git-wrapper.ts";

// Tests here start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

const REPO = join(import.meta.dirname, "..", "..");
const wrapperDirs: string[] = [];
afterAll(() => {
  for (const d of wrapperDirs) rmSync(d, { recursive: true, force: true });
});

const IDENTITY = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
};

describe("attribution", () => {
  it("[DATA-004] generates ATTRIBUTION.md from source attribution and trademark notices", () => {
    const root = tempRoot(validTree());
    const md = generateAttribution(root);
    expect(md).toContain(
      "- Demo Source © 2026 Example Publisher, Author: A. Writer",
    );
    expect(md).toContain("Demo is a trademark of Example Publisher.");
    expect(md).toContain(
      "ORC License located at the Library of Congress at TX 9-307-067",
    );
  });

  it("[DATA-004] a source whose source.yaml is broken or missing is left out, not crashed on", () => {
    const root = tempRoot({
      ...validTree(),
      "other/source.yaml": "title: [\n",
      "other/2026-01-01/release.yaml":
        'sourceId: other\nreleaseDate: "2026-01-01"\n',
    });
    const md = generateAttribution(root);
    expect(md).toContain(
      "- Demo Source © 2026 Example Publisher, Author: A. Writer",
    );
    expect(md).not.toContain("missing attribution");
  });

  const CREDIT = "- Demo Source © 2026 Example Publisher, Author: A. Writer";
  const count = (text: string, part: string): number =>
    text.split(part).length - 1;

  it("[DATA-004] sources with one attribution print it once, with each errata and FAQ beneath", () => {
    const amending = (id: string, title: string, kind: string, link = "") =>
      SOURCE_OF(id, kind, { amends: "demo" }).replace(
        "title: Demo Source",
        `title: ${title}`,
      ) + link;
    const root = tempRoot({
      ...validTree(),
      "a-errata/source.yaml": amending(
        "a-errata",
        "Demo Errata",
        "SOURCE_KIND_ERRATA",
        "homepageUrl: https://example.com/errata\n",
      ),
      "a-errata/2026-02-01/release.yaml": RELEASE_OF("a-errata", "2026-02-01"),
      "a-errata/2026-03-01/release.yaml": RELEASE_OF("a-errata", "2026-03-01"),
      "demo-faq/source.yaml": amending(
        "demo-faq",
        "Demo FAQ",
        "SOURCE_KIND_FAQ",
      ),
      "demo-faq/2026-04-01/release.yaml": RELEASE_OF("demo-faq", "2026-04-01"),
      "demo-late/source.yaml": amending(
        "demo-late",
        "Demo Late",
        "SOURCE_KIND_FAQ",
      ),
      "extra/source.yaml": SOURCE_OF("extra").replace(
        "title: Demo Source",
        "title: Same Credit",
      ),
      "other/source.yaml": SOURCE_OF("other").replace("A. Writer", "B. Writer"),
    });
    const md = generateAttribution(root);
    expect(md).toContain(
      [
        CREDIT,
        "  - Demo Errata (2026-02-01, 2026-03-01): <https://example.com/errata>",
        "  - Demo FAQ (2026-04-01)",
        "  - Demo Late",
        "- Demo Source © 2026 Example Publisher, Author: B. Writer",
        "",
      ].join("\n"),
    );
    expect(count(md, "A. Writer")).toBe(1);
    expect(md).not.toContain("Same Credit");
  });

  it("[DATA-004] prints the credit and the trademark notice of each `reprints` entry once", () => {
    const reprint = (id: string, credit: string, notice: string): string =>
      `  - { id: ${id}, title: Old Tome, printing: First, attribution: "${credit}", trademarkNotice: "${notice}" }\n`;
    const own = "Demo Source © 2026 Example Publisher, Author: A. Writer";
    const tome = reprint("tome", "Old Tome © 2020, Author: C.", "Tome mark.");
    const root = tempRoot({
      ...validTree(),
      "demo/source.yaml": `${SOURCE}reprints:\n${tome}`,
      "zeta/source.yaml": `${SOURCE_OF("zeta")}reprints:\n${tome}${reprint("demo", own, "Demo is a trademark of Example Publisher.")}`,
    });
    const md = generateAttribution(root);
    expect(md).toContain(`${CREDIT}\n- Old Tome © 2020, Author: C.\n\n`);
    expect(count(md, "Old Tome ©")).toBe(1);
    expect(count(md, "A. Writer")).toBe(1);
    expect(md).toContain(
      "Demo is a trademark of Example Publisher.\n\nTome mark.\n",
    );
    expect(count(md, "Tome mark.")).toBe(1);
    expect(count(md, "is a trademark of")).toBe(1);
  });

  it("[DATA-004] detects a stale ATTRIBUTION.md", () => {
    const root = tempRoot(validTree());
    const file = join(tempTree({}), "ATTRIBUTION.md");
    writeFileSync(file, generateAttribution(root));
    expect(isAttributionCurrent(root, file)).toBe(true);
    writeFileSync(
      join(root, "demo/source.yaml"),
      SOURCE.replace("Author: A. Writer", "Author: B. Writer"),
    );
    expect(isAttributionCurrent(root, file)).toBe(false);
  });

  /** A copy of the tools next to fixture sources: the CLI reads sources/ and ATTRIBUTION.md beside tools/. */
  function toolsRepo(): string {
    const repo = tempTree({});
    cpSync(join(REPO, "tools"), join(repo, "tools"), {
      recursive: true,
      filter: (src) => !src.includes("node_modules"),
    });
    cpSync(join(REPO, "scripts"), join(repo, "scripts"), { recursive: true });
    cpSync(join(REPO, "guard-git"), join(repo, "guard-git"), {
      recursive: true,
      filter: (src) => !src.includes("node_modules"),
    });
    writeFileSync(join(repo, "package.json"), committedPackageJson(REPO));
    symlinkSync(join(REPO, "node_modules"), join(repo, "node_modules"));
    cpSync(tempRoot(validTree()), join(repo, "sources"), { recursive: true });
    return repo;
  }

  it.skipIf(asRoot)(
    "[DATA-021] attribution prints an error it didn't expect through errorForLog and exits 1",
    () => {
      // Kills dropping main's catch: Bun's own report prints the path's line break and `::error::` as they are.
      const repo = toolsRepo();
      writeFileSync(join(repo, "ATTRIBUTION.md"), "");
      unreadableLink(join(repo, "sources"));
      const r = spawnSync(
        process.execPath,
        ["--no-env-file", "tools/attribution.ts", "--check"],
        { cwd: repo, encoding: "utf8", env: testEnv() },
      );
      expect(r).toMatchObject({ status: 1, stdout: "" });
      expect(r.stderr).toMatch(
        wording(
          'attribution: "',
          `'${quoted(join(realpathSync(repo), "sources", HOSTILE_NAME))}'"`,
        ),
      );
    },
  );

  it("[DATA-004] attribution --check passes on a current ATTRIBUTION.md and fails on a stale one", () => {
    const repo = toolsRepo();
    writeFileSync(
      join(repo, "ATTRIBUTION.md"),
      generateAttribution(join(repo, "sources")),
    );
    const check = () =>
      spawnSync(
        process.execPath,
        ["--no-env-file", "tools/attribution.ts", "--check"],
        { cwd: repo, encoding: "utf8", env: testEnv() },
      );
    expect(check()).toMatchObject({
      status: 0,
      stdout: "attribution: ATTRIBUTION.md is up to date\n",
      stderr: "",
    });
    writeFileSync(
      join(repo, "sources", "demo", "source.yaml"),
      SOURCE.replace("Author: A. Writer", "Author: B. Writer"),
    );
    expect(check()).toMatchObject({
      status: 1,
      stdout:
        "ERROR ATTRIBUTION.md is out of date. Run `bun run attribution` and commit the result.\n",
      stderr: "",
    });
  });
});

describe("repository hygiene", () => {
  /** A git repository with the legal notices and `files` tracked. */
  function guarded(files: Record<string, string>): string {
    const dir = tempTree(files);
    for (const f of ["LICENSE", "NOTICE", "LEGAL.md"])
      copyFileSync(join(REPO, f), join(dir, f));
    execFileSync("git", ["init", "-q"], { cwd: dir, env: testEnv() });
    // Ignore the user's global excludes so a forbidden file is really tracked.
    execFileSync("git", ["-c", "core.excludesFile=/dev/null", "add", "-A"], {
      cwd: dir,
      env: testEnv(),
    });
    return dir;
  }

  it("[DATA-006] repo-guard passes on a repository with only allowed files", () => {
    const dir = guarded({ "sources/a.yaml": "x" });
    const res = spawnSync(
      process.execPath,
      ["--no-env-file", join(REPO, "scripts/repo-guard.mjs")],
      { cwd: dir, encoding: "utf8", env: testEnv() },
    );
    expect(res).toMatchObject({
      status: 0,
      stdout: "repo-guard: ok\n",
      stderr: "",
    });
  });

  it.each(["book.pdf", "raw/extract.txt"])(
    "[DATA-006] repo-guard fails when %s is tracked",
    (bad) => {
      const dir = guarded({ [bad]: "x" });
      const res = spawnSync(
        process.execPath,
        ["--no-env-file", join(REPO, "scripts/repo-guard.mjs")],
        { cwd: dir, encoding: "utf8", env: testEnv() },
      );
      expect(res).toMatchObject({
        status: 1,
        stdout: `ERROR forbidden file is tracked: ${JSON.stringify(bad)}\n`,
        stderr: "",
      });
    },
  );

  /** A git repository (no legal notices) with `files` written and `staged` staged, ignoring PDFs and raw/ as this repository does. */
  function staging(files: Record<string, string>, ...staged: string[]): string {
    const dir = tempTree({ ".gitignore": "*.pdf\nraw/\n", ...files });
    execFileSync("git", ["init", "-q"], { cwd: dir, env: testEnv() });
    if (staged.length)
      execFileSync("git", ["add", "-f", "--", ...staged], {
        cwd: dir,
        env: testEnv(),
      });
    return dir;
  }
  const staged = (cwd: string) =>
    spawnSync(
      process.execPath,
      ["--no-env-file", join(REPO, "scripts/repo-guard.mjs"), "--staged"],
      { cwd, encoding: "utf8", env: testEnv() },
    );

  it("[DATA-035] repo-guard --staged passes with only allowed files staged, and runs no legal checks", () => {
    // Kills running the legal checks in --staged mode: the repository has no LICENSE, NOTICE or LEGAL.md.
    const dir = staging(
      { "notes.txt": "x", "raw.txt": "x", "a/rawx/b.txt": "x" },
      "notes.txt",
      "raw.txt",
      "a/rawx/b.txt",
    );
    expect(staged(dir)).toMatchObject({
      status: 0,
      stdout: "repo-guard: ok\n",
      stderr: "",
    });
  });

  it("[DATA-035] repo-guard --staged fails on each staged PDF or raw/ path, printed escaped", () => {
    // Kills checking the tracked files instead of the staged ones (nothing is committed) and printing paths raw.
    const pdf = `${HOSTILE_NAME}.PDF`;
    const dir = staging(
      { [pdf]: "x", "raw/x.json": "x", "a/raw/y.txt": "x", "notes.txt": "x" },
      pdf,
      "raw/x.json",
      "a/raw/y.txt",
      "notes.txt",
    );
    const out = ["a/raw/y.txt", "raw/x.json", pdf]
      .sort()
      .map((f) => `ERROR forbidden file is staged: ${escapeForLog(f)}\n`)
      .join("");
    expect(staged(dir)).toMatchObject({ status: 1, stdout: out, stderr: "" });
  });

  it("[DATA-035] repo-guard --staged checks a file renamed or copied into a forbidden path", () => {
    // Kills leaving R out of --diff-filter: git lists a rename under its new path only with R.
    const dir = staging({ "notes.txt": "same text\n".repeat(20) }, "notes.txt");
    execFileSync(
      "git",
      [
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.com",
        "commit",
        "-q",
        "-m",
        "x",
      ],
      { cwd: dir, env: testEnv() },
    );
    execFileSync("git", ["mv", "notes.txt", "book.pdf"], {
      cwd: dir,
      env: testEnv(),
    });
    expect(staged(dir)).toMatchObject({
      status: 1,
      stdout: `ERROR forbidden file is staged: "book.pdf"\n`,
      stderr: "",
    });
    const copies = spawnSync(
      process.execPath,
      ["--no-env-file", join(REPO, "scripts/repo-guard.mjs"), "--staged"],
      {
        cwd: dir,
        encoding: "utf8",
        env: testEnv({
          GIT_CONFIG_COUNT: "1",
          GIT_CONFIG_KEY_0: "diff.renames",
          GIT_CONFIG_VALUE_0: "copies",
        }),
      },
    );
    expect(copies).toMatchObject({
      status: 1,
      stdout: `ERROR forbidden file is staged: "book.pdf"\n`,
      stderr: "",
    });
  });

  it("[DATA-035] repo-guard --staged ignores a deleted forbidden path", () => {
    // Kills dropping --diff-filter: removing a tracked PDF is the fix, so it must not block the commit.
    const dir = staging({ "old.pdf": "x" }, "old.pdf");
    execFileSync(
      "git",
      [
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.com",
        "commit",
        "-q",
        "-m",
        "x",
      ],
      { cwd: dir, env: testEnv() },
    );
    execFileSync("git", ["rm", "-q", "--cached", "old.pdf"], {
      cwd: dir,
      env: testEnv(),
    });
    expect(staged(dir)).toMatchObject({
      status: 0,
      stdout: "repo-guard: ok\n",
      stderr: "",
    });
  });

  it("[DATA-035] repo-guard --staged fails when git fails, with git's output escaped", () => {
    // Kills treating a failed git diff as nothing staged.
    const res = staged(tempTree({ "a.txt": "x" }));
    expect(res).toMatchObject({ status: 1, stdout: "" });
    // git's usage text (the run-dependent part) precedes the failure line.
    const lines = res.stderr.split("\n").filter(Boolean);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(wording('repo-guard: "', '"', { line: false }));
    // The exit code is git's own.
    expect(lines[1]).toMatch(
      /^repo-guard: git diff --cached failed: "exit [1-9]\d*"$/,
    );
  });

  it("[DATA-035] repo-guard --staged checks raw/ in any case", () => {
    // Kills matching raw/ case-sensitively.
    const dir = staging(
      { "d/RAW/out.txt": "x", "Raw/a.txt": "x" },
      "d/RAW/out.txt",
      "Raw/a.txt",
    );
    const out = ["Raw/a.txt", "d/RAW/out.txt"]
      .map((f) => `ERROR forbidden file is staged: ${JSON.stringify(f)}\n`)
      .join("");
    expect(staged(dir)).toMatchObject({ status: 1, stdout: out, stderr: "" });
  });

  /** A repository whose commits are made by `steps`, without hooks; returns each commit's SHA by name. */
  function history(steps: [string, string][]): {
    dir: string;
    sha: Record<string, string>;
  } {
    const dir = tempTree({});
    execFileSync("git", ["init", "-q", "-b", "main"], {
      cwd: dir,
      env: testEnv(),
    });
    const sha: Record<string, string> = {};
    for (const [name, script] of steps) {
      execFileSync(
        "sh",
        ["-c", `${script} && git commit -q --allow-empty -m ${name}`],
        { cwd: dir, env: testEnv(IDENTITY) },
      );
      sha[name] = execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: dir,
        env: testEnv(),
        encoding: "utf8",
      }).trim();
    }
    return { dir, sha };
  }
  const commits = (cwd: string, ...args: string[]) =>
    spawnSync(
      process.execPath,
      [
        "--no-env-file",
        join(REPO, "scripts/repo-guard.mjs"),
        "--commits",
        ...args,
      ],
      { cwd, encoding: "utf8", env: testEnv() },
    );
  const inCommit = (sha: string | undefined, f: string) =>
    `ERROR forbidden file in commit ${sha}: ${escapeForLog(f)}\n`;

  it("[DATA-006] repo-guard --commits finds a PDF added in one commit and deleted in the next", () => {
    // Kills checking only the tip's tree, and dropping --diff-filter (the deletion would be reported too).
    const { dir, sha } = history([
      ["a", "echo x > notes.txt && git add notes.txt"],
      ["b", "echo x > book.pdf && git add -f book.pdf"],
      ["c", "git rm -q book.pdf"],
    ]);
    expect(commits(dir, sha["c"]!)).toMatchObject({
      status: 1,
      stdout: inCommit(sha["b"], "book.pdf"),
      stderr: "",
    });
    expect(commits(dir, `${sha["a"]}..${sha["c"]}`)).toMatchObject({
      status: 1,
      stdout: inCommit(sha["b"], "book.pdf"),
      stderr: "",
    });
    expect(commits(dir, `${sha["b"]}..${sha["c"]}`)).toMatchObject({
      status: 0,
      stdout: "repo-guard: ok\n",
      stderr: "",
    });
  });

  it("[DATA-006] repo-guard --commits checks the root commit and paths in subdirectories, printed escaped", () => {
    // Kills dropping --root (the root commit would list nothing), dropping -r (only `sub` would be listed) and printing paths raw.
    const pdf = `${HOSTILE_NAME}.PdF`;
    const { dir, sha } = history([
      [
        "a",
        `mkdir -p sub/RAW && echo x > sub/RAW/y.json && echo x > '${pdf}' && git add -f .`,
      ],
    ]);
    expect(commits(dir, sha["a"]!)).toMatchObject({
      status: 1,
      stdout: inCommit(sha["a"], "sub/RAW/y.json") + inCommit(sha["a"], pdf),
      stderr: "",
    });
  });

  it("[DATA-006] repo-guard --commits checks what a merge commit adds against each parent", () => {
    // Kills dropping -m: without it, diff-tree lists nothing for a merge.
    const { dir, sha } = history([
      ["a", "echo x > a.txt && git add a.txt"],
      ["side", "git checkout -q -b side && echo x > b.txt && git add b.txt"],
      ["main", "git checkout -q main && echo x > c.txt && git add c.txt"],
      [
        "merge",
        "git merge -q --no-commit side; echo x > m.pdf && git add -f m.pdf",
      ],
    ]);
    expect(
      commits(dir, sha["merge"]!, "--not", sha["side"]!, sha["main"]!),
    ).toMatchObject({
      status: 1,
      stdout: inCommit(sha["merge"], "m.pdf"),
      stderr: "",
    });
  });

  it("[DATA-006] repo-guard --commits leaves out commits on a branch or a tag", () => {
    // Kills dropping the revisions after the first: the reference-transaction hook passes --not --branches.
    const { dir, sha } = history([
      ["a", "echo x > a.pdf && git add -f a.pdf"],
      ["b", "echo x > b.txt && git add b.txt"],
    ]);
    execFileSync("git", ["tag", "t", sha["a"]!], { cwd: dir, env: testEnv() });
    expect(commits(dir, sha["b"]!, "--not", "--tags")).toMatchObject({
      status: 0,
      stdout: "repo-guard: ok\n",
      stderr: "",
    });
    expect(commits(dir, sha["b"]!, "--not", "--branches")).toMatchObject({
      status: 0,
      stdout: "repo-guard: ok\n",
      stderr: "",
    });
  });

  it("[DATA-006] repo-guard --commits ignores replace refs", () => {
    // `git replace b a` would make rev-list and diff-tree read a in b's place; kills honouring refs/replace.
    const { dir, sha } = history([
      ["a", "echo x > a.txt && git add a.txt"],
      ["b", "echo x > b.pdf && git add -f b.pdf"],
    ]);
    execFileSync("git", ["replace", sha["b"]!, sha["a"]!], {
      cwd: dir,
      env: testEnv(),
    });
    expect(commits(dir, sha["b"]!)).toMatchObject({
      status: 1,
      stdout: inCommit(sha["b"], "b.pdf"),
      stderr: "",
    });
  });

  it("[RELEASE-014] gives each git call exactly PATH, HOME, the GIT_DIR, GIT_INDEX_FILE and GIT_WORK_TREE it was given, and GIT_NO_REPLACE_OBJECTS", () => {
    // Kills passing git the whole environment: SECRET and the test's git configuration variables must not reach it.
    const dir = staging({ "notes.txt": "x" }, "notes.txt");
    const w = gitWrapper(wrapperDirs);
    const guard = (
      cwd: string,
      args: string[],
      extra: Record<string, string> = {},
    ) =>
      spawnSync(
        process.execPath,
        ["--no-env-file", join(REPO, "scripts/repo-guard.mjs"), ...args],
        {
          cwd,
          encoding: "utf8",
          env: testEnv({
            PATH: w.path,
            HOME: tempTree({}),
            SECRET: "s",
            ...extra,
          }),
        },
      );
    const hook = {
      GIT_DIR: join(dir, ".git"),
      GIT_INDEX_FILE: join(dir, ".git/index"),
      GIT_WORK_TREE: dir,
    };
    expect(guard(tempTree({}), ["--staged"], hook)).toMatchObject({
      status: 0,
      stdout: "repo-guard: ok\n",
      stderr: "",
    });
    const withHook = w.calls();
    expect(withHook.length).toBeGreaterThan(0);
    expect(withHook.map((c) => c.env)).toEqual(
      withHook.map(() => [
        "GIT_DIR",
        "GIT_INDEX_FILE",
        "GIT_NO_REPLACE_OBJECTS",
        "GIT_WORK_TREE",
        "HOME",
        "PATH",
      ]),
    );
    expect(guard(dir, ["--staged"])).toMatchObject({
      status: 0,
      stdout: "repo-guard: ok\n",
      stderr: "",
    });
    const { dir: repo, sha } = history([
      ["b", "echo x > notes.txt && git add notes.txt"],
    ]);
    expect(guard(repo, ["--commits", sha["b"]!])).toMatchObject({
      status: 0,
      stdout: "repo-guard: ok\n",
      stderr: "",
    });
    const plain = w.calls().slice(withHook.length);
    expect(plain.map((c) => c.argv[0])).toEqual(
      expect.arrayContaining(["diff", "rev-list"]),
    );
    expect(plain.map((c) => c.env)).toEqual(
      plain.map(() => ["GIT_NO_REPLACE_OBJECTS", "HOME", "PATH"]),
    );
  });

  it.each<[string, string[]]>([
    ["no commit", []],
    ["only options", ["--not", "--branches"]],
    ["a branch name", ["main"]],
    ["HEAD", ["HEAD"]],
    ["another option", ["--all"]],
    ["a symmetric range", [`${"a".repeat(40)}...${"b".repeat(40)}`]],
    ["a short range", ["abc..def"]],
    ...BAD_SHAS.map(([name, value]): [string, string[]] => [name, [value]]),
    ...BAD_SHAS.map(([name, value]): [string, string[]] => [
      `${name} in a range`,
      [`${"a".repeat(40)}..${value}`],
    ]),
  ])(
    "[DATA-006] repo-guard --commits refuses %s, printed escaped",
    (_name, args) => {
      // Kills passing an unchecked argument to git rev-list, where it could be an option or a ref.
      const { dir } = history([["a", "true"]]);
      const res = commits(dir, ...args);
      expect(res.status).toBe(1);
      expect(res.stdout).toBe("");
      const bad = args.find(
        (a) => !["--not", "--branches", "--tags"].includes(a),
      );
      expect(res.stderr).toBe(
        bad === undefined
          ? "repo-guard: --commits needs a commit\n"
          : `repo-guard: --commits takes full SHAs, A..B of full SHAs, --not, --branches and --tags, not ${escapeForLog(bad)}\n`,
      );
    },
  );

  it("[DATA-006] repo-guard --commits fails when git fails", () => {
    // Kills treating a failed rev-list as no commits.
    const { dir } = history([["a", "true"]]);
    const res = commits(dir, "a".repeat(40));
    expect(res).toMatchObject({ status: 1, stdout: "" });
    const lines = res.stderr.split("\n").filter(Boolean);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(wording('repo-guard: "', '"', { line: false }));
    // The exit code is git's own.
    expect(lines[1]).toMatch(
      /^repo-guard: git rev-list failed: "exit [1-9]\d*"$/,
    );
  });

  it("[DATA-035] repo-guard refuses an argument it doesn't know, printed escaped", () => {
    const res = spawnSync(
      process.execPath,
      [
        "--no-env-file",
        join(REPO, "scripts/repo-guard.mjs"),
        "--stage\n::error::x",
      ],
      { cwd: staging({}), encoding: "utf8", env: testEnv() },
    );
    expect(res).toMatchObject({
      status: 1,
      stdout: "",
      stderr: `repo-guard: unknown argument ${escapeForLog("--stage\n::error::x")}\n`,
    });
  });
});
