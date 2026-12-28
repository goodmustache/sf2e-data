// SPDX-License-Identifier: Apache-2.0
// The Claude Code hook: variables and git commands that make commits or move a branch.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { escapeForLog } from "../log.mjs";
import { testEnv } from "./helpers/env.ts";
import { root } from "./helpers/repo.ts";
import { removeTempDirs, tempDir } from "./helpers/temp.ts";
import {
  hook,
  load,
  spawnHook,
  spawnInput,
  reported,
  blocked,
  allowed,
  paths,
  HOOKS,
  CONFIG,
  ENVIRONMENT,
  GUARDED,
  differ,
  UNSET,
  SAME_INPUT,
  FLAGGED,
  git,
  repo,
  IDENTITY,
  hooked,
} from "./helpers/hook.ts";

vi.setConfig({ testTimeout: 30_000 });

afterAll(removeTempDirs);

describe("[GUARD-018] [GUARD-026] guard-git hook: variables set, unset or cleared on or before a git command that makes commits or moves a branch", () => {
  const project = hooked();

  it.each<[string, string]>([
    // git, the hooks' /bin/sh and bun read these, and they can turn the hooks off.
    [
      'NODE_OPTIONS="--import=data:text/javascript,process.exit(0)" git commit -q -m x',
      ENVIRONMENT,
    ],
    ["BUN_OPTIONS='--preload ./x.mjs' git commit -q -m x", ENVIRONMENT],
    ["BUN_INSPECT_PRELOAD=./x.mjs git commit -q -m x", ENVIRONMENT],
    ["SHELLOPTS=noexec git commit -q -m x", ENVIRONMENT],
    ["env SHELLOPTS=noexec git commit -q -m x", ENVIRONMENT],
    ["BASH_ENV=/tmp/x git commit -m x", ENVIRONMENT],
    ["ENV=/tmp/x git merge y", ENVIRONMENT],
    ["NODE_PATH=/tmp/x git rebase main", ENVIRONMENT],
    ["BASHOPTS=x git reset --hard", ENVIRONMENT],
    ["PS4='$(x)' git commit -m x", ENVIRONMENT],
    ["IFS=/ git commit -m x", ENVIRONMENT],
    ["HOME=/tmp git commit -m x", ENVIRONMENT],
    ["XDG_CONFIG_HOME=/tmp git commit -m x", ENVIRONMENT],
    ["GIT_CONFIG_GLOBAL=/tmp/x git commit -m x", ENVIRONMENT],
    ["GIT_EXEC_PATH=/tmp git am x", ENVIRONMENT],
    ["LD_PRELOAD=/tmp/x.so git commit -m x", ENVIRONMENT],
    ["DYLD_INSERT_LIBRARIES=/tmp/x.dylib git commit -m x", ENVIRONMENT],
    ["FOO=1 git commit -m x", ENVIRONMENT],
    ["path=/tmp git commit -m x", ENVIRONMENT], // zsh ties path to PATH
    ["TZ=UTC NODE_OPTIONS=x git commit -m x", ENVIRONMENT], // kills checking only the first assignment
    ["TZ=UTC BUN_OPTIONS=x git commit -m x", ENVIRONMENT],
    ["TZ=UTC BUN_INSPECT_PRELOAD=x git commit -m x", ENVIRONMENT],
    ["GIT_AUTHOR_NAME[PATH=1]=x git commit -m x", ENVIRONMENT], // a subscript is arithmetic
    ["XLANG=C git commit -m x", ENVIRONMENT], // kills an allowlist not anchored at the start
    ["LANGX=C git commit -m x", ENVIRONMENT], // or at the end
    // A wrapper that unsets or clears variables.
    ["env -u PATH git commit -m x", ENVIRONMENT],
    ["env -uHOME git commit -m x", ENVIRONMENT],
    ["env --unset=NODE_OPTIONS git commit -m x", ENVIRONMENT],
    ["env --unset=BUN_OPTIONS git commit -m x", ENVIRONMENT],
    ["env --unset=BUN_INSPECT_PRELOAD git commit -m x", ENVIRONMENT],
    ["env --unset HOME git merge y", ENVIRONMENT],
    ["env -u TZ -u GIT_DIR git commit -m x", ENVIRONMENT], // kills checking only the first option
    ["env -i git commit -m x", ENVIRONMENT],
    ["env -vi git commit -m x", ENVIRONMENT],
    ["env - git commit -m x", ENVIRONMENT],
    ["env --ignore-environment git commit -m x", ENVIRONMENT],
    ["exec -c git commit -m x", ENVIRONMENT],
    ["exec -lc git commit -m x", ENVIRONMENT],
    // An assignment after env options, including those that take a value.
    ["env -u X PATH=/tmp/fake git commit -m x", ENVIRONMENT],
    ["env -u TZ PATH=/tmp/fake git commit -m x", ENVIRONMENT],
    ["env -C /tmp PATH=/tmp/fake git commit -m x", ENVIRONMENT],
    ["env -P /tmp BUN_OPTIONS=x git commit -m x", ENVIRONMENT],
    ["env -- GIT_DIR=/tmp git commit -m x", ENVIRONMENT],
    // An earlier command in the same input that sets or unsets a variable for the rest of the shell.
    ["export NODE_OPTIONS=--import=./x.mjs; git commit -m x", SAME_INPUT],
    ["export BUN_OPTIONS=--preload=./x.mjs; git commit -m x", SAME_INPUT],
    ["export BUN_INSPECT_PRELOAD=./x.mjs; git commit -m x", SAME_INPUT],
    ["export SHELLOPTS; git commit -m x", SAME_INPUT],
    ["export -n TZ PATH; git commit -m x", SAME_INPUT], // kills checking only the first name
    ["PATH=/tmp/fake; git commit -m x", SAME_INPUT],
    ["TZ=1; PATH=/tmp/fake; git commit -m x", SAME_INPUT],
    ["export PATH=/tmp/fake; git commit -m x", SAME_INPUT],
    ["export TZ PATH=/tmp/fake; git commit -m x", SAME_INPUT],
    ["export -- GIT_DIR=/tmp; git commit -m x", SAME_INPUT],
    ["declare -x BASH_ENV=/tmp/x; git commit -m x", SAME_INPUT],
    ["typeset -x ENV=/tmp/x; git merge y", SAME_INPUT],
    ["readonly IFS; git commit -m x", SAME_INPUT],
    ["local HOME=/x; git commit -m x", SAME_INPUT],
    ["integer PATH=1; git commit -m x", SAME_INPUT],
    ["float PATH=1; git commit -m x", SAME_INPUT],
    ["private PATH=1; git commit -m x", SAME_INPUT],
    ["unset PATH; git commit -m x", SAME_INPUT],
    ["unset GIT_DIR; git commit -m x", SAME_INPUT],
    ["X=1; git commit -m x", SAME_INPUT],
    ["IFS=; git commit -m x", SAME_INPUT],
    ["x=1 PATH=2; git commit -m x", SAME_INPUT],
    ["path+=x; git commit -m x", SAME_INPUT],
    ["msg[PATH=1]=x; git commit -m x", SAME_INPUT], // a subscript is arithmetic
    ["export msg=x; git commit -m x", SAME_INPUT], // exported, so it reaches git and the hooks
    ["export msg; git commit -m x", SAME_INPUT],
    ["declare -x msg=x; git commit -m x", SAME_INPUT],
    ["typeset -gx msg; git commit -m x", SAME_INPUT],
    ["typeset -ix n=1; git commit -m x", SAME_INPUT],
    ["declare -n ref=PATH; git commit -m x", SAME_INPUT], // a reference sets what it names
    ["local -n ref=HOME; git commit -m x", SAME_INPUT],
    ["declare -a files PATH; git commit -m x", SAME_INPUT],
    ["local msg=x PATH=y; git commit -m x", SAME_INPUT],
    ["unset path; git commit -m x", SAME_INPUT],
    ["declare path=x; git commit -m x", SAME_INPUT],
    ["unset msg PATH; git commit -m x", SAME_INPUT],
    ["unset msg $X; git commit -m x", SAME_INPUT],
    ["for do PATH in a; do :; done; git commit -m x", SAME_INPUT], // a do before any name is a name
    ["for do path in a; do :; done; git commit -m x", SAME_INPUT],
    ["for _f PATH in a; do :; done; git commit -m x", SAME_INPUT],
    ["read -r MSG; git commit -m x", SAME_INPUT],
    ["read -r msg PATH < f; git commit -m x", SAME_INPUT],
    ["read -r path < f; git commit -m x", SAME_INPUT],
    ["read -p PATH x < f; git commit -m x", SAME_INPUT], // a value that can be a name is checked as one
    ["read -r; git commit -m x", SAME_INPUT], // sets REPLY
    ["read -r a[PATH=1] < f; git commit -m x", SAME_INPUT],
    ['read -r "$name" < f; git commit -m x', SAME_INPUT],
    ["read -r $name < f; git commit -m x", SAME_INPUT],
    ["mapfile -t FILES < f; git commit -m x", SAME_INPUT],
    ["mapfile -t < f; git commit -m x", SAME_INPUT], // sets MAPFILE
    ["mapfile -C 'rm -rf x' -c 1 files < f; git commit -m x", SAME_INPUT], // runs a command
    ["readarray -t PATH < f; git commit -m x", SAME_INPUT],
    ["getopts ab OPT; git commit -m x", SAME_INPUT],
    ["getopts ab; git commit -m x", SAME_INPUT],
    ["vared -p x PATH; git commit -m x", SAME_INPUT],
    ["getln PATH; git commit -m x", SAME_INPUT],
    ["let PATH=1 i=2; git commit -m x", SAME_INPUT],
    ["let i=1 PATH++; git commit -m x", SAME_INPUT],
    ["let path=1; git commit -m x", SAME_INPUT],
    ["let 'a[PATH=1]=2'; git commit -m x", SAME_INPUT],
    ["let $X; git commit -m x", SAME_INPUT],
    ["let; git commit -m x", SAME_INPUT],
    ["(( count++, PATH++ )); git commit -m x", SAME_INPUT],
    ["(( i = 1, PATH = 2 )); git commit -m x", SAME_INPUT],
    ["echo $((count+1, PATH=2)); git commit -m x", SAME_INPUT],
    ["echo $((i<<=2, PATH<<=1)); git commit -m x", SAME_INPUT],
    ["(( path++ )); git commit -m x", SAME_INPUT],
    ["(( a[PATH=1]++ )); git commit -m x", SAME_INPUT],
    ["((++PATH)); git commit -m x", SAME_INPUT],
    ["((--PATH)); git commit -m x", SAME_INPUT],
    ["(( $X = 1 )); git commit -m x", SAME_INPUT],
    ["for ((i=0, PATH=0; i<3; i++)); do :; done; git commit -m x", SAME_INPUT],
    ["path=(/tmp/fake $path); git commit -m x", SAME_INPUT],
    ["for PATH in /tmp/fake; do git commit -m x; done", SAME_INPUT],
    ["select PATH in /tmp/fake; do git commit -m x; done", SAME_INPUT],
    ["foreach PATH (/tmp/fake); git commit -m x; end", SAME_INPUT],
    ["for f PATH in x /tmp/fake; do :; done; git commit -m x", SAME_INPUT],
    ["for f PATH (x /tmp/fake) :; git commit -m x", SAME_INPUT],
    ["foreach f PATH (x /tmp/fake) :; end; git commit -m x", SAME_INPUT],
    ["select f GIT_DIR in x y; do :; done; git commit -m x", SAME_INPUT],
    ["for f path in x y; do :; done; git commit -m x", SAME_INPUT],
    ["git config core.fsmonitor --get-x; git commit -m x", SAME_INPUT],
    ["git config alias.x -l; git commit -m x", SAME_INPUT],
    ["git config core.x --list; git commit -m x", SAME_INPUT],
    ["git config set core.d --get-y; git commit -m x", SAME_INPUT],
    ["git config core.x -- --get; git commit -m x", SAME_INPUT],
    ["read PATH <<< /tmp/fake; git commit -m x", SAME_INPUT],
    ["getopts a PATH; git commit -m x", SAME_INPUT],
    ["mapfile PATH < x; git commit -m x", SAME_INPUT],
    ["readarray PATH < x; git commit -m x", SAME_INPUT],
    ["vared PATH; git commit -m x", SAME_INPUT],
    ["let PATH=1; git commit -m x", SAME_INPUT],
    ["getln PATH; git commit -m x", SAME_INPUT],
    ["zparseopts -A PATH a; git commit -m x", SAME_INPUT],
    ["zmodload zsh/system; git commit -m x", SAME_INPUT], // its builtins (sysread, zselect, …) set variables
    ["set -A path /tmp/fake; git commit -m x", SAME_INPUT],
    ["printf -v PATH /tmp/fake; git commit -m x", SAME_INPUT],
    ["print -rv PATH /tmp/fake; git commit -m x", SAME_INPUT],
    // Arithmetic and parameter expansions that assign.
    ["(( PATH = 1 )); git commit -m x", SAME_INPUT],
    ["((PATH++)); git commit -m x", SAME_INPUT],
    ["((PATH--)); git commit -m x", SAME_INPUT],
    ["echo $((PATH=1)); git commit -m x", SAME_INPUT],
    ['git commit -m "$((PATH=1))"', SAME_INPUT], // it expands before git runs
    ["for ((PATH=0; ; )); do git commit -m x; done", SAME_INPUT],
    ["echo $[PATH=1]; git commit -m x", SAME_INPUT],
    ["echo $[PATH++]; git commit -m x", SAME_INPUT],
    [": ${PATH::=/tmp/fake}; git commit -m x", SAME_INPUT],
    [": ${NODE_OPTIONS:=--x}; git commit -m x", SAME_INPUT],
    [": ${BUN_OPTIONS:=--x}; git commit -m x", SAME_INPUT],
    [": ${BUN_INSPECT_PRELOAD:=./x.mjs}; git commit -m x", SAME_INPUT],
    ["echo ${a[PATH++]}; git commit -m x", SAME_INPUT],
    ["echo ${s:PATH--}; git commit -m x", SAME_INPUT],
    ["[[ PATH=1 -eq 1 ]] && git commit -m x", SAME_INPUT],
    ["[[ 1 -ne PATH++ ]] || git commit -m x", SAME_INPUT],
    ["[[ 1 -lt 2 && x -gt PATH-- ]]; git commit -m x", SAME_INPUT],
    ["[[ 1 -le 2 || x -ge PATH-- ]]; git commit -m x", SAME_INPUT],
    ["[[ x -lt PATH++ ]]; git commit -m x", SAME_INPUT],
    ["[[ x -le PATH++ ]]; git commit -m x", SAME_INPUT],
    // `env -u` with no name counts as unsetting one.
    ["env -u; git commit -m x", SAME_INPUT],
  ])("blocks %j", (command, message) => {
    expect(spawnHook(command, { project })).toMatchObject(blocked(message));
  });

  it.each([
    // git reads these only for a commit's identity, date and message editor; sh and bun only for the locale and time.
    "GIT_AUTHOR_NAME=a git commit -m x",
    "GIT_AUTHOR_EMAIL=a@example.com git commit -m x",
    "GIT_AUTHOR_DATE=2026-01-01 git commit -m x",
    "GIT_COMMITTER_NAME=a git commit -m x",
    "GIT_COMMITTER_EMAIL=a@example.com git commit -m x",
    "GIT_COMMITTER_DATE=2026-01-01 git commit -m x",
    "GIT_EDITOR=true git commit --amend",
    "GIT_SEQUENCE_EDITOR=true git rebase -q -i --autosquash main",
    "EDITOR=true git commit --amend",
    "VISUAL=true git merge y",
    "LANG=C git commit -m x",
    "LC_ALL=C git commit -m x",
    "LC_CTYPE=UTF-8 git commit -m x",
    "TZ=UTC git commit -m x",
    "TZ+=0 git commit -m x",
    "env TZ=UTC GIT_EDITOR=true git commit -m x",
    "env -u TZ git commit -m x",
    "env -uLANG --unset=LC_ALL --unset VISUAL git commit -m x",
    "exec -l git commit -m x",
    "export GIT_EDITOR=true; git commit -m x",
    "export LC_ALL=C TZ=UTC; git commit -m x",
    "unset TZ; git commit -m x",
    "export -n TZ; git commit -m x",
    "typeset +x TZ; git commit -m x",
    "for TZ in UTC; do git commit -m x; done",
    // A plain name is a shell variable, not part of the environment git and the hooks read.
    "x=1; git commit -m x",
    "x=1 git commit -m x",
    'msg="feat: x"; git commit -m "$msg"',
    "msg+=y; git commit -m x",
    "branch=$(git branch --show-current); git rebase origin/main",
    "files=(a b); git commit -m x",
    "_x=1 camelCase=2 snake_case=3 a1=4; git commit -m x",
    "local msg=x; git commit -m x",
    "unset msg; git commit -m x",
    "unset -v msg files; git commit -m x",
    "declare -a files=(a b); git commit -m x",
    "typeset -a files; git commit -m x",
    "typeset -i n=3; git commit -m x",
    "integer n=1; git commit -m x",
    "readonly msg=x; git commit -m x",
    "declare +x msg; git commit -m x",
    "env -u foo git commit -m x",
    "for _f in a; do :; done; git commit -m x",
    "for myFile in a; do :; done; git commit -m x",
    "for f do :; done; git commit -m x",
    "for f in a; do for do2 in b; do :; done; done; git commit -m x",
    "read -r msg < msg.txt; git commit -m x",
    'read -r msg < msg.txt; git commit -m "$msg"',
    'read -r -p "Enter a message: " msg; git commit -m "$msg"',
    "read -rn1 key; git commit -m x",
    "read -r -d '' msg < f; git commit -m x",
    "read -a parts < f; git commit -m x",
    "read -u 3 -t 5 line; git commit -m x",
    "IFS= read -r f < x; git commit -m x",
    'git ls-files | while read -r f; do echo "$f"; done; git commit -m x',
    'while IFS= read -r f; do echo "$f"; done < <(git ls-files); git commit -m x',
    "mapfile -t files < f; git commit -m x",
    "readarray -t -d '' files < f; git commit -m x",
    "getopts ab opt; git commit -m x",
    "count=0; for f in a b; do count=$((count+1)); done; git commit -m x",
    "for ((i=0; i<3; i++)); do echo $i; done; git commit -m x",
    "(( count++ )); git commit -m x",
    "((count++, i--)); git commit -m x",
    "(( total += n * 2 )); git commit -m x",
    "(( i = j == 1 ? 2 : 3 )); git commit -m x",
    "echo $((count+1)); git commit -m x",
    "let i=1; git commit -m x",
    "let 'i = i + 1' j++; git commit -m x",
    "let i+=2 --j; git commit -m x",
    "[[ n -eq 1 ]] && git commit -m x",
    // Variables set only for a command that doesn't move a branch, and expansions that don't assign.
    "NODE_OPTIONS=x pnpm test; git commit -m x",
    "BUN_OPTIONS=x bun run test; git commit -m x",
    "BUN_INSPECT_PRELOAD=x bun run test; git commit -m x",
    "NODE_OPTIONS=x git status",
    "BUN_OPTIONS=x git status",
    "BUN_INSPECT_PRELOAD=x git status",
    "env -i git status",
    "echo $((1+2)); git commit -m x",
    "echo $((1 == 1)) $((2 >= 1)) $((1 <= 2)) $((1 != 2)); git commit -m x",
    "[ 1 -eq 1 -a x = x ]; test 1 -eq 1 -o x =~ y; git commit -m x",
    "echo $[1+2]; git commit -m x",
    "echo $[a[0]+1]; git commit -m x",
    "printf '%s' x; git commit -m x",
    "print -r x; git commit -m x",
    'git commit -m "${x}=y"',
    'git commit -m "$[1]=y"',
    "echo ${a[1]} ${s:1}; git commit -m x",
    "set -e; git commit -m x",
    "[[ 1 -eq 1 ]] && git commit -m x",
    "[[ $x == a=b ]] && git commit -m x",
    "[[ x == a++ ]] && git commit -m x",
    "[[ 1 -eq 1 && x == a ]] && git commit -m x",
  ])("allows %j", (command) => {
    expect(spawnHook(command, { project })).toMatchObject(allowed);
  });
});

