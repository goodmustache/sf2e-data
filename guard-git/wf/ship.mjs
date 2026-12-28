// SPDX-License-Identifier: Apache-2.0
// `wf ship` (GUARD-042): signs the branch, checks it, pushes it without force and opens its pull request.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs, stripVTControlCharacters } from "node:util";
import { errorForLog, escapeForLog } from "../log.mjs";
import {
  gh,
  git,
  run as launch,
  scratchDir,
  tryGit,
  holdSignals,
} from "./run.mjs";

export const usage = "usage: wf ship <description.md> --title <t> [--dry-run]";

const HEADING = /^#{1,6} +Extended merge description *$/;
const FENCE = /^(`{3,}|~{3,})/;
const ATTRIBUTION = /^(?:🤖 |Generated with |Co-Authored-By: )/;
/** A line that may follow another without a blank line: a list item, a trailer or an issue reference. */
const OWN_LINE =
  /^(?:\s*(?:[-*+]|\d+[.)]) |[A-Z][A-Za-z]*(?:-[A-Za-z]+)+: |(?:Closes|Fixes|Resolves|Part of) [\w./-]*#\d)/;
const MAX_WORDS = 200;
const ID = /(?<![\w-])[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d{3}(?![0-9A-Za-z])/g;
const DEFINITION =
  /^(\s*)[-*]\s+\*\*\[([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d{3})\]\*\*/;

/** The lines of the one code block of the Extended merge description; throws when the section is not that. */
function codeBlock(lines) {
  const start = lines.findLastIndex((line) => HEADING.test(line));
  if (start < 0) throw new Error('no "Extended merge description" heading');
  const blocks = [];
  let fence;
  let comment = false;
  for (const line of lines.slice(start + 1)) {
    const mark = FENCE.exec(line)?.[1];
    if (fence !== undefined) {
      if (mark?.startsWith(fence) && line.trimEnd() === mark) fence = undefined;
      else blocks.at(-1).push(line);
    } else if (comment || line.startsWith("<!--")) {
      comment = !line.includes("-->");
    } else if (mark !== undefined) {
      fence = mark;
      blocks.push([]);
    } else if (
      line.trim() !== "" &&
      !(blocks.length > 0 && ATTRIBUTION.test(line))
    ) {
      throw new Error(
        "the Extended merge description is one code block, which only an attribution line may follow",
      );
    }
  }
  if (fence !== undefined || blocks.length !== 1)
    throw new Error("the Extended merge description needs one code block");
  return blocks[0];
}

/** `{ subject, body }` of the Extended merge description in `text`; throws an Error saying what is wrong with it. */
export function mergeDescription(text) {
  const lines = codeBlock(text.split(/\r?\n/));
  while (lines.at(-1)?.trim() === "") lines.pop();
  const fail = (why) => {
    throw new Error(`the Extended merge description ${why}`);
  };
  const [subject = "", ...rest] = lines;
  if (subject.trim() === "") fail("is empty, or starts with a blank line");
  if (subject.trimEnd().endsWith("."))
    fail("has a period after its first line");
  const words = lines.join(" ").split(/\s+/).filter(Boolean).length;
  if (words > MAX_WORDS) fail(`has ${words} words, over ${MAX_WORDS} words`);
  const wrapped = lines.findIndex(
    (line, i) =>
      i > 0 &&
      line.trim() !== "" &&
      lines[i - 1].trim() !== "" &&
      !OWN_LINE.test(line),
  );
  if (wrapped > 0) fail(`is hard wrapped at its line ${wrapped + 1}`);
  while (rest[0]?.trim() === "") rest.shift();
  return {
    subject: subject.trim(),
    body: rest.map((line) => `${line}\n`).join(""),
  };
}

/** `arg` as one word of a POSIX shell command. */
export const quote = (arg) =>
  /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.split("'").join("'\\''")}'`;

/** Each requirement's text in a spec: its definition bullet and what is indented under it. */
function definitions(text, found) {
  let current;
  let fenced = false;
  for (const line of text.split("\n")) {
    if (FENCE.test(line.trimStart())) fenced = !fenced;
    const match = fenced ? null : DEFINITION.exec(line);
    if (match !== null) {
      current = { indent: match[1].length, id: match[2] };
      found.set(current.id, line.trimEnd());
    } else if (current !== undefined && line.trim() !== "") {
      if (line.length - line.trimStart().length <= current.indent)
        current = undefined;
      else found.set(current.id, `${found.get(current.id)}\n${line.trimEnd()}`);
    }
  }
}

/** The spec file or directory that the `spec:check` script of the commit names. */
async function specPath(root) {
  const { code, stdout } = await tryGit(["show", "HEAD:package.json"], {
    cwd: root,
  });
  const script =
    code === 0 ? (JSON.parse(stdout).scripts?.["spec:check"] ?? "") : "";
  const words = script.split(/\s+/);
  const at = words.indexOf("--specs");
  const path = at < 0 ? "docs/specs" : words[at + 1];
  return path.replace(/^\.\//, "").replace(/\/$/, "");
}

/** The IDs whose definition `base...HEAD` adds, removes or changes, sorted. */
async function changedRequirements(root, base) {
  const specs = await specPath(root);
  const changed = await git(
    ["diff", "--name-only", "-z", "--no-renames", `${base}...HEAD`],
    { cwd: root },
  );
  const files = changed
    .split("\0")
    .filter(
      (f) => f.endsWith(".md") && (f === specs || f.startsWith(`${specs}/`)),
    );
  const mergeBase = await git(["merge-base", base, "HEAD"], { cwd: root });
  const [before, after] = await Promise.all(
    [mergeBase, "HEAD"].map(async (commit) => {
      const found = new Map();
      for (const file of files) {
        const shown = await tryGit(["show", `${commit}:${file}`], {
          cwd: root,
        });
        if (shown.code === 0) definitions(shown.stdout, found);
      }
      return found;
    }),
  );
  return [...new Set([...before.keys(), ...after.keys()])]
    .filter((id) => before.get(id) !== after.get(id))
    .sort((a, b) => a.localeCompare(b));
}

/** True when `commit` is `ref` or one of its ancestors. A commit this clone lacks is not. */
const contains = async (root, ref, commit) =>
  (await tryGit(["merge-base", "--is-ancestor", commit, ref], { cwd: root }))
    .code === 0;

/** Writes the output of a failed step to a log that stays, and throws with the end of it. */
function failedStep(step, result) {
  const log = join(scratchDirKept("wf-ship-"), `${step}.log`);
  const text = `${result.stdout}${result.stderr}`;
  writeFileSync(log, text);
  const tail = stripVTControlCharacters(text)
    .split("\n")
    .filter((line) => line.trim() !== "")
    .slice(-10)
    .map((line) => `  ${escapeForLog(line)}`);
  throw new Error([`${step} failed; log: ${log}`, ...tail].join("\n"));
}

function scratchDirKept(prefix) {
  const dir = scratchDir(prefix);
  dir.keep();
  return dir.path;
}

/** The `%H %G?` of each commit of `range`, oldest first. */
const signatures = async (root, range) =>
  (
    await git(
      [
        "log",
        "--no-show-signature",
        "--reverse",
        "--topo-order",
        "--format=%H %G?",
        range,
      ],
      { cwd: root },
    )
  )
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split(" "));

const unsignedError = (base, unsigned) =>
  new Error(
    `not signed with a good signature (git log --format='%h %G? %s' ${base}..HEAD): ${unsigned.map(([sha, g]) => `${sha.slice(0, 12)} ${g}`).join(", ")}; ship never rebases across a merge`,
  );

/**
 * What `sign` has to do: `from`, the commit to rebase onto, when a commit above the newest merge of `base..HEAD` is not signed.
 * Throws on an unsigned commit that only a rebase across a merge could sign.
 */
async function toSign(root, base) {
  const at = { cwd: root };
  const [merge = base] = (
    await git(["rev-list", "--merges", "--topo-order", `${base}..HEAD`], at)
  )
    .split("\n")
    .filter(Boolean);
  const unsigned = (await signatures(root, `${base}..HEAD`)).filter(
    ([, g]) => g !== "G",
  );
  const above = await signatures(root, `${merge}..HEAD`);
  const signable = new Set(above.map(([sha]) => sha));
  const stuck = unsigned.filter(([sha]) => !signable.has(sha));
  if (stuck.length > 0) throw unsignedError(base, stuck);
  const first = above.find(([, g]) => g !== "G");
  return first === undefined
    ? undefined
    : await git(["rev-parse", `${first[0]}^`], at);
}

const rebaseArgs = (from) => [
  "rebase",
  "--force-rebase",
  "--gpg-sign",
  "--no-autosquash",
  "--no-update-refs",
  "--no-autostash",
  from,
];

/** Signs the commits above `from`, and checks that every commit of `base..HEAD` is signed. */
async function sign(root, base, from, out) {
  const at = { cwd: root };
  if (from !== undefined) {
    const tree = await git(["rev-parse", "HEAD^{tree}"], at);
    const head = await git(["rev-parse", "HEAD"], at);
    // A signal waits until the rebase has ended, so that it can be aborted.
    const signals = holdSignals();
    try {
      const rebased = await launch("git", rebaseArgs(from), at);
      if (rebased.code !== 0) {
        await tryGit(["rebase", "--abort"], at);
        if (signals.arrived() === undefined) failedStep("sign", rebased);
      }
    } finally {
      signals.release();
    }
    if (signals.arrived() !== undefined) throw new Error("interrupted");
    if ((await git(["rev-parse", "HEAD^{tree}"], at)) !== tree)
      throw new Error(
        `signing changed the tree; the branch was at ${head}: git reset --hard ${head}`,
      );
  }
  const all = await signatures(root, `${base}..HEAD`);
  const unsigned = all.filter(([, g]) => g !== "G");
  if (unsigned.length > 0) throw unsignedError(base, unsigned);
  out(
    `sign: ${all.length} ${all.length === 1 ? "commit" : "commits"} signed${from === undefined ? " already" : ""}`,
  );
}

/** The commands that bring a branch behind `origin/main` up to date, keeping it one that `ship` can sign. */
async function updateAdvice(root, base, from) {
  const merges = await git(["rev-list", "--merges", `${base}..HEAD`], {
    cwd: root,
  });
  if (merges === "") return ["git rebase refs/remotes/origin/main"];
  return [
    ...(from === undefined ? [] : [`git ${rebaseArgs(from).join(" ")}`]),
    "git merge -S refs/remotes/origin/main",
  ];
}

/** Runs the host's repo-guard on the commits and on the tree. */
async function guard(root, base, out) {
  if (!existsSync(join(root, "scripts", "repo-guard.mjs"))) {
    out("guard: skipped (no scripts/repo-guard.mjs)");
    return;
  }
  const empty = join(scratchDir("wf-ship-config-").path, "empty");
  writeFileSync(empty, "");
  const head = await git(["rev-parse", "HEAD"], { cwd: root });
  for (const args of [["--commits", `${base}..${head}`], []]) {
    const result = await launch(
      "bun",
      [
        "--no-env-file",
        `--config=${empty}`,
        `--tsconfig-override=${empty}`,
        "./scripts/repo-guard.mjs",
        ...args,
      ],
      { cwd: root },
    );
    if (result.code !== 0) failedStep("guard", result);
  }
  out("guard: ok (commits and tree)");
}

/** Throws when pushing `tip` over the remote branch would need force. */
async function pushable(root, branch, tip) {
  const at = { cwd: root };
  const ref = `refs/heads/${branch}`;
  const remote = (await git(["ls-remote", "origin", ref], at))
    .split("\n")
    .map((line) => line.split("\t"))
    .find(([, name]) => name === ref)?.[0];
  if (remote === undefined || (await contains(root, tip, remote))) return;
  // The command publishes the branch, so it is printed only when nothing is left to sign.
  if (tip === "HEAD")
    throw new Error(
      [
        `origin's ${escapeForLog(branch)} has commits that HEAD doesn't contain (at ${remote}). If they are yours to replace, the maintainer runs:`,
        `git push --force-with-lease=${quote(`${ref}:${remote}`)} origin ${quote(ref)}`,
        "then run ship again",
      ].join("\n"),
    );
  throw new Error(
    (await contains(root, "HEAD", remote))
      ? `signing would rewrite commits that origin's ${escapeForLog(branch)} holds (at ${remote}), so ship would stop at the push and print the command for the maintainer`
      : `origin's ${escapeForLog(branch)} has commits that HEAD doesn't contain (at ${remote}); a real run signs first, then stops at the push and prints the command for the maintainer`,
  );
}

/** Pushes the branch, without force. */
async function push(root, branch, out) {
  const at = { cwd: root };
  const ref = `refs/heads/${branch}`;
  await pushable(root, branch, "HEAD");
  const pushed = await launch(
    "git",
    ["push", "--no-follow-tags", "--set-upstream", "origin", `${ref}:${ref}`],
    at,
  );
  if (pushed.code !== 0) failedStep("push", pushed);
  out(`push: ${escapeForLog(branch)} to origin`);
}

/** Opens the pull request, or prints the command that updates the open one. */
async function pullRequest(root, branch, title, file, out) {
  const at = { cwd: root };
  const open = JSON.parse(
    await gh(
      [
        "pr",
        "list",
        "--head",
        branch,
        "--state",
        "open",
        "--json",
        "number,url,isCrossRepository",
      ],
      at,
    ),
  ).find((pr) => !pr.isCrossRepository);
  if (open !== undefined) {
    out(`pr: already open, ${escapeForLog(open.url)}; to update its text:`);
    out(
      `gh pr edit ${Number(open.number)} --title ${quote(title)} --body-file ${quote(file)}`,
    );
    return;
  }
  const created = await gh(
    [
      "pr",
      "create",
      "--title",
      title,
      "--body-file",
      file,
      "--base",
      "main",
      "--head",
      branch,
    ],
    at,
  );
  out(`pr: opened ${escapeForLog(created.split("\n").at(-1))}`);
}

async function ship({ file, title, dryRun }, { root, out }) {
  const at = { cwd: root };
  // The full ref: the short name of a branch that shares it with a tag is `heads/<name>`.
  const head = await tryGit(["symbolic-ref", "--quiet", "HEAD"], at);
  const branch = head.stdout.trim().replace(/^refs\/heads\//, "");
  if (head.code !== 0) throw new Error("HEAD is not on a branch");
  if (branch === "main") throw new Error("ship never runs on main");
  const status = await git(
    ["status", "--porcelain", "--untracked-files=normal"],
    at,
  );
  if (status !== "") throw new Error("the working tree is not clean");
  const text = readFileSync(file, "utf8");
  mergeDescription(text);
  out(`branch: ${escapeForLog(branch)}, clean; merge description: ok`);

  await git(["fetch", "--quiet", "origin"], at);
  const base = await git(
    ["rev-parse", "refs/remotes/origin/main^{commit}"],
    at,
  );
  const from = await toSign(root, base);
  if (!(await contains(root, "HEAD", base)))
    throw new Error(
      [
        "the branch is behind origin/main; to update it, run:",
        ...(await updateAdvice(root, base, from)),
        "then run ship again",
      ].join("\n"),
    );
  if ((await git(["rev-list", "--count", `${base}..HEAD`], at)) === "0")
    throw new Error("no commits above origin/main");
  out(`main: up to date with origin/main (${base.slice(0, 12)})`);

  const changed = await changedRequirements(root, base);
  const named = new Set(text.match(ID));
  const missing = changed.filter((id) => !named.has(id));
  if (missing.length > 0)
    throw new Error(
      `the description doesn't name these changed requirements: ${missing.join(", ")}`,
    );
  out(`requirements: ${changed.length} changed, all named`);
  if (dryRun) {
    await guard(root, base, out);
    await pushable(root, branch, from ?? "HEAD");
    out("dry run: not signed or pushed; no pull request");
    return;
  }

  await sign(root, base, from, out);
  await guard(root, base, out);
  await push(root, branch, out);
  await pullRequest(root, branch, title, file, out);
}

export async function run(args, { root, out, err }) {
  let parsed;
  try {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: { title: { type: "string" }, "dry-run": { type: "boolean" } },
    });
    if (positionals.length === 1 && values.title)
      parsed = {
        file: resolve(root, positionals[0]),
        title: values.title,
        dryRun: values["dry-run"] === true,
      };
  } catch {
    // An unknown option or a missing value: the usage says what is accepted.
  }
  if (parsed === undefined) {
    err(usage);
    return 2;
  }
  try {
    await ship(parsed, { root, out });
    return 0;
  } catch (e) {
    err(`ship: ${errorForLog(e)}`);
    return 1;
  }
}
