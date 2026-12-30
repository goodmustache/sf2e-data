// SPDX-License-Identifier: Apache-2.0
// `wf wt`: the worktrees of the repositories that share a workspace (GUARD-041).
import {
  existsSync,
  lstatSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { parseArgs } from "node:util";
import { escapeForLog } from "../log.mjs";
import { gh, run as start, scratchDir, tryGit } from "./run.mjs";

export const usage = `usage: wf wt status [slug] [--prs]
       wf wt new <slug> [repos…]
       wf wt rm <slug> [repos…] [--discard-ignored] [--discard-commits]`;

/**
 * Ignored directories of dependencies or build output, which `rm` discards without asking where one sits beside a
 * tracked package.json.
 */
const DISPOSABLE = new Set([
  "node_modules",
  "dist",
  "build",
  ".svelte-kit",
  ".cache",
  "coverage",
  "test-results",
  "playwright-report",
  "__pycache__",
  "_site",
  "_out",
]);

const SHOWN = 20;

/** What a worktree's git directory holds while an operation is in progress there. */
const OPERATIONS = [
  "rebase-merge",
  "rebase-apply",
  "MERGE_HEAD",
  "CHERRY_PICK_HEAD",
  "REVERT_HEAD",
  "BISECT_LOG",
  "BISECT_START",
  "sequencer",
  "NOTES_MERGE_WORKTREE",
];

/** The first lines, and the number of the rest. */
const first = (lines) => [
  ...lines.slice(0, SHOWN),
  ...(lines.length > SHOWN ? [`and ${lines.length - SHOWN} more`] : []),
];

/** The first items, escaped, a line each, and the number of the rest. */
const some = (items, line) =>
  first(items.map((item) => line(escapeForLog(item))));

function parse(args) {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      options: {
        prs: { type: "boolean" },
        "discard-ignored": { type: "boolean" },
        "discard-commits": { type: "boolean" },
      },
      allowPositionals: true,
    });
  } catch {
    return undefined;
  }
  const [action, slug, ...repos] = parsed.positionals;
  const flags = Object.keys(parsed.values);
  const only = (...allowed) => flags.every((f) => allowed.includes(f));
  const valid =
    (action === "status" && only("prs") && repos.length === 0) ||
    (action === "new" && flags.length === 0 && slug !== undefined) ||
    (action === "rm" &&
      only("discard-ignored", "discard-commits") &&
      slug !== undefined);
  if (!valid) return undefined;
  if (slug !== undefined && !/^[A-Za-z0-9][\w.-]*$/.test(slug))
    return undefined;
  return { action, slug, repos: [...new Set(repos)], ...parsed.values };
}

/** The trimmed stderr of a failed command, on one line. */
const why = (r) => escapeForLog(r.stderr.trim());

/** The stdout of a git command in `cwd` that must succeed. */
async function read(cwd, ...args) {
  const r = await tryGit(args, { cwd });
  if (r.code !== 0) throw new Error(`git ${args[0]} failed: ${why(r)}`);
  return r.stdout;
}

/** The worktrees of the repository at `repo`, the main checkout first. */
async function worktrees(repo) {
  const text = await read(repo, "worktree", "list", "--porcelain", "-z");
  return text
    .split("\0\0")
    .filter(Boolean)
    .map((block) => {
      const fields = new Map(
        block.split("\0").map((line) => {
          const space = line.indexOf(" ");
          return space < 0
            ? [line, ""]
            : [line.slice(0, space), line.slice(space + 1)];
        }),
      );
      return {
        path: fields.get("worktree"),
        branch: fields.get("branch")?.replace("refs/heads/", ""),
        locked: fields.has("locked"),
      };
    });
}

const inside = (path, dir) => path === dir || path.startsWith(dir + sep);

/** Each open pull request's checks as counts. */
function checks(rollup) {
  if (rollup.length === 0) return "none";
  const counts = { ok: 0, failed: 0, pending: 0 };
  for (const c of rollup) {
    const result = c.state ?? (c.status === "COMPLETED" ? c.conclusion : "");
    if (["SUCCESS", "NEUTRAL", "SKIPPED"].includes(result)) counts.ok++;
    else if (["", "PENDING", "EXPECTED"].includes(result)) counts.pending++;
    else counts.failed++;
  }
  return Object.entries(counts)
    .filter(([, n]) => n > 0)
    .map(([name, n]) => `${n} ${name}`)
    .join(", ");
}

