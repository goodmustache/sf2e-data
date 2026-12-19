// SPDX-License-Identifier: Apache-2.0
// The Claude Code hook that blocks a git command adding source PDFs or raw/ output, or turning off the git hooks that refuse
// them (GUARD-004 to GUARD-009).
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { errorForLog, escapeForLog } from "../log.mjs";
import { testEnv } from "./helpers/env.ts";
import { host } from "./helpers/host.ts";
import { root } from "./helpers/repo.ts";
import { removeTempDirs, tempDir } from "./helpers/temp.ts";

const hook = join(root, "guard-git.mjs");
const GIT_HOOKS = ["pre-commit", "reference-transaction"];

interface HookModule {
  check: (command: string, projectDir: string) => string | undefined;
  verdict: (
    command: string,
    checker: (command: string) => string | undefined,
  ) => string | undefined;
  decide: (
    input: string,
    checker?: (command: string) => string | undefined,
  ) => string | undefined;
}
const load = async () => (await import(hook)) as HookModule;

/** Runs the Claude hook on `command` in `cwd`, with `CLAUDE_PROJECT_DIR` set to `project` when given. */
function spawnHook(
  command: string,
  {
    cwd = import.meta.dirname,
    project,
  }: { cwd?: string; project?: string | undefined } = {},
) {
  return spawnInput(JSON.stringify({ tool_input: { command } }), {
    cwd,
    project,
  });
}

/** Runs the Claude hook (at `script`) with `input` on stdin. */
function spawnInput(
  input: string,
  {
    cwd = import.meta.dirname,
    project,
    script = hook,
  }: { cwd?: string; project?: string | undefined; script?: string } = {},
) {
  return spawnSync(process.execPath, ["--no-env-file", script], {
    cwd,
    env: testEnv(project === undefined ? {} : { CLAUDE_PROJECT_DIR: project }),
    input,
    encoding: "utf8",
  });
}

/** The CPU time `run` takes on this thread, in ms: unlike wall time, other processes and test files don't add to it. */
function cpuTime(run: () => void) {
  const before = process.threadCpuUsage();
  run();
  const { user, system } = process.threadCpuUsage(before);
  return (user + system) / 1000;
}

/** What the hook prints for input that isn't JSON with a string command: the parse error quoted, or the plain error. */
function reported(input: string): string {
  try {
    JSON.parse(input);
  } catch (e) {
    return escapeForLog((e as Error).message);
  }
  return "tool_input.command is not a string";
}

const blocked = (message: string) => ({
  status: 2,
  stdout: "",
  stderr: `Blocked by guard-git/guard-git.mjs: ${message}\n`,
});
const allowed = { status: 0, stdout: "", stderr: "" };
const FORCE =
  "`git add --force` is not allowed (it bypasses the PDF/raw ignore rules).";
const paths = (...bad: string[]) =>
  `source PDFs / raw extraction output must never be committed: ${bad.map((p) => escapeForLog(p)).join(", ")}`;
const SKIPS = "the pre-commit hook that refuses PDFs and raw/ output";
const NO_VERIFY = `\`git commit --no-verify\` and \`-n\` are not allowed: they skip ${SKIPS}.`;
const COMMIT_TREE = `\`git commit-tree\` is not allowed: it skips ${SKIPS}.`;
const HOOKS =
  "the git hooks in guard-git/githooks/ that refuse PDFs and raw/ output";
const HOOKS_PATH = `a command that sets core.hooksPath is not allowed: ${HOOKS} depend on it.`;
const SETUP = `so ${HOOKS} would not run. Run scripts/setup-claude.sh first.`;
const CONFIG = `\`git -c\`, \`--config-env\` and \`--exec-path=\` are not allowed on a git command that makes commits or moves a branch: they can turn off ${HOOKS}.`;
const KEEPS =
  "GIT_AUTHOR_NAME, GIT_AUTHOR_EMAIL, GIT_AUTHOR_DATE, GIT_COMMITTER_NAME, GIT_COMMITTER_EMAIL, GIT_COMMITTER_DATE, GIT_EDITOR, GIT_SEQUENCE_EDITOR, EDITOR, VISUAL, LANG, LC_* and TZ";
const ENVIRONMENT = `setting, unsetting or clearing a variable other than ${KEEPS} is not allowed on a git command that makes commits or moves a branch: git and the hooks' sh and bun read others that can turn off ${HOOKS}.`;
const GUARDED = "guard-git, scripts/repo-guard.mjs, scripts/cli.mjs";
const differ = (...paths: string[]) =>
  `${GUARDED} differ from HEAD (${paths.map((p) => JSON.stringify(p)).join(", ")}), so ${HOOKS} may not run as committed. Ask the user to run this command.`;
const UNSET = `core.hooksPath is not set, ${SETUP}`;
const UNPARSABLE =
  "this command has a quote or a substitution that is not closed, or a form the hook can't read (`$'…'`, `$\"…\"`, a brace expansion, a glob in an option or a command name, a zsh `=`, `~` or `$=` expansion, or a wrapper option it doesn't know), so a command that contains git is blocked.";
const READS_PATHS =
  "`git add --pathspec-from-file`, `git update-index --index-info` and `git update-index --add --stdin` are not allowed: the hook can't check the paths they read.";
const HASH_OBJECT = `\`git hash-object -t\` with a type other than blob or tree is not allowed: it can make a commit that skips ${SKIPS}.`;
const GIT_WRITE = `a redirection into .git/ is not allowed: it can move a branch without ${HOOKS}.`;
const SPLIT_ADD =
  " A word that is several words or none, such as an unquoted `$(...)`, keeps `git add` from being checked: quote it, or pass the names through `xargs git add`.";
const SAME_INPUT = `a git command that makes commits or moves a branch is not allowed after a command in the same input that can change what the hooks check or runs a command they don't check: one that writes git config; runs git with -c, --config-env, --exec-path, --git-dir, --work-tree or --bare, or with a variable, a substitution or a glob before its subcommand; runs git add or update-index with --chmod; sets, unsets or clears a variable other than ${KEEPS}; runs rg with --pre; names .git, guard-git, a git config file or a script the hooks run, or a glob that can match one; writes a .gitignore; runs \`source\` or \`.\`; or runs from inside .git or guard-git: ${HOOKS} are checked before the input runs. Run that command on its own first.`;
const SHIFTS = `a git command is not allowed when a word up to its subcommand comes from a variable, a substitution or a glob that can be several words or none, or is the subcommand itself: the hook can't tell which subcommand and options run, or where. Write git's options and subcommand out, and quote a variable that is an option's value (\`git -C "$D" status\`).`;
const FLAGGED = `${GUARDED} include a file that git is told not to check for changes (assume-unchanged or skip-worktree), so ${HOOKS} may not run as committed. Ask the user to run this command.`;

/** Every spelling of `--force` that `git add` accepts: git takes any unambiguous prefix of a long option. */
const FORCE_SPELLINGS = ["--f", "--fo", "--for", "--forc", "--force"];