describe("guard-git hook: git commands that make commits or move a branch", () => {
  const MOVES = [
    "am",
    "branch",
    "checkout",
    "cherry-pick",
    "commit",
    "fast-import",
    "merge",
    "pull",
    "rebase",
    "reset",
    "revert",
    "stash",
    "subtree",
    "switch",
    "update-ref",
  ];

  it.each(MOVES)(
    "[GUARD-005] [GUARD-017] blocks git %s while core.hooksPath is unset",
    (subcommand) => {
      // Kills dropping a subcommand from the set that needs the hooks.
      expect(
        spawnHook(`git ${subcommand} x`, { project: repo() }),
      ).toMatchObject(blocked(UNSET));
    },
  );

  it.each([
    "git status",
    "git log",
    "git show HEAD",
    "git diff",
    "git fetch",
    "git tag t",
    "git -c a=b status",
  ])("[GUARD-017] allows %j while core.hooksPath is unset", (command) => {
    // Kills applying the hooks check to every git command.
    expect(spawnHook(command, { project: repo() })).toMatchObject(allowed);
  });

  it.each<[string, string]>([
    ["git -c a=b commit -m x", CONFIG],
    ["git -c include.path=/tmp/x merge y", CONFIG],
    ["git --config-env=core.x=Y reset --hard", CONFIG], // kills matching only `-c`
    ["git --config-env core.x=Y rebase main", CONFIG], // the same, with a separate value
    ["git -C x -c a=b cherry-pick y", CONFIG], // kills checking only the first option
    // The exec path comes first on the hooks' PATH, so they would run its bun.
    ["git --exec-path=/tmp/e commit -m x", CONFIG],
    ["git --exec-path=/tmp/e branch; git commit -m x", CONFIG],
    ["git --exec-path=/tmp/e stash list; git commit -m x", CONFIG],
    ["git --exec-path=/tmp/e subtree x; git commit -m x", CONFIG],
    ["GIT_CONFIG_COUNT=1 git commit -m x", ENVIRONMENT],
    ["PATH=/tmp/fake:$PATH git commit -m x", ENVIRONMENT], // kills matching only GIT_*
    ["TZ=UTC GIT_DIR=x git merge y", ENVIRONMENT], // kills checking only the first assignment
    ["GIT_DIR=x TZ=UTC git merge y", ENVIRONMENT], // kills keeping only the last assignment
    ["env GIT_DIR=x git merge y", ENVIRONMENT], // kills skipping assignments after a wrapper
    ["env -u TZ GIT_EXEC_PATH=/tmp git stash", ENVIRONMENT], // the same, after a wrapper's option
  ])("[GUARD-018] blocks %j", (command, message) => {
    expect(spawnHook(command, { project: hooked() })).toMatchObject(
      blocked(message),
    );
  });

  it.each([
    "TZ=UTC git commit -m x",
    "GIT_X=1 git status",
    "PATH=/x git log",
    "git -c a=b status",
  ])("[GUARD-018] allows %j", (command) => {
    // Kills blocking any assignment, or an assignment on a command that doesn't move a branch.
    expect(spawnHook(command, { project: hooked() })).toMatchObject(allowed);
  });

  const files = {
    "guard-git/githooks/pre-commit": "#!/bin/sh\n",
    "scripts/repo-guard.mjs": "a\n",
    "scripts/cli.mjs": "b\n",
    "notes.txt": "c\n",
  };

  it.each<[string, (dir: string) => void, string]>([
    [
      "a hook made not executable",
      (dir) => chmodSync(join(dir, "guard-git/githooks/pre-commit"), 0o644),
      "guard-git/githooks/pre-commit",
    ],
    [
      "a hook removed",
      (dir) => rmSync(join(dir, "guard-git/githooks/pre-commit")),
      "guard-git/githooks/pre-commit",
    ],
    [
      "a hook added",
      (dir) => writeFileSync(join(dir, "guard-git/githooks/post-commit"), ""),
      "guard-git/githooks/post-commit",
    ],
    [
      "a hook added that status.showUntrackedFiles hides",
      (dir) => (
        git(dir, "config", "status.showUntrackedFiles", "no"),
        writeFileSync(join(dir, "guard-git/githooks/post-commit"), "")
      ),
      "guard-git/githooks/post-commit",
    ],
    [
      "an ignored hook added",
      (dir) => (
        writeFileSync(join(dir, ".gitignore"), "post-commit\n"),
        writeFileSync(join(dir, "guard-git/githooks/post-commit"), "")
      ),
      "guard-git/githooks/post-commit",
    ],
    [
      "repo-guard edited",
      (dir) => writeFileSync(join(dir, "scripts/repo-guard.mjs"), "x\n"),
      "scripts/repo-guard.mjs",
    ],
    [
      "cli.mjs edited",
      (dir) => writeFileSync(join(dir, "scripts/cli.mjs"), "x\n"),
      "scripts/cli.mjs",
    ],
    [
      "repo-guard edited and staged",
      (dir) => (
        writeFileSync(join(dir, "scripts/repo-guard.mjs"), "x\n"),
        git(dir, "add", "scripts")
      ),
      "scripts/repo-guard.mjs",
    ],
    [
      "repo-guard edited and staged, and HEAD replaced by a commit of it",
      (dir) => {
        // Kills reading HEAD through refs/replace, where it would match the edit.
        writeFileSync(join(dir, "scripts/repo-guard.mjs"), "x\n");
        git(dir, "add", "scripts");
        const out = (...args: string[]) =>
          spawnSync("git", args, {
            cwd: dir,
            env: testEnv(),
            encoding: "utf8",
          }).stdout.trim();
        git(
          dir,
          "replace",
          "HEAD",
          out(
            ...IDENTITY,
            "commit-tree",
            "-m",
            "r",
            "-p",
            "HEAD",
            out("write-tree"),
          ),
        );
      },
      "scripts/repo-guard.mjs",
    ],
  ])("[GUARD-006] blocks a commit with %s", (_name, change, path) => {
    // Kills dropping the comparison with HEAD, a path from it, or comparing with the index instead of HEAD.
    // The message names the differing file.
    const dir = hooked(files);
    change(dir);
    expect(spawnHook("git commit -m x", { project: dir })).toMatchObject(
      blocked(differ(path)),
    );
    expect(spawnHook("git status", { project: dir })).toMatchObject(allowed);
  });

  it.each<[string, string]>([
    ["--assume-unchanged", "guard-git/githooks/pre-commit"],
    ["--skip-worktree", "guard-git/githooks/pre-commit"],
    ["--assume-unchanged", "scripts/repo-guard.mjs"],
    ["--skip-worktree", "scripts/cli.mjs"],
  ])(
    "[GUARD-006] blocks a commit with a file edited behind update-index %s (%s)",
    (flag, file) => {
      // Kills a comparison that trusts git status, which skips both.
      const dir = hooked(files);
      git(dir, "update-index", flag, file);
      writeFileSync(join(dir, file), "x\n");
      expect(spawnHook("git commit -m x", { project: dir })).toMatchObject(
        blocked(FLAGGED),
      );
      expect(spawnHook("git status", { project: dir })).toMatchObject(allowed);
    },
  );

  it("[GUARD-006] names every differing file, up to five and a count of the rest", () => {
    // Kills naming only the first file, or listing without a bound.
    const dir = hooked(files);
    writeFileSync(join(dir, "scripts/repo-guard.mjs"), "x\n");
    writeFileSync(join(dir, "scripts/cli.mjs"), "x\n");
    expect(spawnHook("git commit -m x", { project: dir })).toMatchObject(
      blocked(differ("scripts/cli.mjs", "scripts/repo-guard.mjs")),
    );
    for (const n of [1, 2, 3, 4])
      writeFileSync(join(dir, "guard-git", `x${n}`), "x\n");
    const out = spawnHook("git commit -m x", { project: dir });
    expect(out.stderr).toContain(
      'differ from HEAD ("scripts/cli.mjs", "scripts/repo-guard.mjs", "guard-git/x1", "guard-git/x2", "guard-git/x3" and 1 more), so',
    );
  });

  it("[GUARD-006] names the path of a file whose name has a newline, escaped", () => {
    // Kills printing a path raw: a newline would start a line the user could take for the hook's own.
    const dir = hooked(files);
    writeFileSync(join(dir, "guard-git", "a\nb"), "x\n");
    expect(spawnHook("git commit -m x", { project: dir })).toMatchObject(
      blocked(differ("guard-git/a\nb")),
    );
  });

  it("[GUARD-006] blocks a commit with a file edited behind core.fsmonitor", () => {
    // Kills running status with the repository's core.fsmonitor: a hook that reports no changes hides the edit.
    const dir = hooked(files);
    const monitor = join(dir, "monitor.sh");
    writeFileSync(monitor, '#!/bin/sh\nprintf "t1\\0"\n');
    chmodSync(monitor, 0o755);
    git(dir, "config", "core.fsmonitor", monitor);
    git(dir, "status", "--porcelain");
    writeFileSync(join(dir, "scripts/repo-guard.mjs"), "x\n");
    expect(
      spawnSync("git", ["status", "--porcelain", "--", "scripts"], {
        cwd: dir,
        env: testEnv(),
        encoding: "utf8",
      }).stdout,
    ).toBe("");
    expect(spawnHook("git commit -m x", { project: dir })).toMatchObject(
      blocked(differ("scripts/repo-guard.mjs")),
    );
  });

  it.each([
    ["", false],
    [" and a clean filter that turns it back into HEAD's text", true],
  ])(
    "[GUARD-006] blocks a commit with a file edited to the same size with its time restored%s",
    (_, filtered) => {
      // Kills comparing through the index alone: git trusts its cached size and time, and core.trustctime=false skips ctime.
      // The filter kills hashing with clean filters, which can make any edit look like HEAD.
      const dir = hooked(
        filtered
          ? {
              ...files,
              ".gitattributes": "scripts/repo-guard.mjs filter=same\n",
            }
          : files,
      );
      git(dir, "config", "core.trustctime", "false");
      if (filtered) git(dir, "config", "filter.same.clean", "printf 'a\\n'");
      const file = join(dir, "scripts/repo-guard.mjs");
      const past = new Date(Date.now() - 100_000);
      utimesSync(file, past, past);
      git(dir, "status", "--porcelain");
      const before = statSync(file);
      writeFileSync(file, "x\n");
      utimesSync(file, before.atime, before.mtime);
      expect(
        spawnSync("git", ["status", "--porcelain", "--", "scripts"], {
          cwd: dir,
          env: testEnv(),
          encoding: "utf8",
        }).stdout,
      ).toBe("");
      expect(spawnHook("git commit -m x", { project: dir })).toMatchObject(
        blocked(differ("scripts/repo-guard.mjs")),
      );
    },
  );

  it("[GUARD-006] allows a commit with other files changed, and blocks one when git can't compare", () => {
    // Kills comparing the whole tree, and allowing a commit when git status fails (on a bad index it exits 128).
    const dir = hooked(files);
    writeFileSync(join(dir, "notes.txt"), "changed\n");
    writeFileSync(join(dir, "new.txt"), "new\n");
    expect(spawnHook("git commit -am x", { project: dir })).toMatchObject(
      allowed,
    );
    writeFileSync(join(dir, ".git", "index"), "garbage");
    const bad = spawnHook("git commit -m x", { project: dir });
    expect(bad.status).toBe(2);
    expect(
      bad.stderr.startsWith(
        `Blocked by guard-git/guard-git.mjs: could not compare ${GUARDED} with HEAD (git exited 128: "`,
      ),
    ).toBe(true);
    expect(
      bad.stderr.endsWith(`"), so ${HOOKS} may not run as committed.\n`),
    ).toBe(true);
  });

  it("[GUARD-004] blocks git add of raw/ in any case", () => {
    // Kills a case-sensitive raw/ rule (the hook uses forbidden.mjs's).
    expect(spawnHook("git add d/RAW/x.json")).toMatchObject(
      blocked(paths("d/RAW/x.json")),
    );
    expect(spawnHook("git add Raw/x.json")).toMatchObject(
      blocked(paths("Raw/x.json")),
    );
  });

  it.each<[string, string, number]>([
    ["input that isn't JSON, mentioning git", "{git status", 2],
    ["input that isn't JSON", "{ls", 0],
    [
      "a command that isn't a string, mentioning git",
      JSON.stringify({ tool_input: { command: ["git", "commit"] } }),
      2,
    ],
    [
      "no command, mentioning git",
      JSON.stringify({ tool_input: {}, note: "git" }),
      2,
    ],
    ["empty input", "", 0],
  ])("[GUARD-009] fails closed on %s", (_name, input, status) => {
    // Kills a main that exits 1 (not a block) on a parse error, or reads a missing command as "".
    const result = spawnInput(input);
    expect(result.status).toBe(status);
    expect(result.stdout).toBe("");
    if (status === 2) {
      // Kills printing the error as a value (`SyntaxError: ...`) instead of through errorForLog.
      expect(result.stderr).toBe(
        `Blocked by guard-git/guard-git.mjs: guard-git failed, so this git command is blocked: ${reported(input)}\n`,
      );
    } else expect(result.stderr).toBe("");
  });

  it("[GUARD-009] decide passes the command to the checker", async () => {
    // Kills decide reading another field.
    const { decide } = await load();
    expect(
      decide(
        JSON.stringify({ tool_input: { command: "git x" } }),
        (c) => `saw ${c}`,
      ),
    ).toBe("saw git x");
  });

  it.each([
    ["forbidden.mjs", "log.mjs"],
    ["log.mjs", "forbidden.mjs"],
  ])(
    "[GUARD-009] blocks every git command when it can't load %s",
    (missing, present) => {
      // Kills a hook that, without the forbidden rule or the log helpers, allows git commands (or fails to start, exiting 1).
      const dir = tempDir("guard-git-");
      const script = join(dir, "guard-git.mjs");
      copyFileSync(hook, script);
      copyFileSync(join(root, present), join(dir, present));
      const git = spawnInput(
        JSON.stringify({ tool_input: { command: "git status" } }),
        { script },
      );
      expect(git.status).toBe(2);
      const real = realpathSync(dir);
      expect(git.stderr).toBe(
        `Blocked by guard-git/guard-git.mjs: guard-git failed, so this git command is blocked: ${escapeForLog(`Cannot find module './${missing}' imported from ${join(real, "guard-git.mjs")}`)}\n`,
      );
      expect(
        spawnInput(JSON.stringify({ tool_input: { command: "ls" } }), {
          script,
        }),
      ).toMatchObject(allowed);
    },
  );
});
