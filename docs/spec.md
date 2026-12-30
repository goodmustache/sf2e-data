---
status: implemented
owner: goodmustache
---

# guard-git

guard-git is the Claude Code hook that stops a Bash command from committing a source PDF or `raw/` output, or from turning off the git hooks that refuse them. Hosts add it with `git subtree` at the fixed prefix `guard-git/` at their top level, so it is fixed, tested and tagged once. It also ships the hosts' shared spec tooling (GUARD-011 to GUARD-014 and GUARD-016) and workflow agents (GUARD-034). Tests in `test/` cite the IDs below as `[GUARD-NNN]`.

## Layout

```
guard-git.mjs                 the Claude Code PreToolUse hook
githooks/pre-commit           runs ../scripts/repo-guard.mjs --staged from the top level
githooks/reference-transaction
forbidden.mjs                 export const forbidden = (path) => ...
log.mjs                       export escapeForLog, errorForLog
forbidden.d.mts, log.d.mts      type declarations for the two modules
source.mjs                    export lex, callArgs, splitTop (GUARD-048)
scope.mjs                     export arrowEnd, closing, expressionEnd, functionHead, initializerStart, resolve, statementEnd (GUARD-049)
shell-env.mjs                 export shellScriptEnvReads (GUARD-050)
source.d.mts, scope.d.mts, shell-env.d.mts
                              type declarations for the three scanner modules
oxlint-scanner.mjs            the Oxlint plugin with the rule guard-git/scanner-agrees (GUARD-051)
spec-check.mjs                the spec check (GUARD-011 to GUARD-014)
skills/spec-gap-audit/SKILL.md  the spec-gap-audit skill (GUARD-016)
agents/<name>.md              the six workflow agents (GUARD-034)
wf.mjs                        the workflow commands' entry point (GUARD-036)
wf/run.mjs, run.d.mts         what the commands share, and its type declarations
wf/<command>.mjs              one command each
test/                         guard-git's tests
docs/spec.md                  this spec
```

Subtree code reaches its own files by relative path (`./log.mjs`) and host files only through the host contract. `forbidden.mjs`, `log.mjs`, `source.mjs`, `scope.mjs` and `shell-env.mjs` import nothing, so a host can load them without the subtree's dependencies. `oxlint-scanner.mjs` imports only `scope.mjs` and `source.mjs`, for the same reason.

## Host contract

The host provides:

- `scripts/repo-guard.mjs`, run by the githooks, accepting `--staged` and `--commits <rev-args>`; `--staged` reads `GIT_DIR`, `GIT_WORK_TREE` and `GIT_INDEX_FILE`, prints paths escaped and fails when git fails (GUARD-001); it imports `forbidden` from `../guard-git/forbidden.mjs`.
- `scripts/cli.mjs`, re-exporting `escapeForLog` and `errorForLog` from `../guard-git/log.mjs`.
- `scripts/setup-claude.sh`, setting `core.hooksPath` to `guard-git/githooks`.
- `.claude/settings.json`: PreToolUse runs `guard-git/guard-git.mjs`, and `ask` holds `Bash(bun run wf ship*)`, `Bash(bun wf ship*)` and `Bash(bun guard-git/wf.mjs ship*)`, so that `wf ship`, which pushes, asks first.
- `docs/specs/*.md` (or the spec file the host names), its living specs in GUARD-011's format.
- a `package.json` script `spec:check` running `bun guard-git/spec-check.mjs` with the host's options, such as `--refs` (GUARD-012); the skill runs it as `bun run spec:check`.
- a `package.json` script `wf` running `bun guard-git/wf.mjs`, the workflow commands (GUARD-036).
- a `bunfig.toml` whose `[fmt].ignorePatterns` names `guard-git/` (GUARD-032), so `bun fmt` leaves the subtree as released.
- committed symbolic links (mode 120000), so the skill and agents load under their own names with no install step:

  | Link                               | Target                                     |
  | ---------------------------------- | ------------------------------------------ |
  | `.claude/skills/spec-gap-audit`    | `../../guard-git/skills/spec-gap-audit`    |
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
  - `guard-git.mjs` is one of three entry points, with `spec-check.mjs` (GUARD-012) and `wf.mjs` (GUARD-036). It imports only `node:` modules statically, loads `./log.mjs` and `./forbidden.mjs` with `import()` inside its top-level `try`, and quotes errors with its own copy of `escapeForLog`'s quoting until `log.mjs` has loaded. Its `if (import.meta.main)` block catches any error from its main work and prints it through `errorForLog`.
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
  - code outside the tests reads an environment variable other than: `guard-git.mjs`'s `CLAUDE_PROJECT_DIR`, `HOME` and `PATH`; a fixture's `repo-guard.mjs`'s `GIT_DIR`, `GIT_INDEX_FILE`, `GIT_WORK_TREE`, `HOME` and `PATH`; and `wf/run.mjs`'s, which alone reads the environment for the workflow commands: the names GUARD-036 lists as passed on (`LANG` and each `LC_*` by name, `TMPDIR`), and, computed, the `GIT_CONFIG_KEY_<n>` and `GIT_CONFIG_VALUE_<n>` pairs;
  - a file other than `README.md` names the old hook directories `.git` + `hooks` or `.claude/` + `hooks`;
  - `forbidden.mjs`, `log.mjs`, `source.mjs`, `scope.mjs` or `shell-env.mjs` imports anything;
  - `source.mjs`, `scope.mjs` or `shell-env.mjs` exports other names than the values its `.d.mts` declares.

### GUARD-011: the spec check's rules

- **[GUARD-011]** `spec-check.mjs` (`guard-git/spec-check.mjs` in a host) checks that requirement definitions and test citations agree. It runs in the current directory, the root; it resolves each relative path it takes against the root and prints paths relative to it.
  - **ID:** `[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d{3}` followed by no ASCII letter or digit (`(?![0-9A-Za-z])`). `RULESET-003` and `CHAR-BUILD-012` are IDs; `ISO-8601` is not.
  - **Definition files:** `--specs` when it is a file; when it is a directory, every `.md` under it except files named `README.md`.
  - **Definition:** a line of a definition file, outside a code fence, matching `^\s*[-*]\s+\*\*\[<ID>\]\*\*`.
  - **Status:** a definition file's front-matter `status:` value (front matter: the lines between a first line `---` and the next `---`). `implemented` is implemented; any other value, or none, is draft.
  - **Citation:** `[<ID>]` anywhere in a test file. Test files: files under the root whose name matches `\.(test|spec)\.[cm]?[jt]sx?$`, `^test_.*\.py$` or `_test\.(py|go)$`.
  - **Test header:** the comments before a test file's first statement, after any `#!` line (`//` and `/* */`; in a `.py` file, `#`). The rest of the file cites every ID of this repo that the header names, bare or bracketed. An ID is this repo's when a spec here defines it, or defines one with the same prefix (the part before the number), so a removed requirement counts; any other, such as `SHA-256`, a guard spec ID or a sibling's ID, is ignored. A range (`<ID> to <ID>`, `<ID>..<NNN>` or `<ID>..<ID>`) and a `RULING-NNN` in a header are exempt.
  - **Walks:** every directory walk skips directories named `node_modules`, `.git`, `dist`, `build`, `.svelte-kit`, `gen`, `.venv`, `raw`, `.cache` or `coverage`, and the `--skip` directory; it doesn't follow symbolic links.
  - **Rules** (message shapes; `<files>` is a comma-separated list):

    | Case                                               | Result                                                            |
    | -------------------------------------------------- | ----------------------------------------------------------------- |
    | an ID defined on two lines of the definition files | ERROR `<ID> is defined twice (<file>, <file>)`                    |
    | a cited ID that no definition file defines         | ERROR `<ID> is referenced by <files> but not defined in any spec` |
    | a defined ID no test cites, in an implemented file | ERROR `<ID> (<file>) has no test`                                 |
    | a defined ID no test cites, in a draft file        | warn `<ID> (<file>) has no test`                                  |
    | a test header names an ID the rest doesn't cite    | ERROR `<file>: the header names <ID>, which no test in it cites`  |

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

  - **Import:** importing `spec-check.mjs` runs no check and loads nothing but `node:` modules; it runs when it is the script Bun starts.
  - A usage error or a failure prints one line on stderr, `spec-check: ` and the message through `errorForLog`. spec-check sets `process.exitCode` rather than calling `process.exit`.
  - Every ID, path, link destination, URL and repo name in a message is printed through `escapeForLog` (GUARD-003).
  - **Loading:** it imports only `node:` modules statically and loads `./log.mjs` (beside itself) with `import()` inside its top-level `try`, quoting errors with its own copy of `escapeForLog`'s quoting until `log.mjs` has loaded; a missing or broken `./log.mjs` is a failure (exit 1).

