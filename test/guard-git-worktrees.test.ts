// SPDX-License-Identifier: Apache-2.0
// The Claude Code hook: a host's guard-git/, and the repository, worktree and directory a git command runs in.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { escapeForLog } from "../log.mjs";
import { testEnv } from "./helpers/env.ts";
import { host } from "./helpers/host.ts";
import { removeTempDirs, tempDir } from "./helpers/temp.ts";
import {
  hook,
  GIT_HOOKS,
  load,
  spawnHook,
  blocked,
  allowed,
  NO_VERIFY,
  HOOKS,
  SETUP,
  CONFIG,
  ENVIRONMENT,
  differ,
  SAME_INPUT,
  SHIFTS,
  git,
  IDENTITY,
  HOOK_STUBS,
  hooked,
} from "./helpers/hook.ts";

vi.setConfig({ testTimeout: 30_000 });

afterAll(removeTempDirs);

describe("guard-git hook: a host's guard-git/ and git subtree", () => {
  const SUBTREE = "git subtree pull --prefix guard-git origin v1";

  it.each<[string, (dir: string) => void, string]>([
    [
      "an untracked guard-git/x",
      (dir) => writeFileSync(join(dir, "guard-git", "x"), "x\n"),
      "guard-git/x",
    ],
    [
      "an ignored guard-git/node_modules/x",
      (dir) => {
        mkdirSync(join(dir, "guard-git", "node_modules"));
        writeFileSync(join(dir, "guard-git", "node_modules", "x"), "x\n");
        expect(
          spawnSync("git", ["check-ignore", "-q", "guard-git/node_modules/x"], {
            cwd: dir,
            env: testEnv(),
          }).status,
        ).toBe(0);
      },
      "guard-git/node_modules/x",
    ],
  ])("[GUARD-006] %s blocks git commit", (_name, change, path) => {
    // Kills comparing only the files HEAD has under guard-git/, or skipping untracked or ignored ones.
    const dir = host();
    expect(spawnHook("git commit -m x", { project: dir })).toMatchObject(
      allowed,
    );
    change(dir);
    expect(spawnHook("git commit -m x", { project: dir })).toMatchObject(
      blocked(differ(path)),
    );
  });

  it.each<[string, string, (dir: string) => void, string]>([
    ["-c a=b", "git -c a=b ", () => {}, CONFIG],
    ["BUN_OPTIONS=x", "BUN_OPTIONS=x git ", () => {}, ENVIRONMENT],
    [
      "an edited guard-git/guard-git.mjs",
      "git ",
      (dir) => writeFileSync(join(dir, "guard-git", "guard-git.mjs"), "x\n"),
      differ("guard-git/guard-git.mjs"),
    ],
  ])(
    "[GUARD-017] git subtree pull is blocked as git merge is, with %s",
    (_name, prefix, change, message) => {
      // Kills leaving subtree out of the commands that make commits or move a branch.
      const dir = host();
      change(dir);
      expect(spawnHook(`${prefix}merge y`, { project: dir })).toMatchObject(
        blocked(message),
      );
      expect(
        spawnHook(`${prefix}${SUBTREE.slice("git ".length)}`, { project: dir }),
      ).toMatchObject(blocked(message));
    },
  );

  it("[GUARD-006] git subtree pull runs on a clean host", () => {
    // Kills blocking subtree where merge runs: the host's githooks and protected files match HEAD.
    const dir = host();
    expect(spawnHook("git merge y", { project: dir })).toMatchObject(allowed);
    expect(spawnHook(SUBTREE, { project: dir })).toMatchObject(allowed);
  });

  it("[GUARD-020] a cd to a path with guard-git-seed in it doesn't name the hooks", () => {
    // Kills matching guard-git as a substring: a name that only starts with guard-git doesn't name the subtree.
    const dir = join(realpathSync(tempDir("guard-git-")), "guard-git-seed");
    renameSync(host(), dir);
    expect(
      spawnHook(`cd ${dir} && git commit -m x`, { project: dir }),
    ).toMatchObject(allowed);
  });

  it.each([
    "cd guard-git && git commit -m x",
    "cp x guard-git/log.mjs; git commit -m x",
    "cp x guard-git.mjs; git commit -m x",
    // An option with its value attached.
    "cp -tguard-git/githooks x; git commit -m x",
    "tar xf x.tar -Cguard-git; git commit -m x",
    "unzip -oq x.zip -dguard-git; git commit -m x",
    "cp -tlog.mjs x; git commit -m x",
    // The files the hook and the githooks load, named from inside the subtree.
    "cp x forbidden.mjs; git commit -m x",
    "cp x log.mjs; git commit -m x",
    "cp x pre-commit; git commit -m x",
    "cp x reference-transaction; git commit -m x",
    "tar xf x.tar githooks/pre-commit; git commit -m x",
    "cp x lo?.mjs; git commit -m x",
    "cp x guard-gi?.mjs; git commit -m x",
    "cp x reference-*; git commit -m x",
  ])(
    "[GUARD-020] blocks %j, which names the subtree or a file the hooks load",
    (command) => {
      // Kills a match that needs the name at the start of a word, or misses a file guard-git.mjs or the githooks load.
      const dir = host();
      expect(spawnHook(command, { project: dir })).toMatchObject(
        blocked(SAME_INPUT),
      );
      expect(
        spawnHook(command, { project: join(dir, "guard-git") }),
      ).toMatchObject(blocked(SAME_INPUT));
    },
  );

  it.each([
    "cp -t.git/hooks x; git commit -m x",
    "tar -C.git -xf a; git commit -m x",
    "install -t.git/hooks x && git commit -m x",
    "cp x -tgit/config; git commit -m x",
    "cp x -t$HOME/.config/git/config; git commit -m x",
  ])(
    "[GUARD-020] blocks %j, which names .git or git/config in an option's attached value",
    (command) => {
      // Kills a match that needs .git or git/config at the start of a word or after a `/` or `=`.
      expect(spawnHook(command, { project: host() })).toMatchObject(
        blocked(SAME_INPUT),
      );
    },
  );

  it.each([
    "cp x foo.git/hooks; git commit -m x",
    "cp x foo.git/; git commit -m x",
    "cp x foo.git; git commit -m x",
    "cp x changelog.mjs; git commit -m x",
  ])(
    "[GUARD-020] blocks %j, which names something merely ending like .git or log.mjs",
    (command) => {
      expect(spawnHook(command, { project: host() })).toMatchObject(
        blocked(SAME_INPUT),
      );
    },
  );

  it("[GUARD-020] a cd to a path with .git-seed in it doesn't name .git", () => {
    // Kills matching .git as a prefix of a longer name.
    const dir = join(realpathSync(tempDir("guard-git-")), "x.git-seed");
    renameSync(host(), dir);
    expect(
      spawnHook(`cd ${dir} && git commit -m x`, { project: dir }),
    ).toMatchObject(allowed);
  });
});

