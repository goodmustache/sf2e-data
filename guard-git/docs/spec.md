---
status: implemented
owner: goodmustache
---

# guard-git

guard-git is the Claude Code hook that stops a Bash command from committing a source PDF or `raw/` output, or from turning off the git hooks that refuse them. Hosts add it with `git subtree` at the fixed prefix `guard-git/` at their top level, so it is fixed, tested and tagged once. It also ships the hosts' shared spec tooling (GUARD-011 to GUARD-016) and workflow agents (GUARD-034). Tests in `test/` cite the IDs below as `[GUARD-NNN]`.

## Layout

```
guard-git.mjs                 the Claude Code PreToolUse hook
githooks/pre-commit           runs ../scripts/repo-guard.mjs --staged from the top level
githooks/reference-transaction
forbidden.mjs                 export const forbidden = (path) => ...
log.mjs                       export escapeForLog, errorForLog
forbidden.d.mts, log.d.mts      type declarations for the two modules
spec-check.mjs                the spec check (GUARD-011 to GUARD-014)
stop-spec-check.mjs           the Claude Code Stop hook (GUARD-015)
skills/spec-gap-audit/SKILL.md  the spec-gap-audit skill (GUARD-016)
agents/spec-auditor.md        the spec-auditor agent (GUARD-016)
agents/<name>.md              the six workflow agents (GUARD-034)
test/                         guard-git's tests
docs/spec.md                  this spec
```

Subtree code reaches its own files by relative path (`./log.mjs`) and host files only through the host contract. `forbidden.mjs` and `log.mjs` import nothing, so a host can load them without the subtree's dependencies.

## Host contract

The host provides:

- `scripts/repo-guard.mjs`, run by the githooks, accepting `--staged` and `--commits <rev-args>`; `--staged` reads `GIT_DIR`, `GIT_WORK_TREE` and `GIT_INDEX_FILE`, prints paths escaped and fails when git fails (GUARD-001); it imports `forbidden` from `../guard-git/forbidden.mjs`.
- `scripts/cli.mjs`, re-exporting `escapeForLog` and `errorForLog` from `../guard-git/log.mjs`.
- `scripts/setup-claude.sh`, setting `core.hooksPath` to `guard-git/githooks`.
- `.claude/settings.json`: PreToolUse runs `guard-git/guard-git.mjs`; Stop runs `"${CLAUDE_PROJECT_DIR}/guard-git/stop-spec-check.mjs"` behind the host's hardened Bun prefix (`BUN_OPTIONS`, `BUN_INSPECT`, `BUN_INSPECT_PRELOAD`, `BUN_INSPECT_CONNECT_TO` unset; `--no-env-file`; an empty temporary file as `--config` and `--tsconfig-override`), followed by `spec:check`'s options.
- `docs/specs/*.md` (or the spec file the host names), its living specs in GUARD-011's format.
- a `package.json` script `spec:check` running `bun guard-git/spec-check.mjs` with the host's options, such as `--refs` (GUARD-012); the skill and agent run it as `bun run spec:check`. The Stop command repeats those options after the hook's path, so the hook checks what `spec:check` checks (GUARD-015).
- a `bunfig.toml` whose `[fmt].ignorePatterns` names `guard-git/` (GUARD-032), so `bun fmt` leaves the subtree as released.
- committed symbolic links (mode 120000), so the skill and agents load under their own names with no install step:

  | Link                               | Target                                     |
  | ---------------------------------- | ------------------------------------------ |
  | `.claude/skills/spec-gap-audit`    | `../../guard-git/skills/spec-gap-audit`    |
  | `.claude/agents/spec-auditor.md`   | `../../guard-git/agents/spec-auditor.md`   |
  | `.claude/agents/corpus-runner.md`  | `../../guard-git/agents/corpus-runner.md`  |
  | `.claude/agents/fix-wave.md`       | `../../guard-git/agents/fix-wave.md`       |
  | `.claude/agents/implementer.md`    | `../../guard-git/agents/implementer.md`    |
  | `.claude/agents/reviewer.md`       | `../../guard-git/agents/reviewer.md`       |
  | `.claude/agents/rules-reviewer.md` | `../../guard-git/agents/rules-reviewer.md` |
  | `.claude/agents/task-reviewer.md`  | `../../guard-git/agents/task-reviewer.md`  |

## Requirements

### GUARD-001: the githooks

- **[GUARD-001]** A commit staging a PDF or `raw/` path is refused before it is made; a branch update that would make a commit adding one reachable is aborted. The hooks are POSIX `sh` scripts in ASCII, mode 100755, in `githooks/` (`guard-git/githooks/` in a host, its `core.hooksPath`), and run the host's `./scripts/repo-guard.mjs` from the top level, so they work from any directory.
  - `githooks/pre-commit` runs `repo-guard --staged` on `git diff --cached --name-only -z --diff-filter=ACMR` (a rename or copy lists its new path), so a commit from a temporary index (`commit -a`, `commit <paths>`) is checked. `--staged` reads `GIT_DIR`, `GIT_WORK_TREE` and `GIT_INDEX_FILE` (git sets them for a hook) to check the commit's repository and index, prints each refused path through `escapeForLog`, and fails when a git command it runs fails.
  - `githooks/reference-transaction` runs for every command that moves a branch or `HEAD`, including those running no pre-commit hook (`stash` with `reset`, `cherry-pick`, `merge`, `rebase`, `am`, `revert`, `commit --no-verify`). In the `prepared` state, for each update of `HEAD` or `refs/heads/*` to a commit, it runs `repo-guard --commits <new> --not --branches` from the top level and aborts the transaction on failure.
  - repo-guard ignores replace refs (`git replace` moves no branch). Only branches count as checked: deletions, symbolic-ref updates, tags, `refs/stash` and `refs/remotes/*` are not checked when they move, and a commit reachable only from them is checked when a branch or `HEAD` moves to it.
  - Both hooks run `env -u BUN_OPTIONS -u BUN_INSPECT -u BUN_INSPECT_PRELOAD -u BUN_INSPECT_CONNECT_TO bun --no-env-file --config=<f> --tsconfig-override=<f> ./scripts/repo-guard.mjs` (`<f>`: an empty `mktemp` file), so the tree's `bunfig.toml`, `.env` files, `tsconfig.json` or `jsconfig.json` `paths`, and variables that make Bun run other code can't change the verdict. With `./`, a missing file fails instead of running a same-named `package.json` script.
  - Tests run the hooks in a fake host: a temporary repository holding this one under `guard-git/`, a repo-guard applying GUARD-002, a `cli.mjs` re-exporting the log helpers, and `core.hooksPath` set to `guard-git/githooks`.

### GUARD-002: the forbidden path rule

- **[GUARD-002]** A path is forbidden if it ends in `.pdf` or has a directory named `raw`, both in any case. `forbidden(path)` returns true for such a path and false for any other (`raw`, `raw.json`, `rawx/y`, `x.pdfs`). `forbidden.mjs` imports nothing.

### GUARD-029: the repository's own ignore rules

- **[GUARD-029]** This repository's `.gitignore` ignores every path GUARD-002 forbids (`x.pdf` and `raw/x`, in any case) and none of the paths GUARD-002 lists as allowed (`raw`, `raw.json`, `rawx/y`, `x.pdfs`), so `git add` skips them. This is a convenience; the hooks remain the guard.

### GUARD-003: the log helpers

- **[GUARD-003]** `escapeForLog` and `errorForLog` quote a value for one log line, so it can't start a workflow command or break the line. `log.mjs` imports nothing.
  - `escapeForLog(text)` quotes `String(text)` as one JSON string: a line break is `\n`; every `#` is `\u0023`, so the legacy `##[command]` syntax can't appear; U+2028 and U+2029 are `\u2028` and `\u2029`; DEL is `\u007f`, as jq's `@json` writes it. A non-string (`undefined`, `null`, a number) is quoted, not thrown on.
  - `errorForLog(e)` returns as written the message of a plain `Error` with no own `syscall`, `cmd`, `status`, `signal` or `code` (its script escaped the values in it). It quotes anything else through `escapeForLog`: an error Node produced, a built-in error such as a `SyntaxError` or `TypeError`, an instance of an `Error` subclass, a non-`Error` object, a thrown non-object.

### GUARD-004: the blocking rules

