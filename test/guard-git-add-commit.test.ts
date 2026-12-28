// SPDX-License-Identifier: Apache-2.0
// The Claude Code hook: `git add` and `git commit` (GUARD-004 to GUARD-009).
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { errorForLog, escapeForLog } from "../log.mjs";
import { testEnv } from "./helpers/env.ts";
import { root } from "./helpers/repo.ts";
import { removeTempDirs, tempDir } from "./helpers/temp.ts";
import {
  load,
  spawnHook,
  cpuTime,
  blocked,
  allowed,
  FORCE,
  paths,
  NO_VERIFY,
  COMMIT_TREE,
  HOOKS_PATH,
  SETUP,
  CONFIG,
  ENVIRONMENT,
  UNSET,
  UNPARSABLE,
  SHIFTS,
  FORCE_SPELLINGS,
  git,
  repo,
  hooked,
} from "./helpers/hook.ts";

vi.setConfig({ testTimeout: 30_000 });

afterAll(removeTempDirs);
describe("[GUARD-004] [GUARD-008] guard-git hook: git add", () => {
  it.each([
    "git add a.pdf",
    "git add raw/x.json",
    "git -C x add a.pdf",
    "git -C 'a dir' add a.pdf",
    "git -c a=b add a.pdf",
    "git --git-dir=.git add a.pdf",
    "git --git-dir .git --work-tree . add a.pdf",
    "git --no-pager add a.pdf",
    "\\git add a.pdf",
    '"git" add a.pdf',
    "'git' add a.pdf",
    'git "add" a.pdf',
    "cd x && git -C y add a.pdf",
    "git add --force notes.txt",
    "git -C x add -f notes.txt",
    "git --git-dir=.git add --force notes.txt",
  ])("blocks %s", (command) => {
    expect(spawnHook(command).status).toBe(2);
  });

  it.each([
    "git add notes.txt",
    "git -C x add notes.txt",
    "git -c a=b status",
    "git log -- a.pdf",
    "git -C x diff a.pdf",
    "echo git add",
    "gitk add a.pdf",
    "git add notes.txt && ls -f",
  ])("allows %s", (command) => {
    expect(spawnHook(command)).toMatchObject(allowed);
  });

  it.each<[string, string]>([
    // Each row kills a tokenizer or option-walk mutant named beside it.
    ["git add notes.txt -f", FORCE], // only the first word after `add` is checked for force
    ["git add -Af notes.txt", FORCE], // only `-f` alone as a word counts as force
    ["git add -fA .", FORCE], // only a cluster ending in f counts
    ["git stage -f notes.txt", FORCE], // only `add` is checked, not its synonym `stage`
    ["git stage a.pdf", paths("a.pdf")], // the same, for a path
    ["/usr/bin/git add -f notes.txt", FORCE], // only a bare `git` is git
    ["./git add a.pdf", paths("a.pdf")], // the same, for a relative path
    ['git add "-f" notes.txt', FORCE], // words aren't unquoted before the force check
    ["git add '--force' notes.txt", FORCE], // the same, single-quoted
    ["git add --\\force notes.txt", FORCE], // backslash escapes aren't removed
    ['git add "a dir/x.pdf"', paths("a dir/x.pdf")], // a quoted word is split at its space
    ['git add "a\nb.pdf"', paths("a\nb.pdf")],
    ["git add x.pdf;true", paths("x.pdf")], // `;` isn't a word boundary
    ["true;git add x.pdf", paths("x.pdf")], // `;` doesn't start a command
    ["true&&git add -f x", FORCE], // `&&` doesn't start a command
    ["true||git add -f x", FORCE], // `||` doesn't start a command
    ["true|git add -f x", FORCE], // `|` doesn't start a command
    ["sleep 1&git add -f x", FORCE], // `&` doesn't start a command
    ["true\ngit add -f x", FORCE], // a newline doesn't start a command
    ["echo $(git add -f x)", FORCE], // `$(` doesn't start a command
    ["echo `git add -f x`", FORCE], // a backtick doesn't start a command
    ['echo "$(git add -f x)"', FORCE], // `$(` inside double quotes doesn't start a command
    ['echo "a\\"b"; git add -f x', FORCE], // a backslash escape inside double quotes isn't read
    ['echo "`git add -f x`"', FORCE], // a backtick inside double quotes doesn't start a command
    ['echo "a $(cd repo) b" && git add -f x', FORCE], // the closing `)` doesn't return to the double quotes
    ["(git add -f x)", FORCE], // `(` doesn't start a command
    ["g\\it add -f x", FORCE], // a prefilter on the raw text for `git`
    ["git --namespace n add -f x", FORCE], // --namespace's value is read as the subcommand
    ["git --work-tree=. -C x -c a=b --bare add -f x", FORCE], // the option walk stops early
    ["git add raw/x.json notes.txt b.PDF", paths("raw/x.json", "b.PDF")], // only the first forbidden path is reported
    ['git add "$(pwd)/books/x.pdf"', paths("/books/x.pdf")], // the words after a substitution start a new command
    ["git add `pwd`/x.pdf", paths("/x.pdf")], // the same, for backticks
    ['git add "$(echo "$(pwd)")/x.pdf"', paths("/x.pdf")], // the same, after a nested substitution
    ["git add 2>&1 -f .", FORCE], // `>&` ends the command
    ["git add &>/dev/null -f .", FORCE], // `&>` ends the command
    ["git add >&2 -f .", FORCE], // the same, with an attached target
    ["git add >|out -f .", FORCE], // `>|` ends the command
    ["git add <&0 -f .", FORCE], // `<&` ends the command
    ["diff <(true) >(git add -f x)", FORCE], // a redirection's skipped word isn't the first word of a substitution
    ["diff >(git add -f x)", FORCE], // the same, right after the operator
    ["git --attr-source HEAD add -f x", FORCE], // --attr-source's value is read as the subcommand
    ["env -u FOO git add -f x", FORCE], // env's -u value ends the wrapper walk
    ["env -C x git add -f x", FORCE], // the same for -C
    ["env -S x git add -f x", UNPARSABLE], // -S splits its value into words the hook doesn't read
    ["env -i git add -f x", FORCE], // a flag without a value is only skipped
  ])("blocks %j", (command, message) => {
    expect(spawnHook(command)).toMatchObject(blocked(message));
  });

  it("reads an alias from the repository a -C option names", () => {
    const other = hooked();
    git(other, "config", "alias.nv", "commit -n");
    git(other, "config", "alias.ci", "commit");
    const project = hooked();
    expect(spawnHook(`git -C ${other} nv -m x`, { project })).toMatchObject(
      blocked(NO_VERIFY),
    );
    expect(spawnHook(`git -C ${other} ci -m x`, { project })).toMatchObject(
      allowed,
    );
    expect(
      spawnHook(`git -C ${dirname(other)} -C ${basename(other)} nv -m x`, {
        project,
      }),
    ).toMatchObject(blocked(NO_VERIFY));
    expect(
      spawnHook(`git -C ${other} commit -n -m x`, { project }),
    ).toMatchObject(blocked(NO_VERIFY));
  });

  it.each(FORCE_SPELLINGS)("git add accepts %s as --force", (spelling) => {
    // Pins FORCE_SPELLINGS to real git: each one stages an ignored file.
    const dir = repo();
    writeFileSync(join(dir, ".gitignore"), "*.pdf\n");
    writeFileSync(join(dir, "a.pdf"), "");
    git(dir, "add", spelling, "a.pdf");
    expect(
      spawnSync("git", ["diff", "--cached", "--name-only"], {
        cwd: dir,
        env: testEnv(),
        encoding: "utf8",
      }).stdout,
    ).toBe("a.pdf\n");
  });

  it.each(FORCE_SPELLINGS)(
    "blocks git add %s, which git reads as --force",
    (spelling) => {
      // Kills matching only `--force` exactly.
      expect(spawnHook(`git add ${spelling} notes.txt`)).toMatchObject(
        blocked(FORCE),
      );
    },
  );

  it.each([
    "git add -- -f", // a file named -f
    "git add notes.txt > out.pdf", // a redirection's target isn't an argument
    "echo ok # a; git add -f x", // a comment ends the command, and its `;` starts none
    "git add -n notes.txt",
    "git add --no-force notes.txt",
    "git add --dry-run notes.txt",
    'echo "git add a.pdf"', // a quoted word is an argument, not a command
    "echo git add -f x",
    "mygit add -f x",
    "git -c a=b log -- a.pdf",
    "git -C x show -- a.pdf",
  ])("allows %j", (command) => {
    // Kills treating a word inside quotes or after `--` as an option, or any word ending in git as git.
    expect(spawnHook(command)).toMatchObject(allowed);
  });
});

