// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/release.md: the structure and wiring of the workflows.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { replaceUntilStable } from "../scripts/cli.mjs";
import { afterAll, describe, expect, it, vi } from "vitest";
import { evaluate, interpolate, loadWorkflow, removeTempDirs, root, runJob, shells, tempDir, type Job, type Need, type State, type Step, type Workflow } from "./helpers/workflow.js";
import { committedLock, installedSchemaVersion, lockedSchemaCommit } from "./helpers/lock.ts";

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
/** The commit the real lockfile locks, which the pin's tag names. */
const PINNED = lockedSchemaCommit(committedLock(root));
const UPSTREAMS = '"$RUNNER_TEMP/upstreams.json"';
const upstreamRun = (channel: string) => `node scripts/upstream.mjs install --channel ${channel} --out ${UPSTREAMS}`;
const UPSTREAM_ENV = {
  GH_TOKEN: "${{ github.token }}",
  SF2E_SCHEMA_REPO: "${{ vars.SF2E_SCHEMA_REPO }}",
  SF2E_SCHEMA_VERSION: "${{ vars.SF2E_SCHEMA_VERSION }}",
};
const CHECKS = ["pnpm guard", "pnpm typecheck", "pnpm test", "pnpm validate", "pnpm validate:fixtures", "pnpm attribution:check"];
const commitObject = (sha: string) => ({ type: "commit", sha });

const needsOf = (job: Job) => (job.needs === undefined ? [] : [job.needs].flat());
const transitive = (name: string): string[] => needsOf(jobs[name]!).flatMap((n) => [n, ...transitive(n)]);
const uses = (job: Job, action: string) => job.steps.filter((s) => s.uses?.startsWith(`${action}@`));
const stepIndex = (job: Job, text: string) => {
  const i = job.steps.findIndex((s) => s.run?.includes(text));
  expect(i, text).toBeGreaterThanOrEqual(0);
  return i;
};

const git = (dir: string, ...args: string[]) => {
  const r = spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, encoding: "utf8" });
  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
  return r.stdout.trim();
};
/** A repository with the real scripts. */
function scriptsRepo(): string {
  const dir = tempDir("repo-");
  cpSync(join(root, "scripts"), join(dir, "scripts"), { recursive: true });
  git(dir, "init", "-q");
  return dir;
}

vi.setConfig({ testTimeout: 30_000 });
afterAll(removeTempDirs);

describe("triggers [RELEASE-004]", () => {
  it("[RELEASE-004] runs on pushes to main, one schedule and manually per channel", () => {
    expect(Object.keys(workflow.on).sort()).toEqual(["push", "schedule", "workflow_dispatch"]);
    expect(workflow.on["push"]).toEqual({ branches: ["main"] });
    const schedule = workflow.on["schedule"] as { cron: string }[];
    expect(schedule).toHaveLength(1);
    expect(schedule[0]!.cron).toMatch(/^([1-9]|[1-5]\d) \*\/6 \* \* \*$/);
    const { inputs } = workflow.on["workflow_dispatch"] as { inputs: Record<string, { type: string; options: string[] }> };
    expect(Object.keys(inputs)).toEqual(["channel"]);
    expect(inputs["channel"]).toMatchObject({ type: "choice", options: ["delta", "semver"] });
  });

  it("[RELEASE-004] plans delta unless a manual run chose semver", () => {
    expect(jobs["plan-delta"]!.if).toBe(`${GUARD} && inputs.channel != 'semver'`);
    expect(jobs["build-delta"]!.if).toBe(`${GUARD} && needs.plan-delta.outputs.build == 'true'`);
  });

  it("[RELEASE-002] plans semver only on a push or a manual semver run", () => {
    expect(jobs["plan-semver"]!.if).toBe(`${GUARD} && (github.event_name == 'push' || inputs.channel == 'semver')`);
    expect(jobs["build-semver"]!.if).toBe(
      `${GUARD} && (needs.plan-semver.outputs.release == 'true' || needs.plan-semver.outputs.rebuild == 'true')`,
    );
  });

  it("[RELEASE-002] plans semver with the full history, and passes the commit before the push", () => {
    const job = jobs["plan-semver"]!;
    expect(uses(job, "actions/checkout")[0]!.with).toMatchObject({ "fetch-depth": 0 });
    const plan = job.steps.find((s) => s.run?.includes("release.mjs plan"))!;
    expect(plan.env).toEqual({ BEFORE: "${{ github.event.before }}" });
    expect(job.outputs).toEqual(
      Object.fromEntries(["release", "rebuild", "tag"].map((k) => [k, `\${{ steps.${plan.id}.outputs.${k} }}`])),
    );
  });

  it("[RELEASE-002] a rebuild checks out the tag", () => {
    expect(uses(jobs["build-semver"]!, "actions/checkout")[0]!.with!["ref"]).toBe(
      "${{ needs.plan-semver.outputs.rebuild == 'true' && format('refs/tags/{0}', needs.plan-semver.outputs.tag) || github.sha }}",
    );
  });
});