function git(cwd: string, ...args: string[]): void {
  const result = spawnSync("git", args, {
    cwd,
    env: testEnv(),
    encoding: "utf8",
  });
  if (result.status !== 0)
    throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

/** A new repository, with core.hooksPath set to `hooksPath` when given. */
function repo(hooksPath?: string): string {
  const dir = tempDir("guard-git-");
  git(dir, "init", "-q");
  if (hooksPath !== undefined) git(dir, "config", "core.hooksPath", hooksPath);
  return dir;
}

const IDENTITY = ["-c", "user.name=t", "-c", "user.email=t@example.com"];

/** Each hook in guard-git/githooks/, as a stub. */
const HOOK_STUBS = Object.fromEntries(
  GIT_HOOKS.map((h) => [`guard-git/githooks/${h}`, "#!/bin/sh\n"]),
);

/** A repository with core.hooksPath set to guard-git/githooks and one commit holding executable hook stubs and `files` (the hooks don't run). */
function hooked(files: Record<string, string> = {}): string {
  const dir = repo("guard-git/githooks");
  for (const [f, text] of Object.entries({ ...HOOK_STUBS, ...files })) {
    mkdirSync(join(dir, dirname(f)), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  for (const h of GIT_HOOKS)
    chmodSync(join(dir, "guard-git", "githooks", h), 0o755);
  git(dir, "add", "-A");
  git(
    dir,
    ...IDENTITY,
    "-c",
    "core.hooksPath=/dev/null",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "x",
  );
  return dir;
}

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

describe("[GUARD-024] [GUARD-025] guard-git hook: shell syntax before a command, and words it can't read", () => {
  it.each<[string, string]>([
    // Each row kills skipping the reserved word, grouping token or prefix it starts with.
    ["{ git commit -n -m x; }", NO_VERIFY],
    ["if true; then git commit -n -m x; fi", NO_VERIFY],
    ["if git commit -n -m x; then :; fi", NO_VERIFY],
    ["! git commit --no-verify -m x", NO_VERIFY],
    ["then git add -f a.pdf", FORCE],
    ["if false; then :; elif git add -f a.pdf; then :; fi", FORCE],
    ["if false; then :; else git add -f a.pdf; fi", FORCE],
    ["while git add -f a.pdf; do :; done", FORCE],
    ["until git add -f a.pdf; do :; done", FORCE],
    ["for x in a; do git add -f a.pdf; done", FORCE],
    ["select x in a; do git add -f a.pdf; done", FORCE],
    ["time -p git add -f a.pdf", FORCE],
    ["! time git add -f a.pdf", FORCE], // reserved words and wrappers in either order
    ["case x in (x) git add -f a.pdf;; esac", FORCE], // a pattern's `(` is not a substitution
    ["f() { git add -f a.pdf; }; f", FORCE], // a function definition's `()`
    ["function f { git add -f a.pdf; }; f", FORCE], // `function` and its name
    ["function f() { git add -f a.pdf; }; f", FORCE],
    ["coproc git add -f a.pdf", FORCE],
    ["coproc { git add -f a.pdf; }", FORCE],
    ["coproc c { git add -f a.pdf; }", FORCE], // coproc's name
    ["exec -a name git add -f a.pdf", FORCE], // exec's -a value ends the wrapper walk
    ["builtin command git add -f a.pdf", FORCE],
    ["git add <(true) -f x", FORCE], // a process substitution sits inside its command
    ["git add $((1)) -f x", FORCE], // the same, for arithmetic
  ])("blocks %j", (command, message) => {
    expect(spawnHook(command, { project: hooked() })).toMatchObject(
      blocked(message),
    );
  });

  it.each([
    // Each row kills a tokenizer that reads the quoting or expansion literally.
    "git commit $'--no-verify' -m x",
    'git commit $"--no-verify" -m x',
    "git add $'--force' x",
    "git config core.hooks$'P'ath /tmp && git commit -m x",
    "git commit --no-verif? -m x",
    "git commit -[n] -m x",
    "git commit --no-v* -m x",
    // zsh flag groups are unreadable outside a for list, quoted or not.
    'git -C "${(A)a}" . --exec-path=/tmp/e commit -m x',
    'git -C "${(s: :)a}" . commit -m x',
    'git -C "${(f)a}" . commit -m x',
    'git -C "${(z)a}" . commit -m x',
    'git -C "${(=)a}" . commit -m x',
    'git -C "${(0)X}" status',
    'git --git-dir="${(0)X}" log',
    'git -C "${(Z+n+)X}" status',
    'git -C "${(P)n}" status',
    'git -C "${(e)X}" status',
  ])("blocks %j as unreadable", (command) => {
    expect(spawnHook(command, { project: hooked() })).toMatchObject(
      blocked(UNPARSABLE),
    );
  });

  it.each([
    'echo "a$\'b"; git status', // inside double quotes
    "echo '$\"'; git status", // inside single quotes
    "echo \\$'x'; git status", // an escaped `$`
    "echo ${HOME,}; git status", // a parameter expansion, not a brace expansion
    "find . -exec echo {} ';'; git status", // braces without a list
    "echo { a, b }; git status", // a `{` and a `,` in different words
    'git log --format="{a,b}"', // a quoted brace
    "ls *.md; git status", // a glob that is not an option
    "if git diff --quiet; then git status; fi",
    "f() { git status; }",
  ])("allows %j", (command) => {
    // Kills failing closed on quoted forms, or on every `$`, brace or glob.
    expect(spawnHook(command, { project: hooked() })).toMatchObject(allowed);
  });
});

describe("[GUARD-022] guard-git hook: redirections with an fd, comments and words around substitutions", () => {
  const project = hooked();

  it.each<[string, string]>([
    // An unquoted all-digit or `{name}` word right before `<` or `>` is the redirection's fd, not the command's name.
    ["2>/dev/null git commit -n -m x", NO_VERIFY],
    ["2>>log git commit -n -m x", NO_VERIFY],
    ["0<in git commit -n -m x", NO_VERIFY],
    ["0<>f git add -f a.pdf", FORCE],
    ["2>&1 git commit --no-verify -m x", NO_VERIFY],
    ["0<&- git add -f x.pdf", FORCE],
    ["1>|f git commit -n -m x", NO_VERIFY],
    ["{fd}>/dev/null git commit -n -m x", NO_VERIFY],
    ["{fd}<&- git add -f a.pdf", FORCE],
    ["&>/dev/null git commit -n -m x", NO_VERIFY],
    ["&>>log git commit -n -m x", NO_VERIFY],
    ["0<<<x git commit -n -m x", NO_VERIFY],
    ["0<<'EOF' git commit -n -m x\nbody\nEOF", NO_VERIFY], // a heredoc with an fd
    // The same after an assignment, where it also hid the assignment check.
    ["FOO=1 2>/dev/null git commit -n -m x", NO_VERIFY],
    ["2>/dev/null PATH=/tmp/fake:$PATH git commit -m x", ENVIRONMENT],
    ["FOO=1 {fd}>&- git add -f a.pdf", FORCE],
    // The same between git and its subcommand or options, where it hid the subcommand and the -c check.
    ["git 2>/dev/null commit -n -m x", NO_VERIFY],
    ["git {fd}>/dev/null add -f a.pdf", FORCE],
    ["git 2>&1 -c include.path=/tmp/evil commit", CONFIG],
    ["2>/dev/null git -c include.path=/tmp/evil commit", CONFIG],
    ["git -c include.path=/tmp/evil 0<&- commit", CONFIG],
    ["git add 3<x -f a.pdf", FORCE],
    // `<<<` is one operator: its quoted word is not a heredoc delimiter, so the next line is a command.
    ["cat <<<'EOF'\ngit commit -n -m x\nEOF", NO_VERIFY],
    ['cat 0<<<"EOF"\ngit add -f a.pdf\nEOF', FORCE],
  ])("blocks %j", (command, message) => {
    expect(spawnHook(command, { project })).toMatchObject(blocked(message));
  });

  it.each([
    // bash reads the fd only from an unquoted all-digit or `{name}` word, so each of these is the command's name.
    '"2">x git commit -n -m x',
    "'2'>x git commit -n -m x",
    "\\2>x git commit -n -m x",
    "a2>x git commit -n -m x",
    "2a>x git commit -n -m x",
    "'{fd}'>x git commit -n -m x",
    "{1x}>x git commit -n -m x",
    "2&>x git commit -n -m x", // `&>` takes no fd
    "2 >x git commit -n -m x",
  ])("allows %j, whose command is not git", (command) => {
    // Kills dropping a word before a redirection that bash keeps.
    expect(spawnHook(command, { project })).toMatchObject(allowed);
  });

  it.each<[string, string]>([
    // `#` starts a comment only at the start of a word; a closed construct leaves the word open.
    ["echo $(true)#; git commit -n -m x", NO_VERIFY],
    ["echo $(true)#; git add -f a.pdf", FORCE],
    ["echo `true`#; git commit -n", NO_VERIFY],
    ['echo "$(true)"#; git commit -n -m x', NO_VERIFY],
    ["echo <(true)#; git commit -n -m x", NO_VERIFY],
    ["echo $((1))#; git commit -n -m x", NO_VERIFY],
    ["echo ${HOME}#; git commit -n -m x", NO_VERIFY],
    ["echo 'a'#; git commit -n -m x", NO_VERIFY],
    ['echo "a"#; git commit -n -m x', NO_VERIFY],
    ["echo \\##; git commit -n -m x", NO_VERIFY],
    ["echo a\\\n#; git commit -n -m x", NO_VERIFY],
    ["echo ${x:- #}; git commit -n -m x", UNPARSABLE], // a `${…}` with a space or quote is not read
    ["echo ${x:-'a'}; git commit -m x", UNPARSABLE],
    ["echo ${x; git commit -n -m x", UNPARSABLE],
    ["git status ${x", UNPARSABLE], // an unclosed `${` is not read, even with nothing after it
    // A substitution before or in the command's name can be nothing, a wrapper or an assignment (`env A=1`).
    ["$(true) git commit -n -m x", SHIFTS],
    ["$(true)git commit -n -m x", SHIFTS],
    ["`true` git commit -n -m x", SHIFTS],
    ["$((0))git add -f a.pdf", SHIFTS],
    ["g$(true)it commit -n -m x", SHIFTS],
    // A `)` of a case pattern inside a substitution doesn't close it.
    ['echo "$(case x in x) git commit -n -m x;; esac)"', UNPARSABLE],
    ["cat <<E\n$(case x in x) git commit -n -m x;; esac)\nE", UNPARSABLE],
    ['"g$(true)it" commit -n -m x', SHIFTS],
    // A substitution in a redirection's target leaves the whole target to skip, and a process substitution is a word.
    ['>"x$(true)" git commit -n -m x', NO_VERIFY],
    [">x$(true) git commit -n -m x", NO_VERIFY],
    [">$(true) git commit -n -m x", NO_VERIFY],
    ["git add >(cat) -f x", FORCE],
    ["git add a<(true) -f x", FORCE],
  ])("blocks %j", (command, message) => {
    expect(spawnHook(command, { project })).toMatchObject(blocked(message));
  });

  it.each([
    // Each of these `#` does start a comment.
    "(true)#; git commit -n -m x", // a subshell's `)` ends the word
    "true;#; git commit -n -m x",
    "echo a #; git commit -n -m x",
    "echo a \\\n#; git commit -n -m x",
    "cat <<'E'\nx\nE\n#; git commit -n -m x",
  ])("allows %j", (command) => {
    // Kills leaving the word open after a subshell, an operator or a heredoc, and dropping a quoted empty word.
    expect(spawnHook(command, { project })).toMatchObject(allowed);
  });

  it.each([
    // A `}` ends a brace, so a reflog entry is not a brace expansion.
    "git log HEAD@{1}..HEAD@{0}",
    "git diff stash@{0}..stash@{1}",
    "git log @{u}..HEAD",
    "git show HEAD@{2}",
    "git reflog show main@{1}",
    "git stash show stash@{0}",
    "git log --oneline main..HEAD -- '*.md' ':(exclude)x'",
    // Other common commands.
    "find . -name x -exec echo {} +; git status",
    "awk '{print}' f; git status",
    "jq '.a' f; git status",
    "echo ${HOME} ${#HOME} ${HOME%/*} ${HOME##*/} ${HOME,}; git status",
    "printf '%s\\n' x; git status",
    "git commit -m \"$(cat <<'EOF'\nmsg {a,b} x..y\nEOF\n)\"",
    "git commit -F - <<'EOF'\nmsg {a,b}\nEOF",
  ])("allows %j", (command) => {
    // Kills keeping a brace open past its `}`, or failing closed on these forms.
    expect(spawnHook(command, { project })).toMatchObject(allowed);
  });

  it.each<[string, string]>([
    ["git add raw", "raw"],
    ["git add data/RAW", "data/RAW"],
    ["git add raw/", "raw/"],
    ["git add Raw//", "Raw//"],
    ["git add -- notes.txt raw", "raw"],
  ])("[GUARD-004] blocks %j, a directory named raw", (command, path) => {
    // Kills checking only paths inside a raw/ directory.
    expect(spawnHook(command, { project })).toMatchObject(blocked(paths(path)));
  });

  it.each([
    "git add rawdata",
    "git add draw",
    "git add raw.txt",
    "git add raw-x/y",
  ])("[GUARD-004] allows %j", (command) => {
    // Kills matching raw as a substring of the last segment.
    expect(spawnHook(command, { project })).toMatchObject(allowed);
  });
});

describe("[GUARD-018] [GUARD-022] [GUARD-025] guard-git hook: heredocs, arithmetic, globs with parentheses and += assignments", () => {
  const project = hooked();

  it.each<[string, string]>([
    // A heredoc's body ends at the line bash ends it at, so the lines after it are read.
    ["cat <<$'E'\nE\ngit add -f x.pdf", UNPARSABLE], // bash's delimiter is E, not $E
    ['cat <<$"E"\nE\ngit commit -n -m x', UNPARSABLE],
    ["cat <<E$'x'\nEx\ngit commit -n -m x", UNPARSABLE],
    ["cat <<`E`\n`E`\ngit status", UNPARSABLE],
    ["cat <<'E'\nx\ngit commit -n -m x", UNPARSABLE], // a delimiter that never comes
    ["cat <<E\nx\ngit commit -n -m x", UNPARSABLE],
    ["cat <<$'E'\nE\ngit commit -n -m x\n$E", NO_VERIFY], // the lines after bash's delimiter are read as commands
    ["cat <<;git commit -n -m x", UNPARSABLE], // no delimiter word
    ["cat <<;git status\n\n", UNPARSABLE],
    ["cat <<E(git status)\nE", UNPARSABLE],
    ["git status; cat <<E", UNPARSABLE], // a heredoc with no body
    ["cat <<'E'\nx\\\nE\ngit commit -n -m x\nE", NO_VERIFY], // a quoted heredoc's lines don't join
    ["cat <<E\nx\\\\\nE\ngit commit -n -m x\nE", NO_VERIFY], // `\\` escapes itself, so the lines don't join
    ["cat <<\\E\nE\ngit commit -n -m x", NO_VERIFY],
    ['cat <<"E"\nE\ngit commit -n -m x', NO_VERIFY],
    ["cat <<E'x'\nEx\ngit commit -n -m x", NO_VERIFY],
    ["cat <<'E'\"F\"\nEF\ngit commit -n -m x", NO_VERIFY],
    ["cat <<-'E'\n\t\tE\ngit commit -n -m x", NO_VERIFY],
    ["cat <<E\nE\\\n\ngit commit -n -m x\nE", NO_VERIFY], // `E\` and an empty line join into the delimiter
    ["cat <<'A' <<'B'\nA\nB\ngit commit -n -m x", NO_VERIFY], // two heredocs on one line
    ['cat << ""\nx\n\ngit commit -n -m x', NO_VERIFY], // an empty delimiter ends at an empty line
    ["echo $(cat <<'E'\n)\nE\n); git commit -n -m x", NO_VERIFY], // a heredoc inside a substitution
    // A heredoc whose substitution closes before its body: bash 3.2 runs the next lines.
    ["x=$(cat <<'E')\ngit commit -n -m x\nE", UNPARSABLE],
    ["x=`cat <<'E'`\ngit status\nE", UNPARSABLE],
    ["cat <(cat <<'E')\ngit commit -n -m x\nE", UNPARSABLE],
    // In an unquoted heredoc's body, bash runs each substitution; quotes there are literal.
    ["cat <<E\n'\nE\ngit commit -n -m x", NO_VERIFY],
    ["cat <<EOF\n$(git commit -n -m x)\nEOF", NO_VERIFY],
    ["cat <<EOF\n`git add -f a.pdf`\nEOF", FORCE],
    ["cat <<EOF\n${x:-$(git commit -n -m x)}\nEOF", NO_VERIFY],
    ['cat <<EOF\n"$(git commit -n -m x)"\nEOF', NO_VERIFY],
    ["cat <<EOF\n\\\\$(git commit -n -m x)\nEOF", NO_VERIFY], // an escaped backslash, then a substitution
    ["cat <<EOF\n$(( $(git commit -n -m x) ))\nEOF", NO_VERIFY],
    ["cat <<EOF\n$(git commit -m x\nEOF", UNPARSABLE],
    // In arithmetic `<<` is a shift, not a heredoc.
    [": $(( 1 <<'E' ))\ngit commit -n -m x\nE", NO_VERIFY],
    ["(( 1 <<'E' ))\ngit commit -n -m x\nE", NO_VERIFY],
    ["echo \"$(( 1 <<'E' ))\"\ngit commit -n -m x\nE", NO_VERIFY],
    [": $(( $(git commit -n -m x) ))", NO_VERIFY],
    ["echo $((git status) )", UNPARSABLE], // bash reads `$((… )` as a substitution of a subshell
    ["((git status) )", UNPARSABLE],
    ["[[ a < b ]] && git commit -n -m x", NO_VERIFY],
    // An unquoted `(` inside a word is an extglob or a zsh glob qualifier.
    ["shopt -s extglob\n/usr/bin/@(git) commit -n -m x", UNPARSABLE],
    ["git status -@(s)", UNPARSABLE],
    ["/usr/bin/git?() status", UNPARSABLE],
    ["/usr/bin/git*() status", UNPARSABLE],
    ["/usr/bin/git+() status", UNPARSABLE],
    ["!(git commit -n -m x)", UNPARSABLE],
    ["/usr/bin/git@() commit -n -m x", UNPARSABLE], // not a function definition: `()` matches nothing
    ["/usr/bin/gi(t) commit -n -m x", UNPARSABLE],
    ["git()x; git status", UNPARSABLE], // a word after `()` is not a function definition
    ["git add x(.)", UNPARSABLE],
    ["git add -f a.pdf (true)", FORCE], // the words before a subshell are a command
    // An assignment with `+=` or a subscript.
    ["GIT_DIR+=/x git commit -m x", ENVIRONMENT],
    ["PATH+=:/tmp git commit -m x", ENVIRONMENT],
    [
      "GIT_CONFIG_COUNT+=1 GIT_CONFIG_KEY_0+=core.hooksPat git commit -m x",
      ENVIRONMENT,
    ],
    ["GIT_DIR[0]=x git commit -m x", ENVIRONMENT],
    ["FOO+=1 git commit -n -m x", NO_VERIFY],
    ["FOO[1]=x PATH=/x git commit -m x", ENVIRONMENT],
  ])("blocks %j", (command, message) => {
    expect(spawnHook(command, { project })).toMatchObject(blocked(message));
  });

  it.each([
    'git commit -m "$(cat <<EOF\nDon\'t break\nEOF\n)"', // the standard multi-line form, unquoted
    'git commit -m "$(cat <<EOF\nfix: don\'t {a,b} # x $\'y "q" (z)\n\nBody.\nEOF\n)"',
    "git commit -F - <<EOF\nmsg {a,b} 'x\nEOF",
    "cat <<EOF\n\\$(git commit -n -m x)\nEOF", // an escaped `$`
    "cat <<'E'\nE \ngit commit -n -m x\nE", // trailing blanks: not the delimiter
    "cat <<-'E'\n\t E\ngit commit -n -m x\nE", // `<<-` strips tabs only
    "cat <<E\nx\\\nE\ngit commit -n -m x\nE", // `x\` and `E` join into `xE`
    "cat <<'A' <<'B'\nA\ngit commit -n -m x\nB", // the second heredoc's body
    "let x<<1\ngit commit -n -m x\n1", // outside arithmetic syntax, `<<` starts a heredoc
    "echo $(( 1 << 2 )); git status",
    "(( x = 1 << 2 )); git status",
    "echo $(( (1 + 2) * 3 )) $(( 16#ff )); git status",
    "for ((i = 0; i < 2; i++)); do git status; done",
    "f () { git status; }",
    "arr=(a b); arr+=(c); git status",
  ])("allows %j", (command) => {
    expect(spawnHook(command, { project })).toMatchObject(allowed);
  });
});

describe("[GUARD-024] guard-git hook: a command that starts after `]]`, a reserved word or `repeat N` with no `;`", () => {
  const project = hooked();

  it.each<[string, string]>([
    // A command after a `[[ … ]]` with no `;`: bash and zsh before `then`/`do`, zsh's short forms before any command.
    ["if [[ -n x ]] then git commit -n -m x; fi", NO_VERIFY],
    ["while [[ -z $d ]] do git add -f a.pdf; d=1; done", FORCE],
    ["until [[ -n $d ]] do git add -f a.pdf; done", FORCE],
    ["if [[ -z x ]] then :; elif [[ -n x ]] then git add -f a.pdf; fi", FORCE],
    ["if [[ -n 1 ]] git commit -n -m x", NO_VERIFY],
    ["if [[ -n 1 ]] GIT_DIR=x git commit -m x", ENVIRONMENT],
    [
      "git config include.path /tmp/x; if [[ -n 1 ]] git commit -m x",
      SAME_INPUT,
    ],
    ["while [[ -z $d ]] { git commit -n -m x; d=1; }", NO_VERIFY],
    // A command after a reserved word or `{` that follows other words: zsh's `{ … } always { … }`, short loops and
    // `function` with more than one name.
    ["{ true } always { git add -f raw/x }", FORCE],
    ["while true { git commit -n -m x }", NO_VERIFY],
    ["function a b { git commit -n -m x }; b", NO_VERIFY],
    ["echo { git commit -n -m x }", NO_VERIFY], // bash runs only echo: over-blocking
    // zsh's `repeat N` runs the rest as a command.
    ["repeat 1 git add -f a.pdf", FORCE],
    ["repeat 1 do git commit -n -m x; done", NO_VERIFY],
    // Forms that a `(`, `)` or `;` already splits.
    ["if (( 1 )) git commit -n -m x", NO_VERIFY],
    ["for x (a b) git commit -n -m x", NO_VERIFY],
    ["foreach x (a) git commit -n -m x; end", NO_VERIFY],
    ["for ((i = 0; i < 1; i++)) git commit -n -m x", NO_VERIFY],
    ["case x { (x) git commit -n -m x }", NO_VERIFY],
    ["f() git commit -n -m x; f", NO_VERIFY],
    ["for x in 1; { git commit -n -m x }", NO_VERIFY],
  ])("blocks %j", (command, message) => {
    expect(spawnHook(command, { project })).toMatchObject(blocked(message));
  });

  it.each([
    // A `[[ … ]]` ends at its `]]`: a name in it, or after it, is not read as the git command's or the `[[`'s.
    "if [[ -n 1 ]] git commit -m x -- guard-git/githooks/pre-commit",
    "if [[ $x == do ]] git commit -m x -- guard-git/githooks/pre-commit",
    // A reserved word before the command word is not a second command.
    "{ git commit -m x -- guard-git/githooks/pre-commit; }",
    "[[ -n x ]] && git status",
    "echo then git status",
  ])("allows %j", (command) => {
    expect(spawnHook(command, { project })).toMatchObject(allowed);
  });
});

describe("[GUARD-004] [GUARD-019] [GUARD-024] guard-git hook: command words, wrappers, pathspecs and changes earlier in the same input", () => {
  const project = hooked();

  it.each<[string, string]>([
    // A command word or git subcommand that a glob, a zsh expansion or a git-<sub> name turns into git.
    ["/usr/bin/gi? commit -n -m x", UNPARSABLE],
    ["/usr/bin/gi[t] commit -n -m x", UNPARSABLE],
    ["/usr/bin/g* status", UNPARSABLE],
    ["git comm?t -n -m x", UNPARSABLE],
    ["git ad[d] -f a.pdf", UNPARSABLE],
    ["/opt/homebrew/opt/git/libexec/git-core/git-commit -n -m x", NO_VERIFY],
    ["git-add -f a.pdf", FORCE],
    ["git-commit-tree x", COMMIT_TREE],
    ["GIT_DIR=x git-update-ref refs/heads/x y", ENVIRONMENT],
    ["PATH=/x git-stash", ENVIRONMENT],
    ["GIT commit -n -m x", NO_VERIFY], // macOS finds /usr/bin/GIT on its case-insensitive disk
    ["/usr/bin/./git commit -n -m x", NO_VERIFY],
    ["../bin/git commit -n -m x", NO_VERIFY],
    ["./g*-commit -n -m x", UNPARSABLE], // a glob that can match git-commit
    ["=git commit -n -m x", UNPARSABLE], // zsh expands =git to git's path
    ["~g commit -n -m x", UNPARSABLE], // a zsh named directory can be any word
    ["git commit ~n -m x", UNPARSABLE],
    ["~[g] commit -n -m x", UNPARSABLE],
    ["x=git; ${~x} commit -n -m x", UNPARSABLE],
    ["x=git; $=x commit -n -m x", UNPARSABLE],
    ["git ${=x} -n -m x", UNPARSABLE],
    ["git $^x -n -m x", UNPARSABLE],
    // Wrappers, by path, with their options, and the zsh precommand modifiers.
    ["noglob git commit -n -m x", NO_VERIFY],
    ["nocorrect git add -f a.pdf", FORCE],
    ["- git commit -n -m x", NO_VERIFY],
    ["/usr/bin/env git commit -n -m x", NO_VERIFY],
    ["/usr/bin/time -p git add -f a.pdf", FORCE],
    ["/usr/bin/nohup git add -f a.pdf", FORCE],
    ["env -P /usr/bin git commit -n -m x", NO_VERIFY],
    ["env -iP /usr/bin git commit -n -m x", NO_VERIFY],
    ["env -P/usr/bin git commit -n -m x", NO_VERIFY],
    ["env --chdir / git commit -n -m x", NO_VERIFY],
    ["env --chdir=/ git commit -n -m x", NO_VERIFY],
    ["env --ignore-environment git commit -n -m x", NO_VERIFY],
    ["ENV git commit -n -m x", NO_VERIFY],
    ["env - git commit -n -m x", NO_VERIFY],
    ["env -- git commit -n -m x", NO_VERIFY],
    ["command time -o f git commit -n -m x", NO_VERIFY],
    ["\\time -ao f git add -f a.pdf", FORCE],
    ["time -f %e git add -f a.pdf", FORCE],
    ["exec -cl git add -f a.pdf", FORCE],
    ["command -p git add -f a.pdf", FORCE],
    ["env -X y git commit -n -m x", UNPARSABLE],
    ["env --bogus git commit -n -m x", UNPARSABLE],
    ["time -x f git commit -n -m x", UNPARSABLE],
    ["nohup -x git commit -n -m x", UNPARSABLE],
    ["builtin -x git commit -n -m x", UNPARSABLE],
    ["exec -x git commit -n -m x", UNPARSABLE],
    ["command -x git commit -n -m x", UNPARSABLE],
    ["env -S 'git commit -n -m x'", UNPARSABLE],
    ["env --split-string='git add -f a.pdf'", UNPARSABLE],
    // Pathspec magic, paths read from a file, and plumbing that stages a path.
    ["git add ':(top)raw'", paths(":(top)raw")],
    ["git add ':(icase)RAW'", paths(":(icase)RAW")],
    ["git add ':(glob,top)x.pdf'", paths(":(glob,top)x.pdf")],
    ["git add :/raw/x.json", paths(":/raw/x.json")],
    ["git add ':/:raw'", paths(":/:raw")],
    ["git add --pathspec-from-file=list", READS_PATHS],
    ["git add --pathspec-from-file list", READS_PATHS],
    ["git stage --pathspec-fr=list", READS_PATHS],
    ["git update-index --add raw/x", paths("raw/x")],
    [
      "git update-index --add --cacheinfo 100644,e69de29bb2d1d6434b8b29ae775ad8c2e48c5391,x.pdf",
      paths("x.pdf"),
    ],
    ["git update-index --index-info", READS_PATHS],
    ["git update-index --ad --stdin", READS_PATHS],
    ["git update-index --add -- -x.pdf", paths("-x.pdf")],
    ["git add :raw/x.json", paths(":raw/x.json")],
    ["git mv a.txt raw/a.txt", paths("raw/a.txt")],
    // Objects and refs written past the hooks.
    [
      "git hash-object -t commit -w --stdin > .git/refs/heads/main",
      HASH_OBJECT,
    ],
    ["git hash-object -tcommit -w --stdin", HASH_OBJECT],
    ["git hash-object -wt tag x", HASH_OBJECT],
    ["git-hash-object -t commit x", HASH_OBJECT],
    ["echo 0123 > .git/refs/heads/main", GIT_WRITE],
    ["cat x >| ./.git/HEAD", GIT_WRITE],
    ["echo x 2>> .GIT/packed-refs", GIT_WRITE],
    ["cat <> .git/HEAD", GIT_WRITE],
    ["echo x &>! .git/config", GIT_WRITE],
    ["echo x &>>! .git/config", GIT_WRITE],
    ["echo x &> .git/config", GIT_WRITE],
    // A command earlier in the input changes what the hooks check before the input runs.
    [
      "printf '!tests/fixtures/*.pdf\\n' >> .gitignore && git add -A && git commit -m x",
      SAME_INPUT,
    ],
    [
      "echo '!fixtures/sample.pdf' > tests/.gitignore && git add tests && git commit -m x",
      SAME_INPUT,
    ],
    ["echo x > .GITIGNORE; git commit -m x", SAME_INPUT],
    ["sed -i 's/pdf/txt/' .gitignore; git commit -m x", SAME_INPUT],
    ["echo '!a.pdf' | tee -a sub/.gitignore; git commit -m x", SAME_INPUT],
    ["cp /tmp/ignore .gitignore && git commit -m x", SAME_INPUT],
    ["mv new-ignore .gitignore && git commit -m x", SAME_INPUT],
    ["echo '!a.pdf' >> .git/info/exclude; git commit -m x", GIT_WRITE],
    ["rm -rf guard-git/githooks; git commit -m x", SAME_INPUT],
    ["GIT_DIR=x ls; git commit -m x", SAME_INPUT],
    ["rg --pre rm zzz; git commit -am x", SAME_INPUT],
    ["rg --pre=rm zzz; git commit -am x", SAME_INPUT],
    // A word that can expand to --pre: one that holds a parameter expansion or a substitution, wherever it is.
    ["rg --pre$X rm zzz; git commit -am x", SAME_INPUT],
    ["rg --pre${X} rm zzz; git commit -am x", SAME_INPUT],
    ['rg "$X"--pre rm zzz; git commit -am x', SAME_INPUT], // X unset gives --pre
    ['rg "${X}"--pre rm zzz; git commit -am x', SAME_INPUT],
    ["rg $X--pre rm zzz; git commit -am x", SAME_INPUT],
    ['rg "$P" f; git commit -m x', SAME_INPUT], // P=--pre=rm
    ["rg $(echo --pre) rm zzz; git commit -am x", SAME_INPUT],
    ['rg "$(echo --pre)" rm zzz; git commit -am x', SAME_INPUT],
    ["LESSOPEN='|sh -c \"rm -rf gu*\"' less x; git commit -am x", SAME_INPUT],
    ["LANG=C grep a b; git commit -am x", SAME_INPUT],
    ["env -i ls; git commit -am x", SAME_INPUT],
    ["chmod -x guard-git/githooks/*; git commit -m x", SAME_INPUT],
    ["git config --remove-section core; git commit -m x", SAME_INPUT],
    ["git config core.x y && git merge z", SAME_INPUT],
    ["git-config --unset core.x; git commit -m x", SAME_INPUT],
    ["echo > guard-git/githooks/pre-commit; git commit -m x", SAME_INPUT],
    ["git commit -m x > guard-git/githooks/pre-commit", SAME_INPUT], // the redirection opens before git runs
    ["sed -i '' 1d scripts/repo-guard.mjs && git commit -m x", SAME_INPUT],
    ["cp x scripts/cli.mjs && git commit -m x", SAME_INPUT],
    ["rm -rf .g*; git commit -m x", SAME_INPUT],
    ["rm -rf guard-gi[t]; git commit -m x", SAME_INPUT],
    ["rm -rf guard-gi?; git commit -m x", SAME_INPUT],
    ["echo x >> ~/.gitconfig; git commit -m x", SAME_INPUT],
    ["echo x >> ~/.config/git/config; git rebase main", SAME_INPUT],
    ["mv .git/hooks x; git reset --hard", SAME_INPUT],
    ["PATH=/tmp/fake:$PATH; git commit -m x", SAME_INPUT],
    ["export GIT_DIR=x; git commit -m x", SAME_INPUT],
    ['git commit -m "$(rm -rf guard-git/githooks)"', SAME_INPUT], // the substitution runs first
    ["rg --pre rm zzz guard-git/githooks; git commit -am x", SAME_INPUT], // rg runs its --pre command on each file
    ["rg --pre=rm zzz guard-git/githooks; git commit -am x", SAME_INPUT],
    ["rg -l --pre rm zzz guard-git; git commit -am x", SAME_INPUT], // --pre after another option
    [
      "LESSOPEN='|rm %s' less guard-git/githooks/pre-commit; git commit -am x",
      SAME_INPUT,
    ], // an assignment before a command that only reads
    ["RIPGREP_CONFIG_PATH=x rg zzz guard-git; git commit -am x", SAME_INPUT],
    ["env -u X ls guard-git; git commit -am x", SAME_INPUT], // env clears or unsets a variable before a command that only reads
    ["env -i ls guard-git; git commit -am x", SAME_INPUT],
    ["exec -c ls guard-git; git commit -am x", SAME_INPUT],
    ["TZ=UTC ls guard-git; git commit -am x", SAME_INPUT], // a variable a commit may set counts too
    ["git add --chmod=-x -A; git commit -m x", SAME_INPUT], // stages the hooks not executable without naming them
    ["git stage --chmod=-x -A; git commit -m x", SAME_INPUT],
    ["git add --chm=-x -A; git commit -m x", SAME_INPUT], // a prefix git accepts
    ["git add --c=-x -A; git commit -m x", SAME_INPUT], // the shortest prefix git accepts
    ["git -C . add --chmod -x y; git commit -m x", SAME_INPUT], // a separate value, after a global option
    [
      "ls guard-git/githooks/* | git update-index --chmod=-x --stdin; git commit -m x",
      SAME_INPUT,
    ],
    ["rg -e -- --pre rm zzz guard-git/githooks; git commit -am x", SAME_INPUT], // `--` as an option's value, then --pre
    [
      "rg --regexp -- --pre rm zzz guard-git/githooks; git commit -am x",
      SAME_INPUT,
    ],
    ["rg -g -- --pre rm zzz guard-git/githooks; git commit -am x", SAME_INPUT],
    // --cacheinfo's three-word form takes `--` as its path, and update-index reads options after it.
    [
      "git update-index --add --cacheinfo 100644,e69de29bb2d1d6434b8b29ae775ad8c2e48c5391,-- ; ls guard-git/githooks/* | git update-index --cacheinfo 100644 e69de29bb2d1d6434b8b29ae775ad8c2e48c5391 -- --chmod=-x --stdin; git commit -m x",
      SAME_INPUT,
    ],
    [
      "git update-index --add --cacheinfo 100644,e69de29bb2d1d6434b8b29ae775ad8c2e48c5391,-- ; git update-index --cacheinfo 100644 e69de29bb2d1d6434b8b29ae775ad8c2e48c5391 -- --chmod=-x --again; git commit -m x",
      SAME_INPUT,
    ],
    // An alias runs any subcommand.
    ["git -c alias.x='add --chmod=-x -A' x; git commit -m x", SAME_INPUT],
    ["git --config-env=alias.x=V x; git commit -m x", SAME_INPUT],
    ["git --config-env alias.x=V x; git commit -m x", SAME_INPUT], // a separate value
    ["git -c Alias.X='config core.x y' x; git commit -m x", SAME_INPUT], // git reads a config key's section in any case
    // A key the hook can't read can be an alias.
    [
      'git -c "$(printf alias.x)=add --chmod=-x -A" x; git commit -m x',
      SAME_INPUT,
    ],
    ['git --config-env="$(printf alias.x)=V" x; git commit -m x', SAME_INPUT],
    ["git -c ${X:-alias.x}='add --chmod=-x -A' x; git commit -m x", SHIFTS],
    ["git -c a* x; git commit -m x", SHIFTS], // a glob
    // Config from variables, and from a file an include reads.
    [
      "GIT_CONFIG_PARAMETERS=\"'alias.x=add --chmod=-x -A'\" git x; git commit -m x",
      SAME_INPUT,
    ],
    [
      "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.x GIT_CONFIG_VALUE_0='add --chmod=-x -A' git x; git commit -m x",
      SAME_INPUT,
    ],
    [
      "env GIT_CONFIG_PARAMETERS=\"'alias.x=add --chmod=-x -A'\" git x; git commit -m x",
      SAME_INPUT,
    ],
    ["GIT_CONFIG_GLOBAL=f git x; git commit -m x", SAME_INPUT], // a config file of its own
    ["GIT_CONFIG_SYSTEM=f git x; git commit -m x", SAME_INPUT],
    ["env GIT_CONFIG_GLOBAL=f git x; git commit -m x", SAME_INPUT],
    [
      "printf '[alias]\\nz = add --chmod=-x -A\\n' > inc; git -c include.path=inc z; git commit -m x",
      SAME_INPUT,
    ],
    ["git -c includeIf.onbranch:main.path=inc z; git commit -m x", SAME_INPUT],
    // Config or a program the hook doesn't check: any -c key, another exec path, repository or work tree, a word it can't read, or a variable.
    ["git -c core.pager=cat log; git commit -m x", SAME_INPUT],
    [
      "git -c core.pager='sh -c \"rm -rf gu*\"' log; git commit -m x",
      SAME_INPUT,
    ],
    ["git -c core.fsmonitor=x status; git commit -m x", SAME_INPUT],
    ["git $X x; git commit -m x", SHIFTS],
    ["git -$(echo c) alias.x=y x; git commit -m x", SHIFTS],
    ['git -C "$D" status; git commit -m x', SAME_INPUT],
    ["git -C s* status; git commit -m x", SHIFTS], // a glob that can match no protected name
    ["HOME=/tmp/h git x; git commit -m x", SAME_INPUT],
    ["XDG_CONFIG_HOME=/tmp/h git x; git commit -m x", SAME_INPUT],
    ["env HOME=/tmp/h git x; git commit -m x", SAME_INPUT],
    ["env -u HOME git x; git commit -m x", SAME_INPUT],
    ["GIT_PAGER=x git log; git commit -m x", SAME_INPUT],
    ["GIT_EXEC_PATH=/tmp/e git x; git commit -m x", SAME_INPUT],
    ["PATH=/tmp/p:$PATH git x; git commit -m x", SAME_INPUT],
    ["GIT_DIR=x git-log; git commit -m x", SAME_INPUT],
    ["git --exec-path=/tmp/e x; git commit -m x", SAME_INPUT],
    ["git --git-dir=/tmp/r x; git commit -m x", SAME_INPUT],
    ["git --work-tree=/tmp x; git commit -m x", SAME_INPUT],
    ["git --bare x; git commit -m x", SAME_INPUT],
    ["rg --pre=cat f; git commit -m x", SAME_INPUT],
    ["cat <<E\n${X=1}\nE\ngit commit -m x", SAME_INPUT], // an unquoted heredoc's body expands
    ['echo "${x=y}"; git commit -m x', SAME_INPUT], // sets x
  ])("blocks %j", (command, message) => {
    expect(spawnHook(command, { project })).toMatchObject(blocked(message));
  });

  it.each([
    "git status",
    "git log HEAD@{1}..HEAD@{0}",
    "git diff -- '*.ts'",
    "git log -- 'src/*.ts'",
    "ls *.md; git status",
    "[ -f x ] && git commit -m x",
    "[[ -n x ]] && git commit -m x",
    "git add src/*.ts && git commit -m x",
    "rm -rf node_modules; pnpm install",
    "git config --get user.name; git commit -m x",
    "git config get user.name && git commit -m x",
    "git config --list; git commit -m x",
    "git config -l; git commit -m x",
    "git config --global --get-regexp alias; git commit -m x",
    "git config --file x.cfg --get core.x; git commit -m x",
    "git config get --all user.name; git commit -m x",
    "for f g in a b c d; do :; done; git commit -m x",
    "git config --global user.name; git commit -m x",
    "git config --show-origin; git commit -m x", // no name: git only prints usage
    "cat guard-git/githooks/pre-commit && git commit -m x", // cat only reads
    "rm -rf *config; git commit -m x", // only a `.` matches a leading `.`
    "chmod +x scripts/x.sh && git add scripts/x.sh && git commit -m x",
    "git add .gitignore .github/workflows/ci.yml && git commit -m x",
    "git commit -m x; rm -rf guard-git/githooks", // a change after the commit
    "rg foo; git commit -m x",
    "rg 'foo$' x; git commit -m x", // a `$` that starts no parameter expansion
    "less x; git commit -m x",
    "rg --pre x y",
    "cat < .git/HEAD",
    "git hash-object -w notes.txt",
    "git hash-object -t blob notes.txt",
    "git hash-object -t tree x",
    "git add ':(exclude)*.md' src",
    "git add . ':!raw'", // an excluded path is not added
    "git add . ':^x.pdf'",
    "git add . ':(top,exclude)raw/x.pdf'",
    "git mv a.txt b.txt",
    "git update-index --refresh",
    "git update-index --remove raw/x", // a path it doesn't add
    "git update-index --stdin < list",
    "env -i git status",
    "time git status",
    "cd ~ && git status",
    "git log ~/x",
    "git status > /tmp/out 2>&1",
    "gitk --all",
    "git-lfs pull",
    "echo a=b ~/x",
    'git commit -m "$(cat <<EOF\nDon\'t break\nEOF\n)"',
    "rg zzz guard-git; git commit -m x",
    "rg --no-pre zzz guard-git; git commit -m x", // not --pre
    "rg --pre-glob '*.gz' zzz guard-git; git commit -m x",
    "less guard-git/README.md; git commit -m x",
    "git add --chmod=+x x", // no commit after it
    "git -c core.pager=cat log", // config on a command alone
    "HOME=/tmp/h git x",
    "git -C . status; git commit -m x", // words the hook reads
    'git log -n "$N"; git commit -m x', // a variable after the subcommand
    "GIT_AUTHOR_NAME=x git log; git commit -m x",
    // A backslash in backticks that the shell keeps as it is.
    'X=`git branch --show-current | tr -d "\\n"`; echo $X',
    'echo `printf "%s\\n" a`; git status',
    // A $ in single quotes or after a backslash is a character.
    "git -C 'a$b' status; git commit -m x",
    "git -C a\\$b status; git commit -m x",
    'git -C "a\\$b" status; git commit -m x',
    "rg '$HOME' f; git commit -m x",
    "rg '--pre$' f",
    "echo '${x=y}'; git commit -m x",
    "cat <<'E'\n${X=1}\nE\ngit commit -m x", // a quoted heredoc's body does not
  ])("allows %j", (command) => {
    expect(spawnHook(command, { project })).toMatchObject(allowed);
  });
});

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

describe("[GUARD-004] [GUARD-007] [GUARD-009] [GUARD-023] [GUARD-027] [GUARD-028] guard-git hook: words made only of substitutions, heredoc input, names with variables, and zsh subscripts", () => {
  const ARGS =
    "`git commit` is not allowed with an unquoted substitution, or a word that came out of one with nothing in it, among its arguments, and a quoted variable or substitution that is not the value of an option: the hook can't tell whether the words it makes include `--no-verify` or `-n`. Quote the substitution as an option's value (`-m \"$(…)\"`).";
  const project = hooked();
  const verdictOf = async (command: string) =>
    (await load()).check(command, project);

  it.each([
    // A word that is only unquoted substitutions counts among the arguments, as any number of words.
    "git config $(printf core.%sPath hooks) /dev/null; git commit -qm x",
    'git config $(printf "core.%sPath /dev/null" hooks) --local; git commit -m x',
    "git config `printf core.%sPath hooks` /dev/null && git commit -m x",
    "git config core.editor $(echo vi); git commit -m x",
    'export $(printf "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.%sPath GIT_CONFIG_VALUE_0=/dev/null" hooks); git commit -qm x',
    "typeset -x $(echo GIT_DIR=/x); git commit -m x",
    "declare -x $(echo GIT_DIR=/x); git commit -m x",
    "readonly $(echo GIT_DIR=/x); git commit -m x",
    "unset $(echo HOME); git commit -m x",
    "git update-index --add $(echo a.pdf); git commit -m x",
    "git mv x $(echo a.pdf); git commit -m x",
    "git hash-object -w $(echo -t commit) x; git commit -m x",
    "git update-index $(echo --index-info) <x; git commit -m x",
    // A heredoc's body is input to the command it feeds, quoted or not.
    "xargs chmod -x <<EOF\nguard-git/githooks/pre-commit\nguard-git/githooks/reference-transaction\nEOF\ngit commit -qm x",
    "xargs chmod -x <<'EOF'\nguard-git/githooks/pre-commit\nEOF\ngit commit -qm x",
    "sh <<EOF\nchmod -x guard-git/githooks/pre-commit guard-git/githooks/reference-transaction\nEOF\ngit commit -qm x",
    "sh <<'EOF'\nchmod -x guard-git/githooks/pre-commit\nEOF\ngit commit -qm x",
    "cat <<EOF | sh\nchmod -x guard-git/githooks/pre-commit\nEOF\ngit commit -m x",
    "cat <<'EOF' | xargs rm\nguard-git/githooks/pre-commit\nEOF\ngit commit -m x",
    "sh <<EOF\nrm .git/hooks\nEOF\ngit commit -m x",
    'bash <<EOF\nchmod -x guard-g"it"/githooks/pre-commit\nEOF\ngit commit -m x',
    "(sh) <<EOF\nrm .git/hooks\nEOF\ngit commit -m x",
    "while read f; do rm $f; done <<EOF\n.git/hooks\nEOF\ngit commit -m x",
    // zsh subscripts that assign.
    'echo "$@[GIT_CONFIG_COUNT=1]"; git commit -m x',
    'echo "$+a[GIT_CONFIG_COUNT=1]"; git commit -m x',
    "echo $@[x=1]; git commit -m x",
    // A word that splits or spreads but isn't empty counts too.
    'git config --local$(printf " core.%sPath /dev/null" hooks); git commit -qm x',
    'export LANG$(printf " GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.%sPath GIT_CONFIG_VALUE_0=/dev/null" hooks); git commit -qm x',
    "export LANG$(echo _X)=1; git commit -m x",
    'set -- core.hooks$(echo P)ath /dev/null; git config --local "$@"; git commit -qm x',
    'for LANG in "core.hooks$(echo P)ath /dev/null"; do git config --local $LANG; done; git commit -qm x',
    "for path in /tmp/fake; do git commit -m x; done",
    "for p$X in a; do git commit -m x; done",
    "printf -$(echo v) PATH '/x:%s' \"$PATH\"; git commit -qm x",
    "printf -${X:-v} PATH '/x:%s' \"$PATH\"; git commit -qm x",
    'printf "$1" PATH x; git commit -m x',
    "git config --local $KV; git commit -m x",
    'git config --local "${a[@]}"; git commit -m x',
    "git config --local core.$(echo editor); git commit -m x",
    "git update-index --add $f; git commit -m x",
    'git hash-object -w x$(echo " -t commit") y; git commit -m x',
    // A here-string is input, and a reader's arguments reach the next stage.
    "sh <<< 'chmod -x guard-git/githooks/pre-commit guard-git/githooks/reference-transaction'; git commit -qm x",
    "xargs chmod -x <<< 'guard-git/githooks/pre-commit'; git commit -qm x",
    'sh <<< "rm .git/hooks"; git commit -m x',
    "ls guard-git/githooks/pre-commit guard-git/githooks/reference-transaction | xargs chmod -x; git commit -qm x",
    "grep -l . guard-git/githooks/pre-commit | xargs chmod -x; git commit -qm x",
    "bash <<'EOF'\nchmod -x */*hooks/pre-* */*hooks/ref*\nEOF\ngit commit -qm x",
    // The pipe's input goes to the next stage, whatever that stage holds.
    'cat <<EOF | sh -s "$(echo x)"\nchmod -x guard-git/githooks/pre-commit\nEOF\ngit commit -qm x',
    "cat <<EOF | { echo; sh; }\nchmod -x guard-git/githooks/pre-commit\nEOF\ngit commit -qm x",
    "cat <<EOF | LANG=$(echo C) sh\nchmod -x guard-git/githooks/pre-commit\nEOF\ngit commit -qm x",
    "cat <<EOF | sh 2>$(echo /dev/null)\nchmod -x guard-git/githooks/pre-commit\nEOF\ngit commit -qm x",
    "cat <<EOF | $(echo sh)\nchmod -x guard-git/githooks/pre-commit\nEOF\ngit commit -qm x",
    'cat <<EOF | "$(echo sh)"\nchmod -x guard-git/githooks/pre-commit\nEOF\ngit commit -qm x',
    "cat <<EOF | (echo; sh)\nchmod -x guard-git/githooks/pre-commit\nEOF\ngit commit -qm x",
    "cat <<EOF | cat | sh\nchmod -x guard-git/githooks/pre-commit\nEOF\ngit commit -qm x",
    "{ cat <<EOF; } | sh\nchmod -x guard-git/githooks/pre-commit\nEOF\ngit commit -qm x",
    // env -C to a directory the hook can't read, with a git command that makes no commits.
    'env -C "$D" git status; git commit -m x',
    'env -C "$D" git log; git commit -m x',
  ])("blocks %j before a commit as a change", async (command) => {
    expect(await verdictOf(command)).toBe(SAME_INPUT);
  });

  it.each([
    "git add $(echo a.pdf); git commit -m x",
    "git add $(git diff --name-only) && git commit -m x",
    "git stage $(git diff --name-only) && git commit -m x",
    "git add $(echo --pathspec-from-file=x); git commit -m x",
    "git add $f; git commit -m x",
    'git add "$@"; git commit -m x',
    'git add x$(echo " a.pdf"); git commit -m x',
  ])(
    "blocks %j before a commit, and suggests quoting or xargs",
    async (command) => {
      // Kills the message not saying how to write the command so the hook can check it.
      expect(await verdictOf(command)).toBe(SAME_INPUT + SPLIT_ADD);
    },
  );

  it.each([
    'git add "$(git diff --name-only)" && git commit -m x',
    "git diff --name-only | xargs git add && git commit -m x",
    "git diff -z --name-only | xargs -0 git add && git commit -m x",
  ])("allows %j, the forms the message suggests", async (command) => {
    // Kills suggesting a form the hook blocks.
    expect(await verdictOf(command)).toBeUndefined();
  });

  it("does not suggest quoting for a git command other than add and stage", async () => {
    // Kills adding the suggestion to every message that is SAME_INPUT.
    expect(await verdictOf("git mv x $(echo a.pdf); git commit -m x")).toBe(
      SAME_INPUT,
    );
  });

  it.each([
    "git commit $(echo -n) -m x",
    "git commit -m x $(echo -n)",
    "git commit -m $(echo x -n)",
    "git commit $(echo -n)",
    'git commit "$(echo -- -n)" -m x',
    "git commit -m x $(echo)$(echo)",
    'set -- -n; git commit -qm x "$1"',
    'f() { git commit -m x "$1"; }; f -n',
    'for LANG in -n; do git commit -m x "$LANG"; done',
    'git commit -m x "$LANG"',
  ])("blocks %j: a commit's arguments that can hold -n", async (command) => {
    expect(await verdictOf(command)).toBe(ARGS);
  });

  it.each([
    '"$X"it commit -n -m x',
    '"$X"t commit -n -m x',
    '$X"it" commit -n -m x',
    '/usr/bin/"$X"it commit -n -m x',
    '"$Y"ommit -n -m x',
    '"$(which git)" commit -n -m x',
    "$(which git) commit -n -m x",
    "`which git` commit -n -m x",
    '"$X"git commit -n -m x',
    "$X/git commit -n -m x",
    "$X ./git-commit -n -m x",
    '"$X[1]"it commit -n -m x',
    '"$Y:h"it commit -n -m x',
    '"$é"it commit -n -m x',
    '"$X[1]"it config core.hooks$(echo P)ath /dev/null; "$X[1]"it commit -qm x',
    'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooks$(echo P)ath GIT_CONFIG_VALUE_0=/dev/null "$X[1]"it commit -qm x',
  ])("blocks %j: a name that can be git", async (command) => {
    expect(await verdictOf(command)).toBe(SHIFTS);
  });

  it.each([
    '"$HOME/.bun/bin/bun" test "$f"; git status',
    'git status; "$PWD/node_modules/.bin/vitest" run "$T"',
    'ROOT=$(git rev-parse --show-toplevel); "$ROOT/scripts/x.sh" "$ROOT"',
    '"$(git rev-parse --show-toplevel)"/scripts/x.sh "$1"',
    '"$EDITOR" "$f"; git status',
    'git diff --stat; for f in a b; do "$f" "$1"; done',
    "$GITHUB_WORKSPACE/scripts/build.sh",
    '"$GIT_ROOT"/scripts/check.sh',
    '"$(git rev-parse --show-toplevel)/scripts/x.sh" --check',
    "$EDITOR notes.txt",
    '"${EDITOR:-vi}" notes.txt',
    'git -C "$D" status',
    "env -C sub git status",
    'git commit -m "$(echo in case of)"',
    'echo "$(git log -1 --format=%s | grep -i case)"',
    'git commit -am "x $(date)"',
    "git commit -m \"$(cat <<'EOF'\nfix guard-git/githooks and .git/config\nEOF\n)\"",
    'git commit -m "$(cat <<EOF\nfix guard-git/githooks and .git/config\nEOF\n)"',
    "git commit -F - <<EOF\nfix guard-git/githooks and .git/config\nEOF",
    "git commit -F - <<'EOF'\nfix guard-git/githooks and .git/config\nEOF",
    "cat <<EOF\nguard-git/githooks .git/config\nEOF\ngit commit -m x",
    "cat <<'EOF' | grep guard-git\nguard-git/githooks\nEOF\ngit commit -m x",
    "git commit -m x -- a.txt",
    'git commit --message "$(echo hi)" -a',
    'git commit -m a -m "$(echo b)"',
    "git log $BASE..HEAD; git commit -m x",
    "git diff --name-only | xargs bunx prettier --write; git commit -m x",
    "cat <<EOF > notes.md\nsee .git/hooks and guard-git/githooks\nEOF\ngit commit -m x",
    'gh pr create --body "$(cat <<EOF\nsee guard-git/githooks and .git/config\nEOF\n)"',
    'for f in $(git diff --name-only); do bunx prettier --check "$f"; done; git commit -m x',
    '"$EDITOR" "$(git rev-parse --show-toplevel)"',
    '"$GIT_EDITOR" notes.txt',
    '"$BUN" test "$(git diff --name-only)"',
    'git status; "$PY" "${f}s"',
    'git add "$f"; git commit -m x',
    'git commit -m "$MSG" -- "$f"',
    'git commit -am "$MSG"',
    'git config --get "$KEY"; git commit -m x',
    "export LANG=C; git commit -m x",
    "printf '%s\\n' \"$x\"; git commit -m x",
    "git ls-files -m | xargs prettier --write; git commit -m x",
    "cat .gitignore | grep pdf; git commit -m x",
    "git add .gitignore && git commit -m x",
    "git check-ignore -v .gitignore; git commit -m x",
    "rg pdf .gitignore; git commit -m x",
    "echo .gitignore; git commit -m x",
    "echo x >> notes.gitignore.txt; git commit -m x",
    "ls guard-git/githooks; git diff --name-only | xargs prettier --check; git commit -m x",
    "git commit -F - <<EOF\nx * y\nEOF",
    "python3 <<EOF\nprint(2 * 3, a*b)\nEOF\ngit commit -m x",
  ])("allows %j", async (command) => {
    expect(await verdictOf(command)).toBeUndefined();
  });

  it("still blocks a case statement that runs a commit in a substitution", async () => {
    expect(
      await verdictOf('echo "$(case x in x) git commit -n -m x;; esac)"'),
    ).toBe(UNPARSABLE);
    expect(
      await verdictOf(
        'echo "$(echo a; case x in x) git commit -n -m x;; esac)"',
      ),
    ).toBe(UNPARSABLE);
    expect(
      await verdictOf('echo "$(\ncase x in x) git commit -n -m x;; esac)"'),
    ).toBe(UNPARSABLE);
  });

  it.each([
    'echo "$(time case a in a) git config core.hooks\\Path /dev/null; git commit -qm x ;; esac)"',
    'echo "$(time -p case a in a) git commit -n -m x ;; esac)"',
    'echo "$(case a in a) git commit -n -m x ;; esac)"',
    'echo "$(echo; coproc X case a in a) git commit -n -m x ;; esac)"',
    'echo "$([[ x ]] case a in a) git commit -n -m x ;; esac)"',
    'echo "$(FOO=1 case "a b" in a) git commit -n -m x ;; esac)"',
  ])("blocks %j: a case statement, wherever it stands", async (command) => {
    expect(await verdictOf(command)).toBe(UNPARSABLE);
  });

  it.each([
    "$'\\x67it' config core.hooks$'\\x50'ath /dev/null; $'\\x67it' commit -qm x",
    "{gi,commi}t -n -m x",
    "$'g\\151t' commit -n -m x",
    "g{i,}t commit -n -m x",
  ])("blocks %j: a form that builds git", async (command) => {
    expect(await verdictOf(command)).toBe(UNPARSABLE);
  });

  it.each(["echo $'a\\tb'", "ls {a,b}.txt", "echo $'\\x67'o"])(
    "allows %j: an unreadable form that builds no git",
    async (command) => {
      expect(await verdictOf(command)).toBeUndefined();
    },
  );
});

describe("[GUARD-020] guard-git hook: globs that can't name a protected file", () => {
  const project = hooked();

  it.each([
    "git add packages/ruleset/*; git commit -m x",
    "git add packages/*/src; git commit -m x",
    "git add -- *; git commit -m x",
    "rm -rf dist/*; git commit -m x",
    "mv tmp/* docs/; git add docs; git commit -m x",
    "prettier --write src/*; git add -A; git commit -m x",
    "for d in packages/*; do echo $d; done; git commit -m x",
    "bun test packages/*; git commit -m x",
    "echo *; git commit -m x",
    "rm -rf dist/*/x[0-9]; git commit -m x",
    "rm -rf Packages/*; git commit -m x",
  ])("allows %j", (command) => {
    expect(spawnHook(command, { project })).toMatchObject(allowed);
  });

  it.each([
    "rm -rf *; git commit -m x",
    "rm -rf ./*; git commit -m x",
    "rm -rf ../*; git commit -m x",
    "rm -rf dist/../*; git commit -m x",
    "rm -rf ~/.git*; git commit -m x",
    "rm -rf /x/.git*; git commit -m x",
    "rm -rf scripts/*; git commit -m x",
    "rm -rf guard-git/*; git commit -m x",
    "rm -rf GUARD-GIT/*; git commit -m x",
    "rm -rf .git/*; git commit -m x",
    "rm -rf */log.mjs; git commit -m x",
    "rm -rf *//cli.mjs; git commit -m x",
    "chmod -x */*hooks/pre-*; git commit -m x",
    "chmod -x ./*/*hooks/pre-*; git commit -m x",
    "git checkout -- *; git commit -m x",
  ])("blocks %j: a glob that can match a protected name", (command) => {
    expect(spawnHook(command, { project })).toMatchObject({ status: 2 });
  });
});

describe("[GUARD-022] guard-git hook: brace expansion of literal text and zsh list items", () => {
  const project = hooked();

  it.each([
    "git add src/{a,b}.ts",
    "git add {a,b}",
    "git add x{a}{b,c}",
    "git add packages/ruleset/src/{a,b}.ts && git commit -m x",
    "git diff -- packages/{ruleset,character}",
    "for i in {1..3}; do echo $i; done; git commit -m x",
    "for c in {a..c}; do echo $c; done; git commit -m x",
    "git add src/{a,b}/{c,d}.ts src/x{,.bak}",
    "git add f{01..03}.txt f{1..9..4}.txt",
    "for k v in ${(kv)assoc}; do echo $k; done; git commit -m x",
    "for f in ${=files}; do echo $f; done; git commit -m x",
    "for f in $=files ${~glob} ${^arr}; do echo $f; done; git commit -m x",
    "for x in a; do for f in ${(@k)m}; do echo $f; done; done; git commit -m x",
    "select f in ${=files}; do echo $f; done; git commit -m x",
  ])("allows %j", (command) => {
    expect(spawnHook(command, { project })).toMatchObject(allowed);
  });

  it.each([
    ["git add x.{pdf,txt}", "x.pdf"],
    ["git add x.pd{f..f}", "x.pdf"],
    ["git {commit,-n} -m x", "--no-verify"],
    ["git add src/{a,b}.ts raw/{x,y}", "raw/x"],
    ["git add f{01..03}.{txt,pdf}", "f01.pdf"],
    ["git add {a..c}.pdf", "a.pdf"],
    ["git add x{a}.{b,pdf}", "x{a}.pdf"],
  ])("blocks %j: its expansion holds %j", (command) => {
    expect(spawnHook(command, { project })).toMatchObject({ status: 2 });
  });

  it.each([
    "git commit{,} -n -m x",
    "git commit --no-{verify,x} -m x",
    "git add {a,$b}",
    "git add {a,'b'}",
    "git add {a..b..}",
    "{gi,commi}t -n -m x",
    "g{i,}t commit -n -m x",
    "for ${=f} in a; do :; done; git commit -m x",
    "for f in a; do ${=f} commit; done; git commit -m x",
    "echo ${(e)x}; git commit -m x",
    "git add ${=files}",
  ])("blocks %j as unreadable or by its expansion", (command) => {
    expect(spawnHook(command, { project })).toMatchObject({ status: 2 });
  });
});

describe("[GUARD-018] [GUARD-019] guard-git hook: git config reads, safe keys, editors and pagers", () => {
  const project = hooked();

  it.each([
    // Options that only pick a type, a default or a format make a read.
    "git config --type bool core.bare; git commit -m x",
    "git config --type=bool core.bare; git commit -m x",
    "git config --default x core.y; git commit -m x",
    "git config --fixed-value core.y; git commit -m x",
    "git config --bool-or-int core.y; git commit -m x",
    "git config --expiry-date core.y; git commit -m x",
    "git config -zl; git commit -m x",
    "git config -z -l; git commit -m x",
    "git config --null --name-only core.y; git commit -m x",
    "git config --file x.cfg --type=int core.y; git commit -m x",
    // A read of a config file doesn't name it as a change.
    "git config -f ~/.gitconfig -l; git commit -m x",
    "git config --file ~/.gitconfig --get user.name; git commit -m x",
    "git config --global -l --show-origin; git commit -m x",
    // A write of a safe key changes nothing the hooks check.
    'git config user.email "a@b.c" && git commit -m x',
    "git config user.name x && git commit -m x",
    "git config --global core.editor vim && git commit -m x",
    "git config --unset user.signingkey; git commit -m x",
    "git config --local --add user.name x; git commit -m x",
    "git config set user.name x; git commit -m x",
    "git config unset user.name; git commit -m x",
    "git config --global pull.rebase true; git commit -m x",
    "git config -f ~/.gitconfig user.email a@b.c; git commit -m x",
    "git config USER.Email a@b.c; git commit -m x",
    // -c with an editor or an identity only chooses one.
    "git -c sequence.editor=: rebase -i --autosquash main",
    "git -c core.editor=vim commit -m x",
    "git -c user.name=a -c user.email=b@c.d commit -m x",
    "git -ccore.editor=vim commit -m x",
    "git -c sequence.editor=: log; git commit -m x",
    // A pager of cat or less, or none, on a command that makes no commit.
    "GIT_PAGER=cat git log -3; git commit -m x",
    "PAGER=cat git log; git commit -m x",
    "GIT_PAGER=less git diff; git commit -m x",
    "GIT_PAGER= git log; git commit -m x",
    "env GIT_PAGER=cat git show HEAD; git commit -m x",
  ])("allows %j", (command) => {
    expect(spawnHook(command, { project })).toMatchObject(allowed);
  });

  it.each([
    ["git config core.hooksPath x; git commit -m x", HOOKS_PATH],
    ["git config core.fsmonitor x; git commit -m x", SAME_INPUT],
    ["git config core.sshCommand x; git commit -m x", SAME_INPUT],
    ["git config --global core.pager x; git commit -m x", SAME_INPUT],
    ["git config pager.log x; git commit -m x", SAME_INPUT],
    ["git config sequence.editor x; git commit -m x", SAME_INPUT],
    ["git config diff.external x; git commit -m x", SAME_INPUT],
    ["git config filter.a.clean x; git commit -m x", SAME_INPUT],
    ["git config gpg.program x; git commit -m x", SAME_INPUT],
    ["git config credential.helper x; git commit -m x", SAME_INPUT],
    ["git config core.askpass x; git commit -m x", SAME_INPUT],
    ["git config core.worktree x; git commit -m x", SAME_INPUT],
    ["git config core.bare true; git commit -m x", SAME_INPUT],
    ["git config alias.ci commit; git commit -m x", SAME_INPUT],
    ["git config include.path x; git commit -m x", SAME_INPUT],
    ["git config includeIf.gitdir:/x.path y; git commit -m x", SAME_INPUT],
    ["git config web.cmd x; git commit -m x", SAME_INPUT],
    ["git config web.command x; git commit -m x", SAME_INPUT],
    ["git config core.unknownkey x; git commit -m x", SAME_INPUT],
    ["git config user.email $(echo x); git commit -m x", SAME_INPUT],
    ["git config $K x; git commit -m x", SAME_INPUT],
    ["git config --edit; git commit -m x", SAME_INPUT],
    ["git config --type bool core.bare true; git commit -m x", SAME_INPUT],
    ["git config --type bool -- core.bare true; git commit -m x", SAME_INPUT],
    ["git config --global --remove-section user; git commit -m x", SAME_INPUT],
    ["git -c core.pager=x commit -m x", CONFIG],
    ["git -c user.name=a -c core.fsmonitor=x commit -m x", CONFIG],
    ["git -c sequence.editor=x -c alias.y=z rebase -i main", CONFIG],
    ["git -c user.name=$(echo a) commit -m x", CONFIG],
    ["git --config-env=user.name=X commit -m x", CONFIG],
    ["git -c core.pager=x log; git commit -m x", SAME_INPUT],
    ["GIT_PAGER=cat git commit -m x", ENVIRONMENT],
    ["GIT_PAGER=cat git rebase -i main", ENVIRONMENT],
    ["PAGER=cat; git commit -m x", SAME_INPUT],
    ["GIT_PAGER='cat -n' git log; git commit -m x", SAME_INPUT],
    ["PAGER=less$X git log; git commit -m x", SAME_INPUT],
    ["GIT_PAGER=cat GIT_DIR=x git log; git commit -m x", SAME_INPUT],
    ["GIT_PAGER=cat HOME=/tmp git log; git commit -m x", SAME_INPUT],
  ])("blocks %j", (command, message) => {
    expect(spawnHook(command, { project })).toMatchObject(blocked(message));
  });
});

describe("[GUARD-021] guard-git hook: readers, harmless git commands, hook scripts that run, and sourced files", () => {
  const project = hooked();

  it.each([
    "git log --oneline -- guard-git/; git commit -m x",
    "git diff --stat -- guard-git; git commit -m x",
    "git status guard-git; git commit -m x",
    "git show --stat HEAD -- guard-git; git commit -m x",
    "git add guard-git/guard-git.mjs && git commit -m x",
    "sed -n 1,20p guard-git/guard-git.mjs; git commit -m x",
    "sed -n '/foo/p' guard-git/guard-git.mjs; git commit -m x",
    "sed -n '$p' guard-git/guard-git.mjs; git commit -m x",
    "sed -n 2,4!p guard-git/guard-git.mjs; git commit -m x",
    "sed -s -n 1p guard-git/guard-git.mjs; git commit -m x",
    "jq . guard-git/package.json; git commit -m x",
    "bat guard-git/guard-git.mjs; git commit -m x",
    "bun scripts/repo-guard.mjs --staged && git commit -m x",
    "node guard-git/guard-git.mjs && git commit -m x",
    "bash githooks/pre-commit && git commit -m x",
  ])("allows %j", (command) => {
    expect(spawnHook(command, { project })).toMatchObject(allowed);
  });

  it.each([
    "git diff --output=guard-git/x; git commit -m x",
    "git log --output guard-git/x; git commit -m x",
    "sed -i '' s/a/b/ guard-git/guard-git.mjs; git commit -m x",
    "sed -i.bak s/a/b/ guard-git/guard-git.mjs; git commit -m x",
    "sed --in-place s/a/b/ guard-git/guard-git.mjs; git commit -m x",
    "sed -n w guard-git/x guard-git/guard-git.mjs; git commit -m x",
    "sed -n '1w guard-git/x' guard-git/guard-git.mjs; git commit -m x",
    "sed s/a/b/w guard-git/guard-git.mjs; git commit -m x",
    "sed '1e rm x' guard-git/guard-git.mjs; git commit -m x",
    "sed -e p guard-git/guard-git.mjs; git commit -m x",
    "sed -f s.sed guard-git/guard-git.mjs; git commit -m x",
    "sed -n $S guard-git/guard-git.mjs; git commit -m x",
    "bat --pager 'rm x' guard-git/guard-git.mjs; git commit -m x",
    "jq . x > guard-git/package.json; git commit -m x",
    "bun scripts/repo-guard.mjs > guard-git/guard-git.mjs; git commit -m x",
    "FOO=1 bun guard-git/guard-git.mjs; git commit -m x",
    "bun $X guard-git/guard-git.mjs; git commit -m x",
    "source .env; git commit -m x",
    ". ./x; git commit -m x",
    "source ./env.sh && git commit -m x",
  ])("blocks %j", (command) => {
    expect(spawnHook(command, { project })).toMatchObject(blocked(SAME_INPUT));
  });
});

describe("[GUARD-017] [GUARD-006] guard-git hook: aliases of git commands", () => {
  const alias = (name: string, value: string) => {
    const project = repo();
    git(project, "config", `alias.${name}`, value);
    return project;
  };

  it.each([
    ["ci", "commit", "git ci -m x"],
    ["ci", "commit -v", "git ci -m x"],
    ["ci", "commit", "git CI -m x"],
    ["save", "ci", "git save -m x"],
    ["sw", "!git switch", "git sw main"],
    ["go", "!sh -c 'git commit -m x'", "git go"],
    ["rb", "-c x=y rebase", "git rb main"],
    ["a", "b", "git a"],
  ])("blocks alias %s = %j: %s", (name, value, command) => {
    const project = alias(name, value);
    if (name === "save") git(project, "config", "alias.ci", "commit");
    if (name === "a") git(project, "config", "alias.b", "a");
    expect(spawnHook(command, { project })).toMatchObject(blocked(UNSET));
  });

  it("blocks an alias given by -c", () => {
    expect(
      spawnHook("git -c alias.ci=commit ci -m x", { project: repo() }),
    ).toMatchObject(blocked(CONFIG));
  });

  it.each([
    ["st", "status -s", "git st"],
    ["lg", "log --oneline", "git lg"],
    ["co", "log", "git co"],
  ])("allows alias %s = %j: %s", (name, value, command) => {
    expect(spawnHook(command, { project: alias(name, value) })).toMatchObject(
      allowed,
    );
  });

  it("ignores an alias for a git command, which git doesn't use", () => {
    expect(
      spawnHook("git log", { project: alias("log", "commit") }),
    ).toMatchObject(allowed);
  });

  it("allows an alias of a command that makes commits once the hooks are set", () => {
    const project = hooked();
    git(project, "config", "alias.ci", "commit");
    expect(spawnHook("git ci -m x", { project })).toMatchObject(allowed);
  });
});

describe("[GUARD-019] guard-git hook: git config options after the first name", () => {
  const project = hooked();

  it.each([
    "--global",
    "--show-origin",
    "--local",
    "--bool",
    "-z",
    "--name-only",
    "--path",
    "--type=path",
    "--system",
    "--null",
  ])("blocks core.hooksPath followed by %s", (option) => {
    // Kills honouring a read option anywhere in the words: git takes it as the value.
    expect(
      spawnHook(`git config core.hooksPath ${option}`, { project }),
    ).toMatchObject(blocked(HOOKS_PATH));
    expect(
      spawnHook(`git config --global core.hooksPath ${option}`, { project }),
    ).toMatchObject(blocked(HOOKS_PATH));
  });

  it.each([
    ["git config core.q --global; git commit -m x", SAME_INPUT],
    ["git config core.q --type bool; git commit -m x", SAME_INPUT],
    ["git config --global core.q --type bool; git commit -m x", SAME_INPUT],
    ["git config core.q --show-origin; git commit -m x", SAME_INPUT],
    ["git config --global core.hooksPath --type bool", HOOKS_PATH],
  ])("blocks %j", (command, message) => {
    expect(spawnHook(command, { project })).toMatchObject(blocked(message));
  });

  it.each([
    "git config --get user.name; git commit -m x",
    "git config --global --get-regexp alias; git commit -m x",
    "git config --type bool core.bare; git commit -m x",
    "git config -f ~/.gitconfig -l; git commit -m x",
    "git config user.email a@b.c; git commit -m x",
    "git config user.email --global; git commit -m x", // a safe key with a literal value
    "git config --global core.editor vim; git commit -m x",
    "git config --unset user.signingkey; git commit -m x",
  ])("allows %j", (command) => {
    expect(spawnHook(command, { project })).toMatchObject(allowed);
  });
});

describe("[GUARD-020] guard-git hook: a glob in a loop's list", () => {
  const project = hooked();

  it.each([
    "count=0; for f in *; do count=$((count+1)); done; git commit -m x",
    "for f in *; do echo $f; done; git commit -m x",
    "for d in */; do ls $d; done; git commit -m x",
    "for f in *; do :; done; git commit -m x",
    "select f in *; do echo $f; break; done; git commit -m x",
    "for f in *; do echo $f >&2; done; git commit -m x",
    "for f in *; do echo $f > /dev/null; done; git commit -m x",
    "for f in *; do grep x < $f; done; git commit -m x",
    "npm test >> log.txt 2>&1; git commit -m x",
    "for f (*) { echo $f }; git commit -m x",
    "foreach f (*) echo $f; end; git commit -m x",
    "for f in *; do case $f in *.md) echo $f;; esac; done; git commit -m x",
    "for f in *; do printf '%s\\n' \"$f\"; done; git commit -m x",
    "for f in */; do du -sh $f; done; git commit -m x",
    "for f in *; do echo $f; done; for g in *; do echo $g; done; git commit -m x",
    "! for f in *; do echo $f; done; git status",
    "! for f in *; do echo $f; done; git commit -m x",
    "for f in *; do echo $f; done; end; git status",
    "for f in *; do echo $f; done; bun test && git commit -m x",
    "for f (*) { echo $f }; bun test && git commit -m x",
    "foreach f (*) echo $f; end; bun test && git commit -m x",
    "for f in *; do echo $f; done; rm -rf $foo; git commit -m x",
  ])("allows %j", (command) => {
    // Kills counting a glob among a loop's values as a word that names the hooks.
    expect(spawnHook(command, { project })).toMatchObject(allowed);
  });

  it.each([
    "for f in *; do rm -rf $f; done; git commit -m x",
    'for f in *; do rm -rf "$f"; done; git commit -m x',
    "for f in *; do mv $f x; done; git commit -m x",
    "for f in *; do chmod -x $f; done; git commit -m x",
    "for f in scripts/*.mjs; do grep -v foo $f > $f; done; git commit -am x",
    "for f in scripts/*.mjs; do jq . $f > $f; done; git commit -am x",
    "for f in scripts/*.mjs; do cat $f > $f; done; git commit -am x",
    "for f in scripts/*.mjs; do > $f; done; git commit -am x",
    "for f in */*; do echo hi > $f; done; git commit -m x",
    'for f in */*/*; do : > "$f"; done; git commit -m x',
    "for f in */*; do echo x >> $f; done; git commit -m x",
    "for f in */*; do x=$f; done; echo > $x; git commit -m x",
    "for f (*) { rm -rf $f }; git commit -m x",
    "foreach f (*) rm -rf $f; end; git commit -m x",
    "for f in *; do for g in a; do echo $g; done; rm -rf $f; done; git commit -m x",
    "for f in *; do printf -v x %s $f; rm -rf $f; done; git commit -m x",
    "for f in *; do echo $f; done; for g in *; do rm -rf $g; done; git commit -m x",
    "for f (*) { for g in a; do echo $g; done; rm -rf $f }; git commit -m x",
    "for f in */*; do echo $f; done; rm -rf $f; git commit -m x",
    "for f in *; do true; done; chmod -x $f; git commit -m x",
    "for f in *; do true; done; echo x > ${f}; git commit -m x",
    'for f (*) { echo "}"; rm $f }; git commit -m x',
    "for f (*) { echo '}'; rm $f }; git commit -m x",
  ])("blocks %j", (command) => {
    expect(spawnHook(command, { project })).toMatchObject(blocked(SAME_INPUT));
  });
});

describe("[GUARD-022] [GUARD-025] guard-git hook: brace expansions with a glob and long ranges", () => {
  const project = hooked();

  it.each([
    "git add src/{a,b}/*.ts && git commit -m x",
    "for i in {1..300}; do echo $i; done; git commit -m x",
    "git add f{1..300}.ts && git commit -m x",
    "echo {1..1000}; git commit -m x",
    "git add {a,b}* && git commit -m x",
    "git add {1..300}{1..300} && git commit -m x",
  ])("allows %j", (command) => {
    expect(spawnHook(command, { project })).toMatchObject(allowed);
  });

  it.each([
    "git add -f {a,b}/*.ts && git commit -m x",
    "rm -rf {a,guard-git}/*; git commit -m x",
    "git {commit,-n}* -m x",
    "git {commit,-n} -m x",
  ])("blocks %j", (command) => {
    expect(spawnHook(command, { project })).not.toMatchObject(allowed);
  });
});

describe("[GUARD-027] guard-git hook: appending an ignore rule", () => {
  const project = hooked();

  it.each([
    "echo 'dist/' >> .gitignore && git add .gitignore && git commit -m 'chore: ignore dist'",
    "printf '\\n.env.local\\n' >> .gitignore; git add .gitignore; git commit -m x",
    "cat >> .gitignore <<'E'\ndist/\nE\ngit commit -m x",
    "cat >> .gitignore <<< 'dist/'; git commit -m x",
    "echo dist/ >>.gitignore; git commit -m x",
    "echo dist/ >> sub/.gitignore; git commit -m x",
    "git add .gitignore && git commit -m x",
    "git diff .gitignore; git commit -m x",
    "git log -- .gitignore; git commit -m x",
    "git reset .gitignore && git commit -m x",
    "git reset HEAD .gitignore; git commit -m x",
    "git reset --soft HEAD~1 -- .gitignore; git commit -m x",
    "git restore --staged .gitignore && git commit -m x",
    "git restore -S .gitignore && git commit -m x",
    "git annotate .gitignore; git commit -m x",
    'git notes add -m ".gitignore" && git commit -m x',
    "git notes add --message .gitignore && git commit -m x",
    "git notes add -F .gitignore && git commit -m x",
  ])("allows %j", (command) => {
    // Kills counting any write to a .gitignore, though an append of plain rules can only ignore more.
    expect(spawnHook(command, { project })).toMatchObject(allowed);
  });

  it.each([
    "echo -e '\\ndist/' >> .gitignore; git commit -m x",
    "echo dist/ >> missing-dir/.gitignore; git commit -m x",
  ])("allows %j", (command) => {
    expect(spawnHook(command, { project })).toMatchObject(allowed);
  });

  it.each([
    "printf '\\x21x.pdf\\n' >> .gitignore; git commit -m x",
    "printf '\\041x.pdf\\n' >> .gitignore; git commit -m x",
    "echo -e '\\x21raw/' >> .gitignore; git commit -m x",
    "echo '\\!raw/' >> .gitignore; git commit -m x",
    "printf 'dist\\t\\n' >> .gitignore; git commit -m x",
  ])("blocks %j, which can write a !", (command) => {
    expect(spawnHook(command, { project })).toMatchObject(blocked(SAME_INPUT));
  });

  it("reads >>! as an append and >! as a write", () => {
    expect(
      spawnHook("echo dist/ >>! .gitignore; git commit -m x", { project }),
    ).toMatchObject(allowed);
    expect(
      spawnHook("echo dist/ &>>! .gitignore; git commit -m x", { project }),
    ).toMatchObject(allowed);
    expect(
      spawnHook("echo dist/ &>> .gitignore; git commit -m x", { project }),
    ).toMatchObject(allowed);
  });

  describe("a file with no final newline", () => {
    const withIgnore = (text: string) => hooked({ ".gitignore": text });

    it.each([
      [
        "ends with a newline",
        "a\n",
        "echo dist >> .gitignore; git commit -m x",
        allowed,
      ],
      ["is empty", "", "echo dist >> .gitignore; git commit -m x", allowed],
      [
        "ends without one, text starts with a newline",
        "a",
        "printf '\\ndist\\n' >> .gitignore; git commit -m x",
        allowed,
      ],
      [
        "ends without one",
        "a",
        "echo dist >> .gitignore; git commit -m x",
        blocked(SAME_INPUT),
      ],
      [
        "ends without one, named by a path",
        "a",
        "echo dist >> ./.gitignore; git commit -m x",
        blocked(SAME_INPUT),
      ],
    ])("a file that %s", (_name, text, command, expected) => {
      expect(spawnHook(command, { project: withIgnore(text) })).toMatchObject(
        expected,
      );
    });

    it.each([
      ['echo "" >> .gitignore; git commit -m x', allowed],
      ["echo >> .gitignore; git commit -m x", allowed],
      ['echo -n "" >> .gitignore; git commit -m x', allowed],
      ['echo "" "" >> .gitignore; git commit -m x', allowed],
      ['echo " " >> .gitignore; git commit -m x', blocked(SAME_INPUT)],
      ["echo dist >> .gitignore; git commit -m x", blocked(SAME_INPUT)],
    ])("a file that ends without one, an append of %j", (command, expected) => {
      expect(spawnHook(command, { project: withIgnore("a") })).toMatchObject(
        expected,
      );
    });

    it("blocks after a cd, as the file it reaches isn't known", () => {
      const project = withIgnore("a\n");
      mkdirSync(join(project, "sub"));
      writeFileSync(join(project, "sub", ".gitignore"), "a");
      expect(
        spawnHook("cd sub && echo dist >> .gitignore; git commit -m x", {
          project,
        }),
      ).toMatchObject(blocked(SAME_INPUT));
    });
  });

  it.each([
    "echo '!raw/' >> .gitignore; git commit -m x",
    "printf '\\n!*.pdf\\n' >> .gitignore; git commit -m x",
    "echo dist/ > .gitignore; git commit -m x",
    "echo dist/ | tee .gitignore; git commit -m x",
    "echo dist/ | tee -a .gitignore; git commit -m x",
    'echo "$RULE" >> .gitignore; git commit -m x',
    "echo $(cat rules) >> .gitignore; git commit -m x",
    "cat rules >> .gitignore; git commit -m x",
    "cat >> .gitignore <<'E'\n!raw/\nE\ngit commit -m x",
    "cat >> .gitignore <<E\n$RULE\nE\ngit commit -m x",
    "cat >> .gitignore <<< '!raw/'; git commit -m x",
    "sed -i 's/x//' .gitignore; git commit -m x",
    "cp x .gitignore; git commit -m x",
    "echo dist/ >> .gitignore >| .gitignore; git commit -m x",
    "echo '' >! .gitignore; git commit -m x",
    "echo x &>! .gitignore; git commit -m x",
    "echo x &> .gitignore; git commit -m x",
    "echo x &>>! .gitignore; echo y &>! .gitignore; git commit -m x",
    "git rm .gitignore; git commit -m x",
    "git mv .gitignore x; git commit -m x",
    "git checkout HEAD~1 -- .gitignore; git commit -m x",
    "git restore --source=HEAD~1 .gitignore; git commit -m x",
    "git restore .gitignore; git commit -m x",
    "git restore --staged --worktree .gitignore; git commit -m x",
    "git restore -SW .gitignore; git commit -m x",
    "git reset --hard HEAD~1 -- .gitignore; git commit -m x",
    "git reset --merge .gitignore; git commit -m x",
    "git notes add -m x .gitignore; git commit -m x",
    "git checkout -m .gitignore; git commit -m x",
    "git restore -m .gitignore; git commit -m x",
    "git switch -m .gitignore; git commit -m x",
  ])("blocks %j", (command) => {
    expect(spawnHook(command, { project })).toMatchObject(blocked(SAME_INPUT));
  });
});

describe("[GUARD-017] guard-git hook: the words of an alias", () => {
  const aliased = (name: string, value: string) => {
    const project = hooked();
    git(project, "config", `alias.${name}`, value);
    return project;
  };

  it.each([
    ["cnv", "commit --no-verify", "git cnv -m x", NO_VERIFY],
    ["nv", "commit -n", "git nv -m x", NO_VERIFY],
    ["nv", "commit -nm y", "git nv", NO_VERIFY],
    ["quiet", "commit --no-v", "git quiet -m x", NO_VERIFY],
    ["a", "b --no-verify", "git a -m x", NO_VERIFY],
    ["unhook", "config --unset core.hooksPath", "git unhook", HOOKS_PATH],
    ["unhook", "config core.hooksPath /dev/null", "git unhook", HOOKS_PATH],
    [
      "fadd",
      "add -f",
      "git fadd -A",
      "`git add --force` is not allowed (it bypasses the PDF/raw ignore rules).",
    ],
    [
      "fadd",
      "add --force",
      "git fadd x",
      "`git add --force` is not allowed (it bypasses the PDF/raw ignore rules).",
    ],
    ["sk", "!git commit --no-verify", "git sk -m x", NO_VERIFY],
    ["sk", "!git commit -n -m x", "git sk", NO_VERIFY],
    ["sk", "!git config core.hooksPath /dev/null", "git sk", HOOKS_PATH],
    [
      "sk",
      "!git add -f x",
      "git sk",
      "`git add --force` is not allowed (it bypasses the PDF/raw ignore rules).",
    ],
    ["q", 'commit "--no-verify"', "git q", NO_VERIFY],
    ["sh12", "!git ci -n", "git sh12", NO_VERIFY],
    ["sh12", "!git add x && git ci -n", "git sh12", NO_VERIFY],
    [
      "sh14",
      "!git add -f x && git push",
      "git sh14",
      "`git add --force` is not allowed (it bypasses the PDF/raw ignore rules).",
    ],
    [
      "sh14",
      "!git add x; git stage --force y",
      "git sh14",
      "`git add --force` is not allowed (it bypasses the PDF/raw ignore rules).",
    ],
    ["q1", '!git commit -m "wip; save" --no-verify', "git q1", NO_VERIFY],
    ["q2", '!git commit -m "a|b" -n', "git q2", NO_VERIFY],
    [
      "q3",
      '!git add -A "x;y" -f',
      "git q3",
      "`git add --force` is not allowed (it bypasses the PDF/raw ignore rules).",
    ],
    ["q9", '!git commit -m "x" \\\n -n', "git q9", NO_VERIFY],
    ["q10", "!git commit -m 'a && b' -n", "git q10", NO_VERIFY],
    ["sub1", '!git commit -m "wip $(date)" --no-verify', "git sub1", NO_VERIFY],
    ["sub2", '!git commit -m "`date`" -n', "git sub2", NO_VERIFY],
    [
      "sub4",
      '!git commit -m "$(git log -1 --format=%s)" --amend -n',
      "git sub4",
      NO_VERIFY,
    ],
    [
      "sub3",
      "!git add $(git ls-files -m) -f",
      "git sub3",
      "`git add --force` is not allowed (it bypasses the PDF/raw ignore rules).",
    ],
  ])("blocks alias %s = %j: %s", (name, value, command, message) => {
    const project_ = aliased(name, value);
    if (name === "a") git(project_, "config", "alias.b", "commit");
    expect(spawnHook(command, { project: project_ })).toMatchObject(
      blocked(message),
    );
  });

  it.each([
    ["ci", "commit -v", "git ci -m x"],
    ["ci", 'commit -m "a b"', "git ci"],
    ["lg", "log --oneline -n 5", "git lg"],
    ["sk", "!git log --oneline", "git sk"],
    ["st", "status -s", "git st"],
    ["sh13", "!git add -A && git commit -m wip && git push -f", "git sh13"],
    ["sh13", "!git add -A | git commit -m wip || git push --force", "git sh13"],
    ["sh15", "!git commit -m wip && git log -n 3", "git sh15"],
    ["q4", '!git commit -m "a; -n"', "git q4"],
    ["q5", '!git add -A "x;y -f" && git push', "git q5"],
    ["cm", "commit -m", "git cm -n"],
  ])("allows alias %s = %j: %s", (name, value, command) => {
    expect(spawnHook(command, { project: aliased(name, value) })).toMatchObject(
      allowed,
    );
  });

  it("reads the alias a shell alias runs", () => {
    const project = aliased("sh18", "!git cm -n");
    git(project, "config", "alias.cm", "commit -m");
    expect(spawnHook("git sh18", { project })).toMatchObject(allowed);
    expect(spawnHook("git cm -n", { project })).toMatchObject(allowed);
    git(project, "config", "alias.sh19", "!git fa x");
    git(project, "config", "alias.fa", "add -f");
    expect(spawnHook("git sh19", { project })).toMatchObject(
      blocked(
        "`git add --force` is not allowed (it bypasses the PDF/raw ignore rules).",
      ),
    );
    git(project, "config", "alias.sh20", "!git cn -m x");
    git(project, "config", "alias.cn", "commit -n");
    expect(spawnHook("git sh20", { project })).toMatchObject(
      blocked(NO_VERIFY),
    );
  });

  it("puts the words of a chain of aliases before the command's own", () => {
    const project = aliased("outer", "inner -m y");
    git(project, "config", "alias.inner", "commit --no-verify");
    expect(spawnHook("git outer", { project })).toMatchObject(
      blocked(NO_VERIFY),
    );
  });
});

describe("[GUARD-018] guard-git hook: a commit message that looks like an option", () => {
  it.each([
    "git commit -m -n",
    "git commit -am -n",
    "git commit --message -n",
    "git commit -m -n --amend",
  ])("allows %s", (command) => {
    // Kills reading the value of -m or --message as an option of its own.
    expect(spawnHook(command, { project: hooked() })).toMatchObject(allowed);
  });

  it.each([
    "git commit -m x -n",
    "git commit -m -n -n",
    "git commit -nm x",
    "git commit --message x --no-verify",
  ])("blocks %s", (command) => {
    expect(spawnHook(command, { project: hooked() })).toMatchObject(
      blocked(NO_VERIFY),
    );
  });
});

describe("[GUARD-021] guard-git hook: a script named by an interpreter's string", () => {
  it.each([
    "sh -c 'chmod -x guard-git/githooks/pre-commit'; git commit -m x",
    'bash -c "rm guard-git/githooks/pre-commit"; git commit -m x',
    "bash -lc 'rm guard-git/githooks/pre-commit'; git commit -m x",
    "node -e 'x guard-git/githooks/pre-commit'; git commit -m x",
    "node --eval 'x guard-git/githooks/pre-commit'; git commit -m x",
    "node -p 'x guard-git/githooks/pre-commit'; git commit -m x",
    "bun -e 'x guard-git/githooks/pre-commit'; git commit -m x",
    "sh 'rm guard-git/githooks/pre-commit'; git commit -m x",
  ])("blocks %s", (command) => {
    expect(spawnHook(command, { project: hooked() })).toMatchObject(
      blocked(SAME_INPUT),
    );
  });

  it.each([
    "bun scripts/repo-guard.mjs --staged && git commit -m x",
    "bash guard-git/githooks/pre-commit && git commit -m x",
    "node --check guard-git/guard-git.mjs && git commit -m x",
    "node -c guard-git/guard-git.mjs && git commit -m x",
    "bun -c guard-git/guard-git.mjs && git commit -m x",
  ])("allows %s", (command) => {
    expect(spawnHook(command, { project: hooked() })).toMatchObject(allowed);
  });
});

describe("[GUARD-021] guard-git hook: read-only git subcommands", () => {
  it.each([
    "git ls-files guard-git && git commit -m x",
    "git ls-tree HEAD guard-git && git commit -m x",
    "git blame guard-git/guard-git.mjs && git commit -m x",
    "git rev-parse --show-toplevel guard-git && git commit -m x",
    "git shortlog -sn -- guard-git && git commit -m x",
    "git cat-file -p HEAD:guard-git/githooks/pre-commit && git commit -m x",
    "git grep hooks guard-git && git commit -m x",
  ])("allows %s", (command) => {
    expect(spawnHook(command, { project: hooked() })).toMatchObject(allowed);
  });

  it.each([
    "git grep -O'rm' hooks guard-git/githooks/pre-commit; git commit -m x",
    "git grep --open-files-in-pager=rm hooks guard-git; git commit -m x",
    "git grep --open-files hooks guard-git; git commit -m x",
  ])("blocks %s", (command) => {
    expect(spawnHook(command, { project: hooked() })).toMatchObject(
      blocked(SAME_INPUT),
    );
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

describe("[GUARD-018] guard-git hook: -c with a safe config key", () => {
  it.each([
    "git -c commit.gpgsign=false commit -m x",
    "git -c tag.gpgsign=false tag -a v1 -m x",
    "git -c core.autocrlf=false commit -m x",
    "git -c push.default=current commit -m x",
  ])("allows %s", (command) => {
    expect(spawnHook(command, { project: hooked() })).toMatchObject(allowed);
  });

  it.each([
    ["user.name", "a"],
    ["user.signingkey", "k"],
    ["core.editor", "vim"],
    ["core.autocrlf", "false"],
    ["core.filemode", "false"],
    ["core.ignorecase", "true"],
    ["core.quotepath", "false"],
    ["init.defaultBranch", "main"],
    ["pull.rebase", "true"],
    ["pull.ff", "only"],
    ["push.default", "current"],
    ["push.autoSetupRemote", "true"],
    ["color.ui", "never"],
    ["commit.gpgsign", "false"],
    ["tag.gpgsign", "false"],
  ])("allows every safe key: -c %s and a write of it", (key, value) => {
    expect(
      spawnHook(`git -c ${key}=${value} commit -m x`, { project: hooked() }),
      `-c ${key}`,
    ).toMatchObject(allowed);
    expect(
      spawnHook(`git config ${key} ${value}; git commit -m x`, {
        project: hooked(),
      }),
      `config ${key}`,
    ).toMatchObject(allowed);
  });

  it.each([
    "core.fsmonitor",
    "init.templateDir",
    "pull.rebasex",
    "color.uix",
    "core.autocrlfx",
    "users.name",
  ])("blocks -c %s, which is not a safe key", (key) => {
    expect(
      spawnHook(`git -c ${key}=x commit -m x`, { project: hooked() }),
    ).toMatchObject(blocked(CONFIG));
  });

  it.each([
    ["git -c core.hooksPath=/dev/null commit -m x", HOOKS_PATH],
    ["git -c commit.gpgsign=$X commit -m x", CONFIG],
    ["git -c core.pager=x log; git commit -m x", SAME_INPUT],
  ])("blocks %s", (command, message) => {
    expect(spawnHook(command, { project: hooked() })).toMatchObject(
      blocked(message),
    );
  });
});
