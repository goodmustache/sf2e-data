// SPDX-License-Identifier: Apache-2.0
// The Claude Code hook: command words, wrappers, pathspecs, and words made of substitutions or variables.
import { afterAll, describe, expect, it, vi } from "vitest";
import { removeTempDirs } from "./helpers/temp.ts";
import {
  load,
  spawnHook,
  blocked,
  allowed,
  FORCE,
  paths,
  NO_VERIFY,
  COMMIT_TREE,
  ENVIRONMENT,
  UNPARSABLE,
  READS_PATHS,
  HASH_OBJECT,
  GIT_WRITE,
  SPLIT_ADD,
  SAME_INPUT,
  SHIFTS,
  hooked,
} from "./helpers/hook.ts";

vi.setConfig({ testTimeout: 30_000 });

afterAll(removeTempDirs);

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
