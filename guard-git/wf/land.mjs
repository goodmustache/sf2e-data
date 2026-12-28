// SPDX-License-Identifier: Apache-2.0
// `wf land` (GUARD-043): checks that a pull request may be merged and prints the command that merges it.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { errorForLog, escapeForLog } from "../log.mjs";
import { gh, git, run as launch, scratchDir, tryGit } from "./run.mjs";
import { mergeDescription, quote } from "./ship.mjs";

export const usage =
  "usage: wf land <pr> [--timeout <minutes, 30>] [--interval <seconds, 15>]";

const QUERY_LIMIT = 60_000;
/** A character that could change how a terminal shows the printed command. */
const CONTROL = /[\p{Cc}\p{Cf}\u2028\u2029]/u;

const list = (names) => names.map((name) => escapeForLog(name)).join(", ");

const query = async (root, args) =>
  JSON.parse(await gh(args, { cwd: root, timeout: QUERY_LIMIT }));

/** The checks of the pull request, none when GitHub has reported none yet. */
async function checks(root, pr) {
  const args = ["pr", "checks", pr, "--json", "name,bucket"];
  const { code, stdout, stderr } = await launch("gh", args, {
    cwd: root,
    timeout: QUERY_LIMIT,
  });
  // gh exits 8 while checks are pending and 1 when one failed, with the list either way.
  if (stdout.trim().startsWith("[")) return JSON.parse(stdout);
  if (stderr.includes("no checks reported")) return [];
  throw new Error(
    `gh pr checks failed (exit ${code}): ${escapeForLog(stderr.trim())}`,
  );
}

/** Waits until every check has passed, including those `main`'s rules require. */
async function waitForChecks(root, repo, pr, { timeout, interval }, out) {
  const rules = await query(root, ["api", `repos/${repo}/rules/branches/main`]);
  const required = rules
    .filter((rule) => rule.type === "required_status_checks")
    .flatMap((rule) => rule.parameters.required_status_checks)
    .map((check) => check.context);
  const deadline = Date.now() + timeout * 60_000;
  for (;;) {
    const found = await checks(root, pr);
    const names = (buckets) =>
      found.filter((c) => buckets.includes(c.bucket)).map((c) => c.name);
    const red = names(["fail", "cancel"]);
    if (red.length > 0) throw new Error(`failed checks: ${list(red)}`);
    const pending = names(["pending"]);
    const missing = required.filter((n) => !found.some((c) => c.name === n));
    if (found.length > 0 && pending.length === 0 && missing.length === 0) {
      out(`checks: ${found.length} passed or skipped`);
      return;
    }
    const left = deadline - Date.now();
    if (left <= 0) {
      const why = [
        ...(pending.length > 0 ? [`pending ${list(pending)}`] : []),
        ...(missing.length > 0 ? [`missing ${list(missing)}`] : []),
      ];
      throw new Error(
        `timed out after ${timeout} min: ${why.join("; ") || "no checks reported"}`,
      );
    }
    await new Promise((done) =>
      setTimeout(done, Math.min(interval * 1000, left)),
    );
  }
}

async function codeQl(root, repo, pr, out) {
  const alerts = await query(root, [
    "api",
    `repos/${repo}/code-scanning/alerts?ref=refs/pull/${pr}/merge&state=open&per_page=100`,
  ]);
  if (!Array.isArray(alerts))
    throw new Error("the alerts query returned no list of alerts");
  if (alerts.length > 0) {
    const shown = alerts
      .slice(0, 5)
      .map(
        (a) =>
          `#${Number(a.number)} ${escapeForLog(a.rule?.id)} ${escapeForLog(a.most_recent_instance?.location?.path)}`,
      );
    throw new Error(
      `${alerts.length} open CodeQL ${alerts.length === 1 ? "alert" : "alerts"}: ${shown.join("; ")}`,
    );
  }
  out("codeql: 0 open alerts");
}

