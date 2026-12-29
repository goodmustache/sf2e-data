// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/release.md: the structure and wiring of the workflows.
import { testEnv } from "./helpers/env.ts";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  escapeForLog,
  escapeRegExp,
  replaceUntilStable,
} from "../scripts/cli.mjs";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  BAD_SHAS,
  HASH_FILES,
  evaluate,
  interpolate,
  loadWorkflow,
  removeTempDirs,
  root,
  runJob,
  shells,
  tempDir,
  type Job,
  type Need,
  type State,
  type Step,
  type Workflow,
  type BunCall,
} from "./helpers/workflow.js";
import {
  inspectPreload,
  PLANTED_OPTIONS,
  plantBunConfig,
  TSCONFIGS,
} from "./helpers/bun-stub.ts";
import {
  committedLock,
  committedPackageJson,
  installedSchemaVersion,
  lockedSchemaObject,
} from "./helpers/lock.ts";
import { callArgs, lex, splitTop } from "../guard-git/source.mjs";
import { byCode } from "./helpers/sort.ts";
import {
  closing,
  expressionEnd,
  functionHead,
  resolve,
  type Binding,
} from "../guard-git/scope.mjs";
import { cupParagraph } from "./helpers/legal.ts";
import { parse } from "yaml";

const workflow = loadWorkflow("publish.yml");
const ci = loadWorkflow("ci.yml");
const jobs = workflow.jobs;
const PUBLISH = ["publish-delta", "publish-semver"];
const GUARD = "github.ref == 'refs/heads/main'";
const read = (path: string) => readFileSync(join(root, path), "utf8");
const SCHEMA = "goodmustache/sf2e-schema";
/** The installed schema's version. A default semver build installs the pin, so the pin's tag is this version's. */
const INSTALLED = installedSchemaVersion(root);
const PIN = `github:${SCHEMA}#v${INSTALLED}`;
/** The short object name the real lockfile locks, which the pin's tag object starts with. */
const PINNED = lockedSchemaObject(committedLock(root));
/** The pin's annotated tag object, which starts with the lockfile's short name, and the commit it points at. */
const TAG = PINNED + "0".repeat(33);
const PIN_COMMIT = "c".repeat(40);
const UPSTREAMS = '"$RUNNER_TEMP/upstreams.json"';
const upstreamRun = (channel: string) =>
  `bun scripts/upstream.mjs install --channel ${channel} --out ${UPSTREAMS}`;
const ORDER_RUN = `bun scripts/schema-order.mjs check --upstreams ${UPSTREAMS} --rebuild "$REBUILD"`;
const UPSTREAM_ENV = {
  GH_TOKEN: "${{ github.token }}",
  SF2E_SCHEMA_REPO: "${{ vars.SF2E_SCHEMA_REPO }}",
  SF2E_SCHEMA_VERSION: "${{ vars.SF2E_SCHEMA_VERSION }}",
};
const REPO_GUARD = "bun run guard";
const DRIFT = "bun scripts/guard-git-drift.mjs";
const PARALLEL = "bun run --parallel --no-exit-on-error";
const DATA_CHECKS = `${PARALLEL} validate validate:fixtures attribution:check`;
/** What a publish build runs before it builds. */
const CHECKS = ["bun run typecheck", "bun run test", DATA_CHECKS];
/** The package scripts CI's check job runs through `bun run checks`, as `checks` names them. */
const CHECKS_SCRIPT = `${PARALLEL} spec:check release:check lint typecheck validate validate:fixtures attribution:check`;
const committedScripts = () =>
  (
    JSON.parse(committedPackageJson(root)) as {
      scripts: Record<string, string>;
    }
  ).scripts;
const SETUP_BUN = "oven-sh/setup-bun@v2";
const CACHE_WITH = {
  path: "~/.bun/install/cache",
  key: "bun-${{ runner.os }}-${{ hashFiles('bun.lock') }}",
};
/** The step that puts a `node` on PATH that fails, so nothing a job runs can fall back to Node. */
const NO_NODE = `stub=\${RUNNER_TEMP:?}/no-node
mkdir -p "$stub"
printf '#!/bin/sh\\necho "node is not used here" >&2\\nexit 1\\n' > "$stub/node"
chmod +x "$stub/node"
echo "$stub" >> "$GITHUB_PATH"
`;
const BUN = /\bbun\b/;
const allSteps = (wf: Workflow) =>
  Object.values(wf.jobs).flatMap((j) => j.steps);
const isNoNode = (s: Step) => s.name === "No node";
const commitObject = (sha: string) => ({ type: "commit", sha });

const needsOf = (job: Job) =>
  job.needs === undefined ? [] : [job.needs].flat();
const transitive = (name: string): string[] =>
  needsOf(jobs[name]!).flatMap((n) => [n, ...transitive(n)]);
const uses = (job: Job, action: string) =>
  job.steps.filter((s) => s.uses?.startsWith(`${action}@`));
const stepIndex = (job: Job, text: string) => {
  const i = job.steps.findIndex((s) => s.run?.includes(text));
  expect(i, text).toBeGreaterThanOrEqual(0);
  return i;
};

const git = (dir: string, ...args: string[]) => {
  const r = spawnSync(
    "git",
    [
      "-c",
      "commit.gpgsign=false",
      "-c",
      "tag.gpgsign=false",
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.com",
      ...args,
    ],
    { cwd: dir, encoding: "utf8", env: testEnv() },
  );
  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
  return r.stdout.trim();
};
/** A repository with the real scripts. */
function scriptsRepo(): string {
  const dir = tempDir("repo-");
  cpSync(join(root, "scripts"), join(dir, "scripts"), { recursive: true });
  cpSync(join(root, "guard-git"), join(dir, "guard-git"), {
    recursive: true,
    filter: (src) => !src.includes("node_modules"),
  });
  git(dir, "init", "-q");
  return dir;
}

vi.setConfig({ testTimeout: 30_000 });

/** The `if` of the CI jobs that a push to main skips. */
const ON_PR = "github.event_name == 'pull_request'";
afterAll(removeTempDirs);

describe.each([
  ["ci.yml", ci],
  ["publish.yml", workflow],
])("%s turns off Bun's crash reports [RELEASE-007]", (_name, wf) => {
  it("[RELEASE-007] sets DO_NOT_TRACK to 1 for every job at workflow level, and no job sets it", () => {
    expect(wf.env?.["DO_NOT_TRACK"]).toBe("1");
    for (const job of Object.values(wf.jobs)) {
      expect(job.env?.["DO_NOT_TRACK"]).toBeUndefined();
      for (const step of job.steps)
        expect(step.env?.["DO_NOT_TRACK"]).toBeUndefined();
    }
  });
});

describe("YAML files other tools read [RELEASE-004]", () => {
  // GitHub reads YAML as 1.1, where U+0085, U+2028 and U+2029 are line breaks. Requiring printable ASCII rules those out, along with anything else a 1.1 parser could read differently.
  const workflows = readdirSync(join(root, ".github", "workflows")).map((f) =>
    join(".github", "workflows", f),
  );
  it.each(workflows)("[RELEASE-004] %s is printable ASCII", (file) => {
    const lines = readFileSync(join(root, file), "utf8").split("\n");
    const bad = lines.flatMap((line, i) =>
      /[^\t\x20-\x7e]/.test(line) ? [`${i + 1}: ${JSON.stringify(line)}`] : [],
    );
    expect(bad).toEqual([]);
  });
  it("[RELEASE-004] checks every workflow", () => {
    expect(workflows.sort()).toEqual([
      join(".github", "workflows", "ci.yml"),
      join(".github", "workflows", "codeql.yml"),
      join(".github", "workflows", "publish.yml"),
    ]);
  });
});

describe("triggers [RELEASE-004]", () => {
  it("[RELEASE-004] runs on pushes to main, one schedule and manually per channel", () => {
    expect(Object.keys(workflow.on).sort()).toEqual([
      "push",
      "schedule",
      "workflow_dispatch",
    ]);
    expect(workflow.on["push"]).toEqual({ branches: ["main"] });
    const schedule = workflow.on["schedule"] as { cron: string }[];
    expect(schedule).toHaveLength(1);
    expect(schedule[0]!.cron).toMatch(/^([1-9]|[1-5]\d) \*\/6 \* \* \*$/);
    const { inputs } = workflow.on["workflow_dispatch"] as {
      inputs: Record<string, { type: string; options: string[] }>;
    };
    expect(Object.keys(inputs)).toEqual(["channel"]);
    expect(inputs["channel"]).toMatchObject({
      type: "choice",
      options: ["delta", "semver"],
    });
  });

  it("[RELEASE-004] plans delta unless a manual run chose semver", () => {
    expect(jobs["plan-delta"]!.if).toBe(
      `${GUARD} && inputs.channel != 'semver'`,
    );
    expect(jobs["build-delta"]!.if).toBe(
      `${GUARD} && needs.plan-delta.outputs.build == 'true'`,
    );
  });

  it("[RELEASE-002] plans semver only on a push or a manual semver run", () => {
    expect(jobs["plan-semver"]!.if).toBe(
      `${GUARD} && (github.event_name == 'push' || inputs.channel == 'semver')`,
    );
    expect(jobs["build-semver"]!.if).toBe(
      `${GUARD} && (needs.plan-semver.outputs.release == 'true' || needs.plan-semver.outputs.rebuild == 'true')`,
    );
  });

  it("[RELEASE-002] plans semver with the full history, and passes the commit before the push", () => {
    const job = jobs["plan-semver"]!;
    expect(uses(job, "actions/checkout")[0]!.with).toMatchObject({
      "fetch-depth": 0,
    });
    const plan = job.steps.find((s) => s.run?.includes("release.mjs plan"))!;
    expect(plan.env).toEqual({ BEFORE: "${{ github.event.before }}" });
    expect(job.outputs).toEqual(
      Object.fromEntries(
        ["release", "rebuild", "tag"].map((k) => [
          k,
          `\${{ steps.${plan.id}.outputs.${k} }}`,
        ]),
      ),
    );
  });

  it("[RELEASE-002] a rebuild checks out the tag", () => {
    expect(
      uses(jobs["build-semver"]!, "actions/checkout")[0]!.with!["ref"],
    ).toBe(
      "${{ needs.plan-semver.outputs.rebuild == 'true' && format('refs/tags/{0}', needs.plan-semver.outputs.tag) || github.sha }}",
    );
  });
});

describe("publish order [RELEASE-004]", () => {
  it("[RELEASE-004] publish-delta uploads assets before it moves the tag, and prunes after", () => {
    const job = jobs["publish-delta"]!;
    const create = stepIndex(job, "release create delta");
    const upload = stepIndex(job, "release upload delta");
    const move = stepIndex(job, "git/refs/tags/delta");
    const prune = stepIndex(job, "releases/assets/");
    expect(Math.max(create, upload)).toBeLessThan(move);
    expect(move).toBeLessThan(prune);
  });

  it("[RELEASE-005] nothing replaces an uploaded asset", () => {
    expect(read(".github/workflows/publish.yml")).not.toContain("--clobber");
  });

  it("[RELEASE-004] only pruning and the first deploy attempt may fail without failing their job, in either workflow", () => {
    // Kills continue-on-error on any other job or step, losing it on the prune, which must not stop the deploy, and
    // losing it on the first deploy attempt, whose failure the retry handles.
    const tolerant = [workflow, ci].flatMap((wf) =>
      Object.entries(wf.jobs).flatMap(([name, job]) => {
        expect(job, name).not.toHaveProperty("continue-on-error");
        return job.steps
          .filter((s) => "continue-on-error" in s)
          .map((s) => [name, s.name, s["continue-on-error"]]);
      }),
    );
    expect(tolerant).toEqual([
      ["publish-delta", "Prune old assets", true],
      ["deploy", "Deploy", true],
    ]);
  });

  it.each([
    ["publish.yml", "build-delta"],
    ["publish.yml", "build-semver"],
    ["ci.yml", "check"],
    ["ci.yml", "test"],
    ["ci.yml", "delta-schema"],
  ])(
    "[RELEASE-007] no check or build step of %s %s can be skipped",
    (file, name) => {
      const job = loadWorkflow(file).jobs[name]!;
      const conditional = job.steps
        .filter((s) => s.run !== undefined && "if" in s)
        .map((s) => s.name ?? s.run);
      expect(conditional).toEqual([]);
    },
  );

  it("[RELEASE-003] publish.yml's CUP_NOTICE equals LEGAL.md's CUP paragraph", () => {
    expect(workflow.env?.["CUP_NOTICE"]).toBe(cupParagraph(root));
  });

  it("[RELEASE-003] generated notes are used only with a start tag", () => {
    const text = read(".github/workflows/publish.yml");
    const lines = text
      .split("\n")
      .filter((l) => l.includes("--generate-notes"));
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines)
      expect(l).toMatch(/--generate-notes --notes-start-tag "\$PREVIOUS"/);
  });

  it("[RELEASE-003] the notes come from plan-semver in their own artifact", () => {
    const plan = uses(jobs["plan-semver"]!, "actions/upload-artifact");
    expect(plan.map((s) => s.with)).toEqual([
      expect.objectContaining({ name: "notes", path: "notes.md" }),
    ]);
    const names = uses(
      jobs["publish-semver"]!,
      "actions/download-artifact",
    ).map((s) => s.with!["name"] as string);
    expect(names.sort(byCode)).toEqual(["notes", "semver"]);
  });
});

/** `text` without its parenthesised groups, nested ones included. */
const withoutGroups = (text: string) =>
  replaceUntilStable(text, /\([^()]*\)/g, "");

