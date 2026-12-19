# guard-git

guard-git is the Claude Code hook that stops a Bash command from committing a source PDF or `raw/` output, or from turning off the git hooks that refuse them. It ships with the git hooks that refuse such a commit and the shared helpers a host's own repo-guard script uses: `forbidden(path)`, the rule for which paths are refused, and `escapeForLog` and `errorForLog`, which quote a value for one log line.

It also ships the spec tooling its hosts share: `spec-check.mjs`, the spec check; `stop-spec-check.mjs`, the Stop hook that reports a failing check; the `spec-gap-audit` skill and `spec-auditor` agent; and the six workflow agents (`corpus-runner`, `fix-wave`, `implementer`, `reviewer`, `rules-reviewer`, `task-reviewer`).

It is added to a host repository with `git subtree` at the fixed prefix `guard-git/` at the host's top level, so one copy is fixed, tested and tagged here and pulled into each host. The behaviour is specified in `docs/spec.md`, and its tests in `test/` cite the requirement IDs there.

## Host contract

The host provides:

- `scripts/repo-guard.mjs`, accepting `--staged` and `--commits <rev-args>`. The githooks run it, and it imports `forbidden` from `../guard-git/forbidden.mjs`. `--staged` reads `GIT_DIR`, `GIT_WORK_TREE` and `GIT_INDEX_FILE`, prints paths escaped and fails when git fails.
- `scripts/cli.mjs`, which re-exports `escapeForLog` and `errorForLog` from `../guard-git/log.mjs`.
- `scripts/setup-claude.sh`, which sets `core.hooksPath` to `guard-git/githooks`.
- `.claude/settings.json`, whose PreToolUse command runs `guard-git/guard-git.mjs`, and whose Stop command runs `"${CLAUDE_PROJECT_DIR}/guard-git/stop-spec-check.mjs"` behind the host's hardened Bun prefix (`BUN_OPTIONS`, `BUN_INSPECT`, `BUN_INSPECT_PRELOAD` and `BUN_INSPECT_CONNECT_TO` unset; `--no-env-file`; an empty temporary file as `--config` and `--tsconfig-override`), followed by the options of `spec:check`, which the hook passes to the spec check.
- `docs/specs/*.md` (or the spec file the host names), its living specs: requirements are bullets that start with `**[ID]**`, and tests cite them as `[ID]`.
- a `package.json` script `spec:check` that runs `bun guard-git/spec-check.mjs`, with the host's options, such as `--refs`. The skill and agent run it as `bun run spec:check`. The Stop command repeats the same options, so the hook checks what `spec:check` checks.
- a `bunfig.toml` whose `[fmt].ignorePatterns` names `guard-git/`, so `bun fmt` leaves the subtree as released.
- committed symbolic links, so the skill and agents load under their own names with no install step:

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
- `scripts/spec-check.mjs`, `.claude/hooks/stop-spec-check.mjs`, `.claude/skills/spec-gap-audit/` and `.claude/agents/spec-auditor.md` are removed; the symbolic links in the host contract take their place.
- The Stop command in `.claude/settings.json` runs `"${CLAUDE_PROJECT_DIR}/guard-git/stop-spec-check.mjs"` followed by the options of `spec:check`.
- `spec:check` in `package.json` runs `bun guard-git/spec-check.mjs` with the host's options, and `.claude/settings.json` allow entries that named the old script name the new one.
