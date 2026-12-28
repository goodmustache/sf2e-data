// SPDX-License-Identifier: Apache-2.0
// `wf land` (GUARD-043) on a temporary repository with a stub `gh`.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { testEnv } from "./helpers/env.ts";
import { root } from "./helpers/repo.ts";
import { removeTempDirs, tempDir } from "./helpers/temp.ts";

vi.setConfig({ testTimeout: 30_000 });

afterAll(removeTempDirs);

/** Answers each call from the first rule whose `match` is in the arguments, taking its replies in turn. */
const GH = `import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const dir = import.meta.dirname;
const key = process.argv.slice(2).join(" ");
appendFileSync(join(dir, "calls"), JSON.stringify(process.argv.slice(2)) + "\\n");
const rules = JSON.parse(readFileSync(join(dir, "rules.json"), "utf8"));
const rule = rules.find((r) => key.includes(r.match));
if (rule === undefined) process.exit(99);
const reply = rule.replies.length > 1 ? rule.replies.shift() : rule.replies[0];
writeFileSync(join(dir, "rules.json"), JSON.stringify(rules));
const hang = join(dir, "hang");
const count = readFileSync(join(dir, "calls"), "utf8").trim().split("\\n").length;
if (existsSync(hang) && count === Number(readFileSync(hang, "utf8")))
  await new Promise((done) => setTimeout(done, 15_000));
process.stdout.write(reply.stdout ?? "");
process.stderr.write(reply.stderr ?? "");
process.exitCode = reply.code ?? 0;
`;

interface Reply {
  stdout?: string;
  stderr?: string;
  code?: number;
}

const json = (value: unknown, code = 0): Reply => ({
  stdout: JSON.stringify(value),
  code,
});

const BODY =
  "## Summary\r\n\r\nx\r\n\r\n## Extended merge description\r\n\r\n```text\r\nDon't break $HOME `quotes`\r\n\r\nThe body.\r\n\r\nCloses #1.\r\n```\r\n";

const check = (name: string, bucket: string) => ({
  name,
  bucket,
  link: `https://github.com/o/r/actions/runs/1/job/2`,
});

interface Options {
  checks?: Reply[];
  pr?: Partial<Record<string, unknown>>[];
  rules?: Reply;
  alerts?: Reply;
  compare?: Reply;
  commits?: Reply;
  branch?: string;
  /** A tag to set on the local HEAD. */
  tag?: string;
  /** The number of the GitHub call, from 1, that answers only after 15 s, with every long time limit cut to 2 s. */
  hang?: number;
}