describe("channel independence and permissions [RELEASE-007]", () => {
  it("[RELEASE-007] has exactly the planned jobs", () => {
    expect(Object.keys(jobs).sort()).toEqual(
      [
        "build-delta",
        "build-semver",
        "deploy",
        "plan-delta",
        "plan-semver",
        "publish-delta",
        "publish-semver",
      ].sort(),
    );
  });

  it.each(Object.keys(jobs))("[RELEASE-007] %s runs only on main", (name) => {
    const condition = jobs[name]!.if!;
    expect(condition === GUARD || condition.startsWith(`${GUARD} && `)).toBe(
      true,
    );
    // A top-level || would bypass the guard.
    expect(withoutGroups(jobs[name]!.if!)).not.toContain("||");
  });

  it("[RELEASE-007] strips nested parentheses before looking for a top-level ||", () => {
    expect(withoutGroups("a && (b || (c || d))")).toBe("a && ");
    expect(withoutGroups("a && (b || (c || d)) || e")).toContain("||");
  });

  it("[RELEASE-007] no delta job needs a semver job or the reverse", () => {
    for (const name of Object.keys(jobs).filter((n) => n !== "deploy")) {
      const other = name.endsWith("-delta") ? "-semver" : "-delta";
      expect(
        transitive(name).filter((n) => n.endsWith(other)),
        name,
      ).toEqual([]);
    }
    expect(transitive("publish-delta")).toEqual(["build-delta", "plan-delta"]);
    expect(new Set(transitive("publish-semver"))).toEqual(
      new Set(["plan-semver", "build-semver"]),
    );
  });

  it("[RELEASE-007] only the publish jobs can write contents", () => {
    expect(workflow.permissions).toEqual({});
    for (const [name, job] of Object.entries(jobs)) {
      const expected = PUBLISH.includes(name)
        ? { contents: "write" }
        : name === "deploy"
          ? { contents: "read", pages: "write", "id-token": "write" }
          : { contents: "read" };
      expect(job.permissions, name).toEqual(expected);
    }
  });

  it.each(PUBLISH)(
    "[RELEASE-007] %s doesn't check out the repository or run its dependencies",
    (name) => {
      const job = jobs[name]!;
      expect(uses(job, "actions/checkout")).toEqual([]);
      for (const s of job.steps) {
        expect(s.run ?? "", name).not.toMatch(BUN);
        expect(s.uses ?? "", name).not.toMatch(BUN);
      }
      const actions = job.steps.filter((s) => s.uses);
      expect(actions.length).toBeGreaterThan(0);
      expect(
        actions.every((s) => s.uses!.startsWith("actions/download-artifact@")),
      ).toBe(true);
      expect(job.env).toMatchObject({
        GH_REPO: "${{ github.repository }}",
        GH_TOKEN: "${{ github.token }}",
      });
    },
  );

  it.each(PUBLISH)(
    "[RELEASE-007] %s queues every pending run in its own concurrency group",
    (name) => {
      expect(jobs[name]!.concurrency).toEqual({
        group: name.replace("publish-", ""),
        queue: "max",
      });
    },
  );

  it("[RELEASE-007] checkouts don't keep credentials", () => {
    for (const [name, job] of Object.entries(jobs)) {
      for (const s of uses(job, "actions/checkout"))
        expect(s.with, name).toMatchObject({ "persist-credentials": false });
    }
  });

  it.each(["publish.yml", "ci.yml"])(
    "[RELEASE-007] %s run blocks use bash and take values only from the environment",
    (file) => {
      const wf = loadWorkflow(file);
      expect(wf.defaults).toEqual({ run: { shell: "bash" } });
      const steps: Step[] = Object.values(wf.jobs).flatMap((j) => j.steps);
      for (const s of steps) {
        expect(s.shell).toBeUndefined();
        expect(s.run ?? "").not.toContain("${{");
      }
    },
  );

  it("[RELEASE-007] deploy runs when either publish job succeeds, and on every scheduled run", () => {
    const job = jobs["deploy"]!;
    expect(needsOf(job).sort()).toEqual(PUBLISH);
    expect(job.if).toBe(
      `${GUARD} && !cancelled() && (needs.publish-delta.result == 'success' || needs.publish-semver.result == 'success' || github.event_name == 'schedule')`,
    );
    expect(job.concurrency).toEqual({
      group: "pages",
      "cancel-in-progress": false,
    });
  });

  it("[RELEASE-005] deploy assembles the site without installing dependencies", () => {
    const job = jobs["deploy"]!;
    expect(
      job.steps.flatMap((s) => (s.run === undefined ? [] : [s.run])),
    ).toEqual([NO_NODE, "bun scripts/pages.mjs --out _site", "sleep 30"]);
    expect(JSON.stringify(job)).not.toContain("pnpm");
    for (const s of job.steps)
      expect(s.run ?? "").not.toMatch(/\bbun (install|add)\b/);
    expect(uses(job, "actions/cache")).toEqual([]);
    expect(job.environment).toEqual({
      name: "github-pages",
      url: "${{ steps.redeploy.outputs.page_url || steps.deploy.outputs.page_url }}",
    });
    expect(
      job.steps
        .filter((s) => s.id === "deploy" || s.id === "redeploy")
        .map((s) => s.uses),
    ).toEqual(["actions/deploy-pages@v5", "actions/deploy-pages@v5"]);
    expect(uses(job, "actions/upload-pages-artifact")[0]!.with).toMatchObject({
      path: "_site",
    });
  });

  it("[RELEASE-007] deploy retries a failed deploy once, after a wait, within the job's timeout", () => {
    // Kills dropping the retry, retrying a deploy that passed, retrying without the wait, or a job timeout too short
    // for two attempts. deploy-pages times an attempt out after 10 minutes (its default, so no step sets it), counted
    // from the deployment's creation and checked after a status poll. A wait between polls can reach the 30 s poll cap plus the 16.4 s error backoff,
    // with +-20% jitter.
    const job = jobs["deploy"]!;
    const upload = job.steps.findIndex(
      (s) => s.uses?.startsWith("actions/upload-pages-artifact@") === true,
    );
    const tail = job.steps.slice(upload + 1);
    const failed = "steps.deploy.outcome == 'failure'";
    expect(
      tail.map((s) => [
        s.name,
        s.id,
        s.uses ?? s.run,
        s.if,
        s["continue-on-error"],
      ]),
    ).toEqual([
      ["Deploy", "deploy", "actions/deploy-pages@v5", undefined, true],
      ["Wait before retrying", undefined, "sleep 30", failed, undefined],
      [
        "Retry the deploy",
        "redeploy",
        "actions/deploy-pages@v5",
        failed,
        undefined,
      ],
    ]);
    for (const s of uses(job, "actions/deploy-pages"))
      expect(s.with).not.toHaveProperty("timeout");
    const attempt = 10 + ((30 + 16.383) * 1.2) / 60;
    const setup = 1;
    const wait = 0.5;
    expect(setup + 2 * attempt + wait).toBeLessThanOrEqual(
      job["timeout-minutes"]!,
    );
  });
});

describe("the publish workflow", () => {
  it("[RELEASE-007] has no concurrency group of its own", () => {
    expect(workflow).not.toHaveProperty("concurrency");
  });

  it.each(Object.keys(jobs))("[RELEASE-007] %s has a timeout", (name) => {
    expect(jobs[name]!["timeout-minutes"]).toBe(
      name === "deploy" ? 25 : name.startsWith("build-") ? 15 : 10,
    );
  });

  const runSteps = Object.entries(jobs).flatMap(([job, j]) =>
    j.steps
      .filter((s) => s.run !== undefined)
      .map((s): [string, string] => [`${job}: ${s.name}`, s.run!]),
  );
  const code = (run: string) =>
    run
      .split("\n")
      .filter((l) => !/^\s*#/.test(l))
      .join("\n");
  /** A direct call of gh or jq: the word, quoted or not, after a start of command, a substitution or a pipe. */
  const DIRECT = /(^|[\s;&|(!$`"'{])["']?(gh|jq)["']?(?=[\s;|&)`]|$)/m;

  it.each([
    ["gh api x", true],
    ["`gh api x`", true],
    ['"gh" api x', true],
    ["'jq' .", true],
    ["x=$(gh api x)", true],
    ["x | jq .", true],
    ["a && jq", true],
    ["run_gh '' api x", false],
    ["run_jq -r .id", false],
    ['run_jq -r "$escape_jq"', false],
    ["run_jq -r \"$id_jq\"' .id | id'", false],
    ["gh pr list --jq .x", true],
    ["run_gh '' pr list --jq .x", false],
  ])(
    "[RELEASE-009] the direct-call check reads %j as a direct call: %s",
    (line, direct) => {
      expect(DIRECT.test(code(line))).toBe(direct);
    },
  );

  it("[RELEASE-009] the direct-call check skips comments", () => {
    expect(DIRECT.test(code("# gh api x\nrun_gh '' api x"))).toBe(false);
  });

  it.each(runSteps)(
    "[RELEASE-009] %s calls gh and jq only through run_gh and run_jq",
    (_name, run) => {
      expect(code(run)).not.toMatch(DIRECT);
      expect(run).not.toMatch(/\b(relay|run_gh|run_jq)\(\)/);
      expect(run).not.toMatch(/\b(escape_jq|id_jq)=/);
      if (/\b(run_gh|run_jq|relay|escape_jq|id_jq)\b/.test(run))
        expect(run).toMatch(/^set -euo pipefail\neval "\$GH_HELPERS"$/m);
    },
  );

  it.each(["relay", "run_gh", "run_jq"])(
    "[RELEASE-009] defines the helper function %s in the workflow's env",
    (f) => {
      expect(workflow.env?.["GH_HELPERS"] ?? "").toMatch(
        new RegExp(`^${escapeRegExp(f)}\\(\\) `, "m"),
      );
    },
  );

  it.each(["escape_jq", "id_jq"])(
    "[RELEASE-009] defines the helper variable %s in the workflow's env",
    (v) => {
      expect(workflow.env?.["GH_HELPERS"] ?? "").toMatch(
        new RegExp(`^${escapeRegExp(v)}='`, "m"),
      );
    },
  );

  it("[RELEASE-009] defines the helpers only in the workflow's env, in no job's", () => {
    for (const j of Object.values(jobs))
      expect(j.env ?? {}).not.toHaveProperty("GH_HELPERS");
  });

  /** Runs `script` under `bash` with the workflow's helpers loaded. */
  const helpers = (
    bash: string,
    script: string,
    args: string[],
    vars: Record<string, string> = {},
  ) =>
    spawnSync(
      bash,
      [
        "--noprofile",
        "--norc",
        "-eo",
        "pipefail",
        "-c",
        `eval "$GH_HELPERS"; ${script}`,
        "bash",
        ...args,
      ],
      {
        encoding: "utf8",
        env: testEnv({ GH_HELPERS: workflow.env?.["GH_HELPERS"], ...vars }),
        maxBuffer: 64 * 1024 * 1024,
      },
    );

  it.each(shells)(
    "[RELEASE-009] escape_jq in %s writes what escapeForLog writes",
    (bash) => {
      const inputs = [
        ...Array.from(
          { length: 0x7f },
          (_, i) => `a${String.fromCharCode(i + 1)}b`,
        ),
        "##[error]x",
        "::error::x\n::warning::y",
        "a\u2028b\u2029c",
        "\u00e9\u{1f600}",
        "",
      ];
      const r = helpers(
        bash,
        `jq -rn --args "\\$ARGS.positional[] | $escape_jq" "$@"`,
        inputs,
      );
      expect(r.stderr).toBe("");
      expect(r.stdout.split("\n").slice(0, -1)).toEqual(
        inputs.map(escapeForLog),
      );
    },
  );

  it.each(shells)(
    "[RELEASE-009] relay in %s ends the step with the tool's stderr escaped, a NUL included",
    (bash) => {
      const temp = tempDir("relay-");
      const content = "a\u0000b\n::error::x##[error]y\u2028";
      writeFileSync(join(temp, "stderr"), content);
      const r = helpers(bash, "relay gh; echo after", [], {
        RUNNER_TEMP: temp,
      });
      expect(r.status).toBe(1);
      expect(r.stdout).toBe("");
      expect(r.stderr).toBe(`::error::gh failed: ${escapeForLog(content)}\n`);
    },
  );

  it.each(shells)(
    "[RELEASE-009] relay in %s drops the report's trailing line breaks only",
    (bash) => {
      const temp = tempDir("relay-");
      writeFileSync(join(temp, "stderr"), "a\n\n\nb\n\n");
      const r = helpers(bash, "relay gh", [], { RUNNER_TEMP: temp });
      expect(r.status).toBe(1);
      expect(r.stderr).toBe(
        `::error::gh failed: ${escapeForLog("a\n\n\nb")}\n`,
      );
    },
  );

  it.each(shells)(
    "[RELEASE-009] relay in %s relays a report of more than 2 MB whole",
    (bash) => {
      const temp = tempDir("relay-");
      const content = `${"x".repeat(3 * 1024 * 1024)}#end`;
      writeFileSync(join(temp, "stderr"), content);
      const r = helpers(bash, "relay jq", [], { RUNNER_TEMP: temp });
      expect(r.status).toBe(1);
      expect(r.stderr).toBe(`::error::jq failed: ${escapeForLog(content)}\n`);
    },
  );
});

describe("builds", () => {
  it.each(["delta", "semver"])(
    "[RELEASE-004] build-%s installs the schema, checks, then builds the site and the archive within a time limit",
    (channel) => {
      const job = jobs[`build-${channel}`]!;
      expect(job["timeout-minutes"]).toBe(15);
      const runs = job.steps.flatMap((s) => (s.run ? [s.run.trim()] : []));
      const before = [
        NO_NODE.trim(),
        REPO_GUARD,
        upstreamRun(channel),
        ...(channel === "semver" ? [ORDER_RUN] : []),
        ...CHECKS,
      ];
      expect(runs.slice(0, before.length)).toEqual(before);
      const [site, archive, ...rest] = runs.slice(before.length);
      expect(rest).toEqual([]);
      expect(job.steps.find((s) => s.run === DATA_CHECKS)?.name).toBe(
        "Validate the data",
      );
      expect(site).toContain(
        `bun scripts/build-site.mjs --channel ${channel} --commit "${channel === "delta" ? "$GITHUB_SHA" : "$commit"}" --upstreams ${UPSTREAMS} --out _site`,
      );
      expect(archive).toBe(
        channel === "delta"
          ? 'bun scripts/build-archive.mjs --site _site --prefix "sf2e-data-$GITHUB_SHA" --out _out/sf2e-data.tar.gz'
          : 'bun scripts/build-archive.mjs --site _site --prefix "sf2e-data-$TAG" --out "_out/sf2e-data-$TAG.tar.gz"',
      );
      const first = job.steps.findIndex((s) => s.run);
      expect(job.steps.slice(0, first).map((s) => s.uses)).toEqual([
        "actions/checkout@v7",
        SETUP_BUN,
      ]);
      const at = (f: (s: Step) => boolean) => job.steps.findIndex(f);
      const guard = at((s) => s.run === REPO_GUARD);
      const cache = at((s) => s.uses?.startsWith("actions/cache@") === true);
      const install = at((s) => s.name === "Install the schema");
      expect(guard).toBeGreaterThan(first);
      expect(cache).toBeGreaterThan(guard);
      expect(install).toBeGreaterThan(cache);
    },
  );

  /** A repository with the real scripts, tools and sources at version 1.2.3, whose HEAD isn't the run's commit. */
  function dataRepo() {
    const dir = tempDir("repo-");
    for (const d of ["scripts", "tools", "sources", "guard-git"])
      cpSync(join(root, d), join(dir, d), { recursive: true });
    for (const f of [
      "reserved-terms.yaml",
      "LICENSE",
      "NOTICE",
      "LEGAL.md",
      "ATTRIBUTION.md",
      ".gitignore",
    ])
      cpSync(join(root, f), join(dir, f));
    writeFileSync(join(dir, "bun.lock"), committedLock(root));
    const pkg = JSON.parse(committedPackageJson(root));
    pkg.dependencies["@goodmustache/sf2e-schema"] = PIN;
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ ...pkg, version: "1.2.3" }, null, 2),
    );
    git(dir, "init", "-q");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "a");
    git(dir, "commit", "-q", "--allow-empty", "-m", "b");
    // A rebuild's checkout isn't at the run's commit.
    return {
      work: dir,
      sha: git(dir, "rev-parse", "HEAD"),
      runSha: git(dir, "rev-parse", "HEAD~1"),
    };
  }

  const SCHEMA_DELTA = "e".repeat(40);
  /** A schema repository with the pin's tag and a complete delta build of SCHEMA_DELTA. */
  const schemaRepo = (): Partial<State> => {
    const info = JSON.stringify({
      channel: "delta",
      version: INSTALLED,
      commit: SCHEMA_DELTA,
      upstreams: {},
    });
    const names = [
      `site-${SCHEMA_DELTA}-3-1.tar.gz`,
      `version-${SCHEMA_DELTA}-3-1.json`,
      `sf2e-schema-${SCHEMA_DELTA}-3-1.tar.gz`,
    ];
    return {
      refs: {
        [`tags/v${INSTALLED}`]: { type: "tag", sha: TAG },
        "tags/delta": commitObject(SCHEMA_DELTA),
      },
      tags: { [TAG]: commitObject(PIN_COMMIT) },
      releases: [
        {
          id: 70,
          tag_name: "delta",
          draft: false,
          prerelease: true,
          assets: names.map((name, i) => ({
            id: 71 + i,
            name,
            state: "uploaded",
            text: info,
          })),
        },
      ],
    };
  };
  const buildNeeds = (channel: string): Record<string, Need> =>
    channel === "delta"
      ? { "plan-delta": { outputs: { build: "true" } } }
      : {
          "plan-semver": {
            outputs: { release: "true", rebuild: "false", tag: "v1.2.3" },
          },
        };
  const list = (file: string) =>
    spawnSync("tar", ["-tzf", file], { encoding: "utf8", env: testEnv() })
      .stdout.split("\n")
      .filter((l) => l && !l.endsWith("/"))
      .sort();

  it.each([
    ["delta", "the default schema", {}, SCHEMA],
    ["semver", "the default schema", {}, SCHEMA],
    [
      "delta",
      "an overridden schema",
      { SF2E_SCHEMA_REPO: "fork/schema", SF2E_SCHEMA_VERSION: "v9.9.9" },
      "fork/schema",
    ],
    [
      "semver",
      "an overridden schema",
      { SF2E_SCHEMA_REPO: "fork/schema", SF2E_SCHEMA_VERSION: `v${INSTALLED}` },
      "fork/schema",
    ],
  ])(
    "[RELEASE-005] build-%s with %s produces the assets",
    async (channel, _name, vars, repo) => {
      const { work, sha, runSha } = dataRepo();
      const needs = buildNeeds(channel);
      const r = await runJob({
        job: `build-${channel}`,
        shell: shells[0]!,
        work,
        sha: runSha,
        runId: "41",
        attempt: "2",
        needs,
        vars,
        state: { repos: { [repo]: schemaRepo() } },
      });
      expect(r.failed, r.output).toBeUndefined();
      expect(r.ok).toBe(true);
      const install = r.bun[1]!;
      const config = install.configFile!;
      expect(config).not.toBe(null);
      expect(config.startsWith(work)).toBe(false);
      expect(install.configSize).toBe(0);
      const frozen =
        channel === "semver" && repo === SCHEMA ? " --frozen-lockfile" : "";
      const normalized = (c: BunCall) =>
        c.argv
          .map((a) =>
            c.configFile === null ? a : a.replace(c.configFile, "<f>"),
          )
          .join(" ");
      expect(r.bun.map(normalized)).toEqual([
        "run guard",
        `--no-env-file --config=<f> install --linker isolated${frozen}`,
        ...CHECKS.map((c) => c.replace("bun ", "")),
      ]);
      expect(r.bun.every((c) => !c.ghToken)).toBe(true);
      // The installed schema's version reaches the checks through GITHUB_ENV.
      const test = r.bun.filter((c) => c.argv.join(" ") === "run test");
      expect(test.map((c) => c.expected)).toEqual([INSTALLED]);

      const archive =
        channel === "delta" ? "sf2e-data.tar.gz" : "sf2e-data-v1.2.3.tar.gz";
      const uploaded = uses(
        jobs[`build-${channel}`]!,
        "actions/upload-artifact",
      )[0]!.with!;
      expect(uploaded).toMatchObject({
        name: channel,
        path: "_out",
        "if-no-files-found": "error",
      });
      expect(r.uploads).toEqual({
        [channel]: [archive, "site.tar.gz", "version.json"].sort(),
      });
      const out = join(work, "_out");
      const upstream = {
        repo,
        ref: channel === "delta" ? "delta" : `v${INSTALLED}`,
        commit: channel === "delta" ? SCHEMA_DELTA : PIN_COMMIT,
      };
      expect(
        JSON.parse(readFileSync(join(out, "version.json"), "utf8")),
      ).toEqual({
        channel,
        version: "1.2.3",
        commit: channel === "delta" ? runSha : sha,
        upstreams: { "sf2e-schema": upstream },
      });

      const site = list(join(out, "site.tar.gz"));
      expect(site).toEqual(
        expect.arrayContaining([
          "./index.html",
          "./version.json",
          "./v1/index.json",
        ]),
      );
      const v1 = site.filter((f) => f.startsWith("./v1/"));
      expect(site).toEqual(["./index.html", ...v1, "./version.json"].sort());
      // Delta's directory names the run's commit and not the run or attempt, so a re-run of publish-delta alone still matches it.
      const prefix =
        channel === "delta" ? `sf2e-data-${runSha}` : "sf2e-data-v1.2.3";
      const entries = list(join(out, archive));
      expect(new Set(entries.map((f) => f.split("/")[0]))).toEqual(
        new Set([prefix]),
      );
      expect(entries).toEqual(
        [
          ...v1.map((f) => f.slice(2)),
          "LICENSE",
          "NOTICE",
          "LEGAL.md",
          "ATTRIBUTION.md",
        ]
          .map((f) => `${prefix}/${f}`)
          .sort(),
      );
    },
  );

  it("[RELEASE-017] build-semver checks the release order right after the schema install", () => {
    const steps = jobs["build-semver"]!.steps;
    const i = steps.findIndex((s) => s.name === "Install the schema");
    expect(steps[i + 1]).toEqual({
      name: "Check the release order",
      env: {
        GH_TOKEN: "${{ github.token }}",
        REBUILD:
          "${{ needs.plan-semver.outputs.rebuild == 'true' && 'true' || 'false' }}",
      },
      run: ORDER_RUN,
    });
  });

  it.each([
    ["true", "true"],
    ["false", "false"],
    ["", "false"],
  ])(
    "[RELEASE-017] the rebuild output %j reaches the check as %s",
    (rebuild, expected) => {
      const step = jobs["build-semver"]!.steps.find(
        (s) => s.name === "Check the release order",
      )!;
      expect(
        interpolate(step.env!["REBUILD"], {
          needs: { "plan-semver": { outputs: { rebuild } } },
        }),
      ).toBe(expected);
    },
  );

  /** `o/telescope` with a live release built with the schema `ref`. */
  const telescopeRepo = (ref: string): Partial<State> => ({
    releases: [
      {
        id: 80,
        tag_name: "v3.0.0",
        draft: false,
        prerelease: false,
        assets: [
          { id: 81, name: "site.tar.gz", state: "uploaded" },
          {
            id: 82,
            name: "version.json",
            state: "uploaded",
            text: JSON.stringify({
              channel: "semver",
              version: "3.0.0",
              commit: PIN_COMMIT,
              upstreams: {
                "sf2e-schema": { repo: SCHEMA, ref, commit: PIN_COMMIT },
              },
            }),
          },
        ],
      },
    ],
  });
  const line = (version: string) => version.split(".").slice(0, 2).join(".");
  /** Runs build-semver with a telescope whose live release has the schema `ref`. */
  const buildAgainst = async (ref: string, rebuild = "false") => {
    const { work, runSha } = dataRepo();
    return runJob({
      job: "build-semver",
      shell: shells[0]!,
      work,
      sha: runSha,
      needs: {
        "plan-semver": {
          outputs: {
            release: String(rebuild !== "true"),
            rebuild,
            tag: "v1.2.3",
          },
        },
      },
      state: {
        repos: { [SCHEMA]: schemaRepo(), "o/telescope": telescopeRepo(ref) },
      },
    });
  };

  it("[RELEASE-017] build-semver builds a version on the schema line of o/telescope's live release", async () => {
    const r = await buildAgainst(`v${INSTALLED}`);
    expect(r.failed, r.output).toBeUndefined();
    expect(r.output).not.toContain("::notice::");
    expect(Object.keys(r.uploads)).toEqual(["semver"]);
  });

  it("[RELEASE-017] build-semver stops before the checks on a line o/telescope's live release doesn't support", async () => {
    const r = await buildAgainst("v0.1.0");
    expect(r.failed).toBe("Check the release order");
    expect(r.output).toContain(
      `schema-order: this version is built with schema ${line(INSTALLED)}, but telescope v3.0.0 supports only 0.1\n`,
    );
    expect(r.bun.at(-1)!.argv).toContain("install");
    expect(r.uploads).toEqual({});
  });

  it("[RELEASE-017] build-semver rebuilds on any line", async () => {
    const r = await buildAgainst("v0.1.0", "true");
    expect(r.failed, r.output).toBeUndefined();
    expect(r.output).toContain(
      "::notice::the release order is not checked on a rebuild",
    );
  });

  it.each(["delta", "semver"])(
    "[RELEASE-011] build-%s stops before bun install when the schema can't be resolved",
    async (channel) => {
      const { work, runSha } = dataRepo();
      const needs = buildNeeds(channel);
      const r = await runJob({
        job: `build-${channel}`,
        shell: shells[0]!,
        work,
        sha: runSha,
        needs,
        state: { repos: { "fork/schema": schemaRepo() } },
      });
      expect(r.ok).toBe(false);
      expect(r.failed).toBe("Install the schema");
      expect(r.output).toBe(
        `upstream: ${SCHEMA} has no ${channel === "delta" ? "delta tag" : `tag v${INSTALLED}`}\n`,
      );
      expect(r.bun.map((c) => c.argv.join(" "))).toEqual(["run guard"]);
      expect(r.uploads).toEqual({});
    },
  );
});