describe("[GUARD-006] [GUARD-007] [GUARD-028] guard-git hook: the repository and worktrees a git command runs in", () => {
  const NO_HOOKS = `HEAD does not have guard-git/githooks/pre-commit and guard-git/githooks/reference-transaction as executable files, so ${HOOKS} would not run.`;
  const WHERE = `a git command that makes commits or moves a branch is not allowed where the hook can't tell which directory it runs in (after \`cd -\`, a \`pushd\` or \`popd\` the hook can't follow, a \`cd\` or \`git -C\` to a directory that doesn't exist yet or comes from a variable, a substitution or CDPATH, or a \`cd\` after it or in an input with a loop or a function): ${HOOKS} are checked in that directory's repository. Run the \`cd\` on its own first.`;
  const NEW_REPO = `a git command that makes commits or moves a branch is not allowed after \`git init\`, \`git clone\`, \`git submodule\` or \`git worktree\` in the same input: ${HOOKS} are checked in the repositories that exist before the input runs. Run that command on its own first.`;
  const GIT_DIR = `\`git --git-dir\`, \`--work-tree\` and \`--bare\` are not allowed on a git command that makes commits or moves a branch: they can run it where ${HOOKS} don't run.`;
  const inWorktree = (wt: string, why: string) =>
    `in the worktree ${escapeForLog(wt)}, ${why}`;
  const missing = (wt: string) =>
    `the worktree ${escapeForLog(wt)} is missing, so the hook can't check ${HOOKS} there. Remove it with \`git worktree remove\` or \`git worktree prune\` first.`;
  const bare = (wt: string) =>
    `the worktree ${escapeForLog(wt)} is a bare repository, so ${HOOKS} may not run there.`;
  const SCRIPTS = { "scripts/repo-guard.mjs": "a\n", "scripts/cli.mjs": "b\n" };

  /**
   * In a new directory: `main`, a repository whose first commit (tagged old) has no hooks and whose HEAD has them, with
   * an empty `sub/`; and `wt` beside it, a worktree of `main` at `at` unless that is null.
   */
  function setup(at: string | null = "old") {
    const parent = realpathSync(tempDir("guard-git-"));
    const main = join(parent, "main");
    mkdirSync(join(main, "sub"), { recursive: true });
    git(main, "init", "-q");
    git(main, "config", "core.hooksPath", "guard-git/githooks");
    writeFileSync(join(main, "notes.txt"), "x\n");
    git(main, "add", "-A");
    git(
      main,
      ...IDENTITY,
      "-c",
      "core.hooksPath=/dev/null",
      "commit",
      "-qm",
      "old",
    );
    git(main, "tag", "old");
    for (const [f, text] of Object.entries({ ...HOOK_STUBS, ...SCRIPTS })) {
      mkdirSync(join(main, dirname(f)), { recursive: true });
      writeFileSync(join(main, f), text);
    }
    for (const h of GIT_HOOKS)
      chmodSync(join(main, "guard-git", "githooks", h), 0o755);
    git(main, "add", "-A");
    git(
      main,
      ...IDENTITY,
      "-c",
      "core.hooksPath=/dev/null",
      "commit",
      "-qm",
      "hooks",
    );
    const wt = join(parent, "wt");
    if (at !== null)
      git(
        main,
        "-c",
        "core.hooksPath=/dev/null",
        "worktree",
        "add",
        "-q",
        "--detach",
        wt,
        at,
      );
    return { parent, main, wt };
  }

  /** Runs the Claude hook on `command` with CLAUDE_PROJECT_DIR `project`, the input's cwd `cwd` when given, and `extra` in its environment. */
  function run(
    command: string,
    project: string,
    { cwd, extra = {} }: { cwd?: string; extra?: Record<string, string> } = {},
  ) {
    const input = JSON.stringify({
      tool_input: { command },
      ...(cwd === undefined ? {} : { cwd }),
    });
    return spawnSync(process.execPath, ["--no-env-file", hook], {
      env: testEnv({ CLAUDE_PROJECT_DIR: project, ...extra }),
      input,
      encoding: "utf8",
    });
  }

  it.each<[string, boolean]>([
    ["git commit -m x", false], // kills checking only the worktree the command runs in
    ["git branch -f y HEAD", false],
    ["cd ../wt && git commit -m x", true], // kills ignoring cd
    ["cd WT && git commit -m x", true],
    ["cd -P ../wt && git commit -m x", true], // kills reading cd's option as its directory
    ["cd -- ../wt && git commit -m x", true],
    ["builtin cd ../wt; git commit -m x", true], // kills ignoring cd after a wrapper
    ["cd .. && cd wt && git commit -m x", true], // kills resolving a cd from the first directory only
    ["git -C ../wt commit -m x", true], // kills ignoring git -C
    ["env -C ../wt git commit -m x", true], // kills ignoring env's -C
    ["env -C../wt git commit -m x", true],
    ["env --chdir ../wt git commit -m x", true],
    ["env --chdir=../wt git commit -m x", true],
    ["cd .. && env -C wt git commit -m x", true],
    ["env -C .. git -C wt commit -m x", true], // env's -C, then git's
    ["git -C .. -C wt commit -m x", true], // kills reading only the last -C
    ["cd .. && git -C wt commit -m x", true], // kills resolving -C from the first directory only
    ['git -C ../wt commit -m "$(cat msg)"', true], // a substitution after the subcommand doesn't hide the directory
    ["../wt && git commit -m x", true], // kills ignoring zsh's AUTO_CD, where a directory alone is a cd
    ['git 2>"$(echo log)" commit -m x', false], // kills reading a substitution in a redirection as a word of the command
  ])(
    "checks every worktree, the one %j runs in first, against its own HEAD",
    (command, there) => {
      // The worktree at the commit before the hooks runs none, so a commit in it could add raw/.
      const { main, wt } = setup();
      expect(run(command.replace("WT", wt), main)).toMatchObject(
        blocked(there ? NO_HOOKS : inWorktree(wt, NO_HOOKS)),
      );
    },
  );

  it("checks the directory the input says the command runs in", () => {
    // Kills checking CLAUDE_PROJECT_DIR when Claude Code's input names the shell's directory.
    const { main, wt } = setup();
    expect(run("git commit -m x", main, { cwd: wt })).toMatchObject(
      blocked(NO_HOOKS),
    );
    expect(run("git commit -m x", wt, { cwd: main })).toMatchObject(
      blocked(inWorktree(wt, NO_HOOKS)),
    );
  });

  it("reports the worktree the command runs in before the others", () => {
    // Kills checking the worktrees in git's order, which starts with the main one.
    const { main, wt } = setup();
    writeFileSync(join(main, "scripts/repo-guard.mjs"), "x\n");
    expect(run("git commit -m x", wt)).toMatchObject(blocked(NO_HOOKS));
  });

  it.each([
    "git commit -m x",
    "cd ../wt && git commit -m x",
    "env -C ../wt git commit -m x",
    "git -C ../wt switch -c y",
    "cd sub && git commit -m x",
    "cd ./sub && git commit -m x",
    "(cd sub && ls) && git commit -m x",
  ])("allows %j while every worktree runs the hooks", (command) => {
    // Kills blocking every command when a worktree exists.
    const { main } = setup("HEAD");
    expect(run(command, main)).toMatchObject(allowed);
  });

  it.each([
    'cd "$(git rev-parse --show-toplevel)" && git commit -m x',
    'cd -P "$(git rev-parse --show-toplevel)" && git commit -m x',
    'cd sub && cd "$(git rev-parse --show-toplevel)" && git commit -m x',
    "pushd sub && git commit -m x",
    "pushd sub && popd && git commit -m x",
    "pushd ./sub && pushd .. && popd && popd && git commit -m x",
    "pushd -- sub && git commit -m x",
    "pushd sub >/dev/null && git commit -m x",
  ])(
    "follows a literal directory, the top of the repository, pushd and popd: allows %j",
    (command) => {
      const { main } = setup("HEAD");
      expect(run(command, main)).toMatchObject(allowed);
    },
  );

  it.each([
    "cd $(git rev-parse --show-toplevel) && git commit -m x", // unquoted, it can split
    'cd x"$(git rev-parse --show-toplevel)" && git commit -m x',
    'cd "$(git rev-parse --show-toplevel)"/sub && git commit -m x',
    'cd "$(git rev-parse --show-toplevel)" sub && git commit -m x',
    'cd "$(git rev-parse --show-toplevel; ls)" && git commit -m x',
    'cd "$(git rev-parse --show-cdup)" && git commit -m x',
    'cd "$(git -C sub rev-parse --show-toplevel)" && git commit -m x',
    'cd "$(git rev-parse --show-toplevel $X)" && git commit -m x',
    "popd && git commit -m x",
    "pushd && git commit -m x",
    "pushd sub && popd && popd && git commit -m x",
    "pushd -n sub && git commit -m x",
    "pushd +1 && git commit -m x",
    "pushd - && git commit -m x",
    "pushd sub other && git commit -m x",
    "pushd nowhere && git commit -m x",
    'pushd "$d" && git commit -m x',
    "pushd sub && popd +1 && git commit -m x",
    "pushd sub && popd -n && git commit -m x",
  ])("blocks %j: the hook can't tell the directory", (command) => {
    const { main } = setup("HEAD");
    expect(run(command, main)).toMatchObject(blocked(WHERE));
  });

  it("takes the top of the repository of the directory the shell is in", () => {
    // Kills reading the top as the project directory: from wt, the top is wt, which lacks the hooks.
    const { main, wt } = setup();
    expect(
      run('cd "$(git rev-parse --show-toplevel)" && git commit -m x', main, {
        cwd: wt,
      }),
    ).toMatchObject(blocked(NO_HOOKS));
  });

  it.each([
    "cd $(git rev-parse --show-toplevel) && git commit -m x",
    "cd $(echo sub) && git commit -m x",
    "pushd $(echo sub) && git commit -m x",
  ])(
    "blocks %j with HOME a directory outside any repository: the dropped word is not a bare cd",
    (command) => {
      // Kills reading `cd` with its only word dropped as a bare cd to HOME, where the commit would be skipped.
      const { parent, main } = setup("HEAD");
      expect(run(command, main, { extra: { HOME: parent } })).toMatchObject(
        blocked(WHERE),
      );
    },
  );

  it.each<[string, Record<string, string>]>([
    ["cd ~/wt && git commit -m x", {}], // kills reading ~ as a directory named ~
    ["git -C ~/wt commit -m x", {}],
    ["cd && cd wt && git commit -m x", {}], // kills reading a bare cd as staying put
  ])("expands ~ and a bare cd to HOME: %j", (command, extra) => {
    const { parent, main } = setup();
    expect(
      run(command, main, { extra: { HOME: parent, ...extra } }),
    ).toMatchObject(blocked(NO_HOOKS));
  });

  it.each([
    "cd - && git commit -m x",
    "cd +1 && git commit -m x",
    'cd "$d" && git commit -m x',
    "cd $(echo sub) && git commit -m x",
    'cd "$(echo sub)" && git commit -m x',
    "cd `echo sub` && git commit -m x",
    "cd $(echo ../wt) -P . && git commit -m x", // the substitution, read as part of -P, can be the directory
    "cd s* && git commit -m x",
    "cd ~nobody && git commit -m x",
    "cd sub other && git commit -m x",
    "cd && git commit -m x", // HOME is unset
    "pushd && git commit -m x",
    "popd; git commit -m x",
    'echo "$CDPATH"; cd sub && git commit -m x',
    "git commit -m x; cd sub",
    "git commit -m x || cd sub",
    "f() { git commit -m x; }; cd sub; f",
    "while false; do cd sub; done; git commit -m x",
    "while cd sub; do git commit -m x; done",
    'git -C "$d" commit -m x',
    'git -C "$(echo sub)" commit -m x',
    'git -C "$D" SUBTREE add --prefix=p HEAD', // subcommands are compared in any case
    "git -C s* commit -m x",
    "git $(echo -C sub) commit -m x", // a substitution that is a whole word marks the word after it
    "git --namespace a* commit -m x",
    'git -c core.pager=x log; git -C "$D" commit -m x', // WHERE comes before SAME_INPUT
    "cp -R . ../copy && git -C ../copy commit -m x", // a directory that doesn't exist yet can be another repository
  ])("blocks %j: the hook can't tell the directory", (command) => {
    // Kills checking the repository the command starts in, which here runs the hooks.
    const { main } = setup(null);
    expect(run(command, main)).toMatchObject(blocked(WHERE));
  });

  it.each([
    // A word up to the subcommand that can be several words or none, or the subcommand itself, can hold the real
    // subcommand, its options and its directory.
    "git -C $(echo sub) commit -m x",
    "git -C `echo sub` commit -m x",
    // A parameter expansion or a glob before the subcommand can be an option, a directory or nothing.
    "git $X commit -m x",
    'git "$X" commit -m x',
    "X=--exec-path=/tmp/e; git $X commit -m x",
    "git $X show reset", // X=-C makes reset the subcommand
    "git -C $D show reset", // an unquoted value can be nothing, so `-C show reset`
    "git $D msg", // D="--exec-path=/tmp/e commit -am"
    'git "$X" -n -m x', // X=commit
    "git $X log",
    "git $(echo commit) -n -m x",
    "git -C $D status",
    'git -C "$a[@]" . --exec-path=/tmp/e commit -m x', // zsh: an empty array gives `-C . --exec-path=… commit`
    // A quoted `@` expansion can be several words or none, so `-C . commit` or `--git-dir=.git reset log`.
    'git -C "${a[@]}" . commit --no-verify -m x',
    'git -C "$@" . commit --no-verify -m x',
    'git --git-dir="${a[@]}" log reset --hard',
    'git -c "${a[@]}" . commit --no-verify -m x',
    'git -C "${!a[@]}" . commit -m x',
    'git "$é" commit -m x', // zsh reads a non-ASCII name
    'git -C "${a[@]@Q}" . commit -m x',
    // zsh's flags are open-ended, so any flag group, a zip or a nested expansion can be several words.
    'git -C "${a:^b}" status',
    'git -C "${a:^^b}" status',
    'git -C "${${X}}" status',
    // `git-<sub>` whose subcommand comes from a variable or a substitution.
    "git-$X -n -m x",
    '"$(git --exec-path)"/git-$X -n -m x',
    "git-$(echo commit) -n -m x",
    // A command name from a variable can be nothing or a wrapper, so the git after it can run.
    "time $X git commit -n -m x",
    "nohup $X git commit -m x",
    'env "$X" git commit -m x', // X=GIT_DIR=… is an assignment to env
    "$X git commit -m x",
    '"$(echo env)" git commit -n -m x', // a substitution can be a wrapper, so the git runs
    '"$(true)" git commit -n -m x',
    "$(true)2>x git commit -n -m x", // `$(echo env A=)2` runs `env A=2 git …`
    "$(echo env A=1) git commit -m x",
    "env $(echo GIT_DIR=/x) git commit -m x",
    // A wrapper option's value from a substitution or variable can be nothing or several words.
    "exec -a $(echo x) git commit -n -m x",
    "exec -a $X git commit -m x",
    'exec -a "$@" git commit -m x',
    "env -u $(echo FOO) git commit -n -m x",
    "env -C $(echo sub) git commit -n -m x",
    "/usr/bin/time -o $(echo f) git commit -n -m x",
    "time -o $X git commit -m x",
    // A git spelled with a variable or a substitution in it.
    '/x/git-core/git-co"$(echo mm)"it -n -m x',
    '"$X"git commit -n -m x',
    "${X}git commit -n -m x",
    'g"$(echo i)"t commit -n -m x',
    '$X "$(which git)" commit -n -m x',
    // Only plain names, specials and bash operators are one word in quotes; zsh reads `$é` and `$*[@]`.
    'git -C "$é[@]" status',
    'git -C "$*[@]" status',
    'git -C "$a[@]" status',
  ])("blocks %j: the hook can't tell which subcommand runs", (command) => {
    const { main } = setup(null);
    expect(run(command, main)).toMatchObject(blocked(SHIFTS));
  });

  it.each<[string, string]>([
    ['git -C "$D" commit --no-verify -m x', NO_VERIFY],
    ["git -C sub* commit --no-verify -m x", NO_VERIFY],
    ['git -c a=b -C "$D" commit -m x', CONFIG],
    ['HOME=/x git -C "$D" commit -m x', ENVIRONMENT],
    ['git --git-dir="$G" commit -m x', GIT_DIR],
  ])(
    "blocks %j with the command's own message, not WHERE",
    (command, message) => {
      const { main } = setup(null);
      expect(run(command, main)).toMatchObject(blocked(message));
    },
  );

  it.each([
    'git -C "$D" show reset',
    'git -C "$D" log --format=%H commit',
    'git -C "$R" grep merge',
    'git --git-dir="$G" log reset',
    'git -C "$D" status',
    'git -C "${x@Q}" show reset',
  ])(
    "allows %j: a quoted value is one word, so the subcommand doesn't make commits",
    (command) => {
      const { main } = setup(null);
      expect(run(command, main)).toMatchObject(allowed);
    },
  );

  it.each([
    'git -C "$*" show reset',
    'git -C "$#" show reset',
    'git -C "$?" show reset',
    'git -C "$-" show reset',
    'git -C "$$" show reset',
    'git -C "$!" show reset',
  ])(
    "[GUARD-023] allows %j: a quoted special parameter is one word",
    (command) => {
      const { main } = setup(null);
      expect(run(command, main)).toMatchObject(allowed);
    },
  );

  it.each([
    "git -C $* show reset",
    "git -C $# show reset",
    "git -C $? show reset",
    "git -C $- show reset",
    "git -C $$ show reset",
    "git -C $! show reset",
    'git -C "$*[@]" show reset',
    'git -C "$@" show reset',
  ])(
    "[GUARD-023] blocks %j: unquoted, or with a subscript or `$@`, a special parameter can be nothing or several words",
    (command) => {
      const { main } = setup(null);
      expect(run(command, main)).toMatchObject(blocked(SHIFTS));
    },
  );

  it.each([
    'git -C "${D:-.}" status',
    'git -C "${dirs[0]}" log',
    "$EDITOR notes.txt",
    '"$PAGER" git-notes.md',
    "env -C . git status",
    "env -C sub git commit -m x",
    'git -C "${#a[@]}" status',
    'git -C "$(git rev-parse --show-toplevel)" status',
    'git -C "${x@Q}" status',
    'git -C "${D:-$HOME}" status',
    '"$(git rev-parse --show-toplevel)"/scripts/build.sh',
    "env -C sub ls; git commit -m x",
    "git worktree LIST; git commit -m x",
    'echo "$(case $x in a) echo b;; esac)"', // no git, so nothing to block
    // An unquoted heredoc's body is text; only its substitutions run.
    'git commit -m "$(cat <<EOF\nfix guard-git/ hook\nEOF\n)"',
    "cat <<EOF\nsee .git/config\nEOF\ngit commit -m x",
  ])("allows %j", (command) => {
    const { main } = setup(null);
    expect(run(command, main)).toMatchObject(allowed);
  });

  it.each<[string, string]>([
    // A heredoc's substitutions and its `${…=…}` still run.
    ["cat <<EOF\n$(touch guard-git/x)\nEOF\ngit commit -m x", SAME_INPUT],
    ["cat <<EOF\n${GIT_DIR=x}\nEOF\ngit commit -m x", SAME_INPUT],
    // env's -C moves the command as cd and git -C do.
    ['env -C "$D" git commit -m x', WHERE],
    ['env --chdir "$D" git commit -m x', WHERE],
    ["env -C s* git commit -m x", SHIFTS], // a glob can be several words
    ["env -C missing git commit -m x", WHERE],
    // env's -C can move any command into a protected path.
    ['env -C "$D" rm -rf .; git commit -m x', SAME_INPUT],
    ['env -C "$D" git restore .; git commit -m x', SAME_INPUT],
    ["env -C guard-git rm x; git commit -m x", SAME_INPUT],
    ["env -C sub/.. rm -rf .git/hooks; git commit -m x", SAME_INPUT],
    // zsh's unbraced subscript is arithmetic that can assign.
    ['echo "$a[GIT_CONFIG_COUNT=1]"; git commit -m x', SAME_INPUT],
    // A case-insensitive disk runs RG as rg.
    ["RG --pre ./x .; git commit -m x", SAME_INPUT],
  ])("blocks %j", (command, message) => {
    const { main } = setup(null);
    expect(run(command, main)).toMatchObject(blocked(message));
  });

  it.each([
    'cd "$d" && git commit -m x',
    'git -C "$d" commit -m x',
    "cd - && git commit -m x",
    "cd +1 && git commit -m x",
    "cd s* && git commit -m x",
    "git -C s* commit -m x",
    "cd ~nobody && git commit -m x",
    "cd ~- && git commit -m x",
  ])("blocks %j when a directory has that name", (command) => {
    // Kills reading a variable, `cd -`, a stack entry, a glob or a user's home as the directory its word spells.
    const { main } = setup(null);
    for (const name of ["$d", "-", "+1", "s*", "~nobody", "~-"])
      mkdirSync(join(main, name));
    expect(run(command, main)).toMatchObject(blocked(WHERE));
  });

  it.each([
    "f() { cd sub; }; cd ..; f; git commit -m x",
    "function f { cd sub; }; cd ..; f; git commit -m x",
  ])("blocks %j: a function runs its cd where it is called", (command) => {
    // Kills following a function's cd where it is defined: here it runs from the parent, into a repository without the hooks.
    const { parent, main } = setup(null);
    mkdirSync(join(parent, "sub"));
    git(join(parent, "sub"), "init", "-q");
    expect(run(command, main)).toMatchObject(blocked(WHERE));
  });

  it.each(["popd; git commit -m x", "pushd; git commit -m x"])(
    "blocks %j while HOME is set",
    (command) => {
      // Kills reading pushd or popd without a directory as `cd ~`: they go to a directory on the stack.
      const { main } = setup(null);
      expect(run(command, main, { extra: { HOME: main } })).toMatchObject(
        blocked(WHERE),
      );
    },
  );

  it("blocks a cd to a relative directory in an input that mentions CDPATH, unless it starts with .", () => {
    // Kills ignoring CDPATH, which a cd searches first. Setting it is refused on its own (a variable outside the allowlist), so the rows only mention it.
    const { main } = setup(null);
    expect(
      run('echo "$CDPATH"; cd sub && git commit -m x', main),
    ).toMatchObject(blocked(WHERE));
    expect(
      run('echo "$CDPATH"; cd ./sub && git commit -m x', main),
    ).toMatchObject(allowed);
  });

  it.each([
    "git worktree add -q --detach ../x old && git -C ../x commit -m x",
    "git clone -q . ../y && cd ../y && git commit -m x",
    "git init -q sub; cd sub && git commit -m x",
    "git submodule update --init; git commit -m x",
  ])(
    "blocks %j: the input makes a repository the hook can't check first",
    (command) => {
      // Kills checking only the repositories that exist before the input runs.
      const { main } = setup(null);
      expect(run(command, main)).toMatchObject(blocked(NEW_REPO));
      expect(run("git worktree list && git commit -m x", main)).toMatchObject(
        allowed,
      );
    },
  );

  it("checks the directory the input starts in even when it is in no repository", () => {
    // Kills skipping the first directory like one a failed cd reaches: the hook can't tell it is outside every repository.
    const { parent } = setup(null);
    const result = run("git commit -m x", parent);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("core.hooksPath is not set");
  });

  it("resolves git -C from the directory a failed cd leaves the shell in", () => {
    // Kills resolving -C only from where every cd succeeds: if `cd sub` fails, ../other is a repository without the hooks.
    const { parent, main } = setup(null);
    mkdirSync(join(main, "other"));
    mkdirSync(join(parent, "other"));
    git(join(parent, "other"), "init", "-q");
    const result = run("cd sub; git -C ../other commit -m x", main);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("core.hooksPath is not set");
    // Kills skipping a repository git can't read, which also exits 128.
    writeFileSync(join(parent, "other/.git/config"), "[core\n");
    const broken = run("cd sub; git -C ../other commit -m x", main);
    expect(broken.status).toBe(2);
    expect(broken.stderr).toContain("could not read core.hooksPath");
  });

  it("skips a directory a failed cd leaves the shell in only when it is in no repository or doesn't exist", () => {
    // Kills checking main/main and the parent, which are reached only if `cd ..` or `cd main` fails; a commit there fails.
    const { main } = setup(null);
    expect(run("cd .. && cd main && git commit -m x", main)).toMatchObject(
      allowed,
    );
    expect(run("cd nowhere; git commit -m x", main)).toMatchObject(
      blocked(WHERE),
    );
  });

  it.each([
    'cd "$d"; git status',
    "cd -; git log",
    "pushd sub; git diff",
    "for d in a; do cd sub; done; git status",
    "f() { cd sub; }; git log",
    "while false; do echo; done; git commit -m x",
  ])("allows %j", (command) => {
    // Kills blocking a directory the hook can't tell when no command makes commits or moves a branch, or a loop without cd.
    const { main } = setup(null);
    expect(run(command, main)).toMatchObject(allowed);
  });

  it.each([
    "git --git-dir=.git commit -m x",
    "git --git-dir=x commit -m x",
    "git --git-dir .git branch -f y HEAD",
    "git --work-tree=. commit -m x",
    "git --work-tree . merge y",
    "git --bare update-ref refs/heads/y HEAD",
  ])("blocks %j", (command) => {
    // Kills checking the directory git starts in when an option points it at another repository or work tree.
    const { main } = setup(null);
    expect(run(command, main)).toMatchObject(blocked(GIT_DIR));
    expect(
      run(
        command.replace(/ (commit|branch|merge|update-ref) .*/, " log"),
        main,
      ),
    ).toMatchObject(allowed);
  });

  it.each([
    "git -C .git update-ref refs/heads/y HEAD",
    "git -C .git/refs branch -f y HEAD",
  ])("blocks %j outside a work tree", (command) => {
    // Kills allowing a command in a git directory, where relative hooks paths resolve inside .git, or outside any repository.
    const { main } = setup(null);
    const result = run(command, main);
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(
      /^Blocked by guard-git\/guard-git\.mjs: could not find the work tree of "[^"]+" \(git exited 128: .*\), so the git hooks in guard-git\/githooks\/ that refuse PDFs and raw\/ output may not run\.\n$/,
    );
  });

  it.each<[string, (main: string, wt: string) => string]>([
    ["missing", (_main, wt) => (rmSync(wt, { recursive: true }), missing(wt))],
    [
      "missing and locked",
      (main, wt) => (
        git(main, "worktree", "lock", wt),
        rmSync(wt, { recursive: true }),
        missing(wt)
      ),
    ],
    [
      "prunable, its .git file removed",
      (_main, wt) => (rmSync(join(wt, ".git")), missing(wt)),
    ],
    [
      "set to other hooks by its own config",
      (main, wt) => {
        git(main, "config", "extensions.worktreeConfig", "true");
        git(wt, "config", "--worktree", "core.hooksPath", "hooks");
        return inWorktree(
          wt,
          `core.hooksPath is "hooks", not "guard-git/githooks", ${SETUP}`,
        );
      },
    ],
    [
      "with repo-guard edited",
      (_main, wt) => (
        writeFileSync(join(wt, "scripts/repo-guard.mjs"), "x\n"),
        inWorktree(wt, differ("scripts/repo-guard.mjs"))
      ),
    ],
  ])(
    "blocks a commit in the main worktree while another is %s",
    (_name, change) => {
      // Kills skipping a worktree the hook can't read, and reading core.hooksPath once for all worktrees.
      const { main, wt } = setup("HEAD");
      const why = change(main, wt);
      expect(run("git commit -m x", main)).toMatchObject(blocked(why));
    },
  );

  it("blocks a commit in a worktree of a bare repository", () => {
    // Kills skipping a bare entry, whose branch moves run hooks from its git directory.
    const { parent, main } = setup(null);
    const repository = join(parent, "bare.git");
    git(parent, "clone", "-q", "--bare", main, repository);
    git(repository, "config", "core.hooksPath", "guard-git/githooks");
    git(
      repository,
      "-c",
      "core.hooksPath=/dev/null",
      "worktree",
      "add",
      "-q",
      "--detach",
      join(parent, "bw"),
      "HEAD",
    );
    expect(run("git commit -m x", join(parent, "bw"))).toMatchObject(
      blocked(bare(repository)),
    );
  });

  it.each<[string, (dir: string) => void]>([
    [
      "committed without the executable bit",
      (dir) => (
        git(dir, "update-index", "--chmod=-x", "guard-git/githooks/pre-commit"),
        git(dir, ...IDENTITY, "commit", "-qm", "y"),
        chmodSync(join(dir, "guard-git/githooks/pre-commit"), 0o644)
      ),
    ],
    [
      "without reference-transaction",
      (dir) => (
        git(dir, "rm", "-q", "guard-git/githooks/reference-transaction"),
        git(
          dir,
          ...IDENTITY,
          "-c",
          "core.hooksPath=/dev/null",
          "commit",
          "-qm",
          "y",
        )
      ),
    ],
  ])("blocks a commit while HEAD has a hook %s", (_name, change) => {
    // Kills accepting any HEAD whose files match the disk: git runs no hook HEAD lacks or doesn't mark executable.
    const { main } = setup(null);
    git(main, "config", "core.hooksPath", "/dev/null");
    change(main);
    git(main, "config", "core.hooksPath", "guard-git/githooks");
    expect(run("git commit -m x", main)).toMatchObject(blocked(NO_HOOKS));
  });

  it.each<[string, (dir: string, hook: string) => void]>([
    [
      "made not executable while core.fileMode is false",
      (dir, h) => (
        git(dir, "config", "core.fileMode", "false"),
        chmodSync(join(dir, h), 0o644)
      ),
    ],
    [
      "replaced by a symlink to a copy that is not executable, while core.symlinks is false",
      (dir, h) => {
        git(dir, "config", "core.symlinks", "false");
        copyFileSync(join(dir, h), join(dir, "copy"));
        chmodSync(join(dir, "copy"), 0o644);
        rmSync(join(dir, h));
        symlinkSync("../../copy", join(dir, h));
      },
    ],
  ])("blocks a commit with a hook %s", (_name, change) => {
    // Kills trusting git status for modes: it honors core.fileMode and core.symlinks.
    for (const h of GIT_HOOKS) {
      const { main } = setup(null);
      change(main, `guard-git/githooks/${h}`);
      expect(run("git commit -m x", main)).toMatchObject(
        blocked(differ(`guard-git/githooks/${h}`)),
      );
    }
  });

  it.each<[string, (dir: string) => void]>([
    [
      "a symlink in HEAD replaced by a file with its target as content, while core.symlinks is false",
      (dir) => {
        const file = join(dir, "scripts/cli.mjs");
        rmSync(file);
        symlinkSync("repo-guard.mjs", file);
        git(dir, "add", "-A");
        git(
          dir,
          ...IDENTITY,
          "-c",
          "core.hooksPath=/dev/null",
          "commit",
          "-qm",
          "y",
        );
        git(dir, "config", "core.symlinks", "false");
        rmSync(file);
        writeFileSync(file, "repo-guard.mjs");
      },
    ],
    [
      "a file made executable while core.fileMode is false",
      (dir) => (
        git(dir, "config", "core.fileMode", "false"),
        chmodSync(join(dir, "scripts/cli.mjs"), 0o755)
      ),
    ],
  ])("blocks a commit with %s", (_name, change) => {
    // Kills comparing only the hooks' modes: every guarded file's type and executable bit must match HEAD.
    const { main } = setup(null);
    change(main);
    expect(run("git commit -m x", main)).toMatchObject(
      blocked(differ("scripts/cli.mjs")),
    );
  });
});