/** One checkout's line: branch, head, distance from origin/main, changed files and unsigned commits. */
async function checkoutLine(tree) {
  const name = basename(tree.path);
  if (!existsSync(tree.path)) return `${name} missing`;
  const branch =
    tree.branch === undefined ? "detached" : escapeForLog(tree.branch);
  const head = (await read(tree.path, "rev-parse", "--short=7", "HEAD")).trim();
  const changed = (
    await read(
      tree.path,
      "status",
      "--porcelain",
      "--no-renames",
      "--untracked-files=all",
      "-z",
    )
  )
    .split("\0")
    .filter(Boolean).length;
  const counts = await tryGit(
    ["rev-list", "--left-right", "--count", "refs/remotes/origin/main...HEAD"],
    { cwd: tree.path },
  );
  if (counts.code !== 0)
    return `${name} ${branch} ${head} no origin/main, changed ${changed}`;
  const [behind, ahead] = counts.stdout.trim().split("\t");
  const commits = await read(
    tree.path,
    "log",
    "--no-show-signature",
    "--format=raw",
    "refs/remotes/origin/main..HEAD",
  );
  const unsigned = commits
    .split(/^(?=commit )/m)
    .filter((c) => c !== "" && !/^gpgsig/m.test(c)).length;
  return `${name} ${branch} ${head} ahead ${ahead}, behind ${behind}, changed ${changed}, unsigned ${unsigned}`;
}

async function status({ repos, workspace }, { slug, prs }, out) {
  let code = 0;
  for (const name of repos) {
    const repo = join(workspace, name);
    const wanted =
      slug === undefined
        ? undefined
        : join(workspace, "worktrees", `${name}-${slug}`);
    for (const tree of await worktrees(repo))
      if (wanted === undefined || tree.path === wanted)
        out(await checkoutLine(tree));
    if (!prs) continue;
    try {
      const open = JSON.parse(
        await gh(
          [
            "pr",
            "list",
            "--state",
            "open",
            "--limit",
            "100",
            "--json",
            "number,headRefName,statusCheckRollup",
          ],
          { cwd: repo },
        ),
      );
      for (const pr of open)
        if (slug === undefined || pr.headRefName === slug)
          out(
            `  #${Number(pr.number)} ${escapeForLog(pr.headRefName)} checks: ${checks(pr.statusCheckRollup ?? [])}`,
          );
    } catch (e) {
      out(`  ${name} pull requests: unavailable: ${escapeForLog(e.message)}`);
      code = 1;
    }
  }
  return code;
}