describe("wiring", () => {
  type Trigger = {
    event: string;
    channel?: string;
    work: string;
    sha: string;
    before?: string;
    state?: Partial<State>;
    vars?: Record<string, string>;
  };
  type Ran = {
    results: Record<string, string>;
    outputs: Record<string, Record<string, string>>;
    uploads: Record<string, string[]>;
    failed: string[];
    output: string;
  };

  /** Runs the workflow as Actions would. The plan jobs' steps really run; every other job that isn't skipped succeeds. */
  async function runWorkflow(t: Trigger): Promise<Ran> {
    const ran: Ran = {
      results: {},
      outputs: {},
      uploads: {},
      failed: [],
      output: "",
    };
    const github = {
      ref: "refs/heads/main",
      event_name: t.event,
      sha: t.sha,
      event: { before: t.before ?? "" },
      repository: "o/r",
      run_attempt: "1",
      token: "t",
    };
    const order = Object.keys(jobs);
    for (const name of order) {
      const job = jobs[name]!;
      for (const n of needsOf(job))
        expect(order.indexOf(n), `${name} comes after ${n}`).toBeLessThan(
          order.indexOf(name),
        );
      const needs = Object.fromEntries(
        needsOf(job).map((n): [string, Need] => [
          n,
          { result: ran.results[n]!, outputs: ran.outputs[n]! },
        ]),
      );
      const context = {
        github,
        vars: t.vars ?? {},
        inputs: t.channel === undefined ? {} : { channel: t.channel },
        needs,
        steps: {},
      };
      const implicit =
        /\b(success|failure|always|cancelled)\(/.test(job.if!) ||
        Object.values(needs).every((n) => n.result === "success");
      ran.outputs[name] = {};
      if (!(implicit && evaluate(job.if!, context))) {
        ran.results[name] = "skipped";
        continue;
      }
      ran.results[name] = "success";
      if (name.startsWith("plan-")) {
        const r = await runJob({
          job: name,
          shell: shells[0]!,
          work: t.work,
          sha: t.sha,
          event: t.event,
          before: t.before ?? "",
          state: t.state ?? {},
          vars: t.vars ?? {},
        });
        ran.output += r.output;
        ran.outputs[name] = r.outputs;
        Object.assign(ran.uploads, r.uploads);
        if (!r.ok) {
          ran.failed.push(name);
          ran.results[name] = "failure";
        }
      } else {
        for (const v of [
          job.env,
          ...job.steps.flatMap((s) => [s.env, s.with]),
        ].flatMap((x) => Object.values(x ?? {}))) {
          if (!String(v).includes("steps.")) interpolate(v, context);
        }
      }
    }
    return ran;
  }

  /** A repository with a commit per version. A version in `tags` gets its tag. */
  function versionsRepo(versions: string[], tags: string[]) {
    const work = scriptsRepo();
    const shas = versions.map((v, i) => {
      writeFileSync(
        join(work, "package.json"),
        JSON.stringify({
          version: v,
          dependencies: { "@goodmustache/sf2e-schema": PIN },
        }),
      );
      writeFileSync(
        join(work, "CHANGELOG.md"),
        [...new Set(versions.slice(0, i + 1))]
          .reverse()
          .map((x) => `## ${x}\n\nNotes ${x}.\n`)
          .join("\n"),
      );
      git(work, "add", ".");
      git(work, "commit", "-q", "--allow-empty", "-m", `${v} ${i}`);
      if (tags.includes(v)) git(work, "tag", "-f", `v${v}`);
      return git(work, "rev-parse", "HEAD");
    });
    return { work, sha: shas.at(-1)!, before: shas.at(-2) ?? "0".repeat(40) };
  }
  const ran = (r: Ran) =>
    Object.keys(r.results).filter((n) => r.results[n] === "success");
  const DELTA = ["plan-delta", "build-delta", "publish-delta"];
  const SEMVER = ["plan-semver", "build-semver", "publish-semver"];

  it("[RELEASE-002] a push that keeps the version publishes delta only", async () => {
    const r = await runWorkflow({
      event: "push",
      ...versionsRepo(["0.1.0", "0.1.0"], ["0.1.0"]),
    });
    expect(r.failed).toEqual([]);
    expect(r.outputs["plan-delta"]).toEqual({ build: "true" });
    expect(r.outputs["plan-semver"]).toEqual({
      release: "false",
      rebuild: "false",
      tag: "",
    });
    expect(r.uploads).toEqual({});
    expect(ran(r)).toEqual([...DELTA, "plan-semver", "deploy"]);
  });

  it("[RELEASE-002] a push that changes the version publishes both channels", async () => {
    const repo = versionsRepo(["0.1.0", "0.2.0"], ["0.1.0"]);
    const r = await runWorkflow({ event: "push", ...repo });
    expect(r.failed).toEqual([]);
    expect(r.outputs["plan-semver"]).toEqual({
      release: "true",
      rebuild: "false",
      tag: "v0.2.0",
    });
    expect(r.uploads).toEqual({ notes: ["notes.md"] });
    expect(readFileSync(join(repo.work, "notes.md"), "utf8")).toBe(
      "Notes 0.2.0.",
    );
    expect(ran(r)).toEqual([...DELTA, ...SEMVER, "deploy"]);
    const checkout = uses(jobs["build-semver"]!, "actions/checkout")[0]!.with![
      "ref"
    ];
    expect(
      interpolate(checkout, {
        github: { sha: repo.sha },
        needs: { "plan-semver": { outputs: r.outputs["plan-semver"] } },
      }),
    ).toBe(repo.sha);
  });

  it("[RELEASE-002] a manual semver run of a tagged version rebuilds the tag", async () => {
    const repo = versionsRepo(["0.1.0", "0.2.0", "0.2.0"], ["0.1.0"]);
    git(repo.work, "tag", "v0.2.0", "HEAD~1");
    const r = await runWorkflow({
      event: "workflow_dispatch",
      channel: "semver",
      ...repo,
    });
    expect(r.failed).toEqual([]);
    expect(r.outputs["plan-semver"]).toEqual({
      release: "false",
      rebuild: "true",
      tag: "v0.2.0",
    });
    expect(r.uploads).toEqual({ notes: ["notes.md"] });
    expect(ran(r)).toEqual([...SEMVER, "deploy"]);
    const checkout = uses(jobs["build-semver"]!, "actions/checkout")[0]!.with![
      "ref"
    ];
    expect(
      interpolate(checkout, {
        github: { sha: repo.sha },
        needs: { "plan-semver": { outputs: r.outputs["plan-semver"] } },
      }),
    ).toBe("refs/tags/v0.2.0");
  });

  it("[RELEASE-002] a manual semver run of an untagged version releases it", async () => {
    const r = await runWorkflow({
      event: "workflow_dispatch",
      channel: "semver",
      ...versionsRepo(["0.1.0", "0.2.0"], ["0.1.0"]),
    });
    expect(r.outputs["plan-semver"]).toEqual({
      release: "true",
      rebuild: "false",
      tag: "v0.2.0",
    });
    expect(ran(r)).toEqual([...SEMVER, "deploy"]);
  });

  it("[RELEASE-004] a manual delta run publishes delta only", async () => {
    const r = await runWorkflow({
      event: "workflow_dispatch",
      channel: "delta",
      ...versionsRepo(["0.1.0"], []),
    });
    expect(r.outputs["plan-delta"]).toEqual({ build: "true" });
    expect(ran(r)).toEqual([...DELTA, "deploy"]);
  });

  const UPSTREAM = "1".repeat(40);
  const MOVED = "2".repeat(40);
  describe.each([
    ["the default schema repository", {}, SCHEMA, "fork/schema"],
    [
      "an overridden schema repository",
      { SF2E_SCHEMA_REPO: "fork/schema" },
      "fork/schema",
      SCHEMA,
    ],
  ])("a scheduled run with %s", (_name, vars, schemaRepo, otherRepo) => {
    it.each([
      [true, false],
      [true, true],
      [false, false],
      [false, true],
    ])(
      "[RELEASE-004] deploys, and publishes delta unless it is complete and the schema's delta is where it was (complete: %s, moved: %s)",
      async (complete, moved) => {
        const repo = versionsRepo(["0.1.0"], []);
        const upstreams = {
          "sf2e-schema": { repo: schemaRepo, ref: "delta", commit: UPSTREAM },
        };
        const info = JSON.stringify({
          channel: "delta",
          version: "0.1.0",
          commit: repo.sha,
          upstreams,
        });
        const assets = [
          `site-${repo.sha}-9-1.tar.gz`,
          `version-${repo.sha}-9-1.json`,
          `sf2e-data-${repo.sha}-9-1.tar.gz`,
        ]
          .slice(complete ? 0 : 1)
          .map((name, i) => ({
            id: 50 + i,
            name,
            state: "uploaded",
            text: info,
          }));
        // The other repository's delta is where this one's isn't, so reading the wrong one plans wrongly.
        const at = (sha: string) => ({
          refs: { "tags/delta": commitObject(sha) },
        });
        const state: Partial<State> = {
          refs: { "tags/delta": commitObject(repo.sha) },
          releases: [
            {
              id: 1,
              tag_name: "delta",
              draft: false,
              prerelease: true,
              assets,
            },
          ],
          repos: {
            [schemaRepo]: at(moved ? MOVED : UPSTREAM),
            [otherRepo]: at(moved ? UPSTREAM : MOVED),
          },
        };
        const r = await runWorkflow({
          event: "schedule",
          ...repo,
          state,
          vars,
        });
        expect(r.output).toBe("");
        const build = !complete || moved;
        expect(r.outputs["plan-delta"]).toEqual({ build: String(build) });
        expect(ran(r)).toEqual([...(build ? DELTA : ["plan-delta"]), "deploy"]);
      },
    );
  });

  it("[RELEASE-007] a failed semver plan doesn't stop delta", async () => {
    const repo = versionsRepo(["0.2.0", "0.1.0"], ["0.2.0"]);
    const r = await runWorkflow({ event: "push", ...repo });
    expect(r.failed).toEqual(["plan-semver"]);
    expect(ran(r)).toEqual([...DELTA, "deploy"]);
  });

  it.each(Object.keys(jobs))(
    "[RELEASE-007] %s refers only to outputs that exist",
    (name) => {
      const job = jobs[name]!;
      const check = (text: unknown, steps: Step[]) => {
        for (const [, job_, output] of JSON.stringify(text ?? "").matchAll(
          /\bneeds\.([\w-]+)\.(?:result|outputs\.([\w-]+))/g,
        )) {
          expect(needsOf(job)).toContain(job_);
          if (output !== undefined)
            expect(Object.keys(jobs[job_!]!.outputs ?? {})).toContain(output);
        }
        for (const [, id, output] of JSON.stringify(text ?? "").matchAll(
          /\bsteps\.([\w-]+)\.outputs\.([\w-]+)/g,
        )) {
          const step = steps.find((s) => s.id === id);
          expect(step, `${id} in ${JSON.stringify(text)}`).toBeDefined();
          if (step!.uses)
            expect([step!.uses, output]).toEqual([
              "actions/deploy-pages@v5",
              "page_url",
            ]);
          else if (!step!.run!.includes(".mjs plan"))
            expect(step!.run).toContain(`echo "${output}=`);
        }
      };
      check([job.if, job.env], []);
      check([job.outputs, job.environment], job.steps);
      job.steps.forEach((s, i) =>
        check([s.if, s.with, s.env], job.steps.slice(0, i)),
      );
    },
  );

  it("[RELEASE-007] every downloaded artifact is uploaded by a needed job", () => {
    const downloads = Object.entries(jobs).flatMap(([name, job]) =>
      uses(job, "actions/download-artifact").map(
        (s) => [name, s.with!["name"]] as const,
      ),
    );
    expect(downloads).toEqual([
      ["publish-delta", "delta"],
      ["publish-semver", "semver"],
      ["publish-semver", "notes"],
    ]);
    for (const [name, artifact] of downloads) {
      const uploaded = needsOf(jobs[name]!).flatMap((n) =>
        uses(jobs[n]!, "actions/upload-artifact").map((s) => s.with!["name"]),
      );
      expect(uploaded, name).toContain(artifact);
    }
  });

  it("[RELEASE-007] a re-run can upload its artifacts again", () => {
    const uploads = Object.values(jobs).flatMap((job) =>
      uses(job, "actions/upload-artifact"),
    );
    expect(uploads).toHaveLength(3);
    for (const s of uploads)
      expect(s.with).toMatchObject({
        overwrite: true,
        "if-no-files-found": "error",
      });
  });

  it("[RELEASE-005] deploy publishes the artifact it uploaded, which no other attempt shares", () => {
    const job = jobs["deploy"]!;
    const uploaded = uses(job, "actions/upload-pages-artifact").map(
      (s) => s.with!["name"],
    );
    expect(uploaded).toEqual(["github-pages-${{ github.run_attempt }}"]);
    expect(
      uses(job, "actions/deploy-pages").map((s) => s.with!["artifact_name"]),
    ).toEqual([...uploaded, ...uploaded]);
  });
});

const WORKFLOWS: [string, Workflow][] = [
  ["publish.yml", workflow],
  ["ci.yml", ci],
];

describe.each(shells)("run blocks under %s", (shell) => {
  const blocks = WORKFLOWS.flatMap(([file, wf]) =>
    Object.entries(wf.jobs).flatMap(([name, job]) =>
      job.steps.flatMap((s, i) =>
        s.run
          ? [[`${file} ${name}: ${s.name ?? s.id ?? i}`, s.run] as const]
          : [],
      ),
    ),
  );
  it.each(blocks)("[RELEASE-007] %s is valid bash", (_name, run) => {
    const r = spawnSync(shell, ["-n"], {
      input: run,
      encoding: "utf8",
      env: testEnv(),
    });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  });
});

describe("pinned actions and replaced workflows", () => {
  it.each(WORKFLOWS)(
    "[RELEASE-007] %s uses the agreed action versions",
    (_file, wf) => {
      const allowed = new Set([
        "actions/checkout@v7",
        SETUP_BUN,
        "actions/cache@v6",
        "actions/upload-artifact@v7",
        "actions/download-artifact@v8",
        "actions/configure-pages@v6",
        "actions/upload-pages-artifact@v5",
        "actions/deploy-pages@v5",
      ]);
      const steps = Object.values(wf.jobs).flatMap((j) => j.steps);
      for (const s of steps) if (s.uses) expect(allowed).toContain(s.uses);
    },
  );

  it.each(WORKFLOWS)(
    "[RELEASE-007] %s: no job uses Node or pnpm",
    (_file, wf) => {
      for (const s of allSteps(wf)) {
        expect(s.uses ?? "").not.toMatch(
          /^(actions\/setup-node|pnpm\/action-setup)@/,
        );
        if (!isNoNode(s)) expect(s.run ?? "").not.toMatch(/\b(pnpm|node)\b/);
      }
    },
  );

  it.each(WORKFLOWS)(
    "[RELEASE-007] %s: every job that runs Bun sets up the pinned Bun, then the No node step",
    (_file, wf) => {
      const pin = (
        JSON.parse(committedPackageJson(root)) as { packageManager: string }
      ).packageManager.slice(4);
      expect(pin).toBe("1.5.0");
      const bunJobs = Object.entries(wf.jobs).filter(([, j]) =>
        j.steps.some((s) => BUN.test(s.run ?? "")),
      );
      expect(bunJobs.length).toBeGreaterThan(0);
      for (const [name, job] of bunJobs) {
        const i = job.steps.findIndex((s) =>
          s.uses?.startsWith("actions/checkout@"),
        );
        expect(i, name).toBeGreaterThanOrEqual(0);
        expect(job.steps[i + 1]!.uses, name).toBe(SETUP_BUN);
        expect(job.steps[i + 1]!.with, name).toEqual({ "bun-version": pin });
        expect(job.steps[i + 2]!.name, name).toBe("No node");
        expect(job.steps[i + 2]!.run, name).toBe(NO_NODE);
        expect(
          job.steps.filter((s) => s.uses?.startsWith("oven-sh/setup-bun@")),
          name,
        ).toEqual([job.steps[i + 1]]);
      }
    },
  );

  it("[RELEASE-007] runJob puts the directories steps add to GITHUB_PATH first on PATH", async () => {
    const noNode = jobs["plan-delta"]!.steps.find(isNoNode)!;
    const r = await runJob({
      job: "plan-delta",
      shell: shells[0]!,
      steps: [noNode, { name: "Run node", run: "node -v" }],
    });
    expect(r.ok).toBe(false);
    expect(r.failed).toBe("Run node");
    expect(r.output).toBe("node is not used here\n");
  });

  it("[RELEASE-007] the stub bun rejects --tsconfig-override on install, as Bun does", async () => {
    const r = await runJob({
      job: "plan-delta",
      shell: shells[0]!,
      steps: [
        {
          name: "Install",
          run: "bun --no-env-file --config=/dev/null --tsconfig-override=/dev/null install",
        },
      ],
    });
    expect(r.ok).toBe(false);
    expect(r.failed).toBe("Install");
    expect(r.output).toBe(
      "error: bun install has no --tsconfig-override flag.\n",
    );
  });

  it("[RELEASE-007] the No node step makes node fail", () => {
    const temp = tempDir("no-node-");
    const githubPath = join(temp, "path");
    writeFileSync(githubPath, "");
    const setupEnv = testEnv({ RUNNER_TEMP: temp, GITHUB_PATH: githubPath });
    const setup = spawnSync(
      shells[0]!,
      ["--noprofile", "--norc", "-eo", "pipefail", "-c", NO_NODE],
      { encoding: "utf8", env: setupEnv },
    );
    expect(setup).toMatchObject({ status: 0, stderr: "" });
    const dirs = readFileSync(githubPath, "utf8").trim().split("\n");
    const r = spawnSync(
      shells[0]!,
      ["--noprofile", "--norc", "-c", "node -v"],
      {
        encoding: "utf8",
        env: testEnv({ PATH: `${dirs.join(":")}:${process.env["PATH"]}` }),
      },
    );
    expect(r).toMatchObject({ status: 1, stderr: "node is not used here\n" });
  });

  it.each(WORKFLOWS)(
    "[RELEASE-007] %s: every cache step restores Bun's install cache, keyed on bun.lock",
    (_file, wf) => {
      const caches = allSteps(wf).filter((s) =>
        s.uses?.startsWith("actions/cache@"),
      );
      expect(caches.length).toBeGreaterThan(0);
      for (const s of caches) expect(s.with).toEqual(CACHE_WITH);
    },
  );

  it("[RELEASE-007] the harness evaluates the cache key", () => {
    expect(interpolate(CACHE_WITH.key, {})).toBe(`bun-Linux-${HASH_FILES}`);
    expect(interpolate(CACHE_WITH.key, { runner: { os: "macOS" } })).toBe(
      `bun-macOS-${HASH_FILES}`,
    );
  });

  // These pin the harness, not a requirement.
  it.each([
    ["secrets.TOKEN", {}, 'the harness has no "secrets" context'],
    ["env.X", { github: {} }, 'the harness has no "env" context'],
    [
      "github.run_id",
      { github: { sha: "s" } },
      '"github.run_id" isn\'t set in the harness',
    ],
    [
      "runner.arch",
      { runner: { os: "Linux" } },
      '"runner.arch" isn\'t set in the harness',
    ],
  ])(
    "the harness rejects %s, which it doesn't model",
    (expr, context, message) => {
      // Kills evaluating an unknown context or property to "", which hides a typo or a value the job needs.
      expect(() => evaluate(expr, context)).toThrow(new Error(message));
    },
  );

  it("the harness reads an unset variable, input or event field as empty, as Actions does", () => {
    expect(evaluate("vars.SF2E_DATA_URL", { vars: {} })).toBe("");
    expect(
      evaluate("github.event.pull_request.base.sha", {
        github: { event: { before: "b" } },
      }),
    ).toBe("");
    expect(evaluate("inputs.channel != 'semver'", { inputs: {} })).toBe(true);
  });

  // A workflow can publish only through a token that may write. A scope left out of a `permissions` map is
  // `none`; a job without `permissions`, under a workflow without them, gets the repository's default token, which may
  // write, so that is a grant too.
  const grants = (wf: {
    permissions?: unknown;
    jobs?: Record<string, { permissions?: unknown }>;
  }) => {
    const writes = (where: string, p: unknown) =>
      p === undefined
        ? []
        : typeof p === "object" && p !== null
          ? Object.entries(p)
              .filter(([, v]) => v !== "read" && v !== "none")
              .map(([k, v]) => `${where} ${k}: ${String(v)}`)
          : p === "read-all"
            ? []
            : [`${where} ${JSON.stringify(p)}`];
    return [
      ...writes("workflow", wf.permissions),
      ...Object.entries(wf.jobs ?? {}).flatMap(([name, job]) =>
        job.permissions === undefined && wf.permissions === undefined
          ? [`${name} default`]
          : writes(name, job.permissions),
      ),
    ];
  };

  it.each<[string, string]>([
    [
      "a job that writes Pages",
      "permissions: {}\njobs:\n  deploy:\n    permissions:\n      pages: write\n",
    ],
    [
      "a workflow that writes contents",
      "permissions:\n  contents: write\njobs:\n  tag: {}\n",
    ],
    ["write-all", "permissions: write-all\njobs:\n  tag: {}\n"],
    ["the default token", "jobs:\n  tag: {}\n"],
  ])("[RELEASE-007] the publishing check finds %s", (_name, text) => {
    expect(grants(parse(text))).not.toEqual([]);
  });

  it("[RELEASE-007] publish.yml is the only publishing workflow", () => {
    const dir = join(root, ".github/workflows");
    const others = readdirSync(dir).filter((f) => f !== "publish.yml");
    expect(others.filter((f) => !/\.ya?ml$/.test(f))).toEqual([]);
    expect(others.sort()).toEqual(["ci.yml", "codeql.yml"]);
    // CodeQL's job uploads its results with security-events: write (DATA-029); no other workflow grants a write.
    const expected: Record<string, string[]> = {
      "ci.yml": [],
      "codeql.yml": ["analyze security-events: write"],
    };
    for (const f of others)
      expect(
        grants(loadWorkflow(f) as Parameters<typeof grants>[0]),
        f,
      ).toEqual(expected[f]);
  });
});

describe("CI [RELEASE-001]", () => {
  const job = ci.jobs["check"]!;
  /** The one step that runs every check but the tests, with nothing that could skip it or ignore its failure. */
  const expectChecksStep = () =>
    expect(job.steps.filter((s) => s.name === "Checks")).toEqual([
      { name: "Checks", run: "bun run checks" },
    ]);
  const expectUnconditionalJob = () => {
    expect(job.if).toBeUndefined();
    expect(job["continue-on-error"]).toBeUndefined();
  };

  it("[RELEASE-007] [RELEASE-015] CI runs three jobs on pushes to main and on pull requests, and only check on a push", () => {
    expect(Object.keys(ci.jobs)).toEqual(["check", "test", "delta-schema"]);
    expect(ci.on).toEqual({ push: { branches: ["main"] }, pull_request: null });
    expect(ci.permissions).toEqual({ contents: "read" });
    expect(
      read(".github/workflows/ci.yml").match(/^ {4}runs-on: ubuntu-latest$/gm),
    ).toHaveLength(3);
    for (const [name, each] of Object.entries(ci.jobs)) {
      expect(each["timeout-minutes"], name).toBe(15);
      expect(each.if, name).toBe(name === "check" ? undefined : ON_PR);
      for (const key of ["needs", "continue-on-error", "permissions"])
        expect(each, name).not.toHaveProperty(key);
    }
  });

  it("[DATA-006] both PDF guards run on a push to main", () => {
    expect(ci.on).toHaveProperty("push", { branches: ["main"] });
    expectUnconditionalJob();
    const guards = job.steps.filter(
      (s) => s.run?.includes("repo-guard.mjs") || s.run === "bun run guard",
    );
    expect(guards.map((s) => s.name)).toEqual([
      "Every commit adds no forbidden file",
      "Repo guard",
    ]);
    for (const step of guards) expect(step, step.name).not.toHaveProperty("if");
  });

  it("[RELEASE-007] the test job installs the default semver schema and runs the tests", () => {
    const shared = (f: (s: Step) => boolean) => job.steps.find(f)!;
    expect(ci.jobs["test"]!.steps).toEqual([
      { uses: "actions/checkout@v7", with: { "persist-credentials": false } },
      shared((s) => s.uses === SETUP_BUN),
      shared(isNoNode),
      shared((s) => s.uses === "actions/cache@v6"),
      shared((s) => s.name === "Install the schema"),
      { name: "Test", run: "bun run test" },
    ]);
  });

  it("[RELEASE-015] delta-schema installs the delta schema and runs the checks, with no build or upload", () => {
    const delta = ci.jobs["delta-schema"]!;
    expect(uses(delta, "actions/checkout").map((s) => s.with)).toEqual([
      { "persist-credentials": false },
    ]);
    expect(delta.steps.flatMap((s) => (s.run ? [s.run.trim()] : []))).toEqual([
      NO_NODE.trim(),
      REPO_GUARD,
      upstreamRun("delta"),
      `${PARALLEL} typecheck validate validate:fixtures attribution:check`,
      "bun run test",
    ]);
    expect(delta.steps.slice(-2).map((s) => s.name)).toEqual([
      "Quick checks",
      "Test",
    ]);
    expect(uses(delta, "actions/upload-artifact")).toEqual([]);
  });

  it("[RELEASE-001] checks out the full history without keeping credentials", () => {
    const checkout = uses(job, "actions/checkout");
    expect(checkout).toHaveLength(1);
    expect(checkout[0]!.with).toEqual({
      "fetch-depth": 0,
      "persist-credentials": false,
    });
  });

  it("[RELEASE-012] installs the default semver schema, then runs every check", () => {
    expect(job.steps.flatMap((s) => (s.run ? [s.run.trim()] : []))).toEqual([
      NO_NODE.trim(),
      expect.stringContaining('"$guard" --commits'),
      REPO_GUARD,
      DRIFT,
      upstreamRun("semver"),
      "bun run checks",
      "bun run bundle",
    ]);
    expectChecksStep();
    expect(committedScripts()["checks"]).toBe(CHECKS_SCRIPT);
  });

  it("[DATA-006] the check job guards every commit, then the tree, before installing", () => {
    const steps = job.steps;
    const at = (f: (s: Step) => boolean) => {
      const i = steps.findIndex(f);
      expect(i).toBeGreaterThanOrEqual(0);
      return i;
    };
    const run = (text: string) => at((s) => s.run === text);
    const order = [
      at((s) => s.uses?.startsWith("actions/checkout@") === true),
      at((s) => s.uses === SETUP_BUN),
      at(isNoNode),
      at((s) => s.name === "Every commit adds no forbidden file"),
      run(REPO_GUARD),
      run(DRIFT),
      at((s) => s.uses?.startsWith("actions/cache@") === true),
      at((s) => s.name === "Install the schema"),
      run("bun run checks"),
      run("bun run bundle"),
    ];
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(steps[at((s) => s.name === "Repo guard")]!.run).toBe(REPO_GUARD);
  });

  it("[DATA-023] CI's check job runs lint unconditionally", () => {
    expectUnconditionalJob();
    expectChecksStep();
    expect(committedScripts()["checks"]).toBe(CHECKS_SCRIPT);
    expect(committedScripts()["lint"]).toBe(
      `${PARALLEL} 'oxlint --type-aware --disable-nested-config' 'bun fmt --check'`,
    );
  });

  it("[RELEASE-001] the check job runs release:check, which nothing can skip or ignore", () => {
    expectUnconditionalJob();
    expectChecksStep();
    expect(committedScripts()["checks"]).toBe(CHECKS_SCRIPT);
    expect(committedScripts()["release:check"]).toBe(
      "bun scripts/release.mjs check",
    );
  });
});

describe("CI checks every commit the event brings [DATA-006]", () => {
  const step = ci.jobs["check"]!.steps.find(
    (s) => s.name === "Every commit adds no forbidden file",
  )!;
  const ZERO = "0".repeat(40);

  /** A repository with commits c0 (the real scripts), c1 (adds x.pdf) and c2 (removes it). */
  function history() {
    const dir = scriptsRepo();
    git(dir, "add", "scripts", "guard-git");
    git(dir, "commit", "-q", "-m", "c0");
    writeFileSync(join(dir, "x.pdf"), "x");
    git(dir, "add", "x.pdf");
    git(dir, "commit", "-q", "-m", "c1");
    git(dir, "rm", "-q", "x.pdf");
    git(dir, "commit", "-q", "-m", "c2");
    const [c2, c1, c0] = git(dir, "rev-list", "HEAD").split("\n") as [
      string,
      string,
      string,
    ];
    return { dir, c0, c1, c2 };
  }

  interface Event {
    event_name: string;
    before?: string;
    sha?: string;
    base?: string;
    head?: string;
  }
  /** Runs the step in `dir` as GitHub would for `event`, with its env interpolated from the event. */
  function runStep(
    dir: string,
    e: Event,
    extraEnv: Record<string, string> = {},
  ) {
    const context = {
      github: {
        event_name: e.event_name,
        sha: e.sha ?? "",
        event: {
          before: e.before,
          pull_request: { base: { sha: e.base }, head: { sha: e.head } },
        },
      },
    };
    const env = Object.fromEntries(
      Object.entries(step.env ?? {}).map(([k, v]) => [
        k,
        interpolate(v, context),
      ]),
    );
    return spawnSync(
      shells[0]!,
      ["--noprofile", "--norc", "-eo", "pipefail", "-c", step.run!],
      {
        cwd: dir,
        env: testEnv({
          ...env,
          RUNNER_TEMP: tempDir("runner-temp-"),
          ...extraEnv,
        }),
        encoding: "utf8",
      },
    );
  }
  /** Commits `files` (written, or removed when null) in `dir` and returns the commit. */
  function commit(dir: string, files: Record<string, string | null>): string {
    for (const [f, text] of Object.entries(files)) {
      if (text === null) git(dir, "rm", "-q", f);
      else {
        writeFileSync(join(dir, f), text);
        git(dir, "add", "-f", f);
      }
    }
    git(dir, "commit", "-q", "--allow-empty", "-m", "c");
    return git(dir, "rev-parse", "HEAD");
  }
  const NO_OP = "process.exit(0);\n";
  /** A repo-guard from before --commits, which ignores its arguments and checks the tree, and one that refuses them. */
  const OLD = 'console.log("repo-guard: ok");\n';
  const REFUSES =
    'console.error("repo-guard: unknown argument --commits");\nprocess.exit(1);\n';
  const FALLBACK =
    "::notice::the base commit has no guard-git/forbidden.mjs, guard-git/log.mjs or scripts/cli.mjs, or its repo-guard has no --commits, so this commit's own repo-guard checks each commit\n";

  it("is unconditional and takes the event's commits only through env", () => {
    expect(step.if).toBeUndefined();
    expect(step["continue-on-error"]).toBeUndefined();
    expect(step.run).not.toContain("${{");
  });

  it("checks a pull request's commits from its base, not its tree alone", () => {
    // Kills checking only the head commit (c2 has no PDF) and reading the push values for a pull request.
    const { dir, c0, c1, c2 } = history();
    const failed = runStep(dir, {
      event_name: "pull_request",
      base: c0,
      head: c2,
      before: c1,
      sha: c2,
    });
    expect(failed.status).toBe(1);
    expect(failed.stdout).toBe(
      `ERROR forbidden file in commit ${c1}: "x.pdf"\n`,
    );
    expect(
      runStep(dir, {
        event_name: "pull_request",
        base: c1,
        head: c2,
        before: c0,
        sha: c2,
      }),
    ).toMatchObject({ status: 0, stdout: "repo-guard: ok\n" });
  });

  it("checks a push's commits from before to after", () => {
    // Kills reading the pull request values for a push, and an exclusive range taken the wrong way round.
    const { dir, c0, c1, c2 } = history();
    expect(
      runStep(dir, {
        event_name: "push",
        before: c0,
        sha: c2,
        base: c1,
        head: c2,
      }).status,
    ).toBe(1);
    expect(
      runStep(dir, {
        event_name: "push",
        before: c1,
        sha: c2,
        base: c0,
        head: c2,
      }),
    ).toMatchObject({ status: 0, stdout: "repo-guard: ok\n" });
  });

  it("checks every commit on a new branch, whose push has an all-zero before", () => {
    // Kills passing the zero SHA to rev-list (it isn't a commit) or skipping the check.
    const { dir, c0, c1, c2 } = history();
    const failed = runStep(dir, { event_name: "push", before: ZERO, sha: c2 });
    expect(failed.status).toBe(1);
    expect(failed.stdout).toBe(
      `ERROR forbidden file in commit ${c1}: "x.pdf"\n`,
    );
    expect(
      runStep(dir, { event_name: "push", before: ZERO, sha: c0 }),
    ).toMatchObject({ status: 0, stdout: "repo-guard: ok\n" });
  });

  it("runs the base commit's repo-guard, so a pull request can't turn it off", () => {
    // Kills running the checked-out copy: here it is a no-op that the pull request brings with the PDF.
    const { dir, c2 } = history();
    const head = commit(dir, { "scripts/repo-guard.mjs": NO_OP, "y.pdf": "y" });
    expect(
      runStep(dir, { event_name: "pull_request", base: c2, head }),
    ).toMatchObject({
      status: 1,
      stdout: `ERROR forbidden file in commit ${head}: "y.pdf"\n`,
    });
    expect(
      runStep(dir, { event_name: "push", before: c2, sha: head }),
    ).toMatchObject({
      status: 1,
      stdout: `ERROR forbidden file in commit ${head}: "y.pdf"\n`,
    });
  });

  it.each<[string, Record<string, string | null>]>([
    [
      "has a repo-guard that ignores --commits",
      { "scripts/repo-guard.mjs": OLD },
    ],
    [
      "has a repo-guard that refuses --commits",
      { "scripts/repo-guard.mjs": REFUSES },
    ],
    ["has no scripts/cli.mjs", { "scripts/cli.mjs": null }],
    ["has no guard-git/forbidden.mjs", { "guard-git/forbidden.mjs": null }],
    ["has no guard-git/log.mjs", { "guard-git/log.mjs": null }],
  ])(
    "runs the checked-out repo-guard when the base commit %s",
    (_name, base) => {
      // Kills dropping the fallback (the base copy would pass or fail to extract), and a probe that accepts any refusal.
      const { dir, c0 } = history();
      const old = commit(dir, base);
      git(dir, "checkout", "-q", c0, "--", "scripts", "guard-git");
      const head = commit(dir, { "y.pdf": "y" });
      expect(
        runStep(dir, { event_name: "pull_request", base: old, head }),
      ).toMatchObject({
        status: 1,
        stdout: `${FALLBACK}ERROR forbidden file in commit ${head}: "y.pdf"\n`,
      });
    },
  );

  it("[DATA-024] CI runs the drift check in its own step, unconditionally", () => {
    const steps = ci.jobs["check"]!.steps.filter((s) =>
      s.run?.includes("guard-git-drift"),
    );
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ name: "guard-git drift", run: DRIFT });
    expect(steps[0]!.if).toBeUndefined();
    expect(steps[0]!["continue-on-error"]).toBeUndefined();
  });

  it("extracts guard-git's forbidden.mjs and log.mjs with the base's repo-guard and cli", () => {
    // Kills dropping the guard-git paths: a base repo-guard that imports ../guard-git/ would not load from its copy.
    expect(step.run).toContain(
      'git archive "$base" scripts/repo-guard.mjs scripts/cli.mjs guard-git/forbidden.mjs guard-git/log.mjs 2>/dev/null | tar -x -C "$copy"',
    );
    const { dir, c2 } = history();
    const BASE = [
      'import { forbidden } from "../guard-git/forbidden.mjs";',
      'import { escapeForLog } from "../guard-git/log.mjs";',
      'if (process.argv.length === 3) { console.error("repo-guard: --commits needs a commit"); process.exit(1); }',
      'console.log(`BASE ${forbidden("a.pdf")} ${escapeForLog("x")}`);',
      "process.exit(1);",
      "",
    ].join("\n");
    const base = commit(dir, { "scripts/repo-guard.mjs": BASE });
    const head = commit(dir, { "y.txt": "y" });
    expect(
      runStep(dir, { event_name: "pull_request", base, head }),
    ).toMatchObject({ status: 1, stdout: 'BASE true "x"\n' });
    expect(c2).toMatch(/^[0-9a-f]{40}$/);
  });

  it("fails when the checked-out repo-guard is missing, rather than run a package.json script of its name", () => {
    // Kills a bare scripts/repo-guard.mjs: Bun falls back to a package.json script of that name when the file is missing.
    const { dir } = history();
    const old = commit(dir, { "scripts/repo-guard.mjs": REFUSES });
    const hijack = JSON.stringify({
      scripts: { "scripts/repo-guard.mjs": "echo HIJACKED" },
    });
    const head = commit(dir, {
      "scripts/repo-guard.mjs": null,
      "package.json": hijack,
      "y.pdf": "y",
    });
    const r = runStep(dir, { event_name: "pull_request", base: old, head });
    // Bun's exit code and its one-line report of the missing module are Bun's own.
    expect(r.status).not.toBe(0);
    expect(r.stdout).toBe(FALLBACK);
    expect(r.stderr).toMatch(/^[^\n]*scripts\/repo-guard\.mjs[^\n]*\n$/);
    expect(`${r.stdout}${r.stderr}`).not.toContain("HIJACKED");
  });

  it("runs every bun without BUN_OPTIONS, BUN_INSPECT*, or the checkout's .env, bunfig.toml or tsconfig", () => {
    // Pins the zero-base run too, which the event tests reach only through a push that creates the branch.
    const code = step
      .run!.split("\n")
      .filter((l) => !l.trim().startsWith("#"))
      .join("\n");
    const runs = code.match(/^.*\bbun\b.*$/gm) ?? [];
    expect(runs).toHaveLength(3);
    for (const line of runs) {
      expect(line).toContain(
        'env -u BUN_OPTIONS -u BUN_INSPECT -u BUN_INSPECT_PRELOAD -u BUN_INSPECT_CONNECT_TO bun --no-env-file --config="$cfg" --tsconfig-override="$cfg" "$',
      );
    }
  });

  it.each(TSCONFIGS)(
    "a bunfig.toml preload, a .env, a %s paths mapping, BUN_OPTIONS and BUN_INSPECT_PRELOAD in the checkout change nothing",
    (tsconfig) => {
      // The plants write dir/planted, and the preload appends to its marker; either one running at all is a failure.
      const preload = inspectPreload(tempDir("inspect-preload-"));
      const options = { BUN_OPTIONS: PLANTED_OPTIONS, ...preload.env };
      const plant = (dir: string) => {
        plantBunConfig(dir, tsconfig);
        expect(
          existsSync(
            join(
              dir,
              TSCONFIGS.find((f) => f !== tsconfig)!,
            ),
          ),
        ).toBe(false);
        git(dir, "add", "-f", "bunfig.toml", "p.js", ".env", tsconfig);
      };
      const { dir, c2 } = history();
      plant(dir);
      const withPdf = commit(dir, { "y.pdf": "y" });
      const failed = runStep(
        dir,
        { event_name: "pull_request", base: c2, head: withPdf },
        options,
      );
      expect(failed).toMatchObject({
        status: 1,
        stdout: `ERROR forbidden file in commit ${withPdf}: "y.pdf"\n`,
      });
      expect(existsSync(join(dir, "planted"))).toBe(false);

      const clean = history();
      plant(clean.dir);
      const head = commit(clean.dir, {});
      const passed = runStep(
        clean.dir,
        { event_name: "pull_request", base: clean.c2, head },
        options,
      );
      expect(passed).toMatchObject({ status: 0, stdout: "repo-guard: ok\n" });
      expect(existsSync(join(clean.dir, "planted"))).toBe(false);
      expect(preload.ran()).toEqual([]);
    },
  );

  it("fails when git can't find a commit", () => {
    // A push after a force-push can name a before that's gone; kills treating that as nothing to check.
    const { dir, c2 } = history();
    expect(
      runStep(dir, { event_name: "push", before: "e".repeat(40), sha: c2 })
        .status,
    ).toBe(1);
  });

  describe.each(BAD_SHAS)("[RELEASE-009] a commit with %s", (_n, bad) => {
    it.each<[string, Event]>([
      [
        "a pull request base",
        { event_name: "pull_request", base: bad, head: "a".repeat(40) },
      ],
      [
        "a pull request head",
        { event_name: "pull_request", base: "a".repeat(40), head: bad },
      ],
      [
        "a push before",
        { event_name: "push", before: bad, sha: "a".repeat(40) },
      ],
      [
        "a push after",
        { event_name: "push", before: "a".repeat(40), sha: bad },
      ],
      ["a missing value", { event_name: "pull_request", head: bad }],
    ])("as %s is refused before git sees it", (_where, event) => {
      // Kills dropping either half of the SHA check.
      const r = runStep(scriptsRepo(), event);
      expect(r.status).toBe(1);
      expect(r.stdout).toBe("::error::the event's commits are not full SHAs\n");
    });

    it.each([bad, `${"a".repeat(40)}..${bad}`])(
      "is refused by repo-guard --commits too: %j",
      (arg) => {
        // RELEASE-009: the workflow's check and repo-guard's argument check refuse the same values.
        const r = spawnSync(
          process.execPath,
          ["--no-env-file", "scripts/repo-guard.mjs", "--commits", arg],
          { cwd: scriptsRepo(), env: testEnv(), encoding: "utf8" },
        );
        expect(r.status).toBe(1);
        expect(r.stderr).toBe(
          `repo-guard: --commits takes full SHAs, A..B of full SHAs, --not, --branches and --tags, not ${escapeForLog(arg)}\n`,
        );
      },
    );
  });
});

