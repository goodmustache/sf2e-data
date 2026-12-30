# guard-git

guard-git is the Claude Code hook that stops a Bash command from committing a source PDF or `raw/` output, or from turning off the git hooks that refuse them. It ships with the git hooks that refuse such a commit and the shared helpers a host's own repo-guard script uses: `forbidden(path)`, the rule for which paths are refused, and `escapeForLog` and `errorForLog`, which quote a value for one log line.

It also ships the spec tooling its hosts share: `spec-check.mjs`, the spec check; the `spec-gap-audit` skill; the six workflow agents (`corpus-runner`, `fix-wave`, `implementer`, `reviewer`, `rules-reviewer`, `task-reviewer`); and `wf.mjs`, the workflow commands.

It also ships the source scanners its hosts' static code checks share, which import nothing: `source.mjs`, a tokenizer that keeps comments and literals from being read as code (GUARD-048); `scope.mjs`, which answers what declaration of a name a use sees (GUARD-049); and `shell-env.mjs`, the environment variables a shell script reads (GUARD-050). Each has a `.d.mts` with its types. `oxlint-scanner.mjs` is an Oxlint plugin whose rule, `guard-git/scanner-agrees`, reports code that the tokenizer or `scope.mjs` misreads (GUARD-051).

It is added to a host repository with `git subtree` at the fixed prefix `guard-git/` at the host's top level, so one copy is fixed, tested and tagged here and pulled into each host. The behaviour is specified in `docs/spec.md`, and its tests in `test/` cite the requirement IDs there.

## Host contract

The host provides:

- `scripts/repo-guard.mjs`, accepting `--staged` and `--commits <rev-args>`. The githooks run it, and it imports `forbidden` from `../guard-git/forbidden.mjs`. `--staged` reads `GIT_DIR`, `GIT_WORK_TREE` and `GIT_INDEX_FILE`, prints paths escaped and fails when git fails.
- `scripts/cli.mjs`, which re-exports `escapeForLog` and `errorForLog` from `../guard-git/log.mjs`.
- `scripts/setup-claude.sh`, which sets `core.hooksPath` to `guard-git/githooks`.
- `.claude/settings.json`, whose PreToolUse command runs `guard-git/guard-git.mjs`, and whose `ask` permission list holds `Bash(bun run wf ship*)`, `Bash(bun wf ship*)` and `Bash(bun guard-git/wf.mjs ship*)`, so `wf ship`, which pushes, asks first.
- `docs/specs/*.md` (or the spec file the host names), its living specs: requirements are bullets that start with `**[ID]**`, and tests cite them as `[ID]`.
- a `package.json` script `spec:check` that runs `bun guard-git/spec-check.mjs`, with the host's options, such as `--refs`. The skill runs it as `bun run spec:check`.
- a `package.json` script `wf`, `"wf": "bun guard-git/wf.mjs"`, the workflow commands.
- a `bunfig.toml` whose `[fmt].ignorePatterns` names `guard-git/`, so `bun fmt` leaves the subtree as released.
- committed symbolic links, so the skill and agents load under their own names with no install step:

  | Link                               | Target                                     |
  | ---------------------------------- | ------------------------------------------ |
  | `.claude/skills/spec-gap-audit`    | `../../guard-git/skills/spec-gap-audit`    |
  | `.claude/agents/corpus-runner.md`  | `../../guard-git/agents/corpus-runner.md`  |
  | `.claude/agents/fix-wave.md`       | `../../guard-git/agents/fix-wave.md`       |
  | `.claude/agents/implementer.md`    | `../../guard-git/agents/implementer.md`    |
  | `.claude/agents/reviewer.md`       | `../../guard-git/agents/reviewer.md`       |
  | `.claude/agents/rules-reviewer.md` | `../../guard-git/agents/rules-reviewer.md` |
  | `.claude/agents/task-reviewer.md`  | `../../guard-git/agents/task-reviewer.md`  |

## Commands

`bun run wf <command>` in a host; `bun run wf <command> --help` prints a command's usage. Paths given to a command are relative to the repository's top level, wherever it is run.

- `wf gate [--no-test]`: the checks, the guard and the suite; one line per step, output only for failures, true exit code.
- `wf t [files…] [-t name]`: a quiet test run under the machine-wide lock; prints failures, counts and the log path.
- `wf show <ID…> [--tests]`: the text, location and word count of a requirement or ruling, and the tests citing it.
- `wf mutate <list|--changed [files…]>`: applies each mutant in a scratch copy and runs the named tests; prints killed, SURVIVED or NOT APPLIED. `--changed` builds the list from the lines the branch adds, in all changed files or the named ones, and fails when `--max` leaves mutants out.
- `wf commit (-F msg | --fixup sha) paths…`: checks the paths, runs the guard, commits unsigned and autosquashes; aborts cleanly on a conflict and says whether the tree changed. A fixup leaves other modified files alone. It never rebases across a subtree merge: it refuses a fixup target at or below the newest one.
- `wf ship <description.md> --title <t> [--dry-run]`: checks that the changed requirement IDs are listed, signs, verifies `%G?`, runs the guard, pushes and opens the pull request.
- `wf land <pr>`: waits for CI, requires no CodeQL alert and an up-to-date signed branch, writes the body file and prints the exact `gh pr merge` command (`--match-head-commit`, `--body-file`); it never merges.
- `wf ci-fail <pr|run>`: the failing lines of failed jobs.
- `wf wt new|status|rm <slug>`: worktrees across the repositories: set up, state, and removal only when merged and clean. `rm` lists ignored files other than `node_modules` and build output (review ledgers, `raw/`) and refuses without `--discard-ignored`. For a scratch worktree whose work reached `main` as other commits, `--discard-commits` lists the commits not in `main` and removes it.