async function create({ repos, workspace }, { slug }, out, log) {
  let refused = false;
  for (const name of repos) {
    const repo = join(workspace, name);
    const dir = join(workspace, "worktrees", `${name}-${slug}`);
    const refuse = (reason) => {
      out(`${name}: refused: ${reason}`);
      refused = true;
    };
    const fetched = await tryGit(["fetch", "-q", "origin"], { cwd: repo });
    if (fetched.code !== 0) refuse(`git fetch failed: ${why(fetched)}`);
    const verify = (ref) =>
      tryGit(["rev-parse", "-q", "--verify", ref], { cwd: repo });
    // A branch blocks the name when it is the slug or lies under it, in any case: some file systems ignore case.
    const heads = await read(
      repo,
      "for-each-ref",
      "--format=%(refname:lstrip=2)",
      "refs/heads",
    );
    const wanted = slug.toLowerCase();
    for (const branch of heads.split("\n")) {
      const name = branch.toLowerCase();
      if (name === wanted || name.startsWith(`${wanted}/`))
        refuse(`the branch ${escapeForLog(branch)} is in the way`);
    }
    if (lstatSync(dir, { throwIfNoEntry: false }) !== undefined)
      refuse(`the directory ${escapeForLog(dir)} exists`);
    if ((await verify("refs/remotes/origin/main")).code !== 0)
      refuse("there is no origin/main");
  }
  if (refused) {
    out("nothing created");
    return 1;
  }
  let code = 0;
  for (const name of repos) {
    const repo = join(workspace, name);
    const dir = join(workspace, "worktrees", `${name}-${slug}`);
    const added = await log(
      "git",
      [
        "worktree",
        "add",
        "-q",
        "--no-track",
        "-b",
        slug,
        dir,
        "refs/remotes/origin/main",
      ],
      repo,
    );
    if (added.code !== 0) {
      out(`${name}: worktree: failed: ${why(added)}`);
      code = 1;
      continue;
    }
    out(`${name}: worktree: ${dir}`);
    if (!existsSync(join(dir, "package.json")))
      out(`${name}: install: skipped (no package.json)`);
    else {
      const installed = await log("bun", ["install", "--frozen-lockfile"], dir);
      if (installed.code === 0) out(`${name}: install: ok`);
      else {
        out(`${name}: install: failed: ${why(installed)}`);
        code = 1;
      }
    }
    // The setup script writes core.hooksPath to the git config that every worktree shares and installs tools and plugins
    // for the user, so it is the maintainer's to run.
    if (existsSync(join(dir, "scripts", "setup-claude.sh"))) {
      const hooks = await tryGit(["config", "--get", "core.hooksPath"], {
        cwd: dir,
      });
      out(
        hooks.stdout.trim() === "guard-git/githooks"
          ? `${name}: setup: not run, core.hooksPath is already set`
          : `${name}: setup: not run and core.hooksPath is not set; run: bash ${dir}/scripts/setup-claude.sh`,
      );
    }
  }
  return code;
}

/** The NUL-ended entries a git command prints. */
const entries = async (cwd, ...args) =>
  (await read(cwd, ...args)).split("\0").slice(0, -1);

/** The ignored files of the worktree at `dir` that are neither dependencies nor build output. */
async function ignored(dir) {
  const tracked = new Set(await entries(dir, "ls-files", "-z"));
  const files = await entries(
    dir,
    "ls-files",
    "--others",
    "--ignored",
    "--exclude-standard",
    "-z",
  );
  return files.filter((file) => {
    const parents = file.split("/").slice(0, -1);
    return (
      parents.includes("raw") ||
      !parents.some(
        (part, i) =>
          DISPOSABLE.has(part) &&
          tracked.has([...parents.slice(0, i), "package.json"].join("/")),
      )
    );
  });
}

/** The directories below `dir` with a `.git` of their own, outside node_modules. */
function nested(dir, at = "") {
  const found = [];
  for (const entry of readdirSync(join(dir, at), { withFileTypes: true })) {
    if (entry.name === ".git") {
      if (at !== "") found.push(at);
    } else if (entry.isDirectory() && entry.name !== "node_modules")
      found.push(
        ...nested(dir, at === "" ? entry.name : `${at}/${entry.name}`),
      );
  }
  return found;
}

/** What only the worktree at `dir` holds, or what git does not report as a change, one line each. */
async function holds(dir) {
  const admin = (await read(dir, "rev-parse", "--absolute-git-dir")).replace(
    /\n$/,
    "",
  );
  const reasons = OPERATIONS.filter((name) =>
    existsSync(join(admin, name)),
  ).map((name) => `${name} is in progress`);
  const modules = join(admin, "modules");
  if (existsSync(modules) && readdirSync(modules).length > 0)
    reasons.push("its git directory holds submodule repositories");
  const refs = await read(
    dir,
    "for-each-ref",
    "--format=%(refname)",
    "refs/worktree",
    "refs/rewritten",
  );
  reasons.push(
    ...some(
      refs.split("\n").filter(Boolean),
      (ref) => `it has a ref of its own: ${ref}`,
    ),
  );
  // A lower-case tag marks assume-unchanged, S skip-worktree.
  const hidden = (await entries(dir, "ls-files", "-v", "-z"))
    .filter((entry) => /^[a-zS] /.test(entry))
    .map((entry) => entry.slice(2));
  reasons.push(...some(hidden, (file) => `the index hides changes: ${file}`));
  const submodules = (await entries(dir, "ls-files", "-s", "-z"))
    .filter((entry) => entry.startsWith("160000 "))
    .map((entry) => entry.slice(entry.indexOf("\t") + 1))
    .filter((path) => {
      const at = join(dir, path);
      return existsSync(at) && readdirSync(at).length > 0;
    });
  reasons.push(
    ...some(
      submodules,
      (path) => `it has files in the submodule directory ${path}`,
    ),
  );
  reasons.push(...some(nested(dir), (at) => `nested repository: ${at}`));
  return reasons;
}