describe("upstream steps [RELEASE-006]", () => {
  const UPSTREAM_JOBS: [string, string, string][] = [
    ["ci.yml", "check", "semver"],
    ["ci.yml", "test", "semver"],
    ["ci.yml", "delta-schema", "delta"],
    ["publish.yml", "build-delta", "delta"],
    ["publish.yml", "build-semver", "semver"],
  ];
  const workflowOf = (file: string) => (file === "ci.yml" ? ci : workflow);

  it.each(UPSTREAM_JOBS)(
    "[RELEASE-007] %s %s installs the %s schema after the guards and the cache, and nothing can skip or ignore it",
    (file, name, channel) => {
      const job = workflowOf(file).jobs[name]!;
      const steps = job.steps.filter((s) =>
        s.run?.includes("scripts/upstream.mjs"),
      );
      expect(steps).toHaveLength(1);
      const step = steps[0]!;
      const before = job.steps.slice(0, job.steps.indexOf(step));
      expect(before.map((s) => s.uses ?? s.name)).toEqual([
        "actions/checkout@v7",
        SETUP_BUN,
        "No node",
        ...(file === "ci.yml" && name === "check"
          ? ["Every commit adds no forbidden file"]
          : []),
        // The test job has no tree guard: the check job, on the same events, is the gate (DATA-006).
        ...(file === "ci.yml" && name === "test" ? [] : ["Repo guard"]),
        ...(file === "ci.yml" && name === "check" ? ["guard-git drift"] : []),
        "actions/cache@v6",
      ]);
      expect(step.name).toBe("Install the schema");
      expect(step.run!.trim()).toBe(upstreamRun(channel));
      expect(step.env).toEqual(UPSTREAM_ENV);
      expect(step.if).toBeUndefined();
      expect(step["continue-on-error"]).toBeUndefined();
      expect(job["continue-on-error"]).toBeUndefined();
      // A build job's only condition is its guard, tested with the triggers.
      if (file === "ci.yml")
        expect(job.if).toBe(name === "check" ? undefined : ON_PR);
    },
  );

  it.each(WORKFLOWS.map(([file]) => file))(
    "[RELEASE-006] the upstream file is $RUNNER_TEMP/upstreams.json wherever %s names it",
    (file) => {
      const text = read(join(".github/workflows", file));
      const named = [...text.matchAll(/\S*upstreams\.json\S*/g)].map(
        (m) => m[0],
      );
      expect(named.length, file).toBeGreaterThan(0);
      for (const n of named) expect(n, file).toBe(UPSTREAMS);
    },
  );

  it.each([
    ["build-delta", ["Build the site"]],
    ["build-semver", ["Check the release order", "Build the site"]],
  ])(
    "[RELEASE-006] [RELEASE-017] %s passes the upstream file only to the steps %j",
    (name, steps) => {
      expect(
        jobs[name]!.steps.filter((s) =>
          s.run?.includes(`--upstreams ${UPSTREAMS}`),
        ).map((s) => s.name),
      ).toEqual(steps);
    },
  );
});