### GUARD-013: the spec check's references

- **[GUARD-013]** spec-check checks the references in every reference-checked file (GUARD-012). Link and bare ID checks ignore text in code spans, code fences and `~~...~~` strikethrough. Citations in code comments are not checked.
  - **Links:** inline `[text](dest)` or `[text](dest "title")`. `dest` is split at its first `#` into a path and an anchor, each percent-decoded. Only these are checked:

    | Link                                                                                    | Resolved against                                                 |
    | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
    | a relative path ending in `.md` (no URL scheme, not starting with `//`)                 | the linking file's directory; a path starting with `/`, the root |
    | `#<anchor>` alone                                                                       | the linking file                                                 |
    | `https://github.com/goodmustache/<repo>/blob/main/<path>` with `<path>` ending in `.md` | `<dir>/<path>`, given `--sibling <repo>=<dir>`; else unresolved  |

  - **Heading text:** what follows an ATX heading's (`#` to `######`, outside a code fence) opening marks, trimmed, without a closing run of `#` that follows a space or tab; `C#` and `\#` keep their `#`. A heading of closing marks only is empty.
  - **Heading slug:** a non-empty heading text with backticks removed, lowercased, with every character other than a letter, digit, space, `-` or `_` removed and each space replaced by `-`; the n-th repeat of a slug in one file gets `-<n>`. An empty heading gives no anchor.
  - **ID in link text:** a resolved file defines it with a GUARD-011 definition line, in any file name, or with a heading (as above) whose whole text is the ID. A heading that only contains the ID doesn't count. A heading is no definition: the IDs that need a test come only from definition lines. An ID heading in a reference-checked file is itself a bare ID, which no heading defines.
  - **Bare ID:** an ID (GUARD-011) outside ignored text, link text and link destinations. It resolves against local definitions first, then the `--guard-spec` file. IDs of another repository are written as cross-repo links.
  - **Results**, each message prefixed `<file>:<line>: ` (the 1-based line where the link or ID starts):

    | Case                                                             | Result                                                     |
    | ---------------------------------------------------------------- | ---------------------------------------------------------- |
    | a resolved link whose file does not exist                        | ERROR `link to <dest>: no such file`                       |
    | a resolved link whose anchor is no heading slug of its file      | ERROR `link to <dest>: no heading #<anchor>`               |
    | a resolved link whose text names an ID its file does not define  | ERROR `link text names <ID>, which <dest> does not define` |
    | a bare ID defined neither locally nor in the `--guard-spec` file | ERROR `<ID> is not defined here or in <guard-spec>`        |
    | an unresolved cross-repo URL                                     | warn `<url> is unverified: no --sibling for <repo>`        |

  - **Ruling back-links:** a ruling and every requirement that cites it name each other.
    - **Log:** the root's `docs/rulings.md`, else that file of `--sibling telescope=<dir>`; with neither, rulings are not checked.
    - **Entry:** from a `### RULING-NNN` heading holding only the ID to the next heading of level 1 to 3; lines in a code fence are neither heading nor field. Its `- **Implemented in:**` line, with any lines after it indented by two spaces, names every requirement ID written there, whatever repository or parentheses surround it; a range `<ID> to <ID>`, `<ID>..<NNN>` or `<ID>..<ID>` names every ID in it. IDs match exactly: a parent does not stand for its children, nor a child for its parent.
    - **Citation:** `RULING-NNN` in a local requirement (GUARD-014's extent), outside code fences and strikethrough, in text, in link text, or alone in a code span. A longer code span cites nothing. Any such citation counts, one that says the ruling does not apply included.

    | Case                                              | Result                                                                        |
    | ------------------------------------------------- | ----------------------------------------------------------------------------- |
    | a cited ruling with no entry                      | ERROR `<ID> (<file>) cites <ruling>, which <log> has no entry for`            |
    | a cited ruling whose entry doesn't name the citer | ERROR `<ID> (<file>) cites <ruling>, whose "Implemented in" does not name it` |

### GUARD-014: the requirement size budget

- **[GUARD-014]** spec-check fails when a local requirement exceeds 800 words: ERROR `<ID> (<file>) has <n> words, over the 800-word budget`. A requirement runs from its definition line to the line before the next definition line, the next ATX heading outside a code fence, or the end of its file. A word is a maximal run of non-whitespace characters, the `- **[<ID>]**` marker included.

### GUARD-016: the spec-gap-audit skill

- **[GUARD-016]** `skills/spec-gap-audit/SKILL.md` is a content-only file a host loads through its symbolic link (Host contract). It names no `.claude/` path or `scripts/spec-check.mjs`, and runs the spec check as `bun run spec:check`.

  - **Front matter:** `name: spec-gap-audit`; a `description` saying it audits the branch for gaps between `docs/specs` and the code and tests, for use before finishing a feature or bug fix, before opening a PR, or when asked whether specs and code agree, and to skip it when no source file and no requirement changed; `allowed-tools: Read Grep Glob Bash(git diff *) Bash(git log *) Bash(git status *) Bash(git show *) Bash(git ls-files *) Bash(bun run spec:check) Bash(bun run spec:check *)`.
  - **Skill steps:** the specs are `docs/specs/*.md`, or the spec file the host names (guard-git: `docs/spec.md`).
    1. Collect the change: `git diff --stat origin/main...HEAD` and `git diff origin/main...HEAD`; with uncommitted changes, also `git status` and `git diff`. A base ref from the caller replaces `origin/main`. A full audit (the caller asks for the whole spec, or there is no diff) skips this step and step 3 and goes from every requirement to its tests (step 4).
    2. Run `bun run spec:check`; record every ERROR and warning.
    3. For each changed source file (not tests or docs), list each changed behaviour in one line and the IDs in the specs that describe it; for a change to docs or tests only, map each changed requirement to its citing tests to their assertions.
    4. For each requirement (each changed one, in a branch audit), compare the assertions of its citing tests with its distinct facts and list each fact no assertion checks, probing each fact by keyword across the whole test directory and not trusting `describe`-level tags. An index parent of a split requirement keeps at least one citing test; its children's facts are cited by the child ID, not the parent.
    5. Grep IDs in source comments, test headers and `describe` titles (`spec-check` counts a bracketed `[ID]` anywhere in a test file, including comments and `describe` titles, as a citation, and reads no source file or bare ID) and compare each with the current spec.
    6. For each cross-repo reference, read the target requirement and confirm it states the cited fact, following an index parent to its children.
    7. Classify each gap as: Unspecced behaviour, Spec drift, Untested requirement, Cited, not checked, Mis-tagged citation, Orphan spec change (acceptable only if purely editorial), Stale ID, Broken reference (a GUARD-013 ERROR, or a reference whose target doesn't state the cited fact), or Design doc mismatch (a `docs/superpowers/specs/*-design.md` promised a requirement the living specs lack).
    8. Report a table `Gap type | Severity | File:line | ID | Evidence | Suggested fix`, with Severity one of Critical, Important or Minor; the table may be long. End with the verdict `IN SYNC` or `GAPS FOUND (n)`, with the counts by severity.
  - The skill edits no file; it proposes spec text for unspecced behaviour. It returns the report as text unless the caller names an output path.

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

- **[GUARD-032]** `bun run lint` runs `oxlint --type-aware` and `bun fmt --check` together, reports every failure and exits non-zero if either failed. `bun run format` runs `bun fmt`, then `oxlint --type-aware --fix`, then `bun fmt` again. No script is named `fmt`, because `bun fmt` would run it instead of formatting.
  - `format` applies Oxlint's automatic fixes, not every fix for what Oxlint reports. The first `bun fmt` formats the tree even when a lint error stops the chain (Oxlint exits 1). The last formats what a fixer edited, so `bun run lint` passes after `format`.
  - `bun fmt` is the formatter of the Bun version `packageManager` pins. CI's `bun-version` equals that pin, because the output depends on the exact Bun version. `bunfig.toml`'s `[fmt]` sets only `ignorePatterns`, empty here, so Bun's defaults apply.
  - No `.prettierrc*`, `prettier.config.*`, `.prettierignore`, `.editorconfig`, `.oxfmtrc*` or `oxfmt.config.*` file exists at any depth, and no `package.json` has a `prettier` key. `bun fmt` reads them: a `.prettierignore` would change which files it formats, and any other would override Bun's defaults (width 80, two-space indent).
  - No `package.json` dependency section (`dependencies`, `devDependencies`, `peerDependencies` or `optionalDependencies`) names a formatter (`prettier`, `prettier-*`, `@prettier/*` or `oxfmt`): Bun brings its own.
  - CI's `check` job runs `bun run lint` through `bun run checks` (GUARD-035), so an unformatted file fails the build.
  - Hosts add `guard-git/` to their own `[fmt].ignorePatterns` (see the host contract), because the subtree changes only through this repository and a subtree pull. No test here checks it.

### GUARD-033: code owners

- **[GUARD-033]** `.github/CODEOWNERS` has one rule, `* @XenoPhex`; other lines are comments or blank. So GitHub asks XenoPhex to review every pull request someone else opens; it never asks an author to review their own. The `main` ruleset doesn't require code-owner review, so the file blocks no merge. There is no `CODEOWNERS` at the root or in `docs/`, which `.github/CODEOWNERS` would silently override. The file is printable ASCII.
  - Like `dependabot.yml` (GUARD-030), it does nothing in a host's `guard-git/`: GitHub reads only a repository's top-level `.github`, root and `docs`. Each host has its own.

### GUARD-034: the workflow agents

- **[GUARD-034]** `agents/` holds six content-only agent files that a host loads through its symbolic links (Host contract). Telescope's `docs/workflow.md` says when to dispatch each. None names a `.claude/` path or a home directory, and the last rule of each is to reply with a short report whose details are in the report file. Front matter beyond the table is a `color` for each, `autoCompactWindow` for the three that run long (`corpus-runner`, `fix-wave`, `implementer`), `omitClaudeMd` for `corpus-runner` and a one-hour `cacheTtl` for the three reviewers; none sets a permission mode.

  | Agent            | Job                                                                     | Model, effort, `maxTurns` | Tools                                |
  | ---------------- | ----------------------------------------------------------------------- | ------------------------- | ------------------------------------ |
  | `corpus-runner`  | runs extraction, corpus, PDF and test commands and reports pass or fail | `sonnet`, `low`, 120      | `Read, Grep, Glob, Bash, Write`      |
  | `fix-wave`       | fixes one group of related review findings                              | `sonnet`, `medium`, 80    | all                                  |
  | `implementer`    | implements one planned task                                             | `sonnet`, `medium`, 90    | all but `Agent` (`disallowedTools`)  |
  | `reviewer`       | reviews a whole branch, plan or design                                  | `opus`, `high`, 60        | `Read, Grep, Glob, LSP, Bash, Write` |
  | `rules-reviewer` | checks a document's rules claims against the rulebooks                  | `sonnet`, `high`, 60      | `Read, Grep, Glob, Bash, Write`      |
  | `task-reviewer`  | reviews one task's diff                                                 | `sonnet`, `medium`, 60    | `Read, Grep, Glob, LSP, Bash, Write` |
  - The four without `Edit` never edit what they check; `Write` is for their report file, which is all a reviewer writes. The reviewers report only findings backed by evidence.
  - No agent file's instructions name a code navigation tool; the host's instructions choose it.
  - `fix-wave` and `implementer` write a failing test before each behaviour change, dispatch no subagent and never push.
  - `corpus-runner` and `rules-reviewer` never open PDFs in a `Supplement` folder and read only the Chronicle pages of Society scenarios. `corpus-runner` never commits `raw/`.

### GUARD-035: CI

- **[GUARD-035]** `package.json`'s `packageManager` is `bun@1.5.0` and its `engines` is `bun >=1.5.0`. `bun run checks` runs `spec:check`, `lint` and `typecheck` together, reports every failure and exits non-zero if any failed. CI runs on a push to `main` and on pull requests with two jobs: `check` runs `bun run checks` and `test` runs `bun run test`.
  - `check` runs on both triggers. Every other job has `if: github.event_name == 'pull_request'`, so it runs only on pull requests.
  - Both jobs check out without credentials, set up the Bun version `packageManager` pins, put a failing `node` first on the `PATH`, and install from the frozen lockfile.
  - Each has a 20-minute timeout, no `needs` or `continue-on-error` on the job or a step, and no other `if` on the job or a step.
  - `main`'s ruleset requires both; no test here checks that.

### GUARD-036: the workflow commands

- **[GUARD-036]** `wf.mjs` runs the workflow commands: `bun guard-git/wf.mjs <command> [args]` in a host, `bun wf.mjs <command>` here (`package.json` script `wf`). The modules run on the host's Bun and import only Node built-ins and this repository's files.
  - Every path argument of every command is relative to the repository's top level, wherever it is run.
  - Commands give git the refs they read in full (`refs/remotes/origin/main`, `refs/heads/…`), so no tag or branch is taken for them; `origin/main` below means that ref.
  - Commands and modules: `gate` `wf/gate.mjs`, `t` `wf/test.mjs`, `show` `wf/show.mjs`, `mutate` `wf/mutate.mjs`, `commit` `wf/commit.mjs`, `ship` `wf/ship.mjs`, `land` `wf/land.mjs`, `ci-fail` `wf/ci-fail.mjs`, `wt` `wf/wt.mjs`. A module is loaded only when its command is named, and exports `usage` (a string) and `async run(args, ctx)`, which returns the exit code, an integer.
  - `ctx` is `{ root, cwd, out, err }`: the top level of the git repository holding the working directory `cwd`, and functions that write a line to stdout and stderr.
  - No command or `--help` lists the commands with a line each and exits 0. An unknown command prints the list on stderr and exits 2. A command whose module is missing says so and exits 2. `<command> --help` (first argument) prints its `usage`. A thrown error or non-integer return prints one line through `errorForLog` and exits 1.
  - `wf/run.mjs` `childEnv(extra)` builds a child's environment by name: those set of `PATH`, `HOME`, `TMPDIR`, `USER`, `LANG`, `LC_ALL`, `LC_COLLATE`, `LC_CTYPE`, `LC_MESSAGES`, `LC_MONETARY`, `LC_NUMERIC`, `LC_TIME`, `TERM`, `NO_COLOR`, `CI`, `SSH_AUTH_SOCK`, `SSH_AGENT_PID`, `GPG_TTY`, `GNUPGHOME`, `GIT_CONFIG_GLOBAL`, `GIT_CONFIG_SYSTEM`, `GIT_CONFIG_NOSYSTEM`, `GIT_CONFIG_COUNT` with its `KEY_<n>` and `VALUE_<n>` pairs below the count, `GH_TOKEN`, `GITHUB_TOKEN`, `GH_HOST`, `GH_CONFIG_DIR`, `XDG_CONFIG_HOME` and `WF_TEST_LOCK`, then `WF_TEST_LOCK` as the lock's directory inside `fn` of `withTestLock`, then `extra` (`undefined` removes a name), then `DO_NOT_TRACK=1`. It throws on `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_CONFIG_PARAMETERS`, `BUN_OPTIONS` or `BUN_INSPECT*` in `extra`, and on a `GIT_CONFIG_KEY_<n>` naming `core.hooksPath` in any case.
  - `run(cmd, args, { cwd, input, env, log, timeout })` uses no shell, gives the child `childEnv(env)`, resolves `{ code, signal, stdout, stderr }` on any exit, and rejects when the command can't start. `log` is a file receiving all output as it arrives; when it can't be written, `run` kills the tree and rejects. After `timeout` milliseconds its whole process tree gets SIGKILL, and the result is code null, signal `SIGKILL`.
  - A tree is the child, its process group when it has one of its own, and their descendants. With a `timeout`, or inside `fn` of `withTestLock`, the child has its own group, and so no terminal to prompt on. `run` resolves only when a tree it ends is gone. A process that has left the group and lost its parent is not found. When `ps` fails or takes over 2 s, only the child and its own group are sure to be ended.
  - SIGINT, SIGTERM and SIGHUP are passed to each tree's process group (the caller's, when the child has none of its own); what is left of the tree after 5 s, or at a second signal, gets SIGKILL. The same signal within 1 s of the first is not a second one, and is not passed on again. Unless something else handles the signal, the caller then dies of it, and `run` never resolves. A caller that exits kills its trees.
  - `git(args, options)` and `gh(args, options)` return trimmed stdout or throw a one-line `Error` naming command and stderr, never environment. `tryGit(args, options)` returns `run`'s result.
  - `withTestLock(fn, { slots = 2, need = 1 })` runs `fn` holding `need` of the machine's `slots` test slots, shared by every worktree. Each slot is a file in `wf-lock-<uid>`, a user-only directory under the system temporary directory (processes with another `TMPDIR` lock separately). A slot is held by the kernel's file lock, taken by a helper (`lockf` on macOS and FreeBSD, `flock` elsewhere) that keeps it while its stdin, a pipe from the caller, is open: it is released when `fn` settles or the caller dies, even by SIGKILL with its children still running. The helper has a process group of its own, so a Ctrl-C the caller handles leaves the lock held. A caller takes its slots while holding one more lock, the turn, so two that need both can't each hold one. A waiting caller names the other holders' pids and directories on one stderr line. Calls can't nest: one inside `fn`, or in a process started from it (`WF_TEST_LOCK` names this lock's directory), throws; a caller of another directory does not.
  - `holdSignals()` holds back SIGINT, SIGTERM and SIGHUP until `release()`, which raises a held one again; `arrived()` names it.
  - `scratchDir(prefix)` returns `{ path, keep }`: a new temporary directory, removed on exit, and on SIGINT, SIGTERM or SIGHUP when the process dies of it, unless `keep()` is called.