/** The head holds all of `main`, and GitHub has verified the signature of each commit above it. */
async function commits(root, repo, pr, head, out) {
  const compared = await query(root, [
    "api",
    `repos/${repo}/compare/main...${head}?per_page=1`,
  ]);
  if (compared.behind_by !== 0)
    throw new Error(
      `the head is behind main by ${Number(compared.behind_by)} commits; update the branch`,
    );
  const listed = (
    await query(root, [
      "api",
      "--paginate",
      "--slurp",
      `repos/${repo}/pulls/${pr}/commits?per_page=100`,
    ])
  ).flat();
  const unverified = listed.filter(
    (c) => c.commit?.verification?.verified !== true,
  );
  if (unverified.length > 0)
    throw new Error(
      `commits not verified as signed: ${unverified.map((c) => String(c.sha).slice(0, 12)).join(", ")}`,
    );
  // GitHub lists at most 250 commits of a pull request.
  if (listed.length !== compared.total_commits)
    throw new Error(
      `GitHub listed ${listed.length} of ${Number(compared.total_commits)} commits, so not all signatures are checked`,
    );
  out(`commits: ${listed.length} verified, up to date with main`);
}

async function land(pr, limits, { root, out }) {
  const view = () =>
    query(root, [
      "pr",
      "view",
      pr,
      "--json",
      "state,isDraft,title,author,body,headRefName,headRefOid,baseRefName,isCrossRepository",
    ]);
  const { nameWithOwner: repo } = await query(root, [
    "repo",
    "view",
    "--json",
    "nameWithOwner",
  ]);
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo))
    throw new Error(`not a repository name: ${escapeForLog(repo)}`);
  const usable = (found) => {
    if (found.state !== "OPEN")
      throw new Error(`the pull request is ${escapeForLog(found.state)}`);
    if (found.isDraft) throw new Error("the pull request is a draft");
    if (found.baseRefName !== "main")
      throw new Error("the pull request's base is not main");
    return found;
  };
  const before = usable(await view());
  await waitForChecks(root, repo, pr, limits, out);
  const found = usable(await view());
  const head = found.headRefOid;
  if (head !== before.headRefOid || !/^[0-9a-f]{40,64}$/.test(head))
    throw new Error("the head moved while waiting; run land again");

  await codeQl(root, repo, pr, out);
  await commits(root, repo, pr, head, out);

  const local = await tryGit(["symbolic-ref", "--quiet", "HEAD"], {
    cwd: root,
  });
  if (
    !found.isCrossRepository &&
    local.stdout.trim() === `refs/heads/${found.headRefName}`
  ) {
    const sha = await git(["rev-parse", "HEAD"], { cwd: root });
    if (sha !== head)
      throw new Error(
        `the local HEAD ${sha} is not the pull request's head ${head}`,
      );
    out("local HEAD: matches");
  } else out("local HEAD: not compared (not on the pull request's branch)");

  // Dependabot writes no merge description: its title is the subject, and the body is empty.
  const { subject, body } =
    found.author?.login === "app/dependabot"
      ? { subject: String(found.title), body: "" }
      : mergeDescription(found.body);
  if (CONTROL.test(subject))
    throw new Error(
      `the merge subject holds a control character: ${escapeForLog(subject)}`,
    );
  const dir = scratchDir("wf-land-");
  dir.keep();
  const file = join(dir.path, "body.md");
  writeFileSync(file, body);
  out(`subject: ${escapeForLog(subject)}`);
  out("ready; to merge, the maintainer runs:");
  out(
    `gh pr merge ${pr} -R ${repo} --merge --match-head-commit ${head} --subject ${quote(`${subject} (#${pr})`)} --body-file ${quote(file)}`,
  );
}

export async function run(args, { root, out, err }) {
  let pr;
  let limits;
  try {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        timeout: { type: "string", default: "30" },
        interval: { type: "string", default: "15" },
      },
    });
    const timeout = Number(values.timeout);
    const interval = Number(values.interval);
    if (
      positionals.length === 1 &&
      /^[1-9]\d*$/.test(positionals[0]) &&
      Number.isFinite(timeout) &&
      timeout > 0 &&
      interval > 0
    ) {
      pr = positionals[0];
      limits = { timeout, interval };
    }
  } catch {
    // An unknown option or a missing value: the usage says what is accepted.
  }
  if (pr === undefined) {
    err(usage);
    return 2;
  }
  try {
    await land(pr, limits, { root, out });
    return 0;
  } catch (e) {
    err(`land: ${errorForLog(e)}`);
    return 1;
  }
}