function land(options: Options = {}, args: string[] = ["7"]) {
  const dir = tempDir("wf-land-");
  const work = join(dir, "work");
  const stub = join(dir, "stub");
  mkdirSync(stub);
  mkdirSync(work);
  writeFileSync(join(stub, "gh.mjs"), GH);
  writeFileSync(
    join(stub, "gh"),
    '#!/bin/sh\nexec bun --no-env-file "$(dirname "$0")/gh.mjs" "$@"\n',
  );
  chmodSync(join(stub, "gh"), 0o755);
  const env = testEnv({
    PATH: `${stub}${delimiter}${process.env["PATH"]}`,
    HOME: dir,
    TMPDIR: dir,
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
  });
  const git = (...a: string[]): string =>
    execFileSync("git", a, { cwd: work, env, encoding: "utf8" }).trim();
  git("init", "-q", "-b", options.branch ?? "other");
  git("commit", "-q", "--no-gpg-sign", "--allow-empty", "-m", "x");
  if (options.tag !== undefined) git("tag", "--no-sign", options.tag);
  const head = git("rev-parse", "HEAD");
  const pr = (override: Partial<Record<string, unknown>>) =>
    json({
      number: 7,
      state: "OPEN",
      isDraft: false,
      body: BODY,
      headRefName: "feat",
      headRefOid: head,
      baseRefName: "main",
      isCrossRepository: false,
      ...override,
    });
  const rules = [
    { match: "repo view", replies: [json({ nameWithOwner: "o/r" })] },
    { match: "pr view", replies: (options.pr ?? [{}]).map(pr) },
    {
      match: "pr checks",
      replies: options.checks ?? [
        json([check("check", "pass"), check("test", "skipping")]),
      ],
    },
    {
      match: "rules/branches/main",
      replies: [
        options.rules ??
          json([
            { type: "deletion" },
            {
              type: "required_status_checks",
              parameters: {
                required_status_checks: [
                  { context: "check" },
                  { context: "test" },
                ],
              },
            },
          ]),
      ],
    },
    { match: "code-scanning/alerts", replies: [options.alerts ?? json([])] },
    {
      match: "/compare/",
      replies: [options.compare ?? json({ behind_by: 0, total_commits: 2 })],
    },
    {
      match: "pulls/7/commits",
      replies: [
        options.commits ??
          json([
            [
              {
                sha: "a".repeat(40),
                commit: { verification: { verified: true } },
              },
              { sha: head, commit: { verification: { verified: true } } },
            ],
          ]),
      ],
    },
  ];
  writeFileSync(join(stub, "rules.json"), JSON.stringify(rules));
  const preload: string[] = [];
  if (options.hang !== undefined) {
    writeFileSync(join(stub, "hang"), String(options.hang));
    writeFileSync(
      join(stub, "short-limits.mjs"),
      `const real = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...rest) => real(fn, ms >= 10_000 ? 2000 : ms, ...rest);
`,
    );
    preload.push("--preload", join(stub, "short-limits.mjs"));
  }
  const result = spawnSync(
    "bun",
    [
      "--no-env-file",
      ...preload,
      join(root, "wf.mjs"),
      "land",
      ...args,
      "--interval",
      "0.05",
    ],
    { cwd: work, env, encoding: "utf8", timeout: 20_000 },
  );
  const calls = (): string[][] =>
    readFileSync(join(stub, "calls"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as string[]);
  return { ...result, head, calls };
}

const failed = (r: ReturnType<typeof land>, reason: string) => {
  expect(r.status).toBe(1);
  expect(r.stderr).toContain(reason);
  expect(r.stdout).not.toContain("gh pr merge");
};

describe("wf land arguments [GUARD-043]", () => {
  it("[GUARD-043] prints the usage and exits 2", () => {
    for (const args of [
      [],
      ["x"],
      ["7", "8"],
      ["7", "--timeout", "0"],
      ["7", "--timeout", "x"],
      ["7", "--timeout", "Infinity"],
      ["7", "--nope"],
    ]) {
      const r = land({}, args);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("usage: wf land");
    }
  });
});

describe("wf land [GUARD-043]", () => {
  it("[GUARD-043] gives every GitHub call a time limit", () => {
    const calls = land().calls().length;
    expect(calls).toBeGreaterThan(5);
    for (let hang = 1; hang <= calls; hang++) {
      const r = land({ hang });
      const which = `call ${hang}: ${r.calls().at(-1)?.join(" ")}`;
      expect(r.status, which).toBe(1);
      expect(r.stderr, which).toMatch(/SIGKILL|exit null/);
    }
  }, 120_000);

  it("[GUARD-043] writes the body and prints the merge command, quoted, without merging", () => {
    const r = land();
    expect({ status: r.status, stderr: r.stderr }).toEqual({
      status: 0,
      stderr: "",
    });
    const command = r.stdout
      .split("\n")
      .find((l) => l.startsWith("gh pr merge"));
    const file = /--body-file (\S+)$/.exec(command ?? "")?.[1] ?? "";
    expect(command).toBe(
      `gh pr merge 7 -R o/r --merge --match-head-commit ${r.head} --subject 'Don'\\''t break $HOME \`quotes\` (#7)' --body-file ${file}`,
    );
    expect(readFileSync(file, "utf8")).toBe("The body.\n\nCloses #1.\n");
    expect(r.calls().filter((c) => c.includes("merge"))).toEqual([]);
    expect(r.calls().flat()).toContain(
      "repos/o/r/code-scanning/alerts?ref=refs/pull/7/merge&state=open&per_page=100",
    );
  });

  it("[GUARD-043] waits for pending checks and for checks not yet reported", () => {
    const r = land({
      checks: [
        { stderr: "no checks reported on the 'feat' branch", code: 1 },
        json([check("check", "pending")], 8),
        json([check("check", "pass"), check("test", "pending")], 8),
        json([check("check", "pass"), check("test", "pass")]),
      ],
    });
    expect(r.status).toBe(0);
    expect(r.calls().filter((c) => c[1] === "checks")).toHaveLength(4);
  });

  it("[GUARD-043] fails on a red check", () => {
    for (const bucket of ["fail", "cancel"])
      failed(
        land({
          checks: [json([check("check", "pending"), check("test", bucket)], 1)],
        }),
        '"test"',
      );
  });

  it("[GUARD-043] fails when a check is still pending or missing at the timeout", () => {
    failed(
      land({ checks: [json([check("check", "pending")], 8)] }, [
        "7",
        "--timeout",
        "0.01",
      ]),
      "timed out",
    );
    failed(
      land({ checks: [json([check("check", "pass")])] }, [
        "7",
        "--timeout",
        "0.01",
      ]),
      'missing "test"',
    );
    failed(
      land(
        {
          checks: [{ stderr: "no checks reported on the branch", code: 1 }],
          rules: json([]),
        },
        ["7", "--timeout", "0.01"],
      ),
      "no checks",
    );
  });

  it("[GUARD-043] fails when a query fails", () => {
    const broken = { stderr: "HTTP 404", code: 1 };
    failed(land({ checks: [broken] }), "HTTP 404");
    failed(land({ rules: broken }), "HTTP 404");
    failed(land({ alerts: broken }), "HTTP 404");
    failed(land({ alerts: json({ message: "no analysis" }) }), "alerts");
    failed(land({ compare: broken }), "HTTP 404");
    failed(land({ commits: broken }), "HTTP 404");
  });

  it("[GUARD-043] fails on an open CodeQL alert", () => {
    failed(
      land({
        alerts: json([
          {
            number: 3,
            rule: { id: "js/x" },
            most_recent_instance: { location: { path: "a\n::error::b" } },
          },
        ]),
      }),
      '1 open CodeQL alert: #3 "js/x" "a\\n::error::b"',
    );
  });

  it("[GUARD-043] fails on a head behind main or an unverified commit", () => {
    failed(
      land({ compare: json({ behind_by: 1, total_commits: 2 }) }),
      "behind main",
    );
    failed(
      land({
        commits: json([
          [
            {
              sha: "a".repeat(40),
              commit: { verification: { verified: false } },
            },
            {
              sha: "b".repeat(40),
              commit: { verification: { verified: true } },
            },
          ],
        ]),
      }),
      "not verified as signed: aaaaaaaaaaaa",
    );
    failed(
      land({ compare: json({ behind_by: 0, total_commits: 300 }) }),
      "300",
    );
  });

  it("[GUARD-043] fails on a pull request that is not open against main", () => {
    failed(land({ pr: [{ state: "MERGED" }] }), "MERGED");
    failed(land({ pr: [{ isDraft: true }] }), "draft");
    failed(land({ pr: [{ baseRefName: "dev" }] }), "main");
    failed(land({ pr: [{}, { headRefOid: "c".repeat(40) }] }), "moved");
  });

  const dependabot = {
    author: { login: "app/dependabot", is_bot: true },
    title: "Bump x from 1 to 2",
    body: "Bumps x.",
  };

  it("[GUARD-043] needs no merge description from Dependabot, and writes an empty body", () => {
    const r = land({ pr: [dependabot] });
    expect({ status: r.status, stderr: r.stderr }).toEqual({
      status: 0,
      stderr: "",
    });
    const command = r.stdout
      .split("\n")
      .find((l) => l.startsWith("gh pr merge"));
    expect(command).toContain("--subject 'Bump x from 1 to 2 (#7)'");
    const file = /--body-file (\S+)$/.exec(command ?? "")?.[1] ?? "";
    expect(readFileSync(file, "utf8")).toBe("");
    expect(
      r
        .calls()
        .find((c) => c[1] === "view" && c[0] === "pr")
        ?.at(-1),
    ).toContain("author");
  });

  it("[GUARD-043] asks everything else of a Dependabot pull request", () => {
    failed(
      land({
        pr: [dependabot],
        alerts: json([{ number: 3, rule: { id: "js/x" } }]),
      }),
      "CodeQL",
    );
    failed(
      land({
        pr: [dependabot],
        commits: json([
          [{ sha: "a".repeat(40), commit: { verification: {} } }],
        ]),
      }),
      "not verified",
    );
    failed(
      land({ pr: [{ ...dependabot, title: "Bump \u001b x" }] }),
      "control character",
    );
  });

  it("[GUARD-043] takes Dependabot from the author only", () => {
    failed(
      land({
        pr: [
          {
            ...dependabot,
            author: { login: "dependabot", is_bot: false },
            headRefName: "dependabot/npm/x",
          },
        ],
      }),
      "Extended merge description",
    );
  });

  it("[GUARD-043] compares the local HEAD only on the pull request's branch", () => {
    const oid = { headRefOid: "c".repeat(40) };
    failed(land({ branch: "feat", pr: [oid] }), "local HEAD");
    const same = land({ branch: "feat" });
    expect(same.stdout).toContain("local HEAD: matches");
    expect(land().stdout).toContain("local HEAD: not compared");
  });

  it("[GUARD-043] compares the local HEAD also when a tag has the branch's name", () => {
    failed(
      land({
        branch: "feat",
        tag: "feat",
        pr: [{ headRefOid: "c".repeat(40) }],
      }),
      "local HEAD",
    );
  });

  it("[GUARD-043] refuses a body without a usable merge description", () => {
    failed(land({ pr: [{ body: "x" }] }), "Extended merge description");
    failed(
      land({
        pr: [
          {
            body: "## Extended merge description\n```\nA \u001b[2K subject\n```\n",
          },
        ],
      }),
      "control character",
    );
  });
});