### GUARD-047: Vitest's output

- **[GUARD-047]** `wf/run.mjs` reads Vitest's output for the workflow commands:
  - `onlyNamed(listed, named)` takes the JSON of `vitest list --filesOnly` and absolute paths, and returns `{ wanted, missing, exclude }`: the listed files that are a named one or in a named directory, the named paths with none, and the `--exclude` arguments that leave out the other files.
  - `failures(text)` returns `{ lines, counts }` of a Vitest run's output, ANSI codes removed: the `FAIL` lines and the line under each, other `Error` lines, ` ❯ file:line:column` places and `No test files found` when that fails the run; and the trimmed `Test Files`, `Tests` and `Errors` lines.

### GUARD-037: gate

- **[GUARD-037]** `wf gate [--no-test]` runs every step below, whether or not an earlier one failed, and exits 1 if any failed, else 0. It takes the test lock for the suite alone.
  - `checks`: `bun run checks`.
  - `guard commits`: `scripts/repo-guard.mjs --commits <sha>..<sha>`, the object names of `origin/main` and `HEAD`. It fails when `origin/main` is missing; nothing is fetched. `guard tree`: `scripts/repo-guard.mjs` with no arguments. A repository without that script gets one line saying the guard is skipped.
  - `spec:check siblings`: the spec check again, with the options of `package.json`'s `spec:check` script and a `--sibling <repo>=<dir>` for each of `telescope`, `sf2e-schema`, `sf2e-data` and `guard-git` found, the repository itself aside. The main checkout is the one holding the git common directory, and the others lie beside it. In a worktree named `<repo>-<slug>` (`<repo>` the main checkout's directory), `<sibling>-<slug>` beside it is read where it exists. Otherwise the sibling checkout's `origin/main` is exported with `git archive` into a temporary directory, leaving the checkout untouched. A line per sibling says which was read, or that it was not found. The step is skipped, saying so, when there is no `spec:check` script or no sibling. It fails when the script is not `bun <path>spec-check.mjs <options>` in words a shell would split only at spaces.
  - `suite`: as `wf t` without arguments ([GUARD-038](#guard-038-t)), or skipped for `--no-test`.
  - Bun starts every script with `--no-env-file`.
  - Each step prints `<step>: exit <code>` or `<step>: skipped (<reason>)`. A failed `checks`, guard or spec check step is followed by the last 40 non-empty lines of its output, without spec-check warnings and escaped for one line each, and by the path of its full log. The last line names the log directory, which is kept.

### GUARD-038: t

- **[GUARD-038]** `wf t [files…] [-t name] [--timeout <seconds>]` runs the repository's tests under the test lock and prints only their failures, counts and log paths, exiting with the runner's code.
  - Without files it runs the `test` script of the root `package.json` (`bun run test`), and exits 1 when there is none. A script with `--parallel`, `--workspaces`, `--filter` or `-F` starts several processes: it holds both test slots, its failures and counts are grouped under the prefix Bun gives each process's lines, and `-t` is refused (exit 2). Any other run holds one slot.
  - With files or directories, each belongs to the closest directory up to the root that has a `package.json` and a Vite or Vitest configuration, else to the root. `bun --bun vitest run <files>` runs in each of those packages, one after another, all under one lock. A path that doesn't exist or lies outside the repository exits 2 before anything runs.
  - A named file runs that file alone, and a named directory the files in it: Vitest takes a path as a part of other paths, so the files it lists for the paths (`vitest list --filesOnly`) that are not named are excluded. A named path with no listed file is reported as not run, by name, and fails.
  - `-t <name>` is passed to the runner. Bun starts `bun run test` and Vitest with `--no-env-file`; a `bun` that the `test` script starts itself may load `.env`.
  - The runs together may take `--timeout` whole seconds from when the lock is held, by default 1800. At the limit the running command is ended as `run` ends one, no later package runs, the slots are released, and it says it timed out and exits 1.
  - The whole output of each run goes to a log, which is kept. Printed per run: what failed, then the counts, labelled by package when there are several runs. Lines from the output are escaped.
  - A passing run prints only its counts: errors that its tests logged are not failures. For a failed one, each process that Bun reports as failed is named, with its failing lines (those `failures` finds, from the first `FAIL` line on when there is one, since what the tests logged comes before) and, when none of them is a `FAIL` line or says that no test file was found, the last 20 non-empty lines it printed. Without such a report the failing lines of the whole output are printed, and its last 20 lines in the same case. At most 100 lines per process.
  - A run that fails gives the exit code, the first one winning (1 for a signal). It exits 1 when every runner succeeds but no test passed or failed. With files, each package where `-t` matched no test is named, and that alone does not fail.

### GUARD-039: mutate

- **[GUARD-039]** `wf mutate <list.json|->` says whether each listed mutant's named tests fail. An entry is `{ label?, file, find, replace, tests: [files], name? }`: paths are relative to the repository's top level, `label` defaults to `file`, and `name` is Vitest's test name pattern.
  - A bad argument, a list that can't be read or isn't a non-empty array, or a bad entry prints the reason and the usage on stderr and exits 2 before anything runs. Bad is a field of the wrong type, an empty `find` or one equal to `replace`, no tests, or a `file` or test that starts with `-`, is absolute, has a `..`, `.git` or `node_modules` part, or is not a file inside the copy.
  - Everything runs in a scratch copy: a clone sharing the repository's objects, without its remote and without a checkout, holding the files that are tracked or untracked and not ignored, as the working tree has them, all of them staged. Each `node_modules` of the root and of a directory with a `package.json` is made again as a directory of links to the worktree's packages, without dot entries other than `.bin` and `.bun`, so no cache is written into the worktree; except that a relative link to a directory of the repository outside `node_modules` stays relative, so a workspace package is the copy's. Ignored files are absent. The copy is removed on every exit, SIGINT and SIGTERM included.
  - Exactly the named test files run, not others whose paths hold theirs, and only their tests count. A file runs in the nearest directory above it that has a `package.json`, with the Vitest installed there or above, one process per such directory. Each run holds its own test lock slot (GUARD-036) and is ended after `--timeout` seconds (default 120).
  - Every run starts from a pristine copy: what an earlier one wrote, changed or removed is undone.
  - First each distinct run of the entries whose `find` occurs once is made unmutated. A failure, a time-out or a named file that is not run or has no passing test prints a `BASELINE` line with its log and exits 1 with no mutant run. With `--changed`, a file without a passing test is accepted beside one that has some.
  - Then each mutant in turn replaces its `find` and runs. A mutated JavaScript, TypeScript, JSON, YAML (`.yml`, `.yaml`) or shell file is first parsed. A shell file is one whose first line is a `#!` naming `sh` or `bash`, which then reads it with `-n`, or a `.sh` or `.bash` file without a `#!` line, which `bash -n` reads. The shell is started apart from `run`: a static analysis that sees a shell and git's `-c` reach one call takes git's arguments for shell commands. Shell inside a YAML file is only text to the parser. The `sh` of macOS misses most errors inside `$(…)`, so such a mutant can count as `killed`. It prints one of:
    - `NOT APPLIED`, with the count, when `find` does not occur exactly once;
    - `killed`, with up to three names of failing tests, or saying that a run timed out, or that a file failed outside its tests, with the error: Vitest reports the file as failed, at least one of its tests passed, none failed or is unfinished, and the run has no unhandled error. A failing `afterAll` does this, and so does a `describe` that lost its tests or whose `beforeAll` fails;
    - `ERROR`, when the mutated file does not parse (no test runs), a run fails in another way (a missing module, an unhandled error, a worker that died, a `beforeAll` that fails before any test passed) or no test passes or fails;
    - `UNCHECKED`, in place of `killed`, for other files, ones that do not parse unmutated, and shell files when the shell can't be started;
    - `SURVIVED`, otherwise, with the log.
  - The last line counts each outcome and names the directory of the runs' logs, which is kept. The exit code is 0 only when every mutant was killed, and 1 otherwise.
  - `--changed` builds the list instead ([GUARD-052](#guard-052-mutate---changed)).

### GUARD-052: mutate --changed

- **[GUARD-052]** `wf mutate --changed [files…] [--base ref] [--max n] [--dry-run] [--timeout seconds]` builds the list that [GUARD-039](#guard-039-mutate) runs. The lines are those the working tree, untracked files included, adds to the merge base of `HEAD` and `ref` (default the first of `refs/remotes/origin/HEAD`, `refs/remotes/origin/main` and `refs/heads/main` that exists), in JavaScript and TypeScript files other than declarations, tests, `*.config.*`, files under a `test`, `tests`, `e2e`, `__tests__`, `fixtures`, `docs`, `gen` or `dist` directory, and the root's `guard-git/`.
  - `files` limits the list to those files. One that is not a file of the working tree, or whose lines are not read (a test, a file of another kind, one with no added lines), prints its name and the usage on stderr and exits 2 before anything runs.
  - A line gives at most one mutation of each kind: negate the condition of an `if` closed on the line; drop a line that is only `if (…) return …;`; swap a spaced `<` with `<=`, or `>` with `>=`; drop the last argument of the first call with two or more.
  - A mutant's tests are the `*.test.*` and `*.spec.*` files outside `e2e/` that import its file directly or through other files, by relative specifiers and the repository's package names; type-only imports don't count.
  - A file with mutations that no test imports is reported as `NO TESTS` with their number, and exits 1. The list is cut to `--max` entries (default 20); the number left out is reported, and exits 1. With no mutant to run it says that nothing was checked.
  - `--dry-run` prints the list as JSON that `wf mutate -` reads, each `find` widened by neighbouring lines until it occurs once, and runs nothing. It exits 0, with the files no test imports and the number left out on stderr.
  - It does not try: other mutations; a condition or call that spans lines; strings, comments and regular expressions that it cannot tell on one line; `.svelte` files; path aliases; tests that reach a module only by starting a process or reading it. A mutant may only break the types, which Vitest does not check.

### GUARD-040: commit

- **[GUARD-040]** `wf commit` commits named paths on a branch, unsigned, with the git hooks on: `wf commit -F <message file|-> <paths…>`, or `wf commit --fixup <sha> <paths…>`. Exactly one of `-F` and `--fixup` and at least one path, or the usage and exit 2. A refusal or a failed step prints one `refused:` line and exits 1.
  - Before anything changes it refuses: a detached HEAD, the branch `main`, a merge in progress, a path (taken literally) that neither exists nor is a deleted file of HEAD, and anything staged outside the paths.
  - It stages the paths, deletions included, and refuses when they hold no change. It runs the host's `scripts/repo-guard.mjs --staged` as the pre-commit hook does, and prints `guard: ok`, or `guard: skipped` when the host has none. It commits with `commit.gpgsign=false`. When a step up to and including the commit fails, the index is put back as it was. SIGINT, SIGTERM or SIGHUP in these steps is held until the running one ends: nothing is committed after it, the index is put back unless the commit was made, and the signal is raised again. SIGKILL can leave the paths staged. A commit counts as made only when HEAD reads differently: a failed read is tried 3 times, and then the index is left as it is, which it says.
  - A fixup target must be a commit in `origin/main..HEAD` whose subject does not start with `fixup!`, `squash!` or `amend!`, and no merge may be reachable from HEAD and not from the target's parents: a target that is a merge or lies below one, such as a subtree merge, is refused. Other unstaged changes and untracked files may stay: they are neither committed nor touched.
  - After the fixup commit it autosquashes onto the target's parent, never further back, so no merge is rewritten. The rebase runs in a temporary detached worktree, so this worktree's files and index are not written, and that worktree is removed on every exit, signals included (SIGKILL excepted). When the rebased HEAD has the fixup commit's tree, the branch is moved to it with one `git update-ref` that expects the fixup commit, which runs the reference-transaction hook. It exits 1 with the fixup commit left on the branch when the rebase stops (naming the conflicting files), the trees differ, or the branch cannot be moved. After moving the branch it prints the commits of `origin/main..HEAD` and the status.
  - Output is a line per step, with the last lines of a failed step and the path of a log of the commands' whole output; after the commit line, the committed files, at most 20, then a count of the rest.

### GUARD-041: wt

- **[GUARD-041]** `wf wt` creates, shows and removes worktrees across the workspace's repositories: `wf wt status [slug] [--prs]`, `wf wt new <slug> [repos…]`, `wf wt rm <slug> [repos…] [--discard-ignored] [--discard-commits]`. A slug is a letter or digit followed by letters, digits, `.`, `_` or `-`. Bad arguments print the usage and exit 2.
  - The workspace is the directory holding the main checkout of the current repository (the parent of `git rev-parse --git-common-dir`), also from a linked worktree. Its repositories are its directories with a `.git` directory; `repos` names some of them (default: all), and an unknown name exits 1. A repository's worktree for a slug is `<workspace>/worktrees/<repo>-<slug>`.
  - `status` prints a line for each repository's checkout and worktrees, or only the slug's worktrees: directory, branch or `detached`, head, commits ahead of and behind `origin/main` as last fetched, changed files (untracked ones included) and unsigned commits (those of `origin/main..HEAD` without a signature header). `--prs` adds each open pull request (with a slug, the one from that branch) with its checks counted as ok, failed or pending; when `gh` fails it says so and exits 1.
  - `new` fetches `origin` in every repository first. When one has no `origin/main`, has the worktree's directory, or has a branch that is `<slug>` or lies under `<slug>/` in any letter case, it creates nothing in any. Else each gets a worktree on a new branch `<slug>` at `origin/main`, without an upstream, and `bun install --frozen-lockfile` when it has a `package.json`. A failure is reported, the other repositories continue, and it exits 1.
    - `scripts/setup-claude.sh` is never run: it writes `core.hooksPath` to the git config all worktrees share and installs tools and plugins for the user. Where the script exists, the output says that `core.hooksPath` is already `guard-git/githooks`, or prints the command that runs it.
  - `rm` takes, without `repos`, the repositories that have the slug's worktree; none at all exits 1. It checks every one before removing anything, and removes nothing when any is refused: there is no linked worktree of that repository at the path (a main checkout or a clone is none), it is locked, the command runs inside it, `git fetch origin` fails, its HEAD is not in `origin/main` (unless `--discard-commits` is given), or it has uncommitted or untracked files.
  - It also refuses, with or without the options, what may be the only copy of work:
    - an operation in progress: a rebase, `git am`, merge, cherry-pick, revert, bisect, notes merge or sequencer state;
    - an index entry marked skip-worktree or assume-unchanged (so any sparse checkout), which hides changes from `status`;
    - a `.git` file or directory below its root and outside `node_modules` (a nested repository, worktree or initialized submodule), files in the directory of a submodule without one, or submodule repositories in its git directory;
    - refs of its own, under `refs/worktree/` or `refs/rewritten/`.
  - It refuses ignored files unless `--discard-ignored` is given. Exempt are those under a directory `node_modules`, `dist`, `build`, `.svelte-kit`, `.cache`, `coverage`, `test-results`, `playwright-report`, `__pycache__`, `_site` or `_out` that sits beside a tracked `package.json`; nothing under a directory `raw` is. The first 20 others are listed and the rest counted, both when refusing and when the option deletes them, and the log names them all.
  - The refusal for a HEAD that is not in `origin/main` lists the commits of `origin/main..HEAD`, the first 20 and then a count, and names `--discard-commits`. With that option they don't stop the removal, which is for scratch worktrees whose work reached `main` as other commits. They are listed the same way, with their full hashes, and the log names them all: `git branch <name> <hash>` brings one back until git prunes it, which any `git gc` may do to a commit made over 2 weeks before. Without an `origin/main` to compare with it still refuses.
    - Only listed commits are given up. When HEAD is no longer the listed commit just before the worktree would be removed, the worktree stays; when the branch isn't just before it would be deleted, the branch stays. Either is reported and exits 1.
  - It removes each worktree with `git worktree remove` and deletes its local branch (never `main`, in any letter case), with `git branch -D` when commits listed for `--discard-commits` are on it, else with `git branch -d`, after setting the branch's upstream to `origin/main`, the branch `-d` then compares with. It never forces `git worktree remove` and never deletes a remote branch.
  - Not checked: commits that only a reflog of the worktree or of the deleted branch still names (amended, rebased away, or left from a detached HEAD), the worktree's own config (`config.worktree`), which goes with it, and repositories under `node_modules` or bare ones under an exempt directory. Stashes belong to the repository and are kept.

### GUARD-042: ship

- **[GUARD-042]** `wf ship <description.md> --title <t> [--dry-run]` signs the branch, checks it, pushes it and opens its pull request. It is run once the maintainer has approved the description. Exit 2 and the usage for any other arguments; exit 1 and one `ship:` message when a step fails or refuses.
  - It refuses, before changing anything: a detached HEAD, the branch `main`, a working tree with changes or untracked files, and a description whose last `Extended merge description` heading is not followed by exactly one fenced code block. Only HTML comments and, after the block, attribution lines (`🤖 `, `Generated with `, `Co-Authored-By: `) may stand beside it. The block's first line is not empty and has no final period, it holds at most 200 words, and no line continues another: a line after a non-blank line is a list item, a trailer or an issue reference.
  - It fetches `origin` and refuses a commit of `origin/main..HEAD` without a good signature (`G` in `%G?`) that is not above the newest merge commit there, since no rebase crosses a merge. It then requires HEAD to contain `refs/remotes/origin/main`, named in full in what it prints too, and to be ahead of it. When behind, it prints the commands that update the branch: `git rebase refs/remotes/origin/main`; for a branch that has a merge commit, `git merge -S refs/remotes/origin/main`, preceded by the signing rebase when a commit above the newest merge is not signed.
  - Every requirement whose definition `origin/main...HEAD` adds, removes or changes must be named by its full ID in the description, and the missing ones are listed. A definition is the bullet and what is indented under it, outside code fences; moving it is no change. The specs are the Markdown files at the path the committed `package.json` script `spec:check` gives as `--specs`, `docs/specs` without one.
  - `--dry-run` then runs the guard and the push check and stops: it fetches, but signs, pushes and opens nothing, and refuses whatever a real run would refuse, a signing rewrite of commits the remote branch holds included. Only a failure of signing or pushing itself shows in a real run alone.
  - Signing: the base is the newest merge commit in `origin/main..HEAD`, or `origin/main`. From the oldest commit above the base without a good signature, `git rebase --force-rebase --gpg-sign` signs that commit and those after it; signed commits below it keep their IDs. A failed rebase is aborted. SIGINT, SIGTERM or SIGHUP while signing aborts it, leaving the branch as it was, and is raised again. The tree must be unchanged, and every commit of `origin/main..HEAD` must then be signed.
  - Guard: the host's `scripts/repo-guard.mjs` runs with `--commits <base>..<head>`, full commit IDs, and with no arguments, with no `.env`, Bun config or `tsconfig` loaded. Without the script the line says the guard is skipped.
  - Push: without force, to the branch of the same name on `origin`. When that branch has commits HEAD does not contain, it stops and prints `git push --force-with-lease=refs/heads/<branch>:<sha> origin refs/heads/<branch>` for the maintainer. While `--dry-run` has commits left to sign, it says that a real run signs them first instead of printing the command.
  - Pull request: when one from this repository is open for the branch, it prints its URL and the `gh pr edit` command that sets the title and description; otherwise it opens one against `main` and prints its URL.
  - One line is printed per step. A failed signing, guard or push also shows its last lines and the path of its whole output. Text from git, GitHub and files is escaped (GUARD-003).

### GUARD-043: land

- **[GUARD-043]** `wf land <pr> [--timeout <minutes>] [--interval <seconds>]` checks that a pull request may be merged and prints the command that merges it. It never merges. Exit 2 and the usage for any other arguments; exit 1 and one `land:` message when a check fails or cannot be made.
  - The pull request is open, not a draft and based on `main`.
  - It reads the pull request's checks every `--interval` seconds (15) for at most `--timeout` minutes (30), until there is at least one, none is pending and every check that the rules of `main` require is among them. A failed or cancelled check fails at once; a timeout names the pending and missing checks. Both options are positive numbers, `--timeout` a finite one, and each GitHub call has a time limit.
  - The head must not have moved meanwhile.
  - CodeQL reports 0 open alerts for `refs/pull/<pr>/merge`. A query that fails or returns no list is a failure.
  - The head is not behind `main`, and GitHub verifies the signature of every commit of the pull request. A list shorter than the pull request's commit count is a failure.
  - On the pull request's branch of this repository, the local HEAD equals the pull request's head; elsewhere the line says it was not compared.
  - The pull request's body holds a merge description as GUARD-042 requires. When GitHub reports the author as Dependabot (`app/dependabot`), none is required: the pull request's title is the subject and the body file is empty. The subject holds no control or format character.
  - It writes the merge description after the first line to a file that stays, and prints the subject and, for the maintainer, `gh pr merge <pr> -R <repo> --merge --match-head-commit <sha> --subject "<first line> (#<pr>)" --body-file <file>`, each argument quoted for a POSIX shell.

### GUARD-044: ci-fail

- **[GUARD-044]** `wf ci-fail <pr|run id> [--pr|--run]` prints the failing lines of the failed jobs. A number of up to 7 digits is a pull request and a longer one a workflow run; `--pr` and `--run` say which. Exit 2 and the usage for any other arguments; exit 1 when a query or a job's log cannot be read, when a job or check was cancelled, or when a run has no job and did not conclude in success; 0 otherwise.
  - The failed jobs of a run are those that failed, timed out or failed to start; of a pull request, those of its failed checks. A check that is no workflow job is printed with its link. Cancelled jobs or checks, and those still pending, are counted. For a run without jobs it prints the run's conclusion.
  - Each job gets a heading, the lines of its failed steps' log (the whole log when that is empty) that report a failure, without the job and step columns, timestamps and ANSI codes (also written as `^[`), leaving out the lines of the step's script and of passing tests, and the path of a file that stays, holding the log.
  - At most 40 lines of 300 characters are shown per job, and the rest counted. When no line reports a failure, or only exit lines do (the runner's `Process completed with exit code`, Bun's `error: script "<name>" exited with code`), the last 15 are shown.
  - Names and lines are escaped (GUARD-003).

### GUARD-045: showing requirements

- **[GUARD-045]** `wf show <ID>... [--tests] [--sibling <repo>=<dir>]...` prints requirements and rulings by ID, read as GUARD-011 to GUARD-014 read them. `wf/show.mjs` exports `usage` and `run(args, { root, out, err })`, which returns the exit status and writes through `out` and `err`.
  - **Repositories:** `root` and each `--sibling` directory. In each, the definition files are those of `docs/specs` (else `docs/spec.md`) and `guard-git/docs/spec.md`. The first definition of an ID wins, `root` first. A `RULING-NNN` is read from GUARD-013's log.
  - **Output**, per ID in the order given: `<file>:<line>: <ID>, <n> words`, then the requirement's or entry's whole text without trailing blank lines, then a blank line. `<file>` is relative to `root`, quoted through `escapeForLog` when it holds a character that needs it.
  - **`--tests`:** after the text, `tests:` and one `<file>:<line>` per line of a test file (GUARD-011) that cites `[<ID>]`, or for a ruling names it, in the repositories and their `guard-git` subtrees; `none` when there is none.
  - **Exit status:** 0; 1 when an ID is unknown, each one printed as `wf show: unknown ID <ID>` through `err` and the others shown; 2 for a usage error (no ID, an unknown option, a `--sibling` without `<repo>=<dir>`), which prints `usage`.

### GUARD-046: process time limits

- **[GUARD-046]** A test file that starts processes sets a 30 s limit with `vi.setConfig({ testTimeout: 30_000 });` at the start of a line, because a child process on a loaded machine can outlast Vitest's 5 s default.
  - A file starts processes when it, or a file it reaches through relative imports (followed transitively), imports `child_process` (with or without `node:`; statically, with `import()` or with `require()`) or names `Bun.spawn`, `Bun.spawnSync` or `Bun.$`.
  - `test/time-limits.test.ts` checks every `*.test.ts` under `test/`, in time linear in the size of the files it reads. It reads text, so a spelling in a comment or string counts; a test file that only spells one is exempt by name, with the reason.

### GUARD-048: the source tokenizer

- **[GUARD-048]** `source.mjs` tokenizes JavaScript and TypeScript source for static scans, in one left-to-right pass, so that no comment, string, template or regex literal is read as code.
  - `lex(source)` returns `stripped` and `masked`, each the length of the source in UTF-16 code units with every `\n` and `\r` where it was, so an offset means the same in all three. In `stripped`, line and block comments are spaces. In `masked`, so are comments and the contents of strings, template text and regex literals; their delimiters, and the code inside `${…}`, stay.
  - A string ends at its quote or at the end of its line. A block comment or template left open runs to the end of the source.
  - A `/` opens a regex literal at the start of the source, after `...`, after a `/` that divides (not one that closes a regex), after one of `(,=:[&|?{};+-*%<>~^#` (the `#` of a hashbang; not after `++` or `--`), after `return`, `typeof`, `case`, `in`, `of`, `delete`, `void`, `throw`, `new`, `else`, `do`, `instanceof`, `yield`, `await`, `default`, `break`, `continue` or `debugger`, and after the `)` that closes the parenthesis of an `if`, `while`, `for`, `for await` or `with` statement. A property so named (after `.` or `#`, but not `...`) is no keyword, nor is the end of a longer name, non-ASCII letters included. A `/` after a `!` opens one when a line break comes before the `!`; else it is read as if the `!` weren't there, so a non-null assertion's `!` changes nothing. Any other `/` divides. A regex not closed on its line is a plain `/`.
  - **Limit:** a regex on the line after a labelled `break` or `continue` without a `;` is read as a division.
  - `callArgs(lexed, open)` returns the arguments of the call whose `(` is at `open`, split at its top-level commas, each as `text` (from `stripped`) and `masked`, both trimmed, and `start`, the offset where they begin. A blank argument is left out. An unbalanced call takes the rest of the source.
  - `splitTop(text)` returns the `[start, end)` ranges of the parts of a masked text between the commas outside its brackets.

### GUARD-049: name resolution

- **[GUARD-049]** `scope.mjs` answers which declaration of a name a use at a given offset sees, by JavaScript's scoping, over `lex`'s output (GUARD-048).
  - `closing(masked, open)`: the offset after the bracket closing the one at `open`, else the text's length.
  - `expressionEnd(masked, start)`: the offset of the first `;`, `,`, unopened closing bracket or line break ending the statement, or the text's length. Brackets, type lists, templates and function and class heads are passed whole. A line break ends no expression after an operator or a word taking a value (`typeof`, `as`), nor before what only continues one. After a value, a `/` divides.
  - `arrowEnd(lexed, from)`: the end of the arrow function body after the `=>` ending at `from`: its block, or its expression up to the `:` of a conditional around it.
  - `statementEnd(lexed, from)`: the end, past its `;`, of the statement at or after `from`, one that can be a body, not a declaration: a block, an expression with its commas, or a control statement with its clauses.
  - `functionHead(masked, close)`: for a parameter list closing just before `close`, `type`, the range of its return type from the `:` (empty, at what follows the parameters, when it has none), and `body`, the offset after its `=>` or of its `{`; `undefined` when no body follows. A `return`, `throw`, `try`, `do`, `yield`, `let`, `const`, `var`, `class` or `function` after the `:` is a `case`'s statement, not a type.
  - `initializerStart(masked, from)`: where the initializer of a name declared just before `from` starts, past an optional type and the `=`, at any distance, or `undefined`.
  - `resolve(lexed, name, at)`: of the declarations of `name` whose scope holds `at`, the innermost; `undefined` when none does or two share that scope. It returns its `kind` (`const`, `let`, `var`, `parameter`, `import`, or `declaration` for a function or class), its `scope` as `[start, end)` and, for `const`, `let` or `var` directly before the name with a value, its `init` text.
    - `const`, `let`, functions and classes are scoped to their block or `for` statement, `var` to its function or class's `static` block, an import to the file, and a parameter to its parameter list and body. The words declaring a name may be any distance apart.
    - A declaration list goes on after an initializer's `,`, on any line, and ends at a line break that ends the statement.
    - An import declares its default name, its `* as` name and the names in its braces, only `a` in `x as a`. The `type`, `source` or `defer` before them, its attributes, `import.meta`, `import(…)` and `export { … }` declare nothing.
    - A destructuring pattern declares the names it binds, at any depth, and a rest element's: not a key (a name, string, number or computed key) or a default value.
    - A comma inside type arguments or type parameters ends no declarator, parameter or pattern element, so `T` in `const m: Map<string, T>` is not a declaration, nor is a return type before `=>`.
    - A property after `.` is no declaration. A name is matched whole, `$` and non-ASCII letters included, and the empty name has none.
  - **Limit:** `a < b, c > [d]` is read as type arguments. Without `;`, a type after `as` may run over the next line. From the `b` of `c ? a = b : d`, `expressionEnd` passes the `:`.
  - **Limit:** a name declared by `using`, `enum` or `namespace`, and a parameter after a decorator, are not declarations. A function or class expression's name is also declared in the brackets around it.
  - **Limit:** an object literal's method named `if`, `for`, `while`, `switch`, `with` or `catch` is read as that statement: its `var`s belong to the enclosing function, and only `catch`'s parameters are declarations. A call without `;` before a block on the next line is read as a function with that body.
  - **Limit:** in a class, the parameters of a method with a return type are not declarations when it has type parameters or a space after its `?` (`m?<U>(a): T {}`), or follows an untyped optional member without `;` (`n?`). Nor is `a` in `c ? (p) : (a) => (b): U => a`.
  - **Limit:** a parameter of a function type is taken for a function's, scoped to its list and what follows its `=>` (the last `a` in `(g: (a: T) => void = () => a) => {}`), unless the type is in the annotation of a `const`, `let` or `var`, in the return type of a function with a body, in a type alias after its `=`, in an interface's body, or in the annotation of a class property without a decorator, not after such an `n?`, whose name is an ASCII identifier or `#` name.

### GUARD-050: shell environment reads

- **[GUARD-050]** `shell-env.mjs` exports `shellScriptEnvReads(source)`: the names a shell script reads, sorted by code units, each once. A read is each `$NAME`, `${NAME…}`, `${#NAME}`, `${!NAME}`, name inside `(( ))` or `$(( ))` and `NAME+=`, for a name other than `_`, outside comments, single-quoted and `$'…'` text, escaped characters and the body of a here-document whose delimiter word has a quote or backslash (`<<'EOF'`, `<<"EOF"`, `<<\EOF`), unless an assignment of that name is in effect where the read occurs. The body of a here-document with an unquoted delimiter (`<<EOF`, or `<<-EOF`, which strips leading tabs) reads like double-quoted text, in which `'`, `"` and `#` are plain characters, and nothing in a here-document's body assigns.
  - An assignment counts only as a whole command (`NAME=value`, `NAME[i]=value` or `NAME+=value`, several in a row, which a comment may follow, also as the first command of a `case` arm), as such a word after `local`, `export`, `readonly`, `declare` or `typeset` (a bare name there, as in `export NAME`, assigns nothing), or as a name after `read` or `for`. Each of those words counts only where a command starts (at the start of a line, after `;`, `&`, `|` or `(`, after a reserved word such as `then` or `do` or a `{`, after a `case` pattern's `)`, or after the `NAME=value` words that start a command), so `echo read NAME` assigns nothing, and a `NAME=value` before a command word or as an argument assigns nothing. A read in an assignment's own value, as in `NAME=${NAME:-default}`, counts.
  - An assignment is in effect from its end to whichever comes first of the closing paren of the innermost `( )` or `$( )` around it, the end of its element of a pipeline of two or more commands (joined by `|` or `|&`, not `||`) and the end of a list item run with `&` (not the `&` of `&&`, `;&`, `<&`, `>&` or `&>`), since those run in a subshell, or to the end of the script if there is none (`(( ))` and `$(( ))` are not subshells, and the parens of a pattern of `case WORD in … esac`, nested or inside `$( )`, are not matched). One under `local`, or under `declare` or `typeset` without `-g`, inside a function body (`name() { … }`, `function name { … }` or `function name() { … }`) is in effect only to the end of that body.

### GUARD-051: the scanner lint rule

- **[GUARD-051]** `oxlint-scanner.mjs` is an Oxlint plugin named `guard-git` whose one rule, `scanner-agrees`, compares `lex` (GUARD-048) and `scope.mjs` (GUARD-049) with Oxlint's tokens and syntax tree and reports each place where they differ, because a static scan can miss code there without a sign. The author then writes the code another way. It imports only `scope.mjs` and `source.mjs`.
  - It checks files whose name ends in `.js`, `.jsx`, `.ts` or `.tsx`, or one of these with a `c` or `m` after the dot, and tokenizes each once. It ignores any other file Oxlint parses, such as a Svelte component.
  - It reports an end that the scanner puts too early or too late, and says which. White space, comments and the parentheses around a value make no difference, nor does the `;` that ends a loop body:
    - the value of a `const`, `let` or `var` declaration, of an object literal's property and of an assignment (`=`, `+=` and the like), against `expressionEnd`;
    - the body of an arrow function, with or without braces, against `arrowEnd`;
    - the body of a `for` statement without braces, against `statementEnd`.
  - It compares every token with `masked`, which must hold a string (a quoted JSX attribute value too), a regular expression or a piece of template text as its delimiters with only white space between them, and any other token unchanged. Consecutive tokens that differ get one report, at the first of them.
  - This repository's `.oxlintrc.json` loads the plugin through `jsPlugins` and sets the rule to `error`. JS plugins are alpha in Oxlint, so a test runs that config with the installed Oxlint on code the scanner misreads (`a < b, c > [d]`, whose `< b, c >` it takes for type arguments) and expects the report.
  - **Limit:** it doesn't check the default values of parameters and patterns, the values of class fields and enum members, or the text between JSX tags; it does check the code after that text. Nor does it compare the declaration `resolve` finds with the one JavaScript's scoping gives.