describe("publish order [RELEASE-004]", () => {
  it("[RELEASE-004] publish-delta uploads assets before it moves the tag, and prunes after", () => {
    const job = jobs["publish-delta"]!;
    const create = stepIndex(job, "gh release create delta");
    const upload = stepIndex(job, "gh release upload delta");
    const move = stepIndex(job, "git/refs/tags/delta");
    const prune = stepIndex(job, "releases/assets/");
    expect(Math.max(create, upload)).toBeLessThan(move);
    expect(move).toBeLessThan(prune);
  });

  it("[RELEASE-005] nothing replaces an uploaded asset", () => {
    expect(read(".github/workflows/publish.yml")).not.toContain("--clobber");
  });

  it("[RELEASE-004] only pruning may fail without failing its job, in either workflow", () => {
    const tolerant = [workflow, ci].flatMap((wf) =>
      Object.entries(wf.jobs).flatMap(([name, job]) => {
        expect(job, name).not.toHaveProperty("continue-on-error");
        return job.steps.filter((s) => "continue-on-error" in s).map((s) => [name, s.name, s["continue-on-error"]]);
      }),
    );
    expect(tolerant).toEqual([["publish-delta", "Prune old assets", true]]);
  });

  it.each([
    ["publish.yml", "build-delta"],
    ["publish.yml", "build-semver"],
    ["ci.yml", "check"],
  ])("[RELEASE-007] no check or build step of %s %s can be skipped", (file, name) => {
    const job = loadWorkflow(file).jobs[name]!;
    const conditional = job.steps.filter((s) => s.run !== undefined && "if" in s).map((s) => s.name ?? s.run);
    expect(conditional).toEqual([]);
  });

  it("[RELEASE-003] generated notes are used only with a start tag", () => {
    const text = read(".github/workflows/publish.yml");
    const lines = text.split("\n").filter((l) => l.includes("--generate-notes"));
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) expect(l).toMatch(/--generate-notes --notes-start-tag "\$PREVIOUS"/);
  });

  it("[RELEASE-003] the notes come from plan-semver in their own artifact", () => {
    const plan = uses(jobs["plan-semver"]!, "actions/upload-artifact");
    expect(plan.map((s) => s.with)).toEqual([expect.objectContaining({ name: "notes", path: "notes.md" })]);
    const names = uses(jobs["publish-semver"]!, "actions/download-artifact").map((s) => s.with!["name"]);
    expect(names.sort()).toEqual(["notes", "semver"]);
  });
});