## Adding and pulling

A release is a lightweight tag `vX.Y.Z` on the merge commit that set `version` in `package.json`: `git -c tag.gpgSign=false tag vX.Y.Z <merge commit>`, then `git push origin vX.Y.Z`.

The maintainer adds the subtree once and pulls each release by hand, with a tag `vX.Y.Z`:

```sh
git subtree add -S --prefix guard-git --squash https://github.com/goodmustache/guard-git vX.Y.Z
git subtree pull -S --prefix guard-git --squash https://github.com/goodmustache/guard-git vX.Y.Z
```

`-S` signs both the squash commit and the merge. `commit.gpgsign` alone leaves the squash commit unsigned, and a host whose `main` requires signed commits then refuses the branch. Before pushing, check that `git log --format='%G?' origin/main..HEAD` prints only `G`.

The maintainer commits the result by hand, because guard-git refuses to commit while `guard-git/` differs from `HEAD`. A pull goes in its own pull request, with the host spec changes it needs.

## Drift check

The host checks that its `guard-git/` is the tree of a tag it pulled. The check belongs to the host, not to this repository: it compares `HEAD:guard-git` with the tree of the commit its latest `git subtree` commit (the one whose message has `git-subtree-dir: guard-git`) names in its `git-subtree-split:` trailer, and requires that commit to be reachable from a `v*` tag here. It catches a local edit or a pull from an untagged commit, and fails if the trailers are missing or github.com can't be reached.

## Installing dependencies

Never run `bun install` inside a host's `guard-git/` subtree: `node_modules/` there would count as a change to it. Run it only in a clone of this repository.

## Migrating a host

A host that had its own copies replaces them with the subtree:

- `.githooks/` is removed; `core.hooksPath` is `guard-git/githooks`.
- `.claude/hooks/guard-git.mjs` is removed; the PreToolUse command in `.claude/settings.json` runs `guard-git/guard-git.mjs`.
- `scripts/spec-check.mjs` and `.claude/skills/spec-gap-audit/` are removed; the symbolic links in the host contract take their place.
- `spec:check` in `package.json` runs `bun guard-git/spec-check.mjs` with the host's options, and `.claude/settings.json` allow entries that named the old script name the new one.

## Migrating to v0.2.0

A host on an earlier release removes:

- the `Stop` block in `.claude/settings.json` that runs `guard-git/stop-spec-check.mjs`;
- the symbolic link `.claude/agents/spec-auditor.md`, and its `Edit(.claude/agents/spec-auditor.md)` entry under `ask`.

It adds:

- the `package.json` script `"wf": "bun guard-git/wf.mjs"`;
- `Bash(bun run wf ship*)`, `Bash(bun wf ship*)` and `Bash(bun guard-git/wf.mjs ship*)` under `ask` in `.claude/settings.json`.

In the same pull request as the subtree pull, it also:

- removes every reference to `GUARD-015`, the requirement for the spec audit the `Stop` hook ran, which `spec-check` now reports as not defined;
- updates the tests and docs that expect the `Stop` hook, the `spec-auditor` agent or an exact `ask` list;
- fixes what `spec-check` now reports as an ERROR: a requirement over 800 words (GUARD-014, also in docs that call it a warning), a test header naming an ID that no test in the file cites (GUARD-011), and a requirement and the ruling it cites that don't name each other (GUARD-013).

## Migrating to v0.3.0

A host with its own copies of the source scanners may delete them and import the shipped modules by relative path, as `../../guard-git/source.mjs` from `test/helpers/`:

- the tokenizer helper (`source.ts`): `guard-git/source.mjs`;
- the name-resolution helper (`scope.ts`): `guard-git/scope.mjs`;
- the shell-read helper (`shell-env.ts`): `guard-git/shell-env.mjs`.

The tokenizer's own tests (`source.test.ts`) and the table of shell sources go with them. A test that reads the host's own `scripts/*.sh` stays. Requirements that stated the shell-read rules refer to GUARD-050.

## Migrating to v0.4.0

A host turns on the lint rule that reports code the source scanners misread, in its `.oxlintrc.json`:

```json
{
  "jsPlugins": ["./guard-git/oxlint-scanner.mjs"],
  "rules": { "guard-git/scanner-agrees": "error" }
}
```

The plugin loads although `ignorePatterns` names `guard-git/`. JS plugins are alpha in Oxlint, so the host also adds a test that lints a file with its real config and expects the rule's report, as `test/oxlint-scanner.test.ts` does here. The scanner misreads this one, which the rule reports as an arrow function body that ends too late:

```ts
export const f = [(a: number) => a < b, c > [d]];
```

Where the rule reports a host's code, write that code another way, such as with the comparison in a `const` of its own. Parentheses around it don't help: `bun fmt` removes them.

In the same pull request, the host updates what covers its lint config:

- a test that copies `.oxlintrc.json` to another directory also links `guard-git/` there, or Oxlint can't load the config;
- tests that pin `jsPlugins` or the list of rules;
- the requirement that describes its lint.