describe("fork independence [RELEASE-006]", () => {
  const workflowFiles = readdirSync(join(root, ".github/workflows")).filter(
    (f) => /\.ya?ml$/.test(f),
  );
  const VARS = /\bvars\b/;
  const VARIABLE_NAMES = /SF2E_SCHEMA_REPO|SF2E_SCHEMA_VERSION/;

  it("[RELEASE-006] every workflow is checked", () => {
    // codeql.yml has no Bun steps, so the Bun-workflow rules here do not apply to it; DATA-029 covers it.
    expect(workflowFiles.sort()).toEqual(
      [...WORKFLOWS.map(([f]) => f), "codeql.yml"].sort(),
    );
  });

  it("[RELEASE-006] the vars check matches every spelling", () => {
    expect("${{ vars.X }}").toMatch(VARS);
    expect("${{ vars['X'] }}").toMatch(VARS);
    expect("${{ toJSON(vars) }}").toMatch(VARS);
    expect("${{ github.repository }}").not.toMatch(VARS);
  });

  /**
   * Where `pattern` appears: the workflow, a job outside its steps, or a step, with the environment
   * entries there that name or hold it. `outside` is anything else there that matches.
   */
  function places(pattern: RegExp) {
    const found: {
      at: string;
      env: Record<string, string>;
      outside: boolean;
    }[] = [];
    const record = (
      at: string,
      thing: object,
      env: Record<string, string> | undefined,
    ) => {
      const rest: Record<string, unknown> = { ...thing };
      delete rest["env"];
      const held = Object.fromEntries(
        Object.entries(env ?? {}).filter(
          ([k, v]) => pattern.test(k) || pattern.test(String(v)),
        ),
      );
      const outside = pattern.test(JSON.stringify(rest));
      if (Object.keys(held).length > 0 || outside)
        found.push({ at, env: held, outside });
    };
    for (const [file, wf] of WORKFLOWS) {
      const { jobs: wfJobs, ...top } = wf;
      record(file, top, wf.env);
      for (const [name, job] of Object.entries(wfJobs)) {
        const { steps, ...rest } = job;
        record(`${file} ${name}`, rest, job.env);
        for (const s of steps)
          record(`${file} ${name}: ${s.name ?? s.uses ?? s.run}`, s, s.env);
      }
    }
    return found;
  }
  const TOKEN = { GH_TOKEN: "${{ github.token }}" };

  it("[RELEASE-006] only plan-delta's plan step and the upstream steps see the repository variables", () => {
    expect(places(VARS)).toEqual([
      {
        at: "publish.yml plan-delta: Decide whether to build delta",
        env: { SF2E_SCHEMA_REPO: "${{ vars.SF2E_SCHEMA_REPO }}" },
        outside: false,
      },
      {
        at: "publish.yml build-delta: Install the schema",
        env: {
          SF2E_SCHEMA_REPO: UPSTREAM_ENV.SF2E_SCHEMA_REPO,
          SF2E_SCHEMA_VERSION: UPSTREAM_ENV.SF2E_SCHEMA_VERSION,
        },
        outside: false,
      },
      {
        at: "publish.yml build-semver: Install the schema",
        env: {
          SF2E_SCHEMA_REPO: UPSTREAM_ENV.SF2E_SCHEMA_REPO,
          SF2E_SCHEMA_VERSION: UPSTREAM_ENV.SF2E_SCHEMA_VERSION,
        },
        outside: false,
      },
      {
        at: "ci.yml check: Install the schema",
        env: {
          SF2E_SCHEMA_REPO: UPSTREAM_ENV.SF2E_SCHEMA_REPO,
          SF2E_SCHEMA_VERSION: UPSTREAM_ENV.SF2E_SCHEMA_VERSION,
        },
        outside: false,
      },
      {
        at: "ci.yml test: Install the schema",
        env: {
          SF2E_SCHEMA_REPO: UPSTREAM_ENV.SF2E_SCHEMA_REPO,
          SF2E_SCHEMA_VERSION: UPSTREAM_ENV.SF2E_SCHEMA_VERSION,
        },
        outside: false,
      },
      {
        at: "ci.yml delta-schema: Install the schema",
        env: {
          SF2E_SCHEMA_REPO: UPSTREAM_ENV.SF2E_SCHEMA_REPO,
          SF2E_SCHEMA_VERSION: UPSTREAM_ENV.SF2E_SCHEMA_VERSION,
        },
        outside: false,
      },
    ]);
    expect(
      read(".github/workflows/publish.yml").match(/\bvars\b/g),
    ).toHaveLength(5);
    expect(read(".github/workflows/ci.yml").match(/\bvars\b/g)).toHaveLength(6);
  });

  it("[RELEASE-006] GH_TOKEN reaches only the steps that call gh", () => {
    expect(places(/GH_TOKEN/)).toEqual([
      {
        at: "publish.yml plan-delta: Decide whether to build delta",
        env: TOKEN,
        outside: false,
      },
      {
        at: "publish.yml build-delta: Install the schema",
        env: TOKEN,
        outside: false,
      },
      { at: "publish.yml publish-delta", env: TOKEN, outside: false },
      {
        at: "publish.yml build-semver: Install the schema",
        env: TOKEN,
        outside: false,
      },
      {
        at: "publish.yml build-semver: Check the release order",
        env: TOKEN,
        outside: false,
      },
      { at: "publish.yml publish-semver", env: TOKEN, outside: false },
      {
        at: "publish.yml deploy: Assemble the site",
        env: TOKEN,
        outside: false,
      },
      { at: "ci.yml check: Install the schema", env: TOKEN, outside: false },
      { at: "ci.yml test: Install the schema", env: TOKEN, outside: false },
      {
        at: "ci.yml delta-schema: Install the schema",
        env: TOKEN,
        outside: false,
      },
    ]);
    expect(
      places(/github\.token|GITHUB_TOKEN|secrets/).map((p) => p.at),
    ).toEqual(places(/GH_TOKEN/).map((p) => p.at));
  });

  const scripts = readdirSync(join(root, "scripts")).filter((f) =>
    f.endsWith(".mjs"),
  );
  /** A script without its comments. */
  const code = (file: string) =>
    replaceUntilStable(
      read(`scripts/${file}`),
      /\/\*[\s\S]*?\*\//g,
      "",
    ).replace(/^\s*\/\/.*$/gm, "");

  it("[RELEASE-011] every script is checked", () => {
    expect(scripts).toEqual(
      expect.arrayContaining([
        "build-archive.mjs",
        "build-site.mjs",
        "cli.mjs",
        "delta.mjs",
        "pages.mjs",
        "release.mjs",
        "schema-order.mjs",
        "upstream-request.mjs",
        "upstream.mjs",
      ]),
    );
  });

  /** The text of a script's `function main`, from its name to its closing brace, without comments. */
  const mainOf = (file: string) => {
    const { stripped, masked } = lex(read(`scripts/${file}`));
    const start = masked.search(/\bfunction\s+main\s*\(/);
    expect(start, file).toBeGreaterThanOrEqual(0);
    // The body's brace is the first one after the parameter list's closing parenthesis.
    let depth = 0;
    let i = masked.indexOf("(", start);
    for (; i < masked.length; i++) {
      if (masked[i] === "(") depth++;
      else if (masked[i] === ")" && --depth === 0) break;
    }
    i = masked.indexOf("{", i);
    for (depth = 0; i < masked.length; i++) {
      if (masked[i] === "{") depth++;
      else if (masked[i] === "}" && --depth === 0)
        return stripped.slice(start, i + 1);
    }
    throw new Error(`scripts/${file} has no closed function main`);
  };
  const named = (text: string) =>
    text.match(new RegExp(VARIABLE_NAMES, "g")) ?? [];

  it("[RELEASE-011] the names check finds every occurrence", () => {
    expect(
      named("SF2E_SCHEMA_REPO; x.SF2E_SCHEMA_VERSION SF2E_SCHEMA_REPO"),
    ).toEqual(["SF2E_SCHEMA_REPO", "SF2E_SCHEMA_VERSION", "SF2E_SCHEMA_REPO"]);
  });

  /** The repository variables `upstream.mjs` names, in `main` only, where it builds the environment it passes on. */
  const UPSTREAM_VARIABLES = ["SF2E_SCHEMA_REPO", "SF2E_SCHEMA_VERSION"];

  it.each(scripts)(
    "[RELEASE-011] scripts/%s names the repository variables only where it may",
    (file) => {
      const all = named(code(file));
      if (file === "upstream-request.mjs")
        expect(all.length).toBeGreaterThan(0);
      else if (file === "upstream.mjs") {
        // The CLI reads them by name in main and passes them on, so nothing else in the script names them.
        expect(named(mainOf(file))).toEqual(all);
        expect([...new Set(all)].sort()).toEqual(UPSTREAM_VARIABLES);
      } else expect(all).toEqual([]);
    },
  );

  it("[RELEASE-011] only the CLIs of delta.mjs and upstream.mjs pass the environment to the schema request", () => {
    const callers = scripts.filter(
      (f) => f !== "upstream-request.mjs" && /\bschemaRequest\b/.test(code(f)),
    );
    expect(callers.sort()).toEqual(["delta.mjs", "upstream.mjs"]);
    // delta.mjs passes the whole environment on; upstream.mjs passes the repository variables from process.env by name.
    expect(
      scripts.filter((f) => /\benv: process\.env\b/.test(code(f))).sort(),
    ).toEqual(["delta.mjs"]);
  });

  it.each(UPSTREAM_VARIABLES)(
    "[RELEASE-011] upstream.mjs passes %s from process.env by name",
    (name) => {
      expect(mainOf("upstream.mjs")).toContain(`${name}: process.env.${name},`);
    },
  );

  it.each(scripts)(
    "[RELEASE-014] scripts/%s reads GITHUB_ACTIONS and GITHUB_ENV only if it installs the schema",
    (file) => {
      expect(/GITHUB_ACTIONS|GITHUB_ENV/.test(code(file))).toBe(
        file === "upstream.mjs",
      );
    },
  );

  /** Reads of the environment in a script, other than of a named variable that is allowed. */
  const ALLOWED_ENV = [
    "GITHUB_REPOSITORY",
    "GH_REPO",
    "GITHUB_ACTIONS",
    "GITHUB_ENV",
    "SF2E_SCHEMA_REPO",
    "SF2E_SCHEMA_VERSION",
    "PATH",
    "HOME",
    "GH_TOKEN",
  ];
  /** What `upstream.mjs` reads besides: the variables its install child processes get. */
  const INSTALL_ENV = ["HOME", "GH_TOKEN", "BUN_INSTALL", "DO_NOT_TRACK"];
  /** What `network-env.mjs` reads besides: the proxy, CA and host variables each network child's tool reads. */
  const NETWORK_ENV = [
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "no_proxy",
    "ALL_PROXY",
    "all_proxy",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "GIT_SSL_CAINFO",
    "GIT_SSL_CAPATH",
    "GH_HOST",
    "GH_ENTERPRISE_TOKEN",
    "NODE_EXTRA_CA_CERTS",
  ];
  /** What `repo-guard.mjs` reads besides: the variables git sets for a hook to name the repository and the index. */
  const HOOK_GIT_ENV = ["GIT_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE"];
  const otherReads = (source: string, allowed = ALLOWED_ENV) => {
    const { stripped, masked } = lex(source);
    // A module specifier is a whole string literal; everything else is read from the code with literals and comments masked.
    const specifiers = [...stripped.matchAll(/(["'])(?:node:)?process\1/g)].map(
      ([text]) => text,
    );
    const reads = [
      ...masked.matchAll(
        /\bprocess\s*\[|\bprocess\?|[=(]\s*process\b(?!\.)|\bprocess\.env\b(?:\.(\w+))?[^\n]?/g,
      ),
    ]
      // The whole environment, passed on to a child process.
      .filter(([text, name]) =>
        name === undefined
          ? !/^process\.env[,)]$/.test(text)
          : !allowed.includes(name),
      )
      .map(([text]) => text);
    return [...specifiers, ...reads];
  };

  it.each([
    "process.env.SF2E_OTHER;",
    'process.env["SF2E_OTHER"]',
    "const { SF2E_OTHER } = process.env;",
    "process.env?.SF2E_OTHER",
    'import { env } from "node:process";',
    'import process from "process";',
    "const p = process;",
    "const { env } = process;",
    'process["env"].SF2E_OTHER',
  ])("[RELEASE-014] the environment check finds the read %j", (source) => {
    expect(otherReads(source)).not.toEqual([]);
  });

  it("[RELEASE-014] the environment check ignores allowed reads, literals and comments", () => {
    expect(
      otherReads(
        "f(process.cwd(), process.env, process.env.GH_REPO); g(process.env);\nprocess.exit(1)",
      ),
    ).toEqual([]);
    expect(
      otherReads(
        'const s = "process.env.SF2E_OTHER"; // process.env.SF2E_OTHER\n/* process["env"] */ const t = `process.env.SF2E_OTHER`;',
      ),
    ).toEqual([]);
  });

  it.each(scripts)(
    "[RELEASE-014] scripts/%s reads only the variables it may",
    (file) => {
      expect(
        otherReads(
          read(`scripts/${file}`),
          file === "upstream.mjs"
            ? [...ALLOWED_ENV, ...INSTALL_ENV]
            : file === "repo-guard.mjs"
              ? [...ALLOWED_ENV, ...HOOK_GIT_ENV]
              : file === "network-env.mjs"
                ? [...ALLOWED_ENV, ...NETWORK_ENV]
                : ALLOWED_ENV,
        ),
      ).toEqual([]);
    },
  );

  /**
   * Why a child-process call in a script doesn't get an environment built from names: an `env` that is missing, is the
   * whole of `process.env` (however the script reaches `process`: the global, an import or a `require`), copies it with
   * `...` or `Object.assign`, or is or copies a name whose declaration or an assignment in scope binds it to that or, as
   * a parameter, whose function or method a call passes that. A destructured parameter stands for the outer
   * declaration of its name. A call to a function or method of the script stands for
   * what its returns give, and `o.env` for the `env` property of the object literals `o` holds. The child-process
   * functions are found under the names an import or a `require` gives them too.
   */
  const childEnvProblems = (source: string): string[] => {
    const lexed = lex(source);
    const { masked, stripped } = lexed;
    // The script's names for the process object, from an import or a require, and for its env.
    const REQUIRE = /\brequire\s*\(\s*["'](?:node:)?process["']\s*\)/g;
    const processNames: string[] = [];
    const envNames = new Set<string>();
    for (const m of stripped.matchAll(
      /\bimport\s+([^;]*?)\s*from\s*["'](?:node:)?process["']/g,
    )) {
      const clause = m[1]!;
      for (const d of clause
        .replace(/\{[^}]*\}/, "")
        .matchAll(/(?:\*\s*as\s+)?([A-Za-z_$][\w$]*)/g))
        processNames.push(d[1]!);
      for (const s of /\{([^}]*)\}/.exec(clause)?.[1]?.split(",") ?? []) {
        const env = /^\s*env\s*(?:\bas\s+([A-Za-z_$][\w$]*))?\s*$/.exec(s);
        if (env !== null) envNames.add(env[1] ?? "env");
      }
    }
    /** `text` with each of the script's names for the process object written `process`. */
    const asProcess = (text: string): string =>
      processNames.reduce(
        (t, n) =>
          t.replace(
            new RegExp(`(?<![\\w$.])${escapeRegExp(n)}(?![\\w$])`, "g"),
            "process",
          ),
        text.replace(REQUIRE, "process"),
      );
    for (const m of asProcess(stripped).matchAll(
      /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*process\b(?!\s*(?:\?\.|\.|\[))/g,
    ))
      processNames.push(m[1]!);
    for (const m of asProcess(stripped).matchAll(
      /\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*process\b(?!\s*(?:\?\.|\.|\[))/g,
    )) {
      for (const s of m[1]!.split(",")) {
        const env = /^\s*env\s*(?::\s*([A-Za-z_$][\w$]*))?\s*$/.exec(s);
        if (env !== null) envNames.add(env[1] ?? "env");
      }
    }
    // The child-process functions, and the other names an import or a destructuring require gives them, by name.
    const CHILD = [
      "spawnSync",
      "execFileSync",
      "execFile",
      "spawn",
      "execSync",
      "exec",
      "fork",
    ];
    const MODULE = "[\"'](?:node:)?child_process[\"']";
    const aliases = new Map<string, string>();
    const alias = (list: string, pair: RegExp) => {
      for (const s of list.split(",")) {
        const a = pair.exec(s);
        if (a !== null && CHILD.includes(a[1]!)) aliases.set(a[2]!, a[1]!);
      }
    };
    for (const m of stripped.matchAll(
      new RegExp(
        `\\bimport\\s+[^;]*?\\{([^}]*)\\}[^;]*?from\\s*${MODULE}`,
        "g",
      ),
    ))
      alias(m[1]!, /^\s*([\w$]+)\s+as\s+([A-Za-z_$][\w$]*)\s*$/);
    for (const m of stripped.matchAll(
      new RegExp(
        `\\b(?:const|let|var)\\s*\\{([^}]*)\\}\\s*=\\s*require\\s*\\(\\s*${MODULE}\\s*\\)`,
        "g",
      ),
    ))
      alias(m[1]!, /^\s*([\w$]+)\s*:\s*([A-Za-z_$][\w$]*)\s*$/);
    const WHOLE =
      /(?:\.\.\.\s*)?\bprocess\s*(?:\?\.|\.)\s*env\b(?!\s*(?:\?\.|\.)\s*[A-Za-z_$])(?!\s*\[)|\bprocess\s*\[[^\]]*\](?!\s*(?:\?\.|\.|\[))|\.\.\.\s*process\b(?!\s*(?:\?\.|\.))/;
    /**
     * Each function of the script: where its parameters start (a `(`, or an arrow's single parameter) and where its body
     * starts (just after its `=>`, or at its `{`), and, when it has a name, the calls that reach it. A function declared
     * or bound to a declared name is called by its bare name; a method, or a function an object's property holds, as a
     * member (`o.name(`, `this.name(`); a function assigned to a name, which may be a class field, either way.
     */
    interface Fn {
      params: number;
      body: number;
      name?: string;
      call?: RegExp;
    }
    const NOT_METHOD = new Set([
      "if",
      "for",
      "while",
      "switch",
      "with",
      "catch",
      "function",
      "return",
      "await",
      "yield",
      "typeof",
      "void",
      "delete",
      "new",
      "async",
      "in",
      "of",
      "case",
      "throw",
      "else",
      "do",
    ]);
    // The end of a call's name: its `(`, which may follow an optional-call `?.`.
    const OPEN = "\\s*(?:\\?\\.\\s*)?\\(";
    const AFTER_NAME = "(?:async\\s*)?(?:function\\b\\s*\\*?\\s*)?$";
    const named = (start: number, list: boolean): Pick<Fn, "name" | "call"> => {
      const before = masked.slice(Math.max(0, start - 256), start);
      const calls = (name: string, bare: boolean, member: boolean) => {
        if (bare && member)
          return {
            name,
            call: new RegExp(`(?<![\\w$])${escapeRegExp(name)}${OPEN}`, "g"),
          };
        if (bare)
          return {
            name,
            call: new RegExp(`(?<![\\w$.])${escapeRegExp(name)}${OPEN}`, "g"),
          };
        return {
          name,
          call: new RegExp(
            `(?:\\?\\.|\\.)\\s*#?${escapeRegExp(name)}${OPEN}`,
            "g",
          ),
        };
      };
      const declared =
        /\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)\s*$/.exec(before) ??
        new RegExp(
          `(?<![\\w$.])(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*${AFTER_NAME}`,
        ).exec(before);
      if (declared !== null) return calls(declared[1]!, true, false);
      const property = new RegExp(
        `(?<![\\w$.?])([A-Za-z_$][\\w$]*)\\s*:\\s*${AFTER_NAME}`,
      ).exec(before);
      if (property !== null) return calls(property[1]!, false, true);
      const assigned = new RegExp(
        `(?<![\\w$])([A-Za-z_$][\\w$]*)\\s*=\\s*${AFTER_NAME}`,
      ).exec(before);
      if (assigned !== null) return calls(assigned[1]!, true, true);
      // A method: its name right after the start of a member, and its modifiers.
      const method = list
        ? /(?:^|[{};,\n])\s*(?:(?:static|async|get|set|public|private|protected|override)\s+)*(?:\*\s*)?#?([A-Za-z_$][\w$]*)\s*$/.exec(
            before,
          )
        : null;
      return method !== null && !NOT_METHOD.has(method[1]!)
        ? calls(method[1]!, false, true)
        : {};
    };
    const fns: Fn[] = [];
    for (
      let open = masked.indexOf("(");
      open !== -1;
      open = masked.indexOf("(", open + 1)
    ) {
      if (
        /(?<![\w$.])(?:if|for|while|switch|with|catch)\s*$/.test(
          masked.slice(Math.max(0, open - 256), open),
        )
      )
        continue;
      const head = functionHead(masked, closing(masked, open));
      if (head !== undefined)
        fns.push({ params: open, body: head.body, ...named(open, true) });
    }
    for (const m of masked.matchAll(/(?<![\w$.])[A-Za-z_$][\w$]*\s*=>/g))
      fns.push({
        params: m.index,
        body: m.index + m[0].length,
        ...named(m.index, false),
      });
    /** Where the text of a function's body starts. */
    const bodyStart = (fn: Fn): number => {
      const i = masked.slice(fn.body).search(/\S/);
      return i === -1 ? masked.length : fn.body + i;
    };
    /** The block of a function's body, or undefined for an arrow's expression body. */
    const block = (fn: Fn): [number, number] | undefined => {
      const start = bodyStart(fn);
      return masked[start] === "{"
        ? [start, closing(masked, start)]
        : undefined;
    };
    /** What a function gives back: an arrow's expression body, or each `return`'s expression outside the functions nested in it. */
    const returnsOf = (fn: Fn): { text: string; at: number }[] => {
      const range = block(fn);
      if (range === undefined) {
        const start = bodyStart(fn);
        return [
          {
            text: stripped.slice(start, expressionEnd(masked, start)),
            at: start,
          },
        ];
      }
      const [from, to] = range;
      const nested = fns
        .filter((g) => g !== fn && from < g.params && g.params < to)
        .map(block)
        .filter((b) => b !== undefined);
      const out: { text: string; at: number }[] = [];
      for (const r of masked.slice(from, to).matchAll(/(?<![\w$.])return\b/g)) {
        const at = from + r.index + r[0].length;
        if (nested.some(([a, b]) => a < at && at < b)) continue;
        const text = stripped.slice(at, expressionEnd(masked, at)).trim();
        if (text !== "") out.push({ text, at });
      }
      return out;
    };
    /** The function whose parameters start at `start`, the calls that reach it, and the index of `name` among them. */
    const parameterOf = (
      start: number,
      name: string,
    ): { call: RegExp; index: number } | undefined => {
      const call = fns.find((f) => f.params === start)?.call;
      let index = 0;
      if (masked[start] === "(") {
        const list = masked.slice(start + 1, closing(masked, start) - 1);
        index = splitTop(list).findIndex(([a, b]) =>
          new RegExp(
            `^\\s*(?:\\.\\.\\.)?${escapeRegExp(name)}\\s*(?:[?:=]|$)`,
          ).test(list.slice(a, b)),
        );
      }
      return call === undefined || index === -1 ? undefined : { call, index };
    };
    /** Whether a pattern in the parameter list at `start` mentions `name`, as one that binds it does, other than after a `...`. */
    const destructured = (start: number, name: string): boolean => {
      const list = masked.slice(start + 1, closing(masked, start) - 1);
      return (
        masked[start] === "(" &&
        splitTop(list).some(([a, b]) =>
          new RegExp(
            `^\\s*[[{][\\s\\S]*(?<![\\w$.])${escapeRegExp(name)}(?![\\w$])`,
          ).test(list.slice(a, b)),
        )
      );
    };
    /** The values an env copies whole: each `...x` of an object literal, and each argument of `Object.assign`. */
    const copied = (value: string): string[] => {
      const text = value.trim();
      const lexedValue = lex(text);
      const m = lexedValue.masked;
      if (m.startsWith("{") && closing(m, 0) === m.length) {
        return splitTop(m.slice(1, -1))
          .map(([a, b]) => text.slice(a + 1, b + 1).trim())
          .filter((p) => p.startsWith("..."))
          .map((p) => p.slice(3));
      }
      const assign = /^Object\s*\.\s*assign\s*\(/.exec(m);
      return assign !== null && closing(m, assign[0].length - 1) === m.length
        ? callArgs(lexedValue, assign[0].length - 1).map((a) => a.text)
        : [];
    };
    /** The values a binding takes: its initializer, and each later assignment to its name in its scope. */
    const valuesOf = (
      name: string,
      binding: Binding,
    ): { text: string; at: number }[] => {
      const out =
        binding.init === undefined
          ? []
          : [{ text: binding.init, at: binding.scope[0] }];
      const [from, to] = binding.scope;
      for (const m of masked
        .slice(from, to)
        .matchAll(
          new RegExp(`(?<![\\w$.])${escapeRegExp(name)}\\s*=(?![=>])`, "g"),
        )) {
        const start = from + m.index + m[0].length;
        out.push({
          text: stripped.slice(start, expressionEnd(masked, start - 1)),
          at: start,
        });
      }
      return out;
    };
    /** Whether the `env` property of what the name `name` holds is the whole environment: an assignment to it, or the `env` of an object literal the name is bound to. */
    const envProperty = (name: string, at: number, seen: string[]): boolean => {
      const binding = resolve(lexed, name, at);
      if (binding === undefined || binding.kind === "import") return false;
      const key = `${name}.env@${binding.scope[0]}`;
      if (seen.includes(key)) return false;
      seen = [...seen, key];
      const [from, to] = binding.scope;
      if (
        binding.kind === "parameter" &&
        destructured(from, name) &&
        envProperty(name, from - 1, seen)
      )
        return true;
      // The key of a computed member is a string literal, which only the stripped text keeps.
      for (const m of stripped
        .slice(from, to)
        .matchAll(
          new RegExp(
            `(?<![\\w$.])${escapeRegExp(name)}\\s*(?:(?:\\?\\.|\\.)\\s*env\\b|\\[\\s*(["'])env\\1\\s*\\])\\s*=(?![=>])`,
            "g",
          ),
        )) {
        const start = from + m.index + m[0].length;
        if (
          masked.startsWith(name, from + m.index) &&
          reaches(
            stripped.slice(start, expressionEnd(masked, start - 1)),
            start,
            seen,
          )
        )
          return true;
      }
      return valuesOf(name, binding).some(({ text, at: where }) => {
        const value = text.trim();
        if (/^[A-Za-z_$][\w$]*$/.test(value))
          return reaches(`${value}.env`, where, seen);
        const m = lex(value).masked;
        if (!m.startsWith("{") || closing(m, 0) !== m.length) return false;
        return splitTop(m.slice(1, -1)).some(([a, b]) => {
          const p = value.slice(a + 1, b + 1).trim();
          const pair = /^(?:env|(["'])env\1)\s*:\s*([\s\S]*)$/.exec(p);
          if (pair !== null) return reaches(pair[2]!, where, seen);
          if (p === "env") return reaches("env", where, seen);
          const spread = /^\.\.\.\s*([A-Za-z_$][\w$]*)$/.exec(p);
          return spread !== null && reaches(`${spread[1]}.env`, where, seen);
        });
      });
    };
    /**
     * Whether `value` is a call to a function or method of the script that gives back the whole environment. A call to
     * an imported function, or to one the script doesn't define, is not looked into.
     */
    const returnsWhole = (
      value: string,
      at: number,
      seen: string[],
    ): boolean => {
      const m = lex(value).masked;
      for (const c of m.matchAll(
        /(?<![\w$])#?([A-Za-z_$][\w$]*)\s*(?:\?\.\s*)?\(/g,
      )) {
        if (closing(m, c.index + c[0].length - 1) !== m.length) continue;
        const prefix = m.slice(0, c.index).trim();
        if (prefix !== "" && !/(?:\?\.|\.)$/.test(prefix)) return false;
        const name = c[1]!;
        if (prefix === "" && resolve(lexed, name, at)?.kind === "import")
          return false;
        // The call style a definition's regex accepts, tried on the call as it is written.
        const written = `${prefix === "" ? "" : "."}${name}(`;
        return fns.some((fn) => {
          if (fn.name !== name || fn.call === undefined) return false;
          fn.call.lastIndex = 0;
          if (!fn.call.test(written)) return false;
          const key = `${name}()@${fn.params}`;
          if (seen.includes(key)) return false;
          const next = [...seen, key];
          return returnsOf(fn).some((r) => reaches(r.text, r.at, next));
        });
      }
      return false;
    };
    /** The whole environment, however `value` (the text of an env) reaches it, with `seen` the bindings already followed. */
    const reaches = (
      value: string,
      at: number,
      seen: string[] = [],
    ): boolean => {
      let text = value.trim();
      // Parentheses and an `await` leave the value as it is.
      for (;;) {
        const awaited = /^await\b\s*/.exec(text);
        if (awaited !== null) text = text.slice(awaited[0].length).trim();
        else if (
          text.startsWith("(") &&
          closing(lex(text).masked, 0) === text.length
        )
          text = text.slice(1, -1).trim();
        else break;
      }
      if (WHOLE.test(asProcess(text))) return true;
      if (copied(text).some((part) => reaches(part, at, seen))) return true;
      const property =
        /^([A-Za-z_$][\w$]*)\s*(?:(?:\?\.|\.)\s*env|(?:\?\.)?\s*\[\s*(["'])env\2\s*\])$/.exec(
          text,
        );
      if (property !== null) return envProperty(property[1]!, at, seen);
      if (returnsWhole(text, at, seen)) return true;
      const name = /^[A-Za-z_$][\w$]*$/.exec(text)?.[0];
      if (name === undefined) return false;
      const binding = resolve(lexed, name, at);
      // `resolve` may find no single declaration of the imported env.
      if (binding === undefined || binding.kind === "import")
        return envNames.has(name);
      const key = `${name}@${binding.scope[0]}`;
      if (seen.includes(key)) return false;
      seen = [...seen, key];
      if (
        binding.init === undefined &&
        binding.kind !== "parameter" &&
        envNames.has(name)
      )
        return true;
      if (valuesOf(name, binding).some((v) => reaches(v.text, v.at, seen)))
        return true;
      if (binding.kind !== "parameter") return false;
      // Callers often pass a pattern the outer value of the same name, so that one is assumed: over-reporting beats a
      // missed environment.
      if (
        destructured(binding.scope[0], name) &&
        reaches(name, binding.scope[0] - 1, seen)
      )
        return true;
      // A parameter takes the environment of every call that reaches its function.
      const parameter = parameterOf(binding.scope[0], name);
      if (parameter === undefined) return false;
      // The position is kept here: following an argument can come back with the same expression.
      for (let at = 0; ;) {
        parameter.call.lastIndex = at;
        const call = parameter.call.exec(masked);
        if (call === null) return false;
        at = parameter.call.lastIndex;
        if (/\bfunction\s+$/.test(masked.slice(0, call.index))) continue;
        const arg = callArgs(lexed, call.index + call[0].length - 1)[
          parameter.index
        ];
        if (arg !== undefined && reaches(arg.text, call.index, seen))
          return true;
      }
    };
    const out: string[] = [];
    for (const m of masked.matchAll(
      /(?<![\w$])([A-Za-z_$][\w$]*)\s*(?:\?\.\s*)?\(/g,
    )) {
      if (!CHILD.includes(m[1]!) && !aliases.has(m[1]!)) continue;
      const before = masked.slice(0, m.index);
      const original = aliases.get(m[1]!);
      // A member call is the child-process function under its own name (`cp.spawnSync(`), except for `exec` and `fork`,
      // which other objects have too (`RE.exec(`); an alias is a binding of the script's own, which no member call reaches.
      const member = /(?:\?\.|\.)\s*$/.test(before);
      if (
        /\bfunction\s+$/.test(before) ||
        (member &&
          (original !== undefined || m[1] === "exec" || m[1] === "fork"))
      )
        continue;
      const called = original === undefined ? m[1]! : `${m[1]!} (${original})`;
      const args = callArgs(lexed, m.index + m[0].length - 1);
      const options = [...args]
        .reverse()
        .find((a) => a.masked.startsWith("{") && a.masked.endsWith("}"));
      const inner = options?.masked.slice(1, -1) ?? "";
      const text = options?.text.slice(1, inner.length + 1) ?? "";
      const env =
        options === undefined
          ? undefined
          : splitTop(inner)
              .map(([a, b]) => ({
                masked: inner.slice(a, b).trim(),
                text: text.slice(a, b).trim(),
              }))
              .find((p) => /^(?:env\b|["']env["'])/.test(p.masked));
      if (env === undefined) out.push(`${called}(…) without an env option`);
      else {
        const value =
          /^(?:env|["']env["'])\s*:\s*([\s\S]*)$/.exec(env.text)?.[1] ?? "env";
        if (value.trim() === "undefined" || reaches(value, m.index))
          out.push(
            `${called}(…) with env \`${value.trim()}\`, which is the whole environment or inherits it`,
          );
      }
    }
    return out;
  };

  it.each([
    ['spawnSync("gh", args, { env: process.env });'],
    ['spawnSync("gh", args, { ...process.env });'],
    ['spawnSync("gh", args, { env: { ...process.env, X: "1" } });'],
    ['spawnSync("gh", args, { env: { PATH: "x", ...process.env } });'],
    ['spawnSync("gh", args, { env: process["env"] });'],
    ['spawnSync("gh", args, { env: undefined });'],
    ['spawnSync("gh", args, { cwd });'],
    ['spawnSync("gh", args);'],
    ['execFileSync("git", args);'],
    ['const env = process.env;\nspawnSync("git", args, { env });'],
    [
      'const child = { ...process.env };\nspawnSync("git", args, { env: child });',
    ],
    [
      'function run(cmd, args, env) { return spawnSync(cmd, args, { env }); }\nrun("gh", args, process.env);',
    ],
    [
      'function run(cmd, args, env) { return spawnSync(cmd, args, { env: env }); }\nrun("gh", args, { ...process.env });',
    ],
    [
      'function run(cmd, args, env) { return spawnSync(cmd, args, { env }); }\nconst e = process.env;\nrun("gh", args, e);',
    ],
    [
      'const env: { PATH: string; HOME: string } = process.env;\nspawnSync("git", args, { env });',
    ],
    [
      'const run = (cmd, args, env) => spawnSync(cmd, args, { env });\nrun("gh", args, process.env);',
    ],
    [
      'const run = async (cmd: string, env: NodeJS.ProcessEnv) => spawnSync(cmd, [], { env });\nrun("gh", process.env);',
    ],
    ['const run = env => spawnSync("gh", [], { env });\nrun(process.env);'],
    ['import { env } from "node:process";\nspawnSync("gh", args, { env });'],
    [
      'import { argv, env as e } from "process";\nspawnSync("gh", args, { env: e });',
    ],
    [
      'import * as p from "node:process";\nspawnSync("gh", args, { env: p.env });',
    ],
    ['spawnSync("gh", args, { env: require("process").env });'],
    [
      'const { env } = require("node:process");\nspawnSync("gh", args, { env });',
    ],
    ['const p = process;\nspawnSync("gh", args, { env: p.env });'],
    ['const e = process.env;\nspawnSync("gh", args, { env: { ...e } });'],
    [
      'const e = process.env;\nspawnSync("gh", args, { env: Object.assign({}, e) });',
    ],
    [
      'let e = { PATH: "x" };\ne = process.env;\nspawnSync("gh", args, { env: e });',
    ],
    [
      'let e = { PATH: "x" };\ne = process.env;\nspawnSync("gh", args, { env: { ...e } });',
    ],
    [
      'function api(args, env) { return spawnSync("gh", args, { env: { ...env } }); }\napi(args, process.env);',
    ],
    [
      'function api(args, env) { return spawnSync("gh", args, { env: { PATH: env.PATH, ...env } }); }\napi(args, process.env);',
    ],
    [
      'function gh(args, env) { return run("gh", args, { ...env }); }\nfunction run(cmd, args, env) { return spawnSync(cmd, args, { env }); }\ngh(args, process.env);',
    ],
    [
      'import { spawnSync as run } from "node:child_process";\nrun("gh", [], { env: process.env });',
    ],
    [
      'import { argv } from "node:process";\nimport { execFileSync as x, spawn } from "child_process";\nx("gh", []);',
    ],
    [
      'const { spawnSync: run } = require("node:child_process");\nrun("gh", [], { env: process.env });',
    ],
    [
      'const o = { run(env) { return spawnSync("gh", [], { env }); } };\no.run(process.env);',
    ],
    [
      'class A {\n  run(env) { return spawnSync("gh", [], { env }); }\n  go() { return this.run(process.env); }\n}',
    ],
    [
      'class A {\n  static async run(cmd, env) { return spawnSync(cmd, [], { env }); }\n}\nA.run("gh", process.env);',
    ],
    [
      'const o = { run: (env) => spawnSync("gh", [], { env }) };\no.run(process.env);',
    ],
    [
      'const o = { run: env => spawnSync("gh", [], { env }) };\no?.run(process.env);',
    ],
    [
      'const o = { run: function (env) { return spawnSync("gh", [], { env }); } };\no.run(process.env);',
    ],
    [
      'class A {\n  run = (env) => spawnSync("gh", [], { env });\n  go() { this.run(process.env); }\n}',
    ],
    [
      'const run = function (env) { return spawnSync("gh", [], { env }); };\nrun(process.env);',
    ],
    [
      'function e() { return process.env; }\nspawnSync("gh", [], { env: e() });',
    ],
    [
      'const e = () => ({ ...process.env });\nspawnSync("gh", [], { env: e() });',
    ],
    [
      'async function e() { if (x) return { PATH: "x" }; return { ...process.env }; }\nspawnSync("gh", [], { env: await e() });',
    ],
    [
      'function e() { const x = process.env; return x; }\nspawnSync("gh", [], { env: e() });',
    ],
    [
      'function e(x) { return { ...x }; }\nconst p = process.env;\nspawnSync("gh", [], { env: e(p) });',
    ],
    [
      'const o = { e() { return process.env; } };\nspawnSync("gh", [], { env: o.e() });',
    ],
    ['const o = { env: process.env };\nspawnSync("gh", [], { env: o.env });'],
    [
      'const env = process.env;\nconst o = { env };\nspawnSync("gh", [], { env: o.env });',
    ],
    [
      'const o = { "env": process.env };\nspawnSync("gh", [], { env: o["env"] });',
    ],
    [
      'let o = {};\no = { env: { ...process.env } };\nspawnSync("gh", [], { env: o.env });',
    ],
    [
      'const o = {};\no.env = process.env;\nspawnSync("gh", [], { env: o.env });',
    ],
    [
      'class A {\n  #run(env) { return spawnSync("gh", [], { env }); }\n  go() { return this.#run(process.env); }\n}',
    ],
    [
      'class A {\n  #e() { return process.env; }\n  go() { return spawnSync("gh", [], { env: this.#e() }); }\n}',
    ],
    [
      'function e() { return process.env; }\nspawnSync("gh", [], { env: e?.() });',
    ],
    [
      'const o = { e() { return process.env; } };\nspawnSync("gh", [], { env: o.e?.() });',
    ],
    [
      'const o = { run(env) { return spawnSync("gh", [], { env }); } };\no.run?.(process.env);',
    ],
    ['const run = (env) => spawnSync("gh", [], { env });\nrun?.(process.env);'],
    ['spawnSync?.("gh", []);'],
    [
      'const env = process.env;\nconst run = ({ env }) => spawnSync("git", [], { env });\nrun({ env });',
    ],
    [
      'const env = process.env;\nconst run = ({ cwd = ".", env }) => spawnSync("git", [], { env });\nrun({ env });',
    ],
    [
      'import { env } from "node:process";\nconst run = ({ env }) => spawnSync("git", [], { env });\nrun({ env });',
    ],
    [
      'import { env } from "node:process";\nconst run = ({ cwd = ".", env }) => spawnSync("git", [], { env });\nrun({ env });',
    ],
    [
      'const env = process.env;\nexport function run([a, { env }]) { return spawnSync("git", [], { env }); }',
    ],
    [
      'const e = process.env;\nconst run = ({ env: e, child = { ...e } }) => spawnSync("git", [], { env: e });\nrun(o);',
    ],
    [
      'const o = { env: process.env };\nconst run = ({ cwd = ".", o }) => spawnSync("git", [], { env: o.env });\nrun({ o });',
    ],
    [
      'const o = { env: process.env };\nconst run = ({ o }) => spawnSync("git", [], { env: o.env });\nrun({ o });',
    ],
    [
      'const run = (env, { cwd = env.PWD }) => spawnSync("git", [], { env });\nrun(process.env, {});',
    ],
    [
      'let e = { PATH: "x" };\ne =\n  process.env;\nspawnSync("gh", args, { env: e });',
    ],
    [
      'let o = { env: {} };\no.env =\n  process.env;\nspawnSync("gh", args, { env: o.env });',
    ],
    ['const e =\n  process.env;\nspawnSync("gh", args, { env: e });'],
    ['const e =\n  a ??\n  process.env;\nspawnSync("gh", args, { env: e });'],
    [
      'const e =\n  a ?? // the caller may pass one\n  process.env;\nspawnSync("gh", args, { env: e });',
    ],
    [
      'const e =\n  a ?? /* the caller may pass one */\n  process.env;\nspawnSync("gh", args, { env: e });',
    ],
    [
      'const e =\n  a ?? /* one */ // and another\n  process.env;\nspawnSync("gh", args, { env: e });',
    ],
    [
      "const e =\n  " +
        "a".repeat(60) +
        ' ??\n  process.env;\nspawnSync("gh", args, { env: e });',
    ],
    [
      'const e = a\n  ? { PATH: "x" }\n  : process.env;\nspawnSync("gh", args, { env: e });',
    ],
    [
      'const e = base\n  .x(1)\n  .y(process.env);\nspawnSync("gh", args, { env: e });',
    ],
  ])("[RELEASE-014] the child environment check finds %j", (source) => {
    expect(childEnvProblems(source)).not.toEqual([]);
  });

  it.each([
    [
      'spawnSync("gh", args, { env: { PATH: process.env.PATH, HOME: process.env.HOME } });',
    ],
    [
      'spawnSync("gh", args, { cwd, env: { PATH: env.PATH }, encoding: "utf8" });',
    ],
    [
      'const child = { PATH: env.PATH, ...(env.X === undefined ? {} : { X: env.X }) };\nspawnSync("bun", args, { env: child });',
    ],
    [
      'function run(cmd, args, env) { return spawnSync(cmd, args, { env }); }\nrun("gh", args, { PATH: process.env.PATH });',
    ],
    ['spawnSync("tar", args, { env: { PATH: process.env.PATH ?? "" } });'],
    [
      'const env: { PATH: string } = { PATH: process.env.PATH ?? "" };\nspawnSync("git", args, { env });',
    ],
    [
      'const env = process.env;\nfunction run(env) { return spawnSync("gh", [], { env }); }\nrun({ PATH: env.PATH });',
    ],
    ['import { env } from "./other.mjs";\nspawnSync("gh", args, { env });'],
    [
      'const s = "spawnSync(x)"; // spawnSync("gh", args)\nRE.exec(text); f(process.env);',
    ],
    ['const p = process;\nspawnSync("gh", args, { env: { PATH: o.p.env } });'],
    [
      'function api(args, env) { return spawnSync("gh", args, { env: { PATH: env.PATH, ...ghEnv(env) } }); }\napi(args, process.env);',
    ],
    [
      'let e = process.env.PATH;\ne = "x";\nspawnSync("gh", args, { env: { PATH: e } });',
    ],
    [
      'const env = process.env;\nconst run = ({ a, ...env }) => spawnSync("gh", [], { env });',
    ],
    [
      'function e() { return { PATH: process.env.PATH }; }\nspawnSync("gh", [], { env: e() });',
    ],
    [
      'function e() { const f = () => { return process.env; }; return { PATH: "x" }; }\nspawnSync("gh", [], { env: e() });',
    ],
    [
      'import { networkEnv } from "./network-env.mjs";\nspawnSync("gh", [], { env: networkEnv() });',
    ],
    ['spawnSync("gh", [], { env: gitEnv(process.env.PATH) });'],
    ['const o = { env: { PATH: "x" } };\nspawnSync("gh", [], { env: o.env });'],
    [
      'const o = { run(env) { return spawnSync("gh", [], { env }); } };\no.run({ PATH: "x" });',
    ],
    [
      'class A {\n  run(env) { return spawnSync("gh", [], { env }); }\n  go() { return this.run({ PATH: process.env.PATH }); }\n}',
    ],
    [
      'class A {\n  #run(env) { return spawnSync("gh", [], { env }); }\n  go() { return this.#run({ PATH: "x" }); }\n}',
    ],
    [
      'class A {\n  #e() { return { PATH: "x" }; }\n  go() { return spawnSync("gh", [], { env: this.#e() }); }\n}',
    ],
    [
      'function e() { return { PATH: "x" }; }\nspawnSync("gh", [], { env: e?.() });',
    ],
    [
      'const o = { run(env) { return spawnSync("gh", [], { env }); } };\no.run?.({ PATH: "x" });',
    ],
    [
      'import { spawnSync as run } from "node:child_process";\nrun("gh", [], { env: { PATH: "x" } });',
    ],
    [
      'import { exec as run } from "node:child_process";\nRE.exec(text); o.run(); run("gh", { env: { PATH: "x" } });',
    ],
    [
      'const run = ({ env }) => spawnSync("git", [], { env });\nrun({ env: { PATH: "x" } });',
    ],
    [
      'import { env } from "node:process";\nclass B {\n  constructor(private env: X) {\n    spawnSync("git", [], { env });\n  }\n}\nnew B({ PATH: env.PATH });',
    ],
    [
      'function run(a, b) { run(b, a); return spawnSync("git", [], { env: a }); }\nrun({ PATH: "x" }, {});',
    ],
    [
      'const o = { env: process.env };\nconst run = (o) => spawnSync("git", [], { env: o.env });\nrun({ env: { PATH: "x" } });',
    ],
    [
      'const env = process.env;\nconst run = (env, { my_env }) => spawnSync("git", [], { env });\nrun({ PATH: "x" }, {});',
    ],
    [
      'const env = process.env;\nconst run = (env, { envs }) => spawnSync("git", [], { env });\nrun({ PATH: "x" }, {});',
    ],
  ])("[RELEASE-014] the child environment check accepts %j", (source) => {
    expect(childEnvProblems(source)).toEqual([]);
  });

  it.each(scripts)(
    "[RELEASE-014] scripts/%s gives every child process an environment built from names",
    (file) => {
      expect(childEnvProblems(read(`scripts/${file}`))).toEqual([]);
    },
  );

  it.each(WORKFLOWS)(
    "[RELEASE-006] %s takes its repository from the running repository",
    (file) => {
      const text = read(join(".github/workflows", file));
      expect(text).not.toMatch(/goodmustache/);
      const repos = [...text.matchAll(/^\s*GH_REPO:\s*(.+)$/gm)].map(
        (m) => m[1],
      );
      if (file === "publish.yml") expect(repos.length).toBeGreaterThan(0);
      for (const r of repos) expect(r).toBe("${{ github.repository }}");
    },
  );
});

describe("gitignore release output", () => {
  const check = (path: string) => {
    const dir = tempDir("ignore-");
    cpSync(join(root, ".gitignore"), join(dir, ".gitignore"));
    const git = (...args: string[]) =>
      spawnSync("git", args, { cwd: dir, encoding: "utf8", env: testEnv() });
    expect(git("init", "-q").status).toBe(0);
    return git("check-ignore", "--no-index", path);
  };

  it.each(["_site/index.html", "_out/version.json", "notes.md"])(
    "[RELEASE-004] ignores %s at the repo root",
    (path) => {
      expect(check(path)).toMatchObject({
        status: 0,
        stdout: `${path}\n`,
        stderr: "",
      });
    },
  );

  it.each(["a/_site/x", "a/_out/x", "a/notes.md"])(
    "[RELEASE-004] does not ignore the nested %s",
    (path) => {
      expect(check(path)).toMatchObject({ status: 1, stdout: "", stderr: "" });
    },
  );
});

describe("prune grace [RELEASE-004]", () => {
  it("[RELEASE-004] never prunes an asset younger than twice the deploy job's timeout", () => {
    // Kills changing the deploy job's timeout or the prune's cutoff without the other, which lets a build
    // that a running deploy listed be pruned under it.
    const publish = loadWorkflow("publish.yml");
    const prune = publish.jobs["publish-delta"]!.steps.find(
      (s) => s.name === "Prune old assets",
    )!;
    const cutoffs = [...prune.run!.matchAll(/\$now - (\d+)\)/g)].map((m) =>
      Number(m[1]),
    );
    expect(cutoffs).toEqual([
      2 * publish.jobs["deploy"]!["timeout-minutes"]! * 60,
    ]);
  });
});