- **[GUARD-004]** The Claude Code hook `guard-git.mjs` (`guard-git/guard-git.mjs` in a host) blocks, before a Bash command runs:
  - `git add` or `git stage` with any spelling of `--force` git accepts, `--pathspec-from-file` (or a prefix), a forbidden path (GUARD-002, loaded from `./forbidden.mjs`) or a directory named `raw` in any case (including `raw` alone), each tested after removing pathspec magic (`:(top)`, `:(icase,glob)`, `:/`, `:/:`); an excluding pathspec (`:!`, `:^`, `:(exclude)`) adds nothing.
  - `git update-index` with `--index-info`, with `--add` and `--stdin`, or with `--add` and a forbidden path (a `--cacheinfo` value's last comma-separated part is its path), each option in any prefix git accepts.
  - `git mv` with a forbidden path.
  - `git hash-object` with `-t` (separate, attached, or after `-w` in a cluster) and a type other than `blob` or `tree`.
  - `git commit` with `--no-verify` (or a prefix of it from `--no-v`) or `-n`. The value of the option before it (`-m -n`, `--message -n`) is not an option, unless the command has a word the hook can't count (a substitution that can be several words or none).
  - `git commit-tree`.
  - A writing redirection (`>`, `>>`, `<>`, `>&`, `>|`, `&>`, zsh's `>!`, `>>!`, `&>!`, `&>>!`) into a `.git/` directory, in any case.
  - A command that can set `core.hooksPath`, named in any case, as written or unquoted: a `git config` write naming it (not a read such as `git config --get core.hooksPath`); a `git` global option naming it (`-c`, `--config-env`); a `GIT_CONFIG_KEY_<n>` or `GIT_CONFIG_PARAMETERS` assignment naming it; a write into a git config file (`.git/config`, a `gitconfig` file) whose text, input or command names it. Text only mentioning the key (a commit message, a pull request body, a search pattern, an `echo`, a comment) is allowed.
  - A word after the subcommand of `git add`, `stage`, `update-index`, `mv`, `hash-object` or `config` that the shell can drop, split or spread (an unquoted parameter expansion or substitution, a word that came out of an empty one, `"$@"`, zsh's `"$a[@]"` or another quoted form that is not one word, GUARD-023) can hide any of these arguments, so the command counts as changing what the hooks check (GUARD-019). A quoted `"$f"` is one word and allowed, except in `git config`, where a variable or substitution in any argument, quoted or not, is a write unless the command only reads (`get`, `list`, `--get…`, `--list`, `-l`).

### GUARD-005: commit-making commands

- **[GUARD-005]** A git command that makes commits or moves a branch is blocked when it can run with the hooks or protected files changed:

  | ID                              | Covers                                                         |
  | ------------------------------- | -------------------------------------------------------------- |
  | GUARD-017                       | the commands and aliases                                       |
  | GUARD-018                       | the command's own options, variables and arguments             |
  | GUARD-019, GUARD-020, GUARD-026 | earlier commands in the input that change what the hooks check |
  | GUARD-021, GUARD-027            | what doesn't count, and what else does                         |

- **[GUARD-017]** The commands: `am`, `branch`, `checkout`, `cherry-pick`, `commit`, `fast-import`, `merge`, `pull`, `rebase`, `reset`, `revert`, `stash`, `subtree`, `switch`, `update-ref`. `subtree` runs `commit-tree` and `merge`, so `git subtree pull` is blocked exactly when `git merge` is.
  - **Alias:** a git subcommand that is no git command but an alias is the command its first word names, found with `git config --get alias.<name>` in each directory the shell can be in, as moved by the command's own `-C` options, or in a `-c alias.<name>=…`, and followed through other aliases. The alias's other words (split as git splits them, with shell-like quotes) go before the command's own (`alias.unhook=config --unset core.hooksPath` writes `core.hooksPath`).
  - **Alias the hook can't follow** (starts with `!` or an option, or goes round): counts as a command that makes commits, and is blocked when its text holds `hooksPath` anywhere, or holds `--force` or `-f` in a part running `git add` or `git stage`, or `--no-verify` or `-n` in a part running `git commit` or a git command not one of git's own. Parts are split by the hook's tokenizer on `&&`, `||`, `;`, `|` and newlines, not inside quotes; a backslash before a newline joins the lines.
    - A part running a git command not one of git's own is looked up as an alias the same way and judged as what it runs; only one that is no alias counts as a commit, so `-n` after an option's value doesn't count (`!git cm -n` with `cm=commit -m` is allowed).
    - A part not starting with `git` falls back to the words `add` or `stage` with `--force` or `-f`, and `commit` with `--no-verify` or `-n`; `!git add -A && git commit -m wip && git push -f` is allowed.
- **[GUARD-018]** The command is blocked by its own:
  - **Options:** `-c`, `--config-env` or `--exec-path=<dir>` (git puts it first on the hooks' `PATH`, so the githooks would run its `bun`), except a `-c` of `sequence.editor` or of a safe key with a literal value, which runs no command. `GIT_EDITOR` and `EDITOR` are accepted as well.
  - **Safe keys** (also GUARD-019): `user.*`, `core.editor`, `core.autocrlf`, `core.filemode`, `core.ignorecase`, `core.quotepath`, `init.defaultBranch`, `pull.rebase`, `pull.ff`, `push.default`, `push.autoSetupRemote`, `color.ui`, `commit.gpgsign`, `tag.gpgsign`.
  - **Variables:** setting, unsetting or clearing a variable other than `GIT_AUTHOR_NAME`, `GIT_AUTHOR_EMAIL`, `GIT_AUTHOR_DATE`, `GIT_COMMITTER_NAME`, `GIT_COMMITTER_EMAIL`, `GIT_COMMITTER_DATE`, `GIT_EDITOR`, `GIT_SEQUENCE_EDITOR`, `EDITOR`, `VISUAL`, `LANG`, `LC_*` and `TZ` (git, the hooks' `/bin/sh` and bun read others that can turn the hooks off). Forms: an assignment before it (`=`, `+=`, or a subscript `NAME[i]=`, which counts as outside the list); env's `-u` or `--unset` with a name outside the list or none; env's `-i`, `-` or `--ignore-environment`; exec's `-c`.
  - **Plain name:** a name that starts with a lowercase letter or `_`, has no subscript and isn't one zsh ties to an uppercase variable (`path`, `cdpath`, `fpath`, `manpath`, `mailpath`, `module_path`, `psvar`, `watch`, `fignore`, `histchars`) is a shell variable only. Setting, unsetting or clearing one is allowed in GUARD-018 to GUARD-021, unless it is exported (`export`, or `declare`, `typeset` and the like with `-x`) or made a reference (`-n`), which counts like any other.
  - **Arguments** (`git commit` only): a word among its arguments before `--` that can expand to nothing or several words (an unquoted `$name` or substitution), or a quoted variable or substitution that is not an option's value, since it can hold `-n` or `--no-verify`. As an option's value it is allowed (`--message="$m"`, `-m"$m"`, `-am "$MSG"`).
- **[GUARD-019]** The command is blocked when an earlier command in the same input (including a substitution in it and the blocked command's own redirections, which open before it runs) can change what the hooks check after the hook has run:
  - **Writes git config.** A `git config` reads when:
    - its first word after the options is `get` or `list`, or `--get…`, `--list` or `-l` is among its options (options end at the first non-option word or `--`, so `git config core.x --get-x` writes; any cluster of `-z` and `-l` with an `l`, such as `-zl`, lists); or
    - it has at most one name, no argument a variable or substitution, and before the name only options that pick a scope, file or format or give a default: `--global`, `--system`, `--local`, `--worktree`, `--file <f>`, `--type <t>`, `--type=<t>`, `--default <v>`, `--bool`, `--int`, `--bool-or-int`, `--path`, `--expiry-date`, `--fixed-value`, `--null`, `-z`, `--name-only`, `--includes`, `--no-includes`, `--show-origin`, `--show-scope`. An option after the first name or after `--` is a name or value (`git config --global core.hooksPath --show-origin` writes).

    Any other `git config` writes, except one of only a safe key (GUARD-018) set (also `set`, `--add`, `--replace-all`) or unset (also `unset`, `--unset-all`) with a literal key and value, in any scope or file. Every other key counts.

  - **Stages without naming:** `git add`, `git stage` or `git update-index` with `--chmod` (or a prefix git accepts), which can stage a hook as not executable.
  - **Spreads words:** `git add`, `git stage`, `git update-index`, `git mv`, `git hash-object` or `git config` with such a word (as in GUARD-004: not a glob, and a quoted `"$f"` is one word). The message for `git add` and `git stage` suggests quoting the word or `xargs git add`, which is allowed.
  - **Runs git with config or a program the hook doesn't check** (an alias runs any subcommand; `core.pager`, `core.fsmonitor` and `diff.external` run a command):
    - `-c` with a key other than `sequence.editor` and the safe keys; `--config-env` with any key (`--config-env=<key>=<var>` or `--config-env <key>=<var>`);
    - `--exec-path=<dir>`, `--git-dir`, `--work-tree` or `--bare`;
    - an expansion word (GUARD-023) from git's first option through its subcommand, option values included (`git -C "$D" status`);
    - a variable set, unset or cleared before it as in GUARD-018 (an assignment outside its list, directly or as env's `NAME=value`; env's `-u`, `-i` or `-`; exec's `-c`). `GIT_PAGER` and `PAGER` count too, unless each is `cat`, `less` or nothing for a `git` command that doesn't make commits or move a branch: `GIT_PAGER=cat git log -3; git commit -m x` runs; `GIT_PAGER=cat git commit` doesn't.
- **[GUARD-020]** The command is also blocked when an earlier command (as in GUARD-019) names, in a word or a writing redirection's target, `.git`, `guard-git`, `githooks`, a file the hook or githooks load (`guard-git.mjs`, `forbidden.mjs`, `log.mjs`, `pre-commit`, `reference-transaction`), a `gitconfig` file, `git/config`, `repo-guard` or `cli.mjs`.
  - **Names:** `.git`, `guard-git` and `githooks` count at a word's end or before a `/`; the `guard-git` files and `git/config` at a word's end, wherever the word starts. So subtree paths, names used from inside it, options with the value attached and names merely ending like these (`foo.git/`, `changelog.mjs`) count; `guard-git-seed` and `x.git-seed` don't.
  - **Globs:** a glob counts when a segment can match `.git`, `guard-git`, `guard-git.mjs`, `forbidden.mjs`, `log.mjs`, `pre-commit`, `reference-transaction`, `.gitconfig`, `repo-guard.mjs` or `cli.mjs` (a leading `.` only by a `.`), and the directory before it can hold one: empty or only `.`, holds a `..`, starts with `~` or `/`, or starts with a directory that can match `.git`, `guard-git`, `githooks` or `scripts` (`chmod -x */*hooks/pre-*` counts; `rm -rf dist/*` and `mv tmp/* docs/` don't). A glob doesn't count in a command that changes nothing (`echo *`, `git add -- *`).
  - **Loops:** the words after `in` in a `for`, `select` or `foreach` list (and in the parentheses of zsh's `for f (*) { … }` and `foreach f (*) …; end`) are values, so a glob there doesn't count by itself (`for f in *; do echo $f; done; git commit -m x` runs). It counts:
    - when a command in the loop's body (to its `done`, `end` or closing `}`; a quoted `}` such as `echo "}"` doesn't close it) may write or has a redirection writing to a file other than `/dev/null` (not `for f in *; do echo $f >&2; done`). A loop that only reads, or a later glob in another loop, doesn't count;
    - for the rest of the input, when the body sets a variable, or a later command that may write reads the loop's variable (not `echo $other` or `bun test`).

    `printf` without `-v`, and `case`, `esac` and `du`, change nothing here.
- **[GUARD-021]** What doesn't count as naming protected files (GUARD-020), and what else counts (more in GUARD-027):
  - **Readers:** the words of `cat`, `less`, `head`, `tail`, `ls`, `grep`, `rg`, `wc`, `diff`, `stat`, `file`, `jq`, `bat` and `sed` don't count, unless an assignment, or env or exec clearing or unsetting a variable, comes first (`LESSOPEN` makes `less` run a command; `RIPGREP_CONFIG_PATH` gives `rg` options), or it is:
    - `rg` in any case (macOS's case-insensitive disk runs `RG` as `rg`) with `--pre <cmd>` or `--pre=<cmd>`, or with a word holding a parameter expansion or substitution, which can expand to `--pre` (`rg -n "$PAT"`); or `bat` with `--pager`;
    - `sed` with anything but options that only choose how it reads and prints (`-n`, `-s`, `-E`, `-r`, `-z`, `-u` and their long forms; never `-i`, `--in-place`, `-e` or `-f`) and one literal script: an address (a number, `$` or `/text/` with no `\`, `;`, `{` or `}`) or a range of two, optionally negated with `!`, then `p`, `d`, `q`, `Q` or `=`. Any other script could hold `w`, `W`, `e`, `s///w` or `s///e`, so it counts as a write.

    Such a command counts wherever it runs, whatever it names.

  - **Harmless git:** the words of `git` `status`, `log`, `diff`, `show`, `add`, `stage`, `ls-files`, `ls-tree`, `blame`, `rev-parse`, `shortlog`, `cat-file` and `grep` (without `--output`; `grep` without `-O` or `--open-files-in-pager`) don't count, nor do those of a `git config` that only reads or only writes safe keys.
  - **Scripts:** a `bun`, `node`, `sh` or `bash` running a script named `guard-git.mjs`, `forbidden.mjs`, `log.mjs`, `pre-commit`, `reference-transaction`, `repo-guard.mjs` or `cli.mjs` doesn't name it, unless a redirection writes into it. The script is the first non-option word, only if it has no blank and no option before it takes a string to run (`-e`, `--eval`, `-p`, `--print` for bun and node; `-c` for sh and bash; a letter cluster holding one).
  - **Sourcing:** `source` or `.` with a file runs it in the shell, which can set anything, so it counts.
- **[GUARD-026]** The command is also blocked when an earlier command (as in GUARD-019) sets or unsets a variable outside GUARD-018's list for the rest of the shell:
  - an assignment alone; `export`, `declare`, `typeset`, `readonly`, `local`, `integer`, `float`, `private` or `unset` naming one. A plain name doesn't count unless exported or made a reference. A name a substitution or variable can finish (`export LANG$(…)`) and a word that came out of an empty substitution count;
  - `for`, `select` or `foreach` over one (zsh's take each word before `in`, `(`, `do` or `{` as a variable: `for f PATH in …`), except a plain name (`for f g in …` is allowed; `for path in …`, which sets `PATH`, is not). A `do` before any other word is a name, so `for do PATH in …` sets `PATH`;
  - `read`, `getopts`, `mapfile`, `readarray`, `vared` and `getln` when a name they set (an option's value that can be one included) is not a plain name, or they set none (`read` with no name sets `REPLY`; `mapfile -C` runs a command);
  - `zparseopts`, `zmodload` and `let` whatever their words, except `let` when each name it assigns is a plain name;
  - `printf -v`, `print -v` and `set -A`; these also count when a word before the first that is neither an option nor `--` is a variable, a substitution, a word that came out of an empty substitution, or several words;
  - arithmetic holding an assignment (`=` other than `==`, `!=`, `<=` and `>=`), `++` or `--`, in `$((…))`, `((…))`, or a word of a command that has `-eq`, `-ne`, `-lt`, `-le`, `-gt` or `-ge` (`[[` reads those operands as arithmetic; the string operators `=`, `==`, `!=` and `=~` don't count), unless each name it assigns is a plain name (`for ((i=0; i<3; i++))`);
  - a `${…}`, `$[…]` or zsh subscript `$name[…]` holding `=`, `++` or `--`.
- **[GUARD-027]** More that counts as naming protected files (GUARD-020), beyond GUARD-021:
  - **`.gitignore`:** a rule there can un-ignore a PDF or `raw/` path, so a writing redirection into a file named `.gitignore` (any directory, any case), or a command other than git and the readers that names one, counts.
    - An append (`>>`) of literal text with no `!`, from `echo`, `printf` or `cat` with a heredoc or here-string and no other word, can only ignore more and doesn't count (`echo 'dist/' >> .gitignore && git add .gitignore && git commit -m x` runs). `>`, `tee -a` and an append of text the hook can't read (a variable, a substitution) count.
    - A backslash in `echo` or `printf` text other than `\n` counts (`printf '\x21x.pdf\n'` writes a `!`).
    - An append counts unless each file it can write is missing, empty or ends with a newline, or the text starts with a newline (`\n` or a line break) or is empty (`echo >> .gitignore`, `echo "" >> .gitignore`; `echo` adds the newline): an append to a last line without one joins its rule (`echo dist >> .gitignore`).
    - `git add .gitignore` only stages and stays allowed; `.git/info/exclude` is in `.git/`.
    - A git subcommand naming a `.gitignore` as a path counts unless it only reads (also `check-ignore`, `check-attr`, `annotate`), stages, or changes only the index (`git reset` without `--hard`, `--merge` or `--keep`; `git restore --staged` without `--worktree`), or the word is the value of `-m`, `--message`, `-F` or `--file`. `git restore .gitignore` and `git reset --hard -- .gitignore` count; `git diff .gitignore` and `git commit .gitignore` don't.
  - **Protected directory:** a command or writing redirection run while the shell is, or may be, in a directory whose path has a `.git`, `guard-git` or `githooks` segment (the starting directory, wherever an earlier `cd` can leave it, and any directory the hook can't tell, as after `cd -`; in the host or a worktree of it) counts whatever its words, unless it only reads or moves the shell: the readers, `cd`, `chdir`, `pushd`, `popd`, `pwd`, `echo`, `true`, `false`, `:`, `test`, `[`, `[[`, a `git config` that only reads or writes safe keys, `git commit`, and the harmless git commands (GUARD-021).
  - **Standard input:** a command whose standard input (a heredoc, a here-string or a pipe) names the hooks, `.git` or `guard-git` (a word with a `/` and a glob counts when it can match one) counts unless it is a reader, `echo`, `git commit` or `git tag`. What a reader or `echo` is given, and the words of a reader that only reads, pass to the next stage of a pipe; a pipe's input goes to every command of the next stage, through `{ … }` groups and subshells, until a `;`, `&&`, `||` or newline ends the stage (`cat <<EOF | { echo; sh; }`, `ls guard-git/githooks/pre-commit | xargs chmod -x`).

### GUARD-006: the protected set

- **[GUARD-006]** A git command that makes commits or moves a branch is blocked when, in its repository or any of its worktrees:
  - `git config --get core.hooksPath` is not `guard-git/githooks` or fails (the message says to run `scripts/setup-claude.sh`);
  - `HEAD` lacks `guard-git/githooks/pre-commit` or `guard-git/githooks/reference-transaction` as an executable file (mode 100755);
  - `guard-git/`, `scripts/repo-guard.mjs` or `scripts/cli.mjs` differ from `HEAD`: staged, unstaged, untracked or ignored, so any new file under `guard-git/`, even under an ignored `guard-git/node_modules/`, counts. The message names the differing paths, quoted (the first five, then a count of the rest), so an ignored file such as `guard-git/node_modules/x` can be found;
  - `git ls-files -v` marks any of them assume-unchanged (a lowercase tag) or skip-worktree (`S`), or git can't compare them.
  - The comparison runs with replace refs off and `core.fsmonitor=false`. It hashes each file `HEAD` has with `git hash-object --no-filters` (`git status` trusts a cached size and time an edit can keep) and compares each file's type and executable bit as `lstat` reads them (`git status` ignores those under `core.fileMode=false` or `core.symlinks=false`).
  - A missing, prunable or bare worktree blocks it too (remove or prune it first), as does a directory in no work tree, such as `.git/`.
  - On a host whose githooks and protected files match `HEAD`, `git merge` and `git subtree pull` run.

### GUARD-007: the working directory

- **[GUARD-007]** The command runs in Claude Code's input `cwd` (else `CLAUDE_PROJECT_DIR`, else the current directory), moved by each earlier `cd` or `chdir` in the input (and by a directory word alone, zsh's AUTO_CD), then by env's `-C` or `--chdir` and each `git -C`.
  - **Protected files:** the starting directory and each directory a `cd` can leave the shell in also decide whether a command changes the protected files (GUARD-027), as does env's `-C` or `--chdir` for a command that may write, which counts when its directory is protected or unknown. A `cd` can fail, so every directory the shell can be in is checked, skipping one that doesn't exist or is in no repository unless it is the starting directory.
  - **Unknown directory:** a git command that makes commits or moves a branch is blocked where the hook can't tell the directory:
    - after `cd -`, `cd +N`, or a `pushd` or `popd` it can't follow: `pushd` alone, with an option (`-n`, `+N`), or to a directory that doesn't exist or isn't one literal word; `popd` with an option or an empty stack. `pushd sub` is followed like `cd sub` and pushes the directory it leaves, which `popd` restores;
    - after a `cd`, or with env's `-C` or `--chdir` or a `git -C`, to a directory that doesn't exist yet or whose word has a variable, a substitution (except a lone quoted `"$(git rev-parse --show-toplevel)"`, the top of the current work tree), a glob or a `~` other than `~` and `~/…` (read from `HOME`);
    - after a relative `cd` not starting with `.` in an input that mentions CDPATH;
    - with an expansion word (GUARD-023) before its subcommand;
    - under its own rules for `--no-verify`, `-c`, `--config-env`, `--exec-path=`, variables, `--git-dir`, `--work-tree` and `--bare` (GUARD-004, GUARD-018);
    - with a `cd` after it, or a `cd` in an input with a loop (`for`, `select`, `while`, `until`, `repeat`, `foreach`) or a function.
  - **Also blocked:** subcommands compare in any case (macOS's case-insensitive disk runs `git SUBTREE` as `git-subtree`); a git command that makes commits or moves a branch after `git init`, `clone`, `submodule` or `worktree` (but not `worktree list`) in the same input, or with `--git-dir`, `--work-tree` or `--bare`; a commit-making git command with an env `-C` or `--chdir` the hook can't resolve, as with `git -C`. GUARD-028 covers words before a git command that can hide it.
- **[GUARD-028]** Words before a git command that can hide it or shift its words:
  - **Shifting words:** any git command, whatever its subcommand, is blocked when a word before its subcommand can shift its words, as it can hold the subcommand, options and directory (`git $D msg` with `D="--exec-path=/tmp/e commit -am"`). That is a git option or subcommand holding an expansion, quoted or not, or an option's value, in the next word or after `=`, that is an open word (`git -C $D status`). Any other quoted value is one word (`git -C "$D" show reset` runs `show`).
  - **Command names:** the same holds for a command name holding a variable or substitution when the rest of its text can be part of a git name (`g"$(echo i)"t`, `"$(git --exec-path)"/git-commit`). In an input containing `git`, it holds too when a wrapper's option or value that is an open word, or a command name holding a variable or substitution, comes before a word that can run git: `git` or `git-<sub>` (by base name, under any path), or a later word with a variable or substitution whose other text can be part of one (`$(echo env A=1) git commit`, `$X "$(which git)" commit`). Such a word can be nothing, several words or `env NAME=value`, which can run that git with any options or variables.
  - **Words that can be part of a git name:** a command name or word counts by its literal text, its text after its last `/`, and whether a substitution in it mentions `git` (`"$X"it`); a dropped word before the name counts too. The literal text leaves out each parameter expansion with its whole name, subscripts and modifiers (`$X[1]`, `$Y:h`, `${…}`, a non-ASCII name), so `"$X[1]"it` is `it` and `$GITDIR` is not git. A text of one letter counts only if it is a letter of `git`; one of two or more only if it is part of `git` or `git-<sub>`.

### GUARD-008: the parsing model

- **[GUARD-008]** The hook models bash and zsh syntax to read a command's words and find the commands in an input:

  | ID        | Covers                                                                                         |
  | --------- | ---------------------------------------------------------------------------------------------- |
  | GUARD-022 | reading words, substitutions, redirections, brace expansion, heredocs, arithmetic and comments |
  | GUARD-023 | words that can be anything                                                                     |
  | GUARD-024 | which word is the command                                                                      |
  | GUARD-025 | constructs it blocks because it can't read them                                                |

- **[GUARD-022]** The hook reads a command's words through command substitution (`$(...)` and backticks, inside and outside double quotes) and process substitution (`<(...)`, `>(...)`), and past every redirection (`>`, `>>`, `<`, `<>`, `>&`, `<&`, `>|`, `&>`, `&>>`, `<<<`, heredocs), so a later word is still checked.
  - **Redirections:** zsh's `>!`, `>>!`, `&>!` and `&>>!` are `>`, `>>`, `&>` and `&>>`, as `>|` is; `&>>` appends. An unquoted all-digit or `{name}` word right before `<` or `>` (`2>&1`, `{fd}>x`) is the fd, not a word.
  - **Substitutions:** a substitution is part of its word. A word of only unquoted substitutions is dropped, as bash drops it when empty, so in `$(true) git` the `git` is the command's name, marked as coming after a word that can be anything (GUARD-023). A substitution in a redirection's target doesn't end the target.
  - **Brace expansion:** plain literal text (`{a,b}`, `{a,b}{c,d}`, `{1..3}`, `{a..c}`, `{01..10..3}`; a sequence's step is optional) expands into its words, each read as the word would be; a glob in the word makes each a glob. A numeric sequence of 256 or more words is read as its first number. A `}` ends a brace, so a reflog entry such as `HEAD@{1}..HEAD@{0}` is no brace expansion.
  - **Heredocs:** the body is skipped. It ends at the first line that is exactly the delimiter after quote removal (`'E'`, `"E"`, `\E`, `E'x'`); a line with trailing blanks doesn't end it; `<<-` strips leading tabs; an unquoted heredoc's lines are first joined at a trailing backslash. Several heredocs on one line are read in order. In an unquoted-delimiter body the hook reads only the commands of each `$(…)` and backtick, which bash expands there: quotes are literal, and a backslash escapes only `$`, a backtick, a backslash or a newline. A heredoc that feeds a command is a token of it, with its body's text, so GUARD-027's standard input rule applies; a body's own substitutions are checked as commands.
  - **Arithmetic:** inside `$((…))`, and `((…))` where a word can start (as in `for ((…))`), `<`, `>`, `;`, `&`, `|` and `#` are operators or characters, never redirections, heredocs, command ends or comments.
  - **Comments:** `#` starts a comment only at the start of a word, not right after a closed substitution, quote or `${…}`.
  - **Assignment subscript:** in `NAME[i]=`, the subscript takes the characters `${…}` takes (`[\w@*#?$!+-]` and non-ASCII characters).
- **[GUARD-023]** Words that can be anything:
  - **Expansion word:** a word holding a parameter expansion, a substitution or a glob, anywhere. Any `$` counts except one in single quotes, after a backslash, or before whitespace, a closing `"` or the end.
  - **Open word:** a word that can be nothing or several words: an unquoted expansion word, a glob, or a quoted `$` that is not a one-word form. The quoted one-word forms:
    - an ASCII name (`$name`, `$name[…]` without `@` in the subscript), a digit, or a special parameter (`$*`, `$#`, `$?`, `$-`, `$$`, `$!`) with no subscript after it;
    - a `${…}` that doesn't start with `@`, `!`, a zsh flag group (open-ended: `${(@)…}`, `${(0)…}`, `${(P)…}`, …), a nested `$` or `"`, and holds no `[@]` or zip (`${a:^b}`).

    A transformation such as `"${x@Q}"` and a count `"${#a[@]}"` are one word; `"$@"`, zsh's `"$é[@]"` (a non-ASCII name) and `"$*[@]"` are not.
- **[GUARD-024]** Which word is the command:
  - **Git:** a command runs git when its name's base name is `git` in any case (macOS finds `GIT` on its case-insensitive disk), or starts with `git-`, which runs the rest as the subcommand.
  - **Skipped before the name:**
    - assignments (`NAME=value`, `NAME+=value`, `NAME[i]=value`);
    - wrappers named by any path, with their options (clustered, with a value attached or in the next word, up to `--`): `env` (`-0`, `-i`, `-v`, `-`, `-u`, `-C`, `-P`, `-a`, and GNU's long options other than `--split-string`), `time` (`-a`, `-l`, `-h`, `-p`, `-v`, `-q`, `-o`, `-f`, and GNU's long forms), `command` (`-p`, `-v`, `-V`), `exec` (`-c`, `-l`, `-a`), `builtin`, `nohup`, and zsh's precommand modifiers `noglob`, `nocorrect` and `-`;
    - the reserved words and grouping tokens `!`, `{`, `if`, `then`, `elif`, `else`, `do`, `while` and `until` (bash runs no command right after `}`, `fi` or `done`); `coproc` (and its name before `{`); `function` with its name; zsh's `repeat` with its count.
  - **Subshells and patterns:** the words before a subshell's `(` are checked as a command; a command also starts after a subshell's `)`, a function definition's `()` and a case pattern's `)`.
  - **After `]]` or a reserved word:** a `[[ … ]]` ends at its first `]]`. The words after a `]]` or a reserved word or grouping token above, from the first such word after a command's name, are checked as a command too, so `if [[ … ]] then git …`, zsh's `if [[ … ]] git …`, `while true { git … }`, `{ … } always { git … }` and `function a b { git … }` are read. Such a word that is only an argument (bash's `echo { git commit -n }`) can block a command that doesn't run.
- **[GUARD-025]** A construct the hook can't read blocks a command that contains `git` or builds it (an ANSI-C string or brace list decoding to it, as `g{i,}t`; a zsh `=` or `~` expansion; a glob whose base name can match `git` or `git-<sub>`). The constructs:
  - a quote or substitution it can't close;
  - an unquoted form changing a word in a way the hook doesn't read: an ANSI-C (`$'…'`) or locale (`$"…"`) quote; a `${…}` holding a space, quote, `$`, backtick, backslash, `{`, `(`, `)` or shell operator, or not closed;
  - a brace expansion with a part that is not plain literal text (`{a,$b}`, `{a,'b'}`), expanding to 256 words or more (other than a numeric sequence alone, read as its first number), or building a word holding `git` from parts that don't;
  - a glob (`*`, `?`, `[`) in a word starting with `-`; a glob (`*`, `?`, or `[` closed by `]`) in a command name or git subcommand;
  - a zsh `=cmd`, `~name` or `~[…]` expansion as a command name or in a git command (`~` alone and `~/…` are the home directory);
  - zsh's `$=`, `$~`, `$^`, `${=…}`, `${~…}`, `${^…}` and `${(flags)…}` (flag `e` evaluates the value), quoted or not, except as an item after `in` in a `for` or `select` list, where it is a value like `$x`;
  - a `$` before a line continuation; inside backticks, a heredoc, or a backslash before `$`, a backtick, a backslash or (in a backtick in double quotes) `"` (the shell removes those backslashes before reading a backtick's text);
  - a `'` in arithmetic, a zsh `$[…]` or an array subscript (bash and zsh expand what it holds);
  - a heredoc whose body would start inside a substitution opened after its `<<`, whose delimiter holds `$` or a backtick, with no delimiter word after `<<`, whose delimiter line never comes, or started inside `$(…)`, a backtick or a process substitution that closes before its body (bash 3.2 then runs the body's lines);
  - a wrapper option the hook doesn't know (among them env's `-S` and `--split-string`, which split their value into words);
  - a single `)` ending `$((` or `((` (bash then reads nested subshells);
  - a `case` inside `$(…)`, a backtick or a process substitution (its patterns' `)` would end the substitution early);
  - an unquoted `(` inside a word (an extglob such as `@(…)`, `?(…)`, `*(…)`, `+(…)` or `!(…)`, or a zsh glob qualifier such as `x(.)`), except an array assignment `NAME=(…)` or `NAME+=(…)` and a function definition's `name()`.
  - An unquoted `case` word starts a case statement, unparsable wherever it stands in a command (after a wrapper, `time`, an assignment or a reserved word), when the second word after it, in the same command and nesting, is `in` or zsh's `{`; so `git commit -m "$(echo in case of)"` is read.
  - **CPU:** linear in the input: 200 `-c` options are checked in under 1 s of CPU time; 8 times as many `cd` commands take under 16 times the CPU time.

### GUARD-009: failure handling

- **[GUARD-009]** The hook exits 2 (blocking the tool call) with one stderr line, `Blocked by guard-git/guard-git.mjs: ` and the reason; otherwise it exits 0 and prints nothing. Paths, the `core.hooksPath` value and git's own error output are printed through `escapeForLog` (GUARD-003).
  - Input that is not JSON with a string `tool_input.command`, an error inside the hook, or a module it can't load (`./log.mjs` or `./forbidden.mjs` beside it, missing or broken) blocks a command containing `git`, printing the error through `errorForLog` as one escaped line after `guard-git failed, so this git command is blocked: `. A command without `git` still runs, so a broken module can be repaired.
  - `guard-git.mjs` is one of three entry points, with `spec-check.mjs` (GUARD-012) and `stop-spec-check.mjs` (GUARD-015). It imports only `node:` modules statically, loads `./log.mjs` and `./forbidden.mjs` with `import()` inside its top-level `try`, and quotes errors with its own copy of `escapeForLog`'s quoting until `log.mjs` has loaded. Its `if (import.meta.main)` block catches any error from its main work and prints it through `errorForLog`.
  - It exports `check(command, projectDir)`, `verdict(command, checker)` and `decide(input, checker)`; `decide` passes the input's `tool_input.command`, and its `cwd` when present, to the checker.
  - **Not covered:** guard-git catches mistakes, not deliberate bypasses; the local hooks are best-effort and the host CI's per-commit repo-guard is the gate. A shell can still turn them off through:
    - a command shadowed by a same-named script or function (`./ls`, `ls() { … }`); a compound command in a pipe (`… | if …; then …; fi`); `eval`; `sh -c`;
    - variables or substitutions as command names (other than before a `git` word, or a word whose literal text can complete a git name, GUARD-028), or as git's options or subcommand on a command alone (`git $(printf config) …`; a later commit in the same input is blocked, GUARD-019);
    - strings bash evaluates as arithmetic (`let`, `[[ -v 'a[…]' ]]`, `[[ 'a[$(…)]' -eq 1 ]]`, `declare -i n='a[…]'`); aliases; wrappers the hook doesn't know (`nice`, `xargs`, `sudo`, `timeout`, …); zsh's `extendedglob` forms (`^x`, `x#`, `<->`); git's own pathspec globs (the ignore rules still apply);
    - commands changing the hooks or `.git/` without naming them, from outside `guard-git/` (`find`, `xargs`, scripts, `git checkout <rev> -- .`, `git restore`, `git reset --hard`); from inside `guard-git/` or `.git/`, a later commit in the same input is blocked (GUARD-027);
    - a git command that makes no commits running a command of its own the hook doesn't count: `git ls-remote --upload-pack=<cmd>`, `--receive-pack=<cmd>`, `git difftool -x <cmd>`, `git grep -O<cmd>`, `git bisect run <cmd>`, and `GIT_EDITOR`, `GIT_SEQUENCE_EDITOR`, `EDITOR` or `VISUAL`, kept on GUARD-018's list so a commit can open an editor (`GIT_EDITOR=<cmd> git tag -a v1`);
    - an earlier command that moves `HEAD` or rewrites the work tree (`git switch` or `git checkout <branch>`, `git stash pop`, `git rebase`), after which a commit runs the new `HEAD`'s hooks; `cp`, `tee` or `mv` into `.git/`; `git mktag`, `git read-tree` or `git apply --cached`; a checkout writing other hook files before the branch moves;
    - a `GIT_*` variable in Claude's own environment (`GIT_DIR`, `GIT_CONFIG_*`): the hook runs its own git reads with only `PATH` and `HOME`, so this is outside what it checks.

### GUARD-010: the spec and code checks

- **[GUARD-010]** A test under `test/` enforces GUARD-011's definition, citation and uniqueness rules on `docs/spec.md` and the tests under `test/` (with `--skip none`, test files anywhere in the repository), and GUARD-013's reference rules on `docs/spec.md`: it fails on an ID cited as `[GUARD-NNN]` but not defined by a `- **[GUARD-NNN]**` bullet, defined twice, or cited by no test, and when `docs/spec.md` holds U+2028, U+2029 or DEL. The test runs `spec-check` with the options of this repository's `package.json` script `spec:check` (`--specs docs/spec.md --skip none --refs README.md`), which the script must define because the skill runs `bun run spec:check`. Code scans read every `.mjs`, `githooks/*` and `test/**/*.ts`, and fail when:
  - a regular expression is built from text: a `RegExp(` argument, or a `match`, `matchAll` or `search` argument, that is not a literal, an all-caps `const` holding one, or the `source` of a constant regex literal. No escaping helper is trusted; a hand-written escape or a one-pass removal of a tag, link or comment is flagged;
  - a child process of a test or a fixture is started without an `env` option built by name (`testEnv(...)` or an object literal), the whole of `process.env` or `process` is used as a value, or Bun is started without `--no-env-file`;
  - code outside the tests reads an environment variable other than: `guard-git.mjs`'s `CLAUDE_PROJECT_DIR`, `HOME` and `PATH`; `stop-spec-check.mjs`'s `CLAUDE_PROJECT_DIR`, `DO_NOT_TRACK`, `HOME` and `PATH`; a fixture's `repo-guard.mjs`'s `GIT_DIR`, `GIT_INDEX_FILE`, `GIT_WORK_TREE`, `HOME` and `PATH`;
  - a file other than `README.md` names the old hook directories `.git` + `hooks` or `.claude/` + `hooks`;
  - `forbidden.mjs` or `log.mjs` imports anything.

### GUARD-011: the spec check's rules

- **[GUARD-011]** `spec-check.mjs` (`guard-git/spec-check.mjs` in a host) checks that requirement definitions and test citations agree. It runs in the current directory, the root; it resolves each relative path it takes against the root and prints paths relative to it.
  - **ID:** `[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d{3}` followed by no ASCII letter or digit (`(?![0-9A-Za-z])`). `RULESET-003` and `CHAR-BUILD-012` are IDs; `ISO-8601` is not.
  - **Definition files:** `--specs` when it is a file; when it is a directory, every `.md` under it except files named `README.md`.
  - **Definition:** a line of a definition file, outside a code fence, matching `^\s*[-*]\s+\*\*\[<ID>\]\*\*`.
  - **Status:** a definition file's front-matter `status:` value (front matter: the lines between a first line `---` and the next `---`). `implemented` is implemented; any other value, or none, is draft.
  - **Citation:** `[<ID>]` anywhere in a test file. Test files: files under the root whose name matches `\.(test|spec)\.[cm]?[jt]sx?$`, `^test_.*\.py$` or `_test\.(py|go)$`.
  - **Walks:** every directory walk skips directories named `node_modules`, `.git`, `dist`, `build`, `.svelte-kit`, `gen`, `.venv`, `raw`, `.cache` or `coverage`, and the `--skip` directory; it doesn't follow symbolic links.
  - **Rules** (message shapes; `<files>` is a comma-separated list):

    | Case                                               | Result                                                            |
    | -------------------------------------------------- | ----------------------------------------------------------------- |
    | an ID defined on two lines of the definition files | ERROR `<ID> is defined twice (<file>, <file>)`                    |
    | a cited ID that no definition file defines         | ERROR `<ID> is referenced by <files> but not defined in any spec` |
    | a defined ID no test cites, in an implemented file | ERROR `<ID> (<file>) has no test`                                 |
    | a defined ID no test cites, in a draft file        | warn `<ID> (<file>) has no test`                                  |

  - The `--guard-spec` file's definitions satisfy only bare references (GUARD-013); they never satisfy a citation and are never checked for citations or duplicates.

### GUARD-012: the spec check's options and output

- **[GUARD-012]** spec-check takes these options, each at most once except `--sibling`:

  | Option                   | Default                  | Effect                                                                                                                                                  |
  | ------------------------ | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `--specs <dir\|file>`    | `docs/specs`             | the definition files (GUARD-011); every `.md` under it, `README.md` included, is reference-checked (GUARD-013)                                          |
  | `--refs <path>...`       | none                     | every following argument up to the next option; each a file, or a directory standing for every `.md` under it; reference-checked only, defining nothing |
  | `--skip <dir>`           | `guard-git`              | the directory every walk skips; `none` skips no extra directory                                                                                         |
  | `--guard-spec <file>`    | `guard-git/docs/spec.md` | the file whose definitions satisfy bare references; a missing file defines nothing                                                                      |
  | `--sibling <repo>=<dir>` | none                     | repeatable; resolves cross-repo URLs to `<repo>` against `<dir>` (GUARD-013)                                                                            |
  | `--quiet`                | off                      | print only ERROR lines                                                                                                                                  |
  - A `--specs` or `--refs` path that doesn't exist is an ERROR `<path> does not exist`.
  - **Output**, on stdout in this order: unless `--quiet`, `spec-check: <n> requirement(s), <m> referenced by tests` (`<n>` local definitions, `<m>` distinct cited IDs) and one `  warn  <message>` line per warning; then one `  ERROR <message>` line per error.
  - **Exit status:**

    | Status | When                                                                                                                                                                                                            |
    | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
    | 0      | no ERROR                                                                                                                                                                                                        |
    | 1      | an ERROR, or spec-check itself fails                                                                                                                                                                            |
    | 2      | a usage error: an unknown option, an option without its value, a repeated single option, a `--sibling` value that is not `<repo>=<dir>` with both parts non-empty, or a positional argument (an unknown option) |

  - A usage error or a failure prints one line on stderr, `spec-check: ` and the message through `errorForLog`. spec-check sets `process.exitCode` rather than calling `process.exit`.
  - Every ID, path, link destination, URL and repo name in a message is printed through `escapeForLog` (GUARD-003).
  - **Loading:** it imports only `node:` modules statically and loads `./log.mjs` (beside itself) with `import()` inside its top-level `try`, quoting errors with its own copy of `escapeForLog`'s quoting until `log.mjs` has loaded; a missing or broken `./log.mjs` is a failure (exit 1).

### GUARD-013: the spec check's references

- **[GUARD-013]** spec-check checks the references in every reference-checked file (GUARD-012). It ignores text in code spans, code fences and `~~...~~` strikethrough. Citations in code comments are not checked.
  - **Links:** inline `[text](dest)` or `[text](dest "title")`. `dest` is split at its first `#` into a path and an anchor, each percent-decoded. Only these are checked:

    | Link                                                                                    | Resolved against                                                 |
    | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
    | a relative path ending in `.md` (no URL scheme, not starting with `//`)                 | the linking file's directory; a path starting with `/`, the root |
    | `#<anchor>` alone                                                                       | the linking file                                                 |
    | `https://github.com/goodmustache/<repo>/blob/main/<path>` with `<path>` ending in `.md` | `<dir>/<path>`, given `--sibling <repo>=<dir>`; else unresolved  |

  - **Heading slug:** an ATX heading's (`#` to `######`, outside a code fence) text with backticks removed, lowercased, with every character other than a letter, digit, space, `-` or `_` removed and each space replaced by `-`; the n-th repeat of a slug in one file gets `-<n>`.
  - **ID in link text:** a resolved file defines it with a GUARD-011 definition line, in any file name, or with a heading (as above) whose whole trimmed text is the ID. A heading that only contains the ID doesn't count. A heading is no definition: the IDs that need a test come only from definition lines. An ID heading in a reference-checked file is itself a bare ID, which no heading defines.
  - **Bare ID:** an ID (GUARD-011) outside ignored text, link text and link destinations. It resolves against local definitions first, then the `--guard-spec` file. IDs of another repository are written as cross-repo links.
  - **Results**, each message prefixed `<file>:<line>: ` (the 1-based line where the link or ID starts):

    | Case                                                             | Result                                                     |
    | ---------------------------------------------------------------- | ---------------------------------------------------------- |
    | a resolved link whose file does not exist                        | ERROR `link to <dest>: no such file`                       |
    | a resolved link whose anchor is no heading slug of its file      | ERROR `link to <dest>: no heading #<anchor>`               |
    | a resolved link whose text names an ID its file does not define  | ERROR `link text names <ID>, which <dest> does not define` |
    | a bare ID defined neither locally nor in the `--guard-spec` file | ERROR `<ID> is not defined here or in <guard-spec>`        |
    | an unresolved cross-repo URL                                     | warn `<url> is unverified: no --sibling for <repo>`        |

### GUARD-014: the requirement size budget

- **[GUARD-014]** spec-check warns, and never fails, when a local requirement exceeds 800 words: warn `<ID> (<file>) has <n> words, over the 800-word budget`. A requirement runs from its definition line to the line before the next definition line, the next ATX heading outside a code fence, or the end of its file. A word is a maximal run of non-whitespace characters, the `- **[<ID>]**` marker included.

### GUARD-015: the Stop hook

- **[GUARD-015]** `stop-spec-check.mjs` (`guard-git/stop-spec-check.mjs` in a host) is a Claude Code Stop hook that reports a failing spec check to Claude and never blocks stopping.
  - It reads JSON from stdin. When `stop_hook_active` is `true` it exits 0 with no output and runs nothing, not even loading `./log.mjs`; input that is not JSON is ignored and the check runs.
  - It runs `./spec-check.mjs` (beside itself) with its own arguments (`process.argv.slice(2)`, the host's Stop command repeating `spec:check`'s options, such as `--refs CLAUDE.md docs/versioning.md`) and then `--quiet`, in `CLAUDE_PROJECT_DIR` (else, when it is unset or empty, the current directory), as `process.execPath --no-env-file --config=<f> --tsconfig-override=<f> <spec-check> <arguments> --quiet`, where `<f>` is an empty file in a new temporary directory outside the tree, removed afterwards. The child's environment holds only `PATH`, `HOME` and, when set, `DO_NOT_TRACK`.
  - spec-check exits 0: no output, exit 0.
  - spec-check exits non-zero or is killed: stdout is one JSON object `{"systemMessage": <text>}`, `<text>` being `spec:check is failing — specs and tests are out of sync. Run the spec-gap-audit skill.`, a line break, and the first 15 lines of the child's trimmed stdout and stderr; exit 0.
  - Any error (spawn failure, a missing or broken `./log.mjs`) prints one line on stderr, `stop-spec-check: ` and the error through `errorForLog`, and exits 1, which Claude Code shows without blocking. It never exits 2.
  - Loading is as in GUARD-012. Its environment reads are `CLAUDE_PROJECT_DIR`, `DO_NOT_TRACK`, `HOME` and `PATH` (GUARD-010).

### GUARD-016: the spec-gap-audit skill and spec-auditor agent

- **[GUARD-016]** `skills/spec-gap-audit/SKILL.md` and `agents/spec-auditor.md` are content-only files a host loads through its symbolic links (Host contract). Neither names a `.claude/` path or `scripts/spec-check.mjs`; both run the spec check as `bun run spec:check`.

  | File  | Front matter                                                                                                                                                                                                                                                                                                                                                                                                            |
  | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | skill | `name: spec-gap-audit`; a `description` saying it audits the branch for gaps between `docs/specs` and the code and tests, for use before finishing a feature or bug fix, before opening a PR, or when asked whether specs and code agree; `allowed-tools: Read Grep Glob Bash(git diff *) Bash(git log *) Bash(git status *) Bash(git show *) Bash(git ls-files *) Bash(bun run spec:check) Bash(bun run spec:check *)` |
  | agent | `name: spec-auditor`; a `description` saying it is a read-only auditor of the branch against `docs/specs`, used proactively after a feature or bug fix and before opening a PR; `tools: Read, Grep, Glob, Bash`; `model: sonnet`; `skills: spec-gap-audit`                                                                                                                                                              |
  - **Skill steps:** the specs are `docs/specs/*.md`, or the spec file the host names (guard-git: `docs/spec.md`).
    1. Collect the change: `git diff --stat origin/main...HEAD` and `git diff origin/main...HEAD`; with uncommitted changes, also `git status` and `git diff`. A base ref from the caller replaces `origin/main`. A full audit (the caller asks for the whole spec, or there is no diff) skips this step and step 3 and goes from every requirement to its tests (step 4).
    2. Run `bun run spec:check`; record every ERROR and warning.
    3. For each changed source file (not tests or docs), list each changed behaviour in one line and the IDs in the specs that describe it; for a change to docs or tests only, map each changed requirement to its citing tests to their assertions.
    4. For each requirement (each changed one, in a branch audit), compare the assertions of its citing tests with its distinct facts and list each fact no assertion checks, probing each fact by keyword across the whole test directory and not trusting `describe`-level tags. An index parent of a split requirement keeps at least one citing test; its children's facts are cited by the child ID, not the parent.
    5. Grep IDs in source comments, test headers and `describe` titles (`spec-check` counts a bracketed `[ID]` anywhere in a test file, including comments and `describe` titles, as a citation, and reads no source file or bare ID) and compare each with the current spec.
    6. For each cross-repo reference, read the target requirement and confirm it states the cited fact, following an index parent to its children.
    7. Classify each gap as: Unspecced behaviour, Spec drift, Untested requirement, Cited, not checked, Mis-tagged citation, Orphan spec change (acceptable only if purely editorial), Stale ID, Broken reference (a GUARD-013 ERROR, or a reference whose target doesn't state the cited fact), or Design doc mismatch (a `docs/superpowers/specs/*-design.md` promised a requirement the living specs lack).
    8. Report a table `Gap type | Severity | File:line | ID | Evidence | Suggested fix`, with Severity one of Critical, Important or Minor; the table may be long. End with the verdict `IN SYNC` or `GAPS FOUND (n)`, with the counts by severity.
  - The skill edits no file; it proposes spec text for unspecced behaviour. The agent and skill return the report as text unless the caller names an output path.
  - **Agent body:** it never edits files; it follows the `spec-gap-audit` skill, named as a skill and not by path, after reading `docs/specs/README.md`, or the spec file the host names when there is none; its Bash use is limited to `git diff`, `git log`, `git status`, `git show`, `git ls-files` and `bun run spec:check`; each gap gives the file and line, its severity, the ID or a proposed new ID, and proposed wording in the spec bullet format; it ends with `IN SYNC` or `GAPS FOUND (n)` and the counts by severity; it follows the skill's base-ref handling and its full-audit mode.

### GUARD-030: Dependabot

- **[GUARD-030]** `.github/dependabot.yml` asks Dependabot for version updates of two ecosystems, `bun` (`package.json` and `bun.lock`) and `github-actions` (`.github/workflows`), each with `directory: /`, weekly, with a 7-day cooldown and the commit prefixes `deps` and `ci`. The file is printable ASCII.
  - Bun updates come in two groups: `oxlint` (exactly `oxlint` and `tsrs`, which supplies the type checker and the type-aware linter Oxlint runs, majors included), then `bun-minor-and-patch` (every other minor and patch update). Dependabot runs groups in file order and skips a dependency an earlier group handled, so `oxlint` comes first; a wildcard group would lose its dependencies to the pattern-less group, which counts as more specific, so group patterns are exact names of `package.json` dependencies. Actions get one group, `actions-minor-and-patch`. Every other major comes as its own PR.
  - It ignores nothing. Dependabot doesn't update the Bun version in `ci.yml` or `packageManager`.
  - Both entries set `assignees: [XenoPhex]`, so every Dependabot PR is assigned to XenoPhex.
  - Hosts take the updates with a subtree pull; Dependabot reads only a repository's top-level `.github`, so the file does nothing in a host's `guard-git/`.

### GUARD-031: CodeQL

- **[GUARD-031]** `.github/workflows/codeql.yml` runs CodeQL code scanning on pushes to `main`, on every pull request and once a week, in place of GitHub's default setup, which analyses no commit Dependabot wrote.
  - One job, `analyze`, runs per language in a matrix, `actions` and `javascript-typescript`, named `Analyze (<language>)`, with `fail-fast: false`, on `ubuntu-latest` with a 30-minute timeout.
  - The languages, `build-mode: none` and the categories `/language:<language>` are the ones default setup used, so existing alerts carry over.
  - The workflow's permissions are `contents: read`; the job's are `actions: read`, `contents: read` and `security-events: write`. That grant is explicit, so the read-only token of a Dependabot PR can upload results.
  - Its steps are `actions/checkout@v7` with `persist-credentials: false`, then `github/codeql-action/init@v4` and `github/codeql-action/analyze@v4`. It sets `DO_NOT_TRACK: "1"` and is printable ASCII. It has no other workflow or job keys, so no `if`, `env`, `concurrency` or `continue-on-error`.
  - Repository settings, which no test here checks: default setup is off, and the ruleset requires the checks `Analyze (actions)` and `Analyze (javascript-typescript)`.
  - Hosts take the file with a subtree pull; GitHub runs only a repository's top-level `.github/workflows`, so it does nothing in a host's `guard-git/`, and each host runs its own code scanning.

### GUARD-032: formatting

- **[GUARD-032]** `bun run lint` runs `oxlint --type-aware` and then `bun fmt --check`, and `bun run format` runs `bun fmt`, then `oxlint --type-aware --fix`, then `bun fmt` again. `format` applies Oxlint's automatic fixes, not every fix for what Oxlint reports. The first `bun fmt` formats the tree even when a lint error stops the chain, because Oxlint exits 1 before a later step runs. The last one keeps a fixer's edit from leaving a file unformatted, so `bun run lint` passes after `format`. The script is not named `fmt`, because `bun fmt` would run a script of that name instead of formatting.
  - `bun fmt` is the formatter of the Bun version `packageManager` pins. `bunfig.toml`'s `[fmt]` sets only `ignorePatterns`, empty here, so Bun's defaults apply. CI's `bun-version` equals that pin, because the formatter's output depends on the exact Bun version.
  - No `.prettierrc*`, `prettier.config.*`, `.prettierignore`, `.editorconfig`, `.oxfmtrc*` or `oxfmt.config.*` file exists at any depth, and no `package.json` has a `prettier` key: `bun fmt` reads them. A Prettier, oxfmt or EditorConfig file or a `prettier` key would override Bun's formatting defaults (width 80, two-space indent), and a `.prettierignore` would change which files it formats. No `package.json` dependency section (`dependencies`, `devDependencies`, `peerDependencies` or `optionalDependencies`) names a formatter (`prettier`, `prettier-*`, `@prettier/*` or `oxfmt`): Bun brings its formatter.
  - CI's `check` job runs `bun run lint`, so an unformatted file fails the build.
  - Hosts add `guard-git/` to their own `[fmt].ignorePatterns` (see the host contract), because the subtree changes only through this repository and a subtree pull. No test here checks it.

### GUARD-033: code owners

- **[GUARD-033]** `.github/CODEOWNERS` has one rule, `* @XenoPhex`; other lines are comments or blank. So GitHub asks XenoPhex to review every pull request someone else opens; it never asks an author to review their own. The `main` ruleset doesn't require code-owner review, so the file blocks no merge. There is no `CODEOWNERS` at the root or in `docs/`, which `.github/CODEOWNERS` would silently override. The file is printable ASCII.
  - Like `dependabot.yml` (GUARD-030), it does nothing in a host's `guard-git/`: GitHub reads only a repository's top-level `.github`, root and `docs`. Each host has its own.

### GUARD-034: the workflow agents

- **[GUARD-034]** `agents/` holds, besides `spec-auditor.md`, six content-only agent files that a host loads through its symbolic links (Host contract). Telescope's `docs/workflow.md` says when to dispatch each. None names a `.claude/` path or a home directory, and the last rule of each is to reply with a short report whose details are in the report file. Front matter beyond the table is a `color` for each, `autoCompactWindow` for the three that run long (`corpus-runner`, `fix-wave`, `implementer`), `omitClaudeMd` for `corpus-runner` and a one-hour `cacheTtl` for the three reviewers; none sets a permission mode.

  | Agent            | Job                                                                     | Model, effort, `maxTurns` | Tools                                |
  | ---------------- | ----------------------------------------------------------------------- | ------------------------- | ------------------------------------ |
  | `corpus-runner`  | runs extraction, corpus, PDF and test commands and reports pass or fail | `sonnet`, `low`, 120      | `Read, Grep, Glob, Bash, Write`      |
  | `fix-wave`       | fixes one group of related review findings                              | `sonnet`, `medium`, 80    | all                                  |
  | `implementer`    | implements one planned task                                             | `sonnet`, `medium`, 90    | all but `Agent` (`disallowedTools`)  |
  | `reviewer`       | reviews a whole branch, plan or design                                  | `opus`, `high`, 60        | `Read, Grep, Glob, LSP, Bash, Write` |
  | `rules-reviewer` | checks a document's rules claims against the rulebooks                  | `sonnet`, `high`, 60      | `Read, Grep, Glob, Bash, Write`      |
  | `task-reviewer`  | reviews one task's diff                                                 | `sonnet`, `medium`, 60    | `Read, Grep, Glob, LSP, Bash, Write` |
  - The four without `Edit` never edit what they check; `Write` is for their report file, which is all a reviewer writes. The reviewers report only findings backed by evidence.
  - `fix-wave` and `implementer` write a failing test before each behaviour change, dispatch no subagent and never push.
  - `corpus-runner` and `rules-reviewer` never open PDFs in a `Supplement` folder and read only the Chronicle pages of Society scenarios. `corpus-runner` never commits `raw/`.