describe("guard-git hook: git commit", () => {
  it.each<[string, string]>([
    // Each row kills the mutant named beside it.
    ["git commit --no-verify -m x", NO_VERIFY], // --no-verify not checked
    ["git -c a=b commit -m x --no-verify", NO_VERIFY], // only the word after `commit` checked
    ["git commit --no-verif -m x", NO_VERIFY], // --no-verify matched exactly instead of by prefix
    ["git commit --no-v -m x", NO_VERIFY], // the shortest prefix not counted
    ["git commit -n -m x", NO_VERIFY], // -n not checked
    ["git commit -anm x", NO_VERIFY], // -n only counted alone as a word
    ["git commit -am x -n", NO_VERIFY], // the same, after an option's value
    ["git commit-tree HEAD^{tree} -m x", COMMIT_TREE], // commit-tree not checked
    ["git -C x commit-tree HEAD^{tree}", COMMIT_TREE], // the same, after a global option
    ['git commit -m "$(cat msg)" --no-verify', NO_VERIFY], // the words after a substitution start a new command
    ["git commit -m \"$(cat <<'EOF'\nmsg\nEOF\n)\" --no-verify", NO_VERIFY], // the same, after a heredoc
    ["git commit -m `echo x` --no-verify", NO_VERIFY], // the same, for backticks
    ['git commit -m "`echo x`" -n', NO_VERIFY], // the same, for backticks inside double quotes
    ['git commit -m "$(echo "$(echo x)")" --no-verify', NO_VERIFY], // the same, after a nested substitution
    ["git commit -m x 2>&1 --no-verify", NO_VERIFY], // `2>&1` ends the command
    ["git commit -m x &>/dev/null --no-verify", NO_VERIFY], // `&>` ends the command
    ["git commit -m 'x --no-verify", UNPARSABLE], // an unterminated quote
    ['git commit -m "$(echo x', UNPARSABLE], // an unterminated substitution
    ['X=--exec-path=/tmp/e; git "$=X" commit -m x', UNPARSABLE], // zsh splits $=X even in double quotes
    ['git "$~X" log; git commit -m x', SHIFTS],
    ['git "$^X" commit -m x', UNPARSABLE],
    ['git "${=X}" commit -m x', UNPARSABLE],
    ['git "${~X}" commit -m x', UNPARSABLE],
    ['git "${^X}" commit -m x', UNPARSABLE],
    ['git "$\\\nX" commit -m x', UNPARSABLE], // a line continuation after $ still expands
    ["git $\\\nX commit -m x", UNPARSABLE],
    ['rg "$\\\nX" f; git commit -m x', UNPARSABLE],
    // The shell removes backslashes from a backtick's text before it reads it, so a backslash or a heredoc there isn't read.
    ["echo `git \\$X commit -m x`", UNPARSABLE],
    ['echo "`git \\${X} commit -m x`"', UNPARSABLE],
    ["echo `cat <<E\n$(git \\$X commit)\nE\n`", UNPARSABLE],
    ['echo `echo "\\$(git commit -n)"`', UNPARSABLE],
    ['echo `echo "\\`git commit -n\\`"`', UNPARSABLE],
    ["echo `git \\\\\ncommit -n`", UNPARSABLE],
    ['echo "`git -c \\"a.b=\'\\" commit -n -m \\"\'\\"`"', UNPARSABLE],
    ["echo `echo '\\$(git commit -n)'`", UNPARSABLE],
    ["echo `git -C \\$D log`; git commit -m x", UNPARSABLE],
    ["echo `rg \\$X f`; git commit -m x", UNPARSABLE],
    // A `'` in arithmetic or a subscript is no quote: bash 5.3 and zsh expand what it holds, then fail without stopping.
    ["(( '${GIT_DIR==/tmp/x}' )); git commit -m x", UNPARSABLE],
    ["set -a; (( '${GIT_CONFIG_GLOBAL==y}' )); git commit -m x", UNPARSABLE],
    [
      "set -a; for (( '${GIT_CONFIG_GLOBAL==y}'; 0; )); do :; done; git commit -m x",
      UNPARSABLE,
    ],
    ["echo $(( '$(git commit -n -m x)' ))", UNPARSABLE],
    ["(( '$(git commit -n -m x)' ))", UNPARSABLE],
    ["echo $[ '$(git commit -n -m x)' ]", UNPARSABLE], // zsh's $[…] is arithmetic
    ["a['$(git commit -n -m x)']=1", UNPARSABLE],
    ["echo $[a[0]+'$(git commit -n -m x)']", UNPARSABLE], // the `]` closes a subscript, not the $[
    ["a=(1); echo $[a[0]+'$(git commit -n -m x)']; git status", UNPARSABLE],
    ["a[b[0]+'$(git commit -n -m x)']=1", UNPARSABLE],
    ["x=1; a[b[0]+'$(git commit -n -m x)']=1", UNPARSABLE],
    // A heredoc's body starts after the substitution that follows its `<<` closes.
    ["cat <<E; echo `true\ngit commit -n -m x\nE\n`\nE", UNPARSABLE],
    ["cat <<E; echo $(true\ngit commit -n -m x\nE\n)\nE", UNPARSABLE],
    ['cat <<E; echo "`true\ngit commit -n -m x\nE\n`"\nE', UNPARSABLE],
    ['git commit -m "x', UNPARSABLE], // an unterminated double quote
    ["git commit -m `echo \\`echo x\\``", UNPARSABLE], // nested backticks
    ["g\\it commit -m 'x", UNPARSABLE], // a git that is spelled with an escape
    ["git --attr-source HEAD commit --no-verify", NO_VERIFY], // --attr-source's value is read as the subcommand
    ["env -u FOO git commit --no-verify", NO_VERIFY], // env's -u value ends the wrapper walk
    // A case-insensitive disk runs `git SUBTREE` as git-subtree, so subcommands are compared in any case.
    ["git --exec-path=/tmp/e SUBTREE add --prefix=p HEAD", CONFIG],
    ["GIT_DIR=/tmp/x git Subtree merge --prefix=p HEAD", ENVIRONMENT],
    ["HOME=/x git-SUBTREE add --prefix=p HEAD", ENVIRONMENT],
    ["git COMMIT --no-verify -m x", NO_VERIFY],
  ])("[GUARD-004] [GUARD-007] [GUARD-025] blocks %j", (command, message) => {
    expect(spawnHook(command, { project: hooked() })).toMatchObject(
      blocked(message),
    );
  });

  it.each([
    "git commit -m x",
    "git commit --amend --no-edit",
    "git commit -mnope", // n inside -m's attached value
    "git commit -Fnotes.txt", // the same, for each short option that takes a value
    "git commit -cnext",
    "git commit -Cnext",
    "git commit -tnotes.txt -m x",
    "git commit -Snkey -m x",
    "git commit -uno -m x",
    "git commit -m x -- -n", // a path named -n
    "git commit --no-status -m x", // not a prefix of --no-verify
    'git commit -m "$(cat <<\'EOF\'\nfix: don\'t skip it (--no-verify) "quoted" `x` $(y\n\nBody.\nEOF\n)"', // the standard multi-line form
    "git commit -m \"$(cat <<-'EOF'\n\tdon't\n\tEOF\n)\"", // a heredoc whose delimiter is indented with tabs
    "git commit -m x 2>&1",
    "git commit -m x &>/dev/null",
    'git commit -m "a $(echo b) c"',
    "echo 'unterminated", // no git
    'echo "$(echo x',
  ])(
    "[GUARD-004] allows %j with core.hooksPath set to guard-git/githooks",
    (command) => {
      expect(spawnHook(command, { project: hooked() })).toMatchObject(allowed);
    },
  );

  it.each([
    "git -c core.hooksPath=/dev/null commit -m x",
    "git config core.hooksPath ''",
    "git config --unset CORE.HOOKSPATH",
    "git config core.hooks''Path x",
    "git config core.hooks\\Path x",
    'git config core.hoo"ksP"ath x',
    "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=x git commit -m x",
    "printf '[core]\\nhookspath = x\\n' >> .git/config",
    "printf '[core]\\nhookspath = x\\n' >>! .git/config",
    "git -ccore.hooksPath=/dev/null status",
    "git --config-env=core.hooksPath=V status",
    "git --config-env core.hookspath=V status",
    "GIT_CONFIG_PARAMETERS=\"'core.hookspath'='x'\" git status",
    "export GIT_CONFIG_KEY_0=core.hooksPath",
    "git config --global core.hooksPath x",
    "git config -f ~/.gitconfig core.hooksPath x",
    "git config core.hooksPath=x",
    "echo '[core]\nhookspath = x' | tee ~/.gitconfig",
    "cat >> ~/.gitconfig <<EOF\n[core]\n\thooksPath = x\nEOF",
    "sed -i 's/^/hookspath=x/' .git/config",
  ])("[GUARD-004] blocks %j, which can set core.hooksPath", (command) => {
    // Kills matching case-sensitively, matching only the raw text, or matching only a git config write, a -c, an env or a config file write.
    expect(spawnHook(command, { project: hooked() })).toMatchObject(
      blocked(HOOKS_PATH),
    );
  });

  it.each([
    "git status; echo hooksPath",
    "git status # core.hooksPath",
    'git commit -m "docs: explain core.hooksPath setup"',
    'gh pr create --title x --body "Run setup so core.hooksPath points at guard-git/githooks"',
    "rg -n hooksPath docs/",
    "git log --oneline -S hooksPath",
    "git config --get core.hooksPath",
    "git config core.hooksPath",
    "git config --list | grep -i hookspath",
    "git config -f ~/.gitconfig --get core.hooksPath",
    "rg -n hooksPath .git/config",
  ])("[GUARD-004] allows %j, which only mentions core.hooksPath", (command) => {
    // Kills matching the text of the whole command or of any word.
    expect(spawnHook(command, { project: hooked() })).toMatchObject(allowed);
  });

  it("[GUARD-006] blocks a commit while core.hooksPath is unset, and allows other git commands", () => {
    // Kills dropping the core.hooksPath check, or applying it to every git command.
    const project = repo();
    expect(spawnHook("git commit -m x", { project })).toMatchObject(
      blocked(UNSET),
    );
    expect(
      spawnHook("git status && git commit -m x", { project }),
    ).toMatchObject(blocked(UNSET));
    expect(
      spawnHook("git add notes.txt && git status", { project }),
    ).toMatchObject(allowed);
  });

  it("[GUARD-006] blocks a commit while core.hooksPath is something other than guard-git/githooks", () => {
    // Kills accepting any value.
    expect(
      spawnHook("git commit -m x", { project: repo(".git/hooks") }),
    ).toMatchObject(
      blocked(
        `core.hooksPath is ".git/hooks", not "guard-git/githooks", ${SETUP}`,
      ),
    );
  });

  it("[GUARD-006] [GUARD-009] blocks a commit when git can't read core.hooksPath", () => {
    // Kills allowing a commit when git config fails (on a bad config file it exits 128, not 1).
    const broken = repo("guard-git/githooks");
    writeFileSync(join(broken, ".git", "config"), "[core\n");
    const result = spawnHook("git commit -m x", { project: broken });
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    const gitErr = spawnSync("git", ["config", "--get", "core.hooksPath"], {
      cwd: broken,
      env: testEnv(),
      encoding: "utf8",
    }).stderr.trim();
    expect(result.stderr).toBe(
      `Blocked by guard-git/guard-git.mjs: could not read core.hooksPath (git exited 128: ${escapeForLog(gitErr)}), ${SETUP}\n`,
    );
    const gone = join(tempDir("guard-git-"), "missing");
    const missing = spawnHook("git commit -m x", { project: gone });
    expect(missing.status).toBe(2);
    const { error } = spawnSync("git", ["config", "--get", "core.hooksPath"], {
      cwd: gone,
      env: testEnv(),
    });
    // A missing git binary reports a different message from a missing directory.
    const noBinary = spawnSync("git", ["config", "--get", "core.hooksPath"], {
      cwd: root,
      env: { ...testEnv(), PATH: join(tempDir("guard-git-"), "bin") },
    }).error;
    expect(noBinary?.message).toBeDefined();
    expect(error?.message).not.toBe(noBinary?.message);
    expect(missing.stderr).toBe(
      `Blocked by guard-git/guard-git.mjs: could not read core.hooksPath (${errorForLog(error)}), ${SETUP}\n`,
    );
  });

  it("[GUARD-007] reads core.hooksPath in CLAUDE_PROJECT_DIR, or else the current directory", () => {
    // Kills reading it in the current directory when CLAUDE_PROJECT_DIR is set, or ignoring the current directory.
    const set = hooked();
    const unhooked = repo();
    expect(
      spawnHook("git commit -m x", { cwd: unhooked, project: set }),
    ).toMatchObject(allowed);
    expect(
      spawnHook("git commit -m x", { cwd: set, project: unhooked }),
    ).toMatchObject(blocked(UNSET));
    expect(spawnHook("git commit -m x", { cwd: set })).toMatchObject(allowed);
    expect(spawnHook("git commit -m x", { cwd: unhooked })).toMatchObject(
      blocked(UNSET),
    );
  });

  it("[GUARD-009] fails closed: an error inside the hook blocks a command that contains git", async () => {
    // Kills a hook whose error exits 1, which Claude Code doesn't treat as a block.
    const { verdict } = await load();
    const thrower = () => {
      throw new Error("boom");
    };
    expect(verdict("git status", thrower)).toBe(
      "guard-git failed, so this git command is blocked: boom",
    );
    const system = () => {
      throw Object.assign(new Error("a\nb"), { code: "X" });
    };
    expect(verdict("git status", system)).toBe(
      'guard-git failed, so this git command is blocked: "a\\nb"',
    );
    expect(verdict("ls", thrower)).toBeUndefined();
    expect(verdict("git status", () => undefined)).toBeUndefined();
  });

  it.each([
    ["200 -c options", "git" + " -c a=b".repeat(200) + " add notes.txt"],
    ["40 -c options and no value", "git" + " -c".repeat(40) + " zzz"],
    [
      "40 -c options before a forced add",
      "git" + " -c".repeat(40) + " zzz; git add -f a.pdf",
    ],
  ])(
    "[GUARD-025] checks %s in under 1 s of CPU time",
    async (_name, command) => {
      // Kills a backtracking scan (a regex with nested repeats over the options took over 60 s for 40).
      const { check } = await load();
      check("git status", import.meta.dirname);
      expect(cpuTime(() => check(command, import.meta.dirname))).toBeLessThan(
        1000,
      );
    },
  );

  it("[GUARD-025] checks cd commands in CPU time linear in their number", async () => {
    // Kills a scan of the whole input on every cd: 8 times the cds then take about 40 times the CPU time, against
    // about 8 for a linear scan. A ratio doesn't depend on the machine's speed; each size's best of three runs,
    // interleaved, discards a run slowed by garbage collection.
    const { check } = await load();
    check("git status", import.meta.dirname);
    const cds = (n: number) => "cd a;".repeat(n) + " git add -f a.pdf";
    const small = cds(5_000);
    const large = cds(40_000);
    let smallTime = Infinity;
    let largeTime = Infinity;
    for (let run = 0; run < 3; run++) {
      smallTime = Math.min(
        smallTime,
        cpuTime(() => check(small, import.meta.dirname)),
      );
      largeTime = Math.min(
        largeTime,
        cpuTime(() => check(large, import.meta.dirname)),
      );
    }
    expect(largeTime / smallTime).toBeLessThan(16);
  });
});
