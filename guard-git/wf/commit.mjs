// SPDX-License-Identifier: Apache-2.0
// `wf commit`: check the paths, run the guard, commit unsigned and autosquash a fixup (GUARD-040).
import {
  copyFileSync,
  existsSync,
  lstatSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { escapeForLog } from "../log.mjs";
import { run as start, scratchDir, tryGit, holdSignals } from "./run.mjs";

export const usage = `usage: wf commit -F <message file|-> <paths…>
       wf commit --fixup <sha> <paths…>`;

/** Committed files that are printed by name. */
const LISTED = 20;
const HEAD_TRIES = 3;

/** A reason to stop, printed on one line. */
class Refusal extends Error {}

const refuse = (why) => {
  throw new Refusal(why);
};

function parse(args) {
  try {
    const { values, positionals } = parseArgs({
      args,
      options: {
        file: { type: "string", short: "F" },
        fixup: { type: "string" },
      },
      allowPositionals: true,
    });
    const one = (values.file === undefined) !== (values.fixup === undefined);
    return one && positionals.length > 0
      ? { ...values, paths: positionals }
      : undefined;
  } catch {
    return undefined;
  }
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString();
}

/** Whether anything, a dangling link included, is at `path`. */
function present(path) {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

export async function run(args, { root, out, err }) {
  const options = parse(args);
  if (options === undefined) {
    err(usage);
    return 2;
  }
  const scratch = scratchDir("wf-commit-");
  scratch.keep();
  const log = join(scratch.path, "log");
  let logged = "";
  const step = async (cmd, argv, extra = {}) => {
    const r = await start(cmd, argv, { cwd: root, ...extra });
    logged += `$ ${[cmd, ...argv].join(" ")}\n${r.stdout}${r.stderr}`;
    writeFileSync(log, logged);
    return r;
  };
  const details = (r) => {
    for (const line of `${r.stdout}${r.stderr}`.split("\n").slice(-30))
      if (line !== "") out(`  ${escapeForLog(line)}`);
  };
  /** The stdout of a git command that must succeed. */
  const read = async (...argv) => {
    const r = await tryGit(argv, { cwd: root });
    if (r.code !== 0)
      refuse(`git ${argv[0]} failed: ${escapeForLog(r.stderr.trim())}`);
    return r.stdout;
  };
  const list = async (...argv) =>
    (await read(...argv)).split("\0").slice(0, -1);
  const short = async (rev) =>
    (await read("rev-parse", "--short=7", rev)).trim();
  const describe = async (rev) =>
    `${await short(rev)} ${escapeForLog((await read("log", "-1", "--format=%s", rev)).replace(/\n$/, ""))}`;

  /** The full SHA of the commit a fixup may target. */
  const fixupTarget = async (name) => {
    const found = await tryGit(
      ["rev-parse", "--verify", "-q", "--end-of-options", `${name}^{commit}`],
      { cwd: root },
    );
    const sha = found.stdout.trim();
    const branch = (
      await read("rev-list", "refs/remotes/origin/main..HEAD")
    ).split("\n");
    if (found.code !== 0 || !branch.includes(sha))
      refuse(`${escapeForLog(name)} is not a commit in origin/main..HEAD`);
    const merges = await read(
      "rev-list",
      "--merges",
      "HEAD",
      "--not",
      `${sha}^@`,
    );
    const merge = merges.split("\n")[0];
    if (merge !== "")
      refuse(
        `${await short(sha)} is at or below the merge ${await short(merge)}, and a rebase would rewrite it: commit on top instead`,
      );
    if (
      /^(fixup|squash|amend)! /.test(
        await read("log", "-1", "--format=%s", sha),
      )
    )
      refuse(`${await short(sha)} is itself a fixup: name the commit it fixes`);
    return sha;
  };

  /** Runs the host's guard on the index, as the pre-commit hook does. */
  const guard = async () => {
    if (!existsSync(join(root, "scripts", "repo-guard.mjs"))) {
      out("guard: skipped (no scripts/repo-guard.mjs)");
      return;
    }
    const empty = join(scratch.path, "empty");
    writeFileSync(empty, "");
    const r = await step(
      process.execPath,
      [
        "--no-env-file",
        `--config=${empty}`,
        `--tsconfig-override=${empty}`,
        "./scripts/repo-guard.mjs",
        "--staged",
      ],
      { cwd: root },
    );
    if (r.code !== 0) {
      out("guard: failed");
      details(r);
      refuse("nothing committed");
    }
    out("guard: ok");
  };

  /** Stages exactly `paths` and commits them; on any failure the index is put back. */
  const stageAndCommit = async (paths, commitArgs, message) => {
    const index = (
      await read("rev-parse", "--path-format=absolute", "--git-path", "index")
    ).replace(/\n$/, "");
    const saved = join(scratch.path, "index");
    const had = existsSync(index);
    const time = had ? Math.floor(statSync(index).mtimeMs / 1000) : 0;
    if (had) copyFileSync(index, saved);
    // Empty on a branch with no commits, undefined when no try could read it: a signal also ends the git that reads.
    const head = async () => {
      for (let tries = 0; tries < HEAD_TRIES; tries++) {
        const { code, stdout } = await tryGit(
          ["rev-parse", "-q", "--verify", "HEAD"],
          { cwd: root },
        );
        if (code === 0) return stdout;
        if (code === 1) return "";
      }
      return undefined;
    };
    const before = await head();
    if (before === undefined) refuse("HEAD cannot be read");
    // A signal waits until the commit step has ended, so that the index can be put back.
    const signals = holdSignals();
    try {
      const held = [];
      for (const path of paths) {
        const indexed = await list(
          "--literal-pathspecs",
          "ls-files",
          "-z",
          "--",
          path,
        );
        if (indexed.length > 0 || present(resolve(root, path))) held.push(path);
      }
      if (held.length > 0) {
        const added = await step("git", [
          "--literal-pathspecs",
          "add",
          "-A",
          "--",
          ...held,
        ]);
        if (added.code !== 0) {
          details(added);
          refuse("git add failed");
        }
      }
      const staged = await list("diff", "--cached", "--name-only", "-z");
      if (staged.length === 0) refuse("nothing to commit in these paths");
      if (options.fixup !== undefined) {
        const others = await list("diff", "--name-only", "-z");
        if (others.length > 0)
          refuse(
            `a fixup needs every other change committed or set aside: ${others.map(escapeForLog).join(", ")}`,
          );
      }
      await guard();
      if (signals.arrived() !== undefined) refuse("interrupted");
      const r = await step(
        "git",
        ["-c", "commit.gpgsign=false", "commit", ...commitArgs],
        { input: message },
      );
      // Git can be stopped, as in a post-commit hook, after it has made the commit.
      if (r.code !== 0) {
        const after = await head();
        if (after === before || after === undefined) {
          out("commit: failed");
          details(r);
          refuse(
            after === before
              ? "nothing committed"
              : "git commit failed and HEAD cannot be read",
          );
        }
      }
    } finally {
      const after = await head();
      if (after === undefined)
        out("index: HEAD cannot be read, so the index is left as it is");
      if (after === before) {
        if (had) {
          copyFileSync(saved, index);
          // Git takes a file older than the index as unchanged, so a newer index would hide an edit.
          utimesSync(index, time, time);
        } else rmSync(index, { force: true });
      }
      signals.release();
    }
    if (signals.arrived() !== undefined) refuse("interrupted");
  };

  /**
   * Autosquashes in a temporary detached worktree and moves the branch to the result when its tree is HEAD's, so the
   * index and the files of this worktree are never written.
   */
  const autosquash = async (branch, target) => {
    const fixup = (await read("rev-parse", "HEAD")).trim();
    const tree = await read("rev-parse", "HEAD^{tree}");
    const common = (
      await read("rev-parse", "--path-format=absolute", "--git-common-dir")
    ).replace(/\n$/, "");
    // Git names a worktree's entry after its directory, which is unique, so both can be removed without git.
    const dir = join(scratch.path, basename(scratch.path));
    const drop = () => {
      for (const path of [dir, join(common, "worktrees", basename(dir))])
        rmSync(path, { recursive: true, force: true });
    };
    // A signal waits until the running step has ended, so that the worktree can be removed.
    const signals = holdSignals();
    try {
      const added = await step("git", [
        "worktree",
        "add",
        "-q",
        "--detach",
        dir,
        fixup,
      ]);
      if (added.code !== 0) {
        details(added);
        refuse("git worktree add failed: the fixup commit is not squashed");
      }
      if (signals.arrived() !== undefined) refuse("interrupted");
      const r = await step(
        "git",
        [
          "-c",
          "commit.gpgsign=false",
          "rebase",
          "-i",
          "--autosquash",
          "--no-autostash",
          "--no-update-refs",
          "--no-rebase-merges",
          `${target}^`,
        ],
        { cwd: dir, env: { GIT_SEQUENCE_EDITOR: ":", GIT_EDITOR: ":" } },
      );
      if (signals.arrived() !== undefined) refuse("interrupted");
      if (r.code !== 0) {
        const conflicts = await tryGit(
          ["diff", "--name-only", "--diff-filter=U", "-z"],
          { cwd: dir },
        );
        const files = conflicts.stdout.split("\0").slice(0, -1);
        out("autosquash: failed");
        for (const file of files) out(`  conflict: ${escapeForLog(file)}`);
        if (files.length === 0) details(r);
        refuse("the fixup commit is left on the branch, not squashed");
      }
      const rebased = await tryGit(["rev-parse", "HEAD", "HEAD^{tree}"], {
        cwd: dir,
      });
      const [commit, after] = rebased.stdout.split("\n");
      if (`${after}\n` !== tree) {
        out("tree: DIFFERS from the fixup commit's");
        refuse(
          "the branch is not moved: the fixup commit is left on it, not squashed",
        );
      }
      if (signals.arrived() !== undefined) refuse("interrupted");
      const moved = await step("git", [
        "update-ref",
        "-m",
        "wf commit --fixup",
        `refs/heads/${branch}`,
        commit,
        fixup,
      ]);
      if (moved.code !== 0) {
        details(moved);
        refuse("the branch is not moved: git update-ref failed");
      }
      out("autosquash: ok");
      out("tree: the same as before the rebase");
    } finally {
      drop();
      signals.release();
    }
  };

  try {
    let message;
    if (options.file !== undefined)
      message =
        options.file === "-"
          ? await readStdin()
          : readFileSync(resolve(root, options.file), "utf8");

    // Not --short: it prints heads/<name> when a tag has the branch's name.
    const ref = await tryGit(["symbolic-ref", "-q", "HEAD"], { cwd: root });
    if (ref.code !== 0) refuse("HEAD is detached: switch to a branch");
    const branch = ref.stdout.trim().replace(/^refs\/heads\//, "");
    if (branch === "main") refuse("on main: switch to a branch");
    const merging = await tryGit(
      ["rev-parse", "-q", "--verify", "MERGE_HEAD"],
      {
        cwd: root,
      },
    );
    if (merging.code === 0) refuse("a merge is in progress: finish it first");

    for (const path of options.paths) {
      if (present(resolve(root, path))) continue;
      const tracked = await tryGit(
        [
          "--literal-pathspecs",
          "diff",
          "--name-only",
          "--diff-filter=D",
          "--no-renames",
          "HEAD",
          "--",
          path,
        ],
        { cwd: root },
      );
      if (tracked.stdout === "")
        refuse(`${escapeForLog(path)} does not exist and is no tracked file`);
    }
    const all = await list(
      "diff",
      "--cached",
      "--name-only",
      "--no-renames",
      "-z",
    );
    const named = await list(
      "--literal-pathspecs",
      "diff",
      "--cached",
      "--name-only",
      "--no-renames",
      "-z",
      "--",
      ...options.paths,
    );
    const inPaths = new Set(named);
    const others = all.filter((file) => !inPaths.has(file));
    if (others.length > 0)
      refuse(
        `something else is already staged: ${others.map(escapeForLog).join(", ")}`,
      );

    const target =
      options.fixup === undefined
        ? undefined
        : await fixupTarget(options.fixup);
    await stageAndCommit(
      options.paths,
      target === undefined ? ["-F", "-"] : [`--fixup=${target}`],
      message,
    );
    const files = await list(
      "diff-tree",
      "-r",
      "--root",
      "--no-commit-id",
      "--name-only",
      "--no-renames",
      "-z",
      "HEAD",
    );
    const listFiles = () => {
      for (const file of files.slice(0, LISTED)) out(`  ${escapeForLog(file)}`);
      if (files.length > LISTED) out(`  and ${files.length - LISTED} more`);
    };
    out(`commit: ${await describe("HEAD")}`);
    listFiles();
    if (target === undefined) {
      out(`log: ${log}`);
      return 0;
    }
    await autosquash(branch, target);
    for (const sha of (
      await read("rev-list", "refs/remotes/origin/main..HEAD")
    ).split("\n"))
      if (sha !== "") out(`  ${await describe(sha)}`);
    const changes = await list("status", "--porcelain", "--no-renames", "-z");
    if (changes.length === 0) out("status: clean");
    for (const entry of changes)
      out(`  ${entry.slice(0, 2)} ${escapeForLog(entry.slice(3))}`);
    out(`log: ${log}`);
    return 0;
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    out(`refused: ${e.message}`);
    if (logged !== "") out(`log: ${log}`);
    return 1;
  }
}