/** The commits of `tip` that are not in origin/main, a line each. */
const unmerged = async (dir, tip) =>
  (
    await entries(
      dir,
      "log",
      "--no-show-signature",
      "-z",
      "--format=%H %s",
      `refs/remotes/origin/main..${tip}`,
    )
  ).map((entry) => {
    const space = entry.indexOf(" ");
    return `commit: ${entry.slice(0, space)} ${escapeForLog(entry.slice(space + 1))}`;
  });

/**
 * Why the worktree at `dir` must stay, one line each; `tree` is its entry when it is a linked worktree of the repository,
 * `tip` its HEAD and `commits` the lines of those not in origin/main.
 */
async function obstacles(repo, dir, cwd, options) {
  if (lstatSync(dir, { throwIfNoEntry: false }) === undefined)
    return { reasons: ["there is no worktree of this name"] };
  const [, ...linked] = await worktrees(repo);
  const tree = linked.find((t) => t.path === dir);
  if (tree === undefined || !lstatSync(dir).isDirectory())
    return {
      reasons: [`${escapeForLog(dir)} is not a linked worktree of it`],
    };
  const reasons = [];
  if (tree.locked) reasons.push("the worktree is locked");
  if (inside(realpathSync(cwd), dir)) reasons.push("this command runs in it");
  const fetched = await tryGit(["fetch", "-q", "origin"], { cwd: repo });
  if (fetched.code !== 0) reasons.push(`git fetch failed: ${why(fetched)}`);
  const head = await tryGit(["rev-parse", "-q", "--verify", "HEAD"], {
    cwd: dir,
  });
  // A branch without a commit has no hash, and the comparison below then fails.
  const tip = head.stdout.trim() || "HEAD";
  const merged = await tryGit(
    ["merge-base", "--is-ancestor", tip, "refs/remotes/origin/main"],
    { cwd: dir },
  );
  const commits = merged.code === 1 ? await unmerged(dir, tip) : [];
  if (merged.code !== 0 && merged.code !== 1)
    reasons.push(`its HEAD can't be compared with origin/main: ${why(merged)}`);
  else if (merged.code === 1 && !options["discard-commits"])
    reasons.push(
      "its HEAD is not in origin/main; --discard-commits gives up its commits",
      ...first(commits),
    );
  const changes = await read(
    dir,
    "status",
    "--porcelain",
    "--untracked-files=all",
    "-z",
  );
  if (changes !== "") reasons.push("it has uncommitted changes");
  reasons.push(...(await holds(dir)));
  const files = await ignored(dir);
  if (!options["discard-ignored"] && files.length > 0) {
    reasons.push("it has ignored files; --discard-ignored deletes them");
    reasons.push(...some(files, (file) => `ignored: ${file}`));
  }
  return { tree, tip, commits, files, reasons };
}