describe("channel independence and permissions [RELEASE-007]", () => {
  it("[RELEASE-007] has exactly the planned jobs", () => {
    expect(Object.keys(jobs).sort()).toEqual(
      ["build-delta", "build-semver", "deploy", "plan-delta", "plan-semver", "publish-delta", "publish-semver"].sort(),
    );
  });

  it.each(Object.keys(jobs))("[RELEASE-007] %s runs only on main", (name) => {
    const condition = jobs[name]!.if!;
    expect(condition === GUARD || condition.startsWith(`${GUARD} && `)).toBe(true);
    // A top-level || would bypass the guard.
    expect(jobs[name]!.if!.replace(/\([^()]*\)/g, "")).not.toContain("||");
  });

  it("[RELEASE-007] no delta job needs a semver job or the reverse", () => {
    for (const name of Object.keys(jobs).filter((n) => n !== "deploy")) {
      const other = name.endsWith("-delta") ? "-semver" : "-delta";
      expect(transitive(name).filter((n) => n.endsWith(other)), name).toEqual([]);
    }
    expect(transitive("publish-delta")).toEqual(["build-delta", "plan-delta"]);
    expect(new Set(transitive("publish-semver"))).toEqual(new Set(["plan-semver", "build-semver"]));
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

  it.each(PUBLISH)("[RELEASE-007] %s doesn't check out the repository or run its dependencies", (name) => {
    const job = jobs[name]!;
    expect(uses(job, "actions/checkout")).toEqual([]);
    expect(JSON.stringify(job)).not.toContain("pnpm");
    expect(job.steps.filter((s) => s.uses).every((s) => s.uses!.startsWith("actions/download-artifact@"))).toBe(true);
    expect(job.env).toMatchObject({ GH_REPO: "${{ github.repository }}", GH_TOKEN: "${{ github.token }}" });
  });

  it.each(PUBLISH)("[RELEASE-007] %s queues every pending run in its own concurrency group", (name) => {
    expect(jobs[name]!.concurrency).toEqual({ group: name.replace("publish-", ""), queue: "max" });
  });

  it("[RELEASE-007] checkouts don't keep credentials", () => {
    for (const [name, job] of Object.entries(jobs)) {
      for (const s of uses(job, "actions/checkout")) expect(s.with, name).toMatchObject({ "persist-credentials": false });
    }
  });

  it.each(["publish.yml", "ci.yml"])("[RELEASE-007] %s run blocks use bash and take values only from the environment", (file) => {
    const wf = loadWorkflow(file);
    expect(wf.defaults).toEqual({ run: { shell: "bash" } });
    const steps: Step[] = Object.values(wf.jobs).flatMap((j) => j.steps);
    for (const s of steps) {
      expect(s.shell).toBeUndefined();
      expect(s.run ?? "").not.toContain("${{");
    }
  });

  it("[RELEASE-007] deploy runs when either publish job succeeds, and on every scheduled run", () => {
    const job = jobs["deploy"]!;
    expect(needsOf(job).sort()).toEqual(PUBLISH);
    expect(job.if).toBe(
      `${GUARD} && !cancelled() && (needs.publish-delta.result == 'success' || needs.publish-semver.result == 'success' || github.event_name == 'schedule')`,
    );
    expect(job.concurrency).toEqual({ group: "pages", "cancel-in-progress": false });
  });

  it("[RELEASE-005] deploy assembles the site without installing dependencies", () => {
    const job = jobs["deploy"]!;
    expect(job.steps.flatMap((s) => s.run ?? [])).toEqual(["node scripts/pages.mjs --out _site"]);
    expect(JSON.stringify(job)).not.toContain("pnpm");
    expect(job.environment).toEqual({ name: "github-pages", url: "${{ steps.deployment.outputs.page_url }}" });
    expect(job.steps.find((s) => s.id === "deployment")!.uses).toBe("actions/deploy-pages@v5");
    expect(uses(job, "actions/upload-pages-artifact")[0]!.with).toMatchObject({ path: "_site" });
  });
});

describe("the publish workflow", () => {
  it("[RELEASE-007] has no concurrency group of its own", () => {
    expect(workflow).not.toHaveProperty("concurrency");
  });

  it.each(Object.keys(jobs))("[RELEASE-007] %s has a timeout", (name) => {
    expect(jobs[name]!["timeout-minutes"]).toBe(name.startsWith("build-") || name === "deploy" ? 15 : 10);
  });
});

describe("builds", () => {
  it.each(["delta", "semver"])("[RELEASE-004] build-%s installs the schema, checks, then builds the site and the archive within a time limit", (channel) => {
    const job = jobs[`build-${channel}`]!;
    expect(job["timeout-minutes"]).toBe(15);
    const runs = job.steps.flatMap((s) => (s.run ? [s.run.trim()] : []));
    expect(runs.slice(0, 7)).toEqual([upstreamRun(channel), ...CHECKS]);
    expect(runs).toHaveLength(9);
    expect(runs[7]).toContain(`node scripts/build-site.mjs --channel ${channel} --commit "${channel === "delta" ? "$GITHUB_SHA" : "$commit"}" --upstreams ${UPSTREAMS} --out _site`);
    expect(runs[8]).toBe(
      channel === "delta"
        ? 'node scripts/build-archive.mjs --site _site --prefix "sf2e-data-$GITHUB_SHA" --out _out/sf2e-data.tar.gz'
        : 'node scripts/build-archive.mjs --site _site --prefix "sf2e-data-$TAG" --out "_out/sf2e-data-$TAG.tar.gz"',
    );
    const first = job.steps.findIndex((s) => s.run);
    expect(job.steps.slice(0, first).map((s) => s.uses)).toEqual(["actions/checkout@v7", "pnpm/action-setup@v6", "actions/setup-node@v7"]);
  });

  /** A repository with the real scripts, tools and sources at version 1.2.3, whose HEAD isn't the run's commit. */
  function dataRepo() {
    const dir = tempDir("repo-");
    for (const d of ["scripts", "tools", "sources"]) cpSync(join(root, d), join(dir, d), { recursive: true });
    for (const f of ["reserved-terms.yaml", "LICENSE", "NOTICE", "LEGAL.md", "ATTRIBUTION.md", ".gitignore"]) cpSync(join(root, f), join(dir, f));
    writeFileSync(join(dir, "pnpm-lock.yaml"), committedLock(root));
    const pkg = JSON.parse(read("package.json"));
    pkg.dependencies["@goodmustache/sf2e-schema"] = PIN;
    writeFileSync(join(dir, "package.json"), JSON.stringify({ ...pkg, version: "1.2.3" }, null, 2));
    git(dir, "init", "-q");
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "a");
    git(dir, "commit", "-q", "--allow-empty", "-m", "b");
    // A rebuild's checkout isn't at the run's commit.
    return { work: dir, sha: git(dir, "rev-parse", "HEAD"), runSha: git(dir, "rev-parse", "HEAD~1") };
  }

  const SCHEMA_DELTA = "e".repeat(40);
  /** A schema repository with the pin's tag and a complete delta build of SCHEMA_DELTA. */
  const schemaRepo = (): Partial<State> => {
    const info = JSON.stringify({ channel: "delta", version: INSTALLED, commit: SCHEMA_DELTA, upstreams: {} });
    const names = [`site-${SCHEMA_DELTA}-3-1.tar.gz`, `version-${SCHEMA_DELTA}-3-1.json`, `sf2e-schema-${SCHEMA_DELTA}-3-1.tar.gz`];
    return {
      refs: { [`tags/v${INSTALLED}`]: commitObject(PINNED), "tags/delta": commitObject(SCHEMA_DELTA) },
      releases: [{ id: 70, tag_name: "delta", draft: false, prerelease: true, assets: names.map((name, i) => ({ id: 71 + i, name, state: "uploaded", text: info })) }],
    };
  };
  const buildNeeds = (channel: string): Record<string, Need> =>
    channel === "delta" ? { "plan-delta": { outputs: { build: "true" } } } : { "plan-semver": { outputs: { release: "true", rebuild: "false", tag: "v1.2.3" } } };
  const list = (file: string) => spawnSync("tar", ["-tzf", file], { encoding: "utf8" }).stdout.split("\n").filter((l) => l && !l.endsWith("/")).sort();

  it.each([
    ["delta", "the default schema", {}, SCHEMA],
    ["semver", "the default schema", {}, SCHEMA],
    ["delta", "an overridden schema", { SF2E_SCHEMA_REPO: "fork/schema", SF2E_SCHEMA_VERSION: "v9.9.9" }, "fork/schema"],
    ["semver", "an overridden schema", { SF2E_SCHEMA_REPO: "fork/schema", SF2E_SCHEMA_VERSION: `v${INSTALLED}` }, "fork/schema"],
  ])("[RELEASE-005] build-%s with %s produces the assets", async (channel, _name, vars, repo) => {
    const { work, sha, runSha } = dataRepo();
    const needs = buildNeeds(channel);
    const r = await runJob({ job: `build-${channel}`, shell: shells[0]!, work, sha: runSha, runId: "41", attempt: "2", needs, vars, state: { repos: { [repo]: schemaRepo() } } });
    expect(r.failed, r.output).toBeUndefined();
    expect(r.ok).toBe(true);
    expect(r.pnpm.map((c) => c.argv.join(" "))).toEqual([
      channel === "semver" && repo === SCHEMA ? "install --frozen-lockfile" : "install --no-frozen-lockfile",
      ...CHECKS.map((c) => c.replace("pnpm ", "")),
    ]);
    expect(r.pnpm.every((c) => !c.ghToken)).toBe(true);
    // The installed schema's version reaches the checks through GITHUB_ENV.
    const test = r.pnpm.filter((c) => c.argv.join(" ") === "test");
    expect(test.map((c) => c.expected)).toEqual([INSTALLED]);

    const archive = channel === "delta" ? "sf2e-data.tar.gz" : "sf2e-data-v1.2.3.tar.gz";
    const uploaded = uses(jobs[`build-${channel}`]!, "actions/upload-artifact")[0]!.with!;
    expect(uploaded).toMatchObject({ name: channel, path: "_out", "if-no-files-found": "error" });
    expect(r.uploads).toEqual({ [channel]: [archive, "site.tar.gz", "version.json"].sort() });
    const out = join(work, "_out");
    const upstream = { repo, ref: channel === "delta" ? "delta" : `v${INSTALLED}`, commit: channel === "delta" ? SCHEMA_DELTA : PINNED };
    expect(JSON.parse(readFileSync(join(out, "version.json"), "utf8"))).toEqual({ channel, version: "1.2.3", commit: channel === "delta" ? runSha : sha, upstreams: { "sf2e-schema": upstream } });

    const site = list(join(out, "site.tar.gz"));
    expect(site).toEqual(expect.arrayContaining(["./index.html", "./version.json", "./v1/index.json"]));
    const v1 = site.filter((f) => f.startsWith("./v1/"));
    expect(site).toEqual(["./index.html", ...v1, "./version.json"].sort());
    // Delta's directory names the run's commit and not the run or attempt, so a re-run of publish-delta alone still matches it.
    const prefix = channel === "delta" ? `sf2e-data-${runSha}` : "sf2e-data-v1.2.3";
    const entries = list(join(out, archive));
    expect(new Set(entries.map((f) => f.split("/")[0]))).toEqual(new Set([prefix]));
    expect(entries).toEqual(
      [...v1.map((f) => f.slice(2)), "LICENSE", "NOTICE", "LEGAL.md", "ATTRIBUTION.md"].map((f) => `${prefix}/${f}`).sort(),
    );
  });

  it.each(["delta", "semver"])("[RELEASE-006] build-%s stops before pnpm when the schema can't be resolved", async (channel) => {
    const { work, runSha } = dataRepo();
    const needs = buildNeeds(channel);
    const r = await runJob({ job: `build-${channel}`, shell: shells[0]!, work, sha: runSha, needs, state: { repos: { "fork/schema": schemaRepo() } } });
    expect(r.ok).toBe(false);
    expect(r.failed).toBe("Install the schema");
    expect(r.output).toContain(SCHEMA);
    expect(r.pnpm).toEqual([]);
    expect(r.uploads).toEqual({});
  });
});

describe("wiring", () => {
  type Trigger = { event: string; channel?: string; work: string; sha: string; before?: string; state?: Partial<State>; vars?: Record<string, string> };
  type Ran = { results: Record<string, string>; outputs: Record<string, Record<string, string>>; uploads: Record<string, string[]>; failed: string[]; output: string };

  /** Runs the workflow as Actions would. The plan jobs' steps really run; every other job that isn't skipped succeeds. */
  async function runWorkflow(t: Trigger): Promise<Ran> {
    const ran: Ran = { results: {}, outputs: {}, uploads: {}, failed: [], output: "" };
    const github = { ref: "refs/heads/main", event_name: t.event, sha: t.sha, event: { before: t.before ?? "" }, repository: "o/r", run_attempt: "1", token: "t" };
    const order = Object.keys(jobs);
    for (const name of order) {
      const job = jobs[name]!;
      for (const n of needsOf(job)) expect(order.indexOf(n), `${name} comes after ${n}`).toBeLessThan(order.indexOf(name));
      const needs = Object.fromEntries(needsOf(job).map((n): [string, Need] => [n, { result: ran.results[n]!, outputs: ran.outputs[n]! }]));
      const context = { github, vars: t.vars ?? {}, inputs: t.channel === undefined ? {} : { channel: t.channel }, needs, steps: {} };
      const implicit = /\b(success|failure|always|cancelled)\(/.test(job.if!) || Object.values(needs).every((n) => n.result === "success");
      ran.outputs[name] = {};
      if (!(implicit && evaluate(job.if!, context))) {
        ran.results[name] = "skipped";
        continue;
      }
      ran.results[name] = "success";
      if (name.startsWith("plan-")) {
        const r = await runJob({ job: name, shell: shells[0]!, work: t.work, sha: t.sha, event: t.event, before: t.before ?? "", state: t.state ?? {}, vars: t.vars ?? {} });
        ran.output += r.output;
        ran.outputs[name] = r.outputs;
        Object.assign(ran.uploads, r.uploads);
        if (!r.ok) {
          ran.failed.push(name);
          ran.results[name] = "failure";
        }
      } else {
        for (const v of [job.env, ...job.steps.flatMap((s) => [s.env, s.with])].flatMap((x) => Object.values(x ?? {}))) {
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
      writeFileSync(join(work, "package.json"), JSON.stringify({ version: v, dependencies: { "@goodmustache/sf2e-schema": PIN } }));
      writeFileSync(join(work, "CHANGELOG.md"), [...new Set(versions.slice(0, i + 1))].reverse().map((x) => `## ${x}\n\nNotes ${x}.\n`).join("\n"));
      git(work, "add", ".");
      git(work, "commit", "-q", "--allow-empty", "-m", `${v} ${i}`);
      if (tags.includes(v)) git(work, "tag", "-f", `v${v}`);
      return git(work, "rev-parse", "HEAD");
    });
    return { work, sha: shas.at(-1)!, before: shas.at(-2) ?? "0".repeat(40) };
  }
  const ran = (r: Ran) => Object.keys(r.results).filter((n) => r.results[n] === "success");
  const DELTA = ["plan-delta", "build-delta", "publish-delta"];
  const SEMVER = ["plan-semver", "build-semver", "publish-semver"];

  it("[RELEASE-002] a push that keeps the version publishes delta only", async () => {
    const r = await runWorkflow({ event: "push", ...versionsRepo(["0.1.0", "0.1.0"], ["0.1.0"]) });
    expect(r.failed).toEqual([]);
    expect(r.outputs["plan-delta"]).toEqual({ build: "true" });
    expect(r.outputs["plan-semver"]).toEqual({ release: "false", rebuild: "false", tag: "" });
    expect(r.uploads).toEqual({});
    expect(ran(r)).toEqual([...DELTA, "plan-semver", "deploy"]);
  });

  it("[RELEASE-002] a push that changes the version publishes both channels", async () => {
    const repo = versionsRepo(["0.1.0", "0.2.0"], ["0.1.0"]);
    const r = await runWorkflow({ event: "push", ...repo });
    expect(r.failed).toEqual([]);
    expect(r.outputs["plan-semver"]).toEqual({ release: "true", rebuild: "false", tag: "v0.2.0" });
    expect(r.uploads).toEqual({ notes: ["notes.md"] });
    expect(readFileSync(join(repo.work, "notes.md"), "utf8")).toBe("Notes 0.2.0.");
    expect(ran(r)).toEqual([...DELTA, ...SEMVER, "deploy"]);
    const checkout = uses(jobs["build-semver"]!, "actions/checkout")[0]!.with!["ref"];
    expect(interpolate(checkout, { github: { sha: repo.sha }, needs: { "plan-semver": { outputs: r.outputs["plan-semver"] } } })).toBe(repo.sha);
  });

  it("[RELEASE-002] a manual semver run of a tagged version rebuilds the tag", async () => {
    const repo = versionsRepo(["0.1.0", "0.2.0", "0.2.0"], ["0.1.0"]);
    git(repo.work, "tag", "v0.2.0", "HEAD~1");
    const r = await runWorkflow({ event: "workflow_dispatch", channel: "semver", ...repo });
    expect(r.failed).toEqual([]);
    expect(r.outputs["plan-semver"]).toEqual({ release: "false", rebuild: "true", tag: "v0.2.0" });
    expect(r.uploads).toEqual({ notes: ["notes.md"] });
    expect(ran(r)).toEqual([...SEMVER, "deploy"]);
    const checkout = uses(jobs["build-semver"]!, "actions/checkout")[0]!.with!["ref"];
    expect(interpolate(checkout, { github: { sha: repo.sha }, needs: { "plan-semver": { outputs: r.outputs["plan-semver"] } } })).toBe("refs/tags/v0.2.0");
  });

  it("[RELEASE-002] a manual semver run of an untagged version releases it", async () => {
    const r = await runWorkflow({ event: "workflow_dispatch", channel: "semver", ...versionsRepo(["0.1.0", "0.2.0"], ["0.1.0"]) });
    expect(r.outputs["plan-semver"]).toEqual({ release: "true", rebuild: "false", tag: "v0.2.0" });
    expect(ran(r)).toEqual([...SEMVER, "deploy"]);
  });

  it("[RELEASE-004] a manual delta run publishes delta only", async () => {
    const r = await runWorkflow({ event: "workflow_dispatch", channel: "delta", ...versionsRepo(["0.1.0"], []) });
    expect(r.outputs["plan-delta"]).toEqual({ build: "true" });
    expect(ran(r)).toEqual([...DELTA, "deploy"]);
  });

  const UPSTREAM = "1".repeat(40);
  const MOVED = "2".repeat(40);
  describe.each([
    ["the default schema repository", {}, SCHEMA, "fork/schema"],
    ["an overridden schema repository", { SF2E_SCHEMA_REPO: "fork/schema" }, "fork/schema", SCHEMA],
  ])("a scheduled run with %s", (_name, vars, schemaRepo, otherRepo) => {
    it.each([
      [true, false],
      [true, true],
      [false, false],
      [false, true],
    ])("[RELEASE-004] deploys, and publishes delta unless it is complete and the schema's delta is where it was (complete: %s, moved: %s)", async (complete, moved) => {
      const repo = versionsRepo(["0.1.0"], []);
      const upstreams = { "sf2e-schema": { repo: schemaRepo, ref: "delta", commit: UPSTREAM } };
      const info = JSON.stringify({ channel: "delta", version: "0.1.0", commit: repo.sha, upstreams });
      const assets = [`site-${repo.sha}-9-1.tar.gz`, `version-${repo.sha}-9-1.json`, `sf2e-data-${repo.sha}-9-1.tar.gz`]
        .slice(complete ? 0 : 1)
        .map((name, i) => ({ id: 50 + i, name, state: "uploaded", text: info }));
      // The other repository's delta is where this one's isn't, so reading the wrong one plans wrongly.
      const at = (sha: string) => ({ refs: { "tags/delta": commitObject(sha) } });
      const state: Partial<State> = {
        refs: { "tags/delta": commitObject(repo.sha) },
        releases: [{ id: 1, tag_name: "delta", draft: false, prerelease: true, assets }],
        repos: { [schemaRepo]: at(moved ? MOVED : UPSTREAM), [otherRepo]: at(moved ? UPSTREAM : MOVED) },
      };
      const r = await runWorkflow({ event: "schedule", ...repo, state, vars });
      expect(r.output).toBe("");
      const build = !complete || moved;
      expect(r.outputs["plan-delta"]).toEqual({ build: String(build) });
      expect(ran(r)).toEqual([...(build ? DELTA : ["plan-delta"]), "deploy"]);
    });
  });

  it("[RELEASE-007] a failed semver plan doesn't stop delta", async () => {
    const repo = versionsRepo(["0.2.0", "0.1.0"], ["0.2.0"]);
    const r = await runWorkflow({ event: "push", ...repo });
    expect(r.failed).toEqual(["plan-semver"]);
    expect(ran(r)).toEqual([...DELTA, "deploy"]);
  });

  it.each(Object.keys(jobs))("[RELEASE-007] %s refers only to outputs that exist", (name) => {
    const job = jobs[name]!;
    const check = (text: unknown, steps: Step[]) => {
      for (const [, job_, output] of JSON.stringify(text ?? "").matchAll(/\bneeds\.([\w-]+)\.(?:result|outputs\.([\w-]+))/g)) {
        expect(needsOf(job)).toContain(job_);
        if (output !== undefined) expect(Object.keys(jobs[job_!]!.outputs ?? {})).toContain(output);
      }
      for (const [, id, output] of JSON.stringify(text ?? "").matchAll(/\bsteps\.([\w-]+)\.outputs\.([\w-]+)/g)) {
        const step = steps.find((s) => s.id === id);
        expect(step, `${id} in ${JSON.stringify(text)}`).toBeDefined();
        if (step!.uses) expect([step!.uses, output]).toEqual(["actions/deploy-pages@v5", "page_url"]);
        else if (!step!.run!.includes(".mjs plan")) expect(step!.run).toContain(`echo "${output}=`);
      }
    };
    check([job.if, job.env], []);
    check([job.outputs, job.environment], job.steps);
    job.steps.forEach((s, i) => check([s.if, s.with, s.env], job.steps.slice(0, i)));
  });

  it("[RELEASE-007] every downloaded artifact is uploaded by a needed job", () => {
    const downloads = Object.entries(jobs).flatMap(([name, job]) =>
      uses(job, "actions/download-artifact").map((s) => [name, s.with!["name"]] as const),
    );
    expect(downloads).toEqual([["publish-delta", "delta"], ["publish-semver", "semver"], ["publish-semver", "notes"]]);
    for (const [name, artifact] of downloads) {
      const uploaded = needsOf(jobs[name]!).flatMap((n) => uses(jobs[n]!, "actions/upload-artifact").map((s) => s.with!["name"]));
      expect(uploaded, name).toContain(artifact);
    }
  });

  it("[RELEASE-007] a re-run can upload its artifacts again", () => {
    const uploads = Object.values(jobs).flatMap((job) => uses(job, "actions/upload-artifact"));
    expect(uploads).toHaveLength(3);
    for (const s of uploads) expect(s.with).toMatchObject({ overwrite: true, "if-no-files-found": "error" });
  });

  it("[RELEASE-005] deploy publishes the artifact it uploaded, which no other attempt shares", () => {
    const job = jobs["deploy"]!;
    const uploaded = uses(job, "actions/upload-pages-artifact").map((s) => s.with!["name"]);
    expect(uploaded).toEqual(["github-pages-${{ github.run_attempt }}"]);
    expect(uses(job, "actions/deploy-pages").map((s) => s.with!["artifact_name"])).toEqual(uploaded);
  });
});

const WORKFLOWS: [string, Workflow][] = [
  ["publish.yml", workflow],
  ["ci.yml", ci],
];

describe.each(shells)("run blocks under %s", (shell) => {
  const blocks = WORKFLOWS.flatMap(([file, wf]) =>
    Object.entries(wf.jobs).flatMap(([name, job]) =>
      job.steps.flatMap((s, i) => (s.run ? [[`${file} ${name}: ${s.name ?? s.id ?? i}`, s.run] as const] : [])),
    ),
  );
  it.each(blocks)("[RELEASE-007] %s is valid bash", (_name, run) => {
    const r = spawnSync(shell, ["-n"], { input: run, encoding: "utf8" });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  });
});

describe("pinned actions and replaced workflows", () => {
  it.each(WORKFLOWS)("[RELEASE-007] %s uses the agreed action versions", (_file, wf) => {
    const allowed = new Set([
      "actions/checkout@v7",
      "actions/setup-node@v7",
      "pnpm/action-setup@v6",
      "actions/upload-artifact@v7",
      "actions/download-artifact@v8",
      "actions/configure-pages@v6",
      "actions/upload-pages-artifact@v5",
      "actions/deploy-pages@v5",
    ]);
    const steps = Object.values(wf.jobs).flatMap((j) => j.steps);
    for (const s of steps) if (s.uses) expect(allowed).toContain(s.uses);
    for (const s of steps.filter((x) => x.uses?.startsWith("actions/setup-node@"))) expect(s.with).toMatchObject({ "node-version": 26 });
  });

  it("[RELEASE-007] publish.yml is the only publishing workflow", () => {
    expect(existsSync(join(root, ".github/workflows/pages.yml"))).toBe(false);
    expect(existsSync(join(root, ".github/workflows/release.yml"))).toBe(false);
  });
});

describe("CI [RELEASE-001]", () => {
  const job = ci.jobs["check"]!;

  it("[RELEASE-007] the required check job runs on pushes to main and on pull requests", () => {
    expect(Object.keys(ci.jobs)).toEqual(["check"]);
    expect(ci.on).toEqual({ push: { branches: ["main"] }, pull_request: null });
    expect(ci.permissions).toEqual({ contents: "read" });
    expect(job["timeout-minutes"]).toBe(15);
    expect(job["continue-on-error"]).toBeUndefined();
    expect(job.if).toBeUndefined();
  });

  it("[RELEASE-001] checks out the full history without keeping credentials", () => {
    const checkout = uses(job, "actions/checkout");
    expect(checkout).toHaveLength(1);
    expect(checkout[0]!.with).toEqual({ "fetch-depth": 0, "persist-credentials": false });
  });

  it("[RELEASE-006] installs the default semver schema, then runs every check", () => {
    expect(job.steps.flatMap((s) => (s.run ? [s.run.trim()] : []))).toEqual([
      upstreamRun("semver"),
      "pnpm guard",
      "pnpm spec:check",
      "pnpm release:check",
      "pnpm typecheck",
      "pnpm test",
      "pnpm validate",
      "pnpm validate:fixtures",
      "pnpm attribution:check",
      "pnpm bundle",
    ]);
  });

  it("[RELEASE-001] the check job runs release:check, which nothing can skip or ignore", () => {
    const steps = job.steps.filter((s) => s.run === "pnpm release:check");
    expect(steps).toHaveLength(1);
    for (const x of [job, ...steps]) {
      expect(x.if).toBeUndefined();
      expect(x["continue-on-error"]).toBeUndefined();
    }
    const { scripts } = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
    expect(scripts["release:check"]).toBe("node scripts/release.mjs check");
  });
});

describe("upstream steps [RELEASE-006]", () => {
  const UPSTREAM_JOBS: [string, string, string][] = [
    ["ci.yml", "check", "semver"],
    ["publish.yml", "build-delta", "delta"],
    ["publish.yml", "build-semver", "semver"],
  ];
  const workflowOf = (file: string) => (file === "ci.yml" ? ci : workflow);

  it.each(UPSTREAM_JOBS)("[RELEASE-007] %s %s installs the %s schema before anything else runs, and nothing can skip or ignore it", (file, name, channel) => {
    const job = workflowOf(file).jobs[name]!;
    const steps = job.steps.filter((s) => s.run?.includes("scripts/upstream.mjs"));
    expect(steps).toHaveLength(1);
    const step = steps[0]!;
    expect(job.steps.find((s) => s.run)).toBe(step);
    expect(step.name).toBe("Install the schema");
    expect(step.run!.trim()).toBe(upstreamRun(channel));
    expect(step.env).toEqual(UPSTREAM_ENV);
    expect(step.if).toBeUndefined();
    expect(step["continue-on-error"]).toBeUndefined();
    expect(job["continue-on-error"]).toBeUndefined();
    // A build job's only condition is its guard, tested with the triggers.
    if (file === "ci.yml") expect(job.if).toBeUndefined();
  });

  it("[RELEASE-006] the upstream file is $RUNNER_TEMP/upstreams.json wherever it is named", () => {
    for (const [file] of WORKFLOWS) {
      const text = read(join(".github/workflows", file));
      const named = [...text.matchAll(/\S*upstreams\.json\S*/g)].map((m) => m[0]);
      expect(named.length, file).toBeGreaterThan(0);
      for (const n of named) expect(n, file).toBe(UPSTREAMS);
    }
    for (const name of ["build-delta", "build-semver"]) {
      expect(jobs[name]!.steps.filter((s) => s.run?.includes(`--upstreams ${UPSTREAMS}`))).toHaveLength(1);
    }
  });
});

describe("fork independence [RELEASE-006]", () => {
  const workflowFiles = readdirSync(join(root, ".github/workflows")).filter((f) => /\.ya?ml$/.test(f));
  const VARS = /\bvars\b/;
  const VARIABLE_NAMES = /SF2E_SCHEMA_REPO|SF2E_SCHEMA_VERSION/;

  it("[RELEASE-006] every workflow is checked", () => {
    expect(workflowFiles.sort()).toEqual(WORKFLOWS.map(([f]) => f).sort());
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
    const found: { at: string; env: Record<string, string>; outside: boolean }[] = [];
    const record = (at: string, thing: object, env: Record<string, string> | undefined) => {
      const { env: _env, ...rest } = thing as { env?: unknown };
      const held = Object.fromEntries(Object.entries(env ?? {}).filter(([k, v]) => pattern.test(k) || pattern.test(String(v))));
      const outside = pattern.test(JSON.stringify(rest));
      if (Object.keys(held).length > 0 || outside) found.push({ at, env: held, outside });
    };
    for (const [file, wf] of WORKFLOWS) {
      const { jobs: wfJobs, ...top } = wf;
      record(file, top, wf.env);
      for (const [name, job] of Object.entries(wfJobs)) {
        const { steps, ...rest } = job;
        record(`${file} ${name}`, rest, job.env);
        for (const s of steps) record(`${file} ${name}: ${s.name ?? s.uses ?? s.run}`, s, s.env);
      }
    }
    return found;
  }
  const TOKEN = { GH_TOKEN: "${{ github.token }}" };

  it("[RELEASE-006] only plan-delta's plan step and the upstream steps see the repository variables", () => {
    expect(places(VARS)).toEqual([
      { at: "publish.yml plan-delta: Decide whether to build delta", env: { SF2E_SCHEMA_REPO: "${{ vars.SF2E_SCHEMA_REPO }}" }, outside: false },
      { at: "publish.yml build-delta: Install the schema", env: { SF2E_SCHEMA_REPO: UPSTREAM_ENV.SF2E_SCHEMA_REPO, SF2E_SCHEMA_VERSION: UPSTREAM_ENV.SF2E_SCHEMA_VERSION }, outside: false },
      { at: "publish.yml build-semver: Install the schema", env: { SF2E_SCHEMA_REPO: UPSTREAM_ENV.SF2E_SCHEMA_REPO, SF2E_SCHEMA_VERSION: UPSTREAM_ENV.SF2E_SCHEMA_VERSION }, outside: false },
      { at: "ci.yml check: Install the schema", env: { SF2E_SCHEMA_REPO: UPSTREAM_ENV.SF2E_SCHEMA_REPO, SF2E_SCHEMA_VERSION: UPSTREAM_ENV.SF2E_SCHEMA_VERSION }, outside: false },
    ]);
    expect(read(".github/workflows/publish.yml").match(/\bvars\b/g)).toHaveLength(5);
    expect(read(".github/workflows/ci.yml").match(/\bvars\b/g)).toHaveLength(2);
  });

  it("[RELEASE-006] GH_TOKEN reaches only the steps that call gh", () => {
    expect(places(/GH_TOKEN/)).toEqual([
      { at: "publish.yml plan-delta: Decide whether to build delta", env: TOKEN, outside: false },
      { at: "publish.yml build-delta: Install the schema", env: TOKEN, outside: false },
      { at: "publish.yml publish-delta", env: TOKEN, outside: false },
      { at: "publish.yml build-semver: Install the schema", env: TOKEN, outside: false },
      { at: "publish.yml publish-semver", env: TOKEN, outside: false },
      { at: "publish.yml deploy: Assemble the site", env: TOKEN, outside: false },
      { at: "ci.yml check: Install the schema", env: TOKEN, outside: false },
    ]);
    expect(places(/github\.token|GITHUB_TOKEN|secrets/).map((p) => p.at)).toEqual(places(/GH_TOKEN/).map((p) => p.at));
  });

  const scripts = readdirSync(join(root, "scripts")).filter((f) => f.endsWith(".mjs"));
  /** A script without its comments. */
  const code = (file: string) => replaceUntilStable(read(`scripts/${file}`), /\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

  it("[RELEASE-006] every script is checked", () => {
    expect(scripts).toEqual(
      expect.arrayContaining(["build-archive.mjs", "build-site.mjs", "cli.mjs", "delta.mjs", "pages.mjs", "release.mjs", "upstream-request.mjs", "upstream.mjs"]),
    );
  });

  it.each(scripts)("[RELEASE-006] scripts/%s names the repository variables only if it parses the schema request", (file) => {
    expect(VARIABLE_NAMES.test(code(file))).toBe(file === "upstream-request.mjs");
  });

  it("[RELEASE-006] only the CLIs of delta.mjs and upstream.mjs pass the environment to the schema request", () => {
    const callers = scripts.filter((f) => f !== "upstream-request.mjs" && /\bschemaRequest\b/.test(code(f)));
    expect(callers.sort()).toEqual(["delta.mjs", "upstream.mjs"]);
    expect(scripts.filter((f) => /\benv: process\.env\b/.test(code(f))).sort()).toEqual(["delta.mjs", "upstream.mjs"]);
  });

  it.each(scripts)("[RELEASE-006] scripts/%s reads GITHUB_ACTIONS and GITHUB_ENV only if it installs the schema", (file) => {
    expect(/GITHUB_ACTIONS|GITHUB_ENV/.test(code(file))).toBe(file === "upstream.mjs");
  });

  /** Reads of the environment in a script, other than of a named variable that is allowed. */
  const ALLOWED_ENV = ["GITHUB_REPOSITORY", "GH_REPO", "GITHUB_ACTIONS", "GITHUB_ENV", "SF2E_SCHEMA_REPO", "SF2E_SCHEMA_VERSION", "PATH"];
  const otherReads = (source: string) =>
    [...source.matchAll(/node:process|["']process["']|\bprocess\s*\[|\bprocess\?|[=(]\s*process\b(?!\.)|\bprocess\.env\b(?:\.(\w+))?[^\n]?/g)]
      // The whole environment, passed on to a child process.
      .filter(([text, name]) => (name === undefined ? !/^process\.env[,)]$/.test(text) : !ALLOWED_ENV.includes(name)))
      .map(([text]) => text);

  it("[RELEASE-006] the environment check finds every kind of read", () => {
    for (const source of [
      "process.env.SF2E_OTHER;",
      'process.env["SF2E_OTHER"]',
      "const { SF2E_OTHER } = process.env;",
      "process.env?.SF2E_OTHER",
      'import { env } from "node:process";',
      'import process from "process";',
      "const p = process;",
      "const { env } = process;",
      'process["env"].SF2E_OTHER',
    ]) {
      expect(otherReads(source), source).not.toEqual([]);
    }
    expect(otherReads("f(process.cwd(), process.env, process.env.GH_REPO); g(process.env);\nprocess.exit(1)")).toEqual([]);
  });

  it.each(scripts)("[RELEASE-006] scripts/%s reads only the variables it may", (file) => {
    expect(otherReads(read(`scripts/${file}`))).toEqual([]);
  });

  it.each(WORKFLOWS)("[RELEASE-006] %s takes its repository from the running repository", (file) => {
    const text = read(join(".github/workflows", file));
    expect(text).not.toMatch(/goodmustache/);
    const repos = [...text.matchAll(/^\s*GH_REPO:\s*(.+)$/gm)].map((m) => m[1]);
    if (file === "publish.yml") expect(repos.length).toBeGreaterThan(0);
    for (const r of repos) expect(r).toBe("${{ github.repository }}");
  });
});