describe("[GUARD-007] [GUARD-027] guard-git hook: commands run from inside a protected path", () => {
  const main = hooked();
  const wt = join(tempDir("guard-git-wt-"), "wt");
  git(main, "worktree", "add", "-q", "--detach", wt);
  // Kills treating a command as a change only when it names a hook file: from inside guard-git/ a command can change it with no name.
  const projects = [
    ["guard-git/", join(main, "guard-git")],
    ["guard-git/githooks/", join(main, "guard-git", "githooks")],
    ["a worktree's guard-git/", join(wt, "guard-git")],
  ] as const;

  it.each(
    projects.flatMap(([where, project]) =>
      [
        "rm -rf githooks; cp ~/b.pdf a.pdf; git add -A; git commit -m x",
        "chmod -R a-x githooks; git commit -am x",
        "mv githooks h2; git commit -am x",
        "git restore -s HEAD~1 githooks; git commit -am x",
        "find . -delete; git commit -am x",
        "find . -type f -exec chmod -x {} + ; git commit -am x",
        "rm -rf *; git commit -am x",
        "echo x > out; git commit -am x",
        "cd .; rm -rf .; git commit -am x",
        "cd ..; find . -delete; git commit -am x",
      ].map((command) => [where, command, project] as const),
    ),
  )("blocks, from %s, %j", (_where, command, project) => {
    const result = spawnHook(command, { project });
    expect(result).toMatchObject({ status: 2 });
    expect(result.stderr).toContain(
      "not allowed after a command in the same input",
    );
  });

  it("blocks a commit after a cd to a directory the hook can't tell", () => {
    expect(
      spawnHook("cd -; find . -delete; git commit -m x", { project: main }),
    ).toMatchObject({ status: 2 });
  });

  it("blocks a command run after a cd into guard-git/ from the host root", () => {
    const result = spawnHook("cd guard-git; find . -delete; git commit -m x", {
      project: main,
    });
    expect(result.stderr).toContain(
      "not allowed after a command in the same input",
    );
  });

  it("reads the cwd of the hook input as the starting directory", async () => {
    const { decide } = await load();
    const input = JSON.stringify({
      tool_input: { command: "find . -delete; git commit -m x" },
      cwd: join(main, "guard-git", "githooks"),
    });
    expect(decide(input)).toContain(
      "not allowed after a command in the same input",
    );
  });

  it.each(projects.map(([where, project]) => [where, project] as const))(
    "allows plain commits, and reads before one, from %s",
    (_where, project) => {
      for (const command of [
        "git commit -m x",
        "ls; git commit -m x",
        "pwd && git status && cat ../README.md; git commit -m x",
        "git add a.txt; git commit -m x",
      ]) {
        expect(spawnHook(command, { project })).toMatchObject(allowed);
      }
    },
  );

  it.each(projects.map(([where, project]) => [where, project] as const))(
    "blocks rg --pre before a commit from %s",
    (_where, project) => {
      // Kills exempting rg as a command that only reads when --pre makes it run one.
      for (const command of [
        "rg --pre rm zzz .; git commit -am x",
        "rg --pre=rm zzz .; git commit -am x",
        "rg -e -- --pre rm .; git commit -am x",
        "rg --pre$X rm zzz .; git commit -am x",
      ]) {
        expect(spawnHook(command, { project })).toMatchObject(
          blocked(SAME_INPUT),
        );
      }
    },
  );

  it.each(projects.map(([where, project]) => [where, project] as const))(
    "blocks a command that only reads after an assignment, before a commit from %s",
    (_where, project) => {
      // Kills exempting a command that only reads when something is set before it.
      for (const command of [
        "TZ=UTC ls; git commit -am x",
        "LESSOPEN='|rm %s' less x; git commit -am x",
      ]) {
        expect(spawnHook(command, { project })).toMatchObject(
          blocked(SAME_INPUT),
        );
      }
    },
  );

  it("allows a write from outside guard-git/", () => {
    expect(
      spawnHook("echo x > out; rm -rf build; git commit -m x", {
        project: main,
      }),
    ).toMatchObject(allowed);
  });
});

describe("[GUARD-007] guard-git hook: the top of the work tree as a cd target", () => {
  const WHERE = `a git command that makes commits or moves a branch is not allowed where the hook can't tell which directory it runs in (after \`cd -\`, a \`pushd\` or \`popd\` the hook can't follow, a \`cd\` or \`git -C\` to a directory that doesn't exist yet or comes from a variable, a substitution or CDPATH, or a \`cd\` after it or in an input with a loop or a function): ${HOOKS} are checked in that directory's repository. Run the \`cd\` on its own first.`;
  it("blocks an unquoted substitution", () => {
    expect(
      spawnHook("cd $(git rev-parse --show-toplevel) && git commit -m x", {
        project: hooked(),
      }),
    ).toMatchObject(blocked(WHERE));
  });

  it("allows the quoted substitution", () => {
    expect(
      spawnHook('cd "$(git rev-parse --show-toplevel)" && git commit -m x', {
        project: hooked(),
      }),
    ).toMatchObject(allowed);
  });
});