async function remove({ repos, workspace }, options, cwd, out, log, note) {
  const { slug } = options;
  const dirOf = (name) => join(workspace, "worktrees", `${name}-${slug}`);
  const chosen =
    options.repos.length > 0
      ? repos
      : repos.filter(
          (name) =>
            lstatSync(dirOf(name), { throwIfNoEntry: false }) !== undefined,
        );
  if (chosen.length === 0) {
    out(`no worktree named ${slug}`);
    return 1;
  }
  const trees = [];
  let refused = false;
  for (const name of chosen) {
    const repo = join(workspace, name);
    const { reasons, ...found } = await obstacles(
      repo,
      dirOf(name),
      cwd,
      options,
    );
    reasons.forEach((reason, i) =>
      out(i === 0 ? `${name}: refused: ${reason}` : `  ${reason}`),
    );
    for (const line of found.commits ?? []) note(`${name}: ${line}\n`);
    for (const file of found.files ?? [])
      note(`${name}: ignored: ${escapeForLog(file)}\n`);
    if (reasons.length > 0) refused = true;
    else trees.push({ name, repo, ...found });
  }
  if (refused) {
    out("nothing removed");
    return 1;
  }
  let code = 0;
  for (const { name, repo, tree, tip, commits, files } of trees) {
    // Printed before anything goes, so the hashes are known however this ends.
    if (commits.length > 0) out(`${name}: not in origin/main:`);
    for (const line of first(commits)) out(`  ${line}`);
    const isAt = async (dir, rev) =>
      (
        await tryGit(["rev-parse", "-q", "--verify", rev], { cwd: dir })
      ).stdout.trim() === tip;
    if (!(await isAt(tree.path, "HEAD"))) {
      out(`${name}: worktree: not removed: its HEAD is no longer ${tip}`);
      code = 1;
      continue;
    }
    const removed = await log("git", ["worktree", "remove", tree.path], repo);
    if (removed.code !== 0) {
      out(`${name}: worktree: not removed: ${why(removed)}`);
      code = 1;
      continue;
    }
    out(`${name}: worktree removed`);
    for (const line of some(files, (file) => `deleted ignored: ${file}`))
      out(`  ${line}`);
    const { branch } = tree;
    // Where file names ignore case, a branch `MAIN` can be `main`.
    if (branch === undefined || branch.toLowerCase() === "main") {
      out(`${name}: branch: none to delete`);
      continue;
    }
    let deleted;
    if (commits.length > 0) {
      if (!(await isAt(repo, `refs/heads/${branch}`))) {
        out(
          `${name}: branch ${escapeForLog(branch)} kept: it is no longer at ${tip}`,
        );
        code = 1;
        continue;
      }
      deleted = await log("git", ["branch", "-D", branch], repo);
    } else {
      // `branch -d` compares with the upstream, and the main checkout's HEAD may be behind origin/main.
      deleted = await log(
        "git",
        ["branch", "--set-upstream-to=refs/remotes/origin/main", branch],
        repo,
      );
      if (deleted.code === 0)
        deleted = await log("git", ["branch", "-d", branch], repo);
    }
    if (deleted.code === 0)
      out(`${name}: branch ${escapeForLog(branch)} deleted`);
    else {
      out(`${name}: branch ${escapeForLog(branch)} kept: ${why(deleted)}`);
      code = 1;
    }
  }
  return code;
}

export async function run(args, { root, cwd, out, err }) {
  const options = parse(args);
  if (options === undefined) {
    err(usage);
    return 2;
  }
  // The workspace holds the main checkout, also when this runs in a linked worktree elsewhere.
  const common = await read(
    root,
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  );
  const workspace = dirname(dirname(realpathSync(common.replace(/\n$/, ""))));
  const all = readdirSync(workspace)
    .filter(
      (name) =>
        statSync(join(workspace, name), {
          throwIfNoEntry: false,
        })?.isDirectory() &&
        lstatSync(join(workspace, name, ".git"), {
          throwIfNoEntry: false,
        })?.isDirectory(),
    )
    .sort();
  const unknown = options.repos.filter((name) => !all.includes(name));
  if (unknown.length > 0) {
    out(
      `no repository ${unknown.map(escapeForLog).join(", ")} in the workspace`,
    );
    return 1;
  }
  const where = {
    workspace,
    repos: options.repos.length > 0 ? options.repos : all,
  };
  if (options.action === "status") return status(where, options, out);

  const scratch = scratchDir("wf-wt-");
  scratch.keep();
  const file = join(scratch.path, "log");
  let logged = "";
  const note = (text) => {
    logged += text;
    writeFileSync(file, logged);
  };
  const log = async (cmd, argv, dir) => {
    const r = await start(cmd, argv, { cwd: dir });
    note(`$ ${[cmd, ...argv].join(" ")} (in ${dir})\n${r.stdout}${r.stderr}`);
    return r;
  };
  const code =
    options.action === "new"
      ? await create(where, options, out, log)
      : await remove(where, options, cwd, out, log, note);
  if (logged !== "") out(`log: ${file}`);
  return code;
}
