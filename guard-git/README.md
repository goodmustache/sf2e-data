# guard-git

guard-git is the Claude Code hook that stops a Bash command from committing a source PDF or `raw/` output, or from turning off the git hooks that refuse them. It ships with the git hooks that refuse such a commit and the shared helpers a host's own repo-guard script uses: `forbidden(path)`, the rule for which paths are refused, and `escapeForLog` and `errorForLog`, which quote a value for one log line.

It is added to a host repository with `git subtree` at the fixed prefix `guard-git/` at the host's top level, so one copy is fixed, tested and tagged here and pulled into each host. The behaviour is specified in `docs/spec.md`, and its tests in `test/` cite the requirement IDs there.

## Host contract

The host provides:

- `scripts/repo-guard.mjs`, accepting `--staged` and `--commits <rev-args>`. The githooks run it, and it imports `forbidden` from `../guard-git/forbidden.mjs`. `--staged` reads `GIT_DIR`, `GIT_WORK_TREE` and `GIT_INDEX_FILE`, prints paths escaped and fails when git fails.
- `scripts/cli.mjs`, which re-exports `escapeForLog` and `errorForLog` from `../guard-git/log.mjs`.
- `scripts/setup-claude.sh`, which sets `core.hooksPath` to `guard-git/githooks`.
- `.claude/settings.json`, whose PreToolUse command runs `guard-git/guard-git.mjs`.

## Adding and pulling

The maintainer adds the subtree once and pulls each release by hand, with a tag `vX.Y.Z`:

```sh
git subtree add --prefix guard-git --squash https://github.com/goodmustache/guard-git vX.Y.Z
git subtree pull --prefix guard-git --squash https://github.com/goodmustache/guard-git vX.Y.Z
```

The maintainer commits the result by hand, because guard-git refuses to commit while `guard-git/` differs from `HEAD`. A pull goes in its own pull request, with the host spec changes it needs.

## Drift check

The host checks that its `guard-git/` is the tree of a tag it pulled. The check belongs to the host, not to this repository: it compares `HEAD:guard-git` with the tree of the commit its latest `git subtree` commit (the one whose message has `git-subtree-dir: guard-git`) names in its `git-subtree-split:` trailer, and requires that commit to be reachable from a `v*` tag here. It catches a local edit or a pull from an untagged commit, and fails if the trailers are missing or github.com can't be reached.

## Installing dependencies

Never run `bun install` inside a host's `guard-git/` subtree: `node_modules/` there would count as a change to it. Run it only in a clone of this repository.

## Migrating a host

A host that had its own copies replaces them with the subtree:

- `.githooks/` is removed; `core.hooksPath` is `guard-git/githooks`.
- `.claude/hooks/guard-git.mjs` is removed; the PreToolUse command in `.claude/settings.json` runs `guard-git/guard-git.mjs`.
