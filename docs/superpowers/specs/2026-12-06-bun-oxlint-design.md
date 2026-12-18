# Design: switch to Bun, add Oxlint (sf2e-schema, sf2e-data, telescope)

Card: goodmustache project #1, item 330374685, "Switch to Bun; Add Oxlint". Card text: "Replace node with bun: https://bun.com. Start using oxlint: https://oxc.rs/docs/guide/usage/linter - Replace existing linters that are covered by oxlint."

## Intent

The user's goals:

- faster CI and faster local loops for install, lint, test and build;
- fewer tools, by dropping Node and pnpm;
- faster and stricter linting, with Oxlint's type-aware rules.

The user chose **Approach A** (see Approaches below).

## Goals

1. **Bun replaces Node and pnpm** in all three repos. That covers:
   - running scripts, hooks and CI;
   - installing dependencies (`bun install`, `bun.lock`);
   - workspaces (telescope);
   - running the TypeScript tools directly (sf2e-data `tools/*.ts`, telescope `build-site.mjs` importing `apps/web/base-path.ts`).

   No CI job installs Node.
   - Type checking keeps TS 7's `tsc` and svelte-check. Bun's `bun check` isn't adopted in this card. The checkers stay as they are; Bun only launches them.

2. **Oxlint is the linter in all three repos.**
   - Rules: type-aware (`--type-aware`, tsgolint), with the correctness rules and the TypeScript plugin on.
   - Config: a pinned `oxlint` dev dependency and a `.oxlintrc.json` file.
   - telescope moves its engine-import ban (the ESLint `no-restricted-imports` rule backing ARCH-001) into Oxlint.
3. **telescope keeps a trimmed ESLint** that runs only what Oxlint can't cover:
   - `eslint-plugin-svelte` on `**/*.svelte` and `**/*.svelte.ts`. Oxlint can't run it, because it uses a custom parser.
   - Any rule from today's `js`/`ts` recommended sets that Oxlint lacks. ESLint applies these to the same files it applies them to today.
   - On `.svelte` files, the `js`/`ts` recommended rules that Oxlint doesn't check correctly in Svelte script blocks. For example, `no-unused-vars` can't see uses in markup. Task 0 decides which rules these are.
   - `@eslint/js` and the `typescript-eslint` rule presets go. The `typescript-eslint` parser stays, because the Svelte parser needs it to read TypeScript in `<script>` blocks.
4. **Vitest stays as the test runner**, running on Bun (`bun --bun vitest run`). Playwright and svelte-check also run on Bun.
5. **Every gate the repos have today still runs**, with the same meaning:
   - repo-guard in both modes;
   - spec-check, release:check, typecheck, test, build, e2e;
   - in sf2e-schema: buf lint, format and breaking;
   - in sf2e-data: validate, attribution and bundle.

## Non-goals

- Formatting doesn't change. Prettier stays in telescope; oxfmt is still 0.x.
- `buf lint` and `buf format` stay for `.proto` files.
- No test is ported to `bun test`, and Vitest and Playwright are not replaced.
- No release: tooling changes need no version bump.
- Items on other cards are out of scope.

## Anti-goals

These would count as failures even if CI turned green:

- dropping or weakening a gate;
- any of our scripts, hooks, tests or CI steps run on Node or install Node, apart from the two exceptions under CI below;
- the published sites (semver and delta) changing in behavior;
- editing `scripts/cli.mjs` or `scripts/repo-guard.mjs`.

## Constraints

- **Files that can't be edited.**
  - `scripts/cli.mjs` and `scripts/repo-guard.mjs` keep their contents.
  - Every caller runs them explicitly (`bun scripts/repo-guard.mjs …`), so their shebang doesn't matter.
  - `LEGAL.md` is untouched.
- **Files that need explicit approval.** These edits are part of this card, and approving this design covers them:
  - `.claude/settings.json`: hook commands go from `node` to `bun`, and the permission allowlist from `pnpm`/`node` to `bun`. The PreToolUse command blocks (exits 2) whenever guard-git doesn't exit 0, so a `bun` missing from the hook's PATH blocks the command instead of letting it through. The Stop command passes its status through: it only reports, so it fails open.
    - Package scripts are always spelled `bun run <script>`, in the allowlist, docs, skills and CI alike. Bare `bun test` and `bun build` are Bun's own test runner and bundler, not the package scripts.
    - The allowlist names each package script it allows (`Bash(bun run test)`, `Bash(bun run lint)` and so on), never `Bash(bun run *)`. Bun reads options after `run` too, so the wildcard would let a command run any file or preload (`bun run --preload x lint`, `bun run ./x.js`).
    - Every one of REPO-003's "does not allow" cases gets its Bun form, and Bun's own are added: `bun run --preload x lint`, `bun --config x run lint`, `bunx`/`bun x` and bare `bun test`.
  - `.claude/hooks/*.mjs`, in all three repos:
    - shebangs;
    - the "sh and node" wording in telescope's `guard-git.mjs` (lines 352 and 523);
    - `BUN_*` added to the variables that sf2e-schema's and sf2e-data's `guard-git.mjs` refuse (they block only `GIT_*` and `PATH` today), with tests: `BUN_OPTIONS`, `BUN_INSPECT`, `BUN_INSPECT_PRELOAD` and `BUN_INSPECT_CONNECT_TO` make Bun run other code ahead of the hooks' guard;
    - `stop-spec-check.mjs` starting its child with `--no-env-file` and the external `--config`.
  - `.githooks/*`: `node` becomes `bun`, run as `env -u BUN_OPTIONS -u BUN_INSPECT -u BUN_INSPECT_PRELOAD -u BUN_INSPECT_CONNECT_TO bun --no-env-file --config=<external> --tsconfig-override=<external> …`.
- **TS 7 toolchain.**
  - The engine packages and the `typescript7` alias keep running TS 7's native `tsc` binary. Bun only launches it.
  - Bun must install the npm alias `"typescript7": "npm:typescript@7.0.2"`.
  - svelte-check and SvelteKit stay on TS 6.
- **Dependency lifecycle scripts.** Bun blocks dependency lifecycle scripts by default. Any dependency that needs its script (Playwright, esbuild and the like) goes in `trustedDependencies`.
- **Tests that check commands.** The workflow and script tests assert exact `pnpm`/`node` strings and fake `pnpm` binaries.
  - They change together with the workflows.
  - `RELEASE-010` (the test `env`) still holds.

## Approaches

|       | Approach                                                                                                           | Trade-off                                                                                                                                        |            |
| ----- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ | ---------- |
| **A** | Bun replaces Node and pnpm everywhere. Vitest stays, running on Bun. Oxlint plus a trimmed ESLint for Svelte only. | Removes the two big tools with no test rewrite. Vitest and a small ESLint stay.                                                                  | **Chosen** |
| B     | Port everything to `bun test` and drop ESLint.                                                                     | Fewest tools, but every test is rewritten. Svelte component tests lose Vite's handling of `.svelte` files, and the Svelte template lint is lost. |            |
| C     | Bun as the package manager only.                                                                                   | Least risk, but doesn't meet "fewer tools".                                                                                                      |            |

## Design

### Runtime and package manager (each repo)

- **package.json**
  - `"packageManager": "bun@<pinned 1.4.x>"` and `"engines": { "bun": ">=<pinned>" }`; the Node engine is dropped.
  - `pnpm-lock.yaml` is replaced by `bun.lock`. `bun install` generates it by migrating `pnpm-lock.yaml`, so no resolved version changes. The migration records the `github:` schema dependency by its full commit, so that one entry is then re-resolved on its own (`bun update` on the schema package) to the short form a fresh install writes (see User decisions).
- **telescope workspace**
  - `pnpm-workspace.yaml` is replaced by `"workspaces"` in the root package.json.
  - `pnpm -r --if-present X` becomes `bun run --filter '*' X`; the builder confirms this skips packages that don't have the script.
  - `pnpm --filter P X` becomes `bun --filter P X`.
- **Install layout.** `bunfig.toml` sets `[install] linker = "isolated"`. That keeps the per-package `node_modules` that the scripts rely on:
  - `scripts/upstream.mjs` reads `packages/ruleset/node_modules/@goodmustache/sf2e-schema/package.json`;
  - the root package uses TS 6 while the packages use TS 7.
- **Upstream pin and lockfile verification (RELEASE-006, telescope and sf2e-data).** `scripts/upstream.mjs` changes in three ways:
  - It writes its override as package.json `overrides` instead of `pnpm-workspace.yaml` overrides. It still refuses outside GitHub Actions and when an override is already present.
  - It installs with `bun install` (`--frozen-lockfile` when the request equals the pin).
  - Its `pnpm-lock.yaml` parser and `assertLocked` are replaced by a `bun.lock` reader. `bun.lock` is JSON that allows trailing commas.

  The bun.lock checks keep the same guarantees:
  - the schema is listed exactly once;
  - its workspace is `packages/ruleset`;
  - its resolution is a GitHub commit of the requested repository, and that exact commit;
  - the installed `package.json` has the expected version.

  RELEASE-006's lockfile clauses are rewritten for `bun.lock`, with their messages. Also rewritten:
  - the PRIV-003 test (`tests/privacy.test.ts`);
  - `tests/helpers/lock.ts`;
  - `sf2e-data/test/helpers/workflow.ts`.

- **Environment passed to Bun builds.** `PNPM_HOME` is dropped everywhere it is passed, allowlisted or asserted. That's `scripts/build-site.mjs`, `scripts/upstream.mjs`, `tests/helpers/env-scan.ts`, `tests/env.test.ts`, `tests/site.test.ts` and any other place the sweep finds. Bun needs only `PATH` and `HOME`; `BUN_INSTALL` is passed when it is set.
- **Other pnpm call sites.**
  - `build-site.mjs` runs `bun --filter @telescope/web build`, with the failure message changed to match. RELEASE-008 and the fake `pnpm` in `tests/site.test.ts` change to match.
  - `apps/web/playwright.config.ts` runs `bun run build && bun run preview`; `playwright-config.test.ts` changes to match.
  - Tests that start `"node"` by name start `process.execPath` instead.
    - Known so far: `telescope/tests/{delta,pages}.test.ts`, `sf2e-schema/test/{breaking,site}.test.ts` and `sf2e-data/test/site.test.ts:199`.
    - The builder sweeps every `spawnSync`/`execFile`/`spawn` call in all three repos for the rest.
  - Node-only flags go away. 11 calls pass `--input-type=module -e` (`telescope/tests/upstream.test.ts`, `tests/log-escape.test.ts:465` and `sf2e-data/test/upstream.test.ts`); they become `bun -e`.
  - Every fake binary starts with `#!${process.execPath}`. That includes the `#!/usr/bin/env node` stubs in `sf2e-data/test/log-escape.test.ts:109,232,260,330`, and any other the sweep finds.
- **Repo-supplied Bun config is ignored.** Bun reads `bunfig.toml` (including `preload`) from the working directory and loads `.env` files automatically. It also reads the working directory's `tsconfig.json` (or `jsconfig.json` when there is none), and a `"paths": {"*": [...]}` there replaces the entry script itself, even an absolute one outside the tree. Bun 1.4.5 takes that mapping only from the working directory: a `tsconfig.json` next to the script, in `scripts/` say, replaces nothing unless Bun runs from that directory. Every guard run below uses the repository root as its working directory. A pull request could use any of these to change how the guards behave. So these run Bun with `--no-env-file` and with Bun's `--config` pointing at a file the tree can't supply:
  - repo-guard in the githooks;
  - the Claude Code hooks and any child process they start, such as `stop-spec-check.mjs`'s child;
  - CI's base-commit guard step (REPO-001 and REPO-003, in all three repos);
  - every Bun child process that `build-site.mjs` and `upstream.mjs` start (RELEASE-008, RELEASE-010).

  The guards (the first three) run `env -u BUN_OPTIONS -u BUN_INSPECT -u BUN_INSPECT_PRELOAD -u BUN_INSPECT_CONNECT_TO bun --no-env-file --config=<f> --tsconfig-override=<f> …`, with the same empty file `<f>` for both flags. The build and upstream children run the tree's own code, which needs the tree's tsconfig, so they don't pass `--tsconfig-override`. Neither does a `bun install`: Bun rejects `--tsconfig-override` there, so an install from an untrusted tree takes the same `env -u` list and `--config=` but no `--tsconfig-override`.

  **Tree-mode runs are advisory.** CI's "Repo guard" step (`bun run guard`) and "Spec traceability" step (`bun run spec:check`) run the pull request's own scripts on its own tree, without these protections, so the pull request can change their result: through its `tsconfig.json`, `jsconfig.json` or `bunfig.toml`, or, as it always could, by editing `package.json` or the script itself. The same holds for a manual `bun scripts/repo-guard.mjs` or `bun scripts/spec-check.mjs` on an untrusted branch. The enforcing check is CI's per-commit guard, which runs the base branch's copy of repo-guard with the protections above. The legal notices (DATA-006) and spec traceability rest on the tree-mode runs plus review of the diff, which shows any change to `LEGAL.md`, `LICENSE`, `NOTICE`, the specs, the scripts or the config files.

  Tests plant a `.env` at the root and, in telescope, in `apps/web`, plus a `bunfig.toml` `preload` wherever the caller's `--config=` applies, and show that none of them changes a result or the child's environment. Each guard test also plants a `tsconfig.json` and a `jsconfig.json` in the working directory whose `paths` map `*` to a marker script, once with a `tsconfig.json` (which shadows the `jsconfig.json`) and once with the `jsconfig.json` alone. Each such test also sets `BUN_OPTIONS` to a preload and `BUN_INSPECT_PRELOAD` to a marker script outside the tree, and checks that neither ran.
  - **The external config file.** It is an empty file the caller creates outside the tree: `mktemp` locally, `$RUNNER_TEMP` in CI.
    - Bun accepts an empty file, as a config and as a tsconfig.
    - It must be passed as `--config=<path>`. Bun reads `--config <path>` (with a space) as the entry script, and `-c=` doesn't stop a preload.
    - With `--config=`, the tree's `bunfig.toml` is replaced, not merged, so a `preload` planted there isn't read.
    - `.env` still loads, so `--no-env-file` stays.
    - Environment variables still apply. In Bun 1.4.5 the ones that run code or change how a script runs are `BUN_OPTIONS` (extra options, `--preload` among them), `BUN_INSPECT` (starts the inspector), `BUN_INSPECT_PRELOAD` (runs a file ahead of the entry script, even with `--no-env-file`, `--config=` and `--tsconfig-override=`) and `BUN_INSPECT_CONNECT_TO` (connects to a debugger). So every one of these callers runs with all four unset: `env -u BUN_OPTIONS -u BUN_INSPECT -u BUN_INSPECT_PRELOAD -u BUN_INSPECT_CONNECT_TO` in a shell, or the four keys deleted from a child's environment. Clearing the whole environment (`env -i`) won't do: git hands the pre-commit hook `GIT_INDEX_FILE` and friends, and the guard has to see them.
    - `--config=` doesn't stop tsconfig resolution. `--tsconfig-override=<f>` replaces the working directory's `tsconfig.json` or `jsconfig.json` (with any `extends`). A `tsconfig.json` nearer the script (`scripts/tsconfig.json`) has no effect on Bun 1.4.5, with or without the override, so the tests don't plant one.
  - **Committed settings, passed explicitly.** These children don't read the committed config, so they pass its settings as flags: `--bun`, and `--linker isolated` on the `bun install` that `upstream.mjs` starts.
  - **Workspace grandchildren (telescope).** `--config=` and `--no-env-file` reach only the Bun process they are passed to. A script that `bun --filter` runs (build-site's app build) and a workspace lifecycle script that `bun install` runs (the install `upstream.mjs` starts) run inside `apps/web` or `packages/*`, and each Bun they start reads that workspace's own `bunfig.toml` and `.env`.
    - So every telescope workspace commits a `bunfig.toml` with `env = false` and `[run] bun = true`, and that file is the control for these grandchildren. A change to it is reviewed code, like the build scripts it governs.
    - The only local file left is an untracked `.env` in a workspace, and `env = false` keeps it out. A root `.env` never reaches a workspace.
  - **CI guard version and order.** Each job starts with a single `setup-bun` step whose `bun-version` is pinned in the workflow file. A repo test asserts that this pin equals `packageManager`. So a pull request's `packageManager` can't choose the Bun that runs the base commit's guard (REPO-001).
    - In all three repos, both guard steps move ahead of every install step, in the order given under CI below. A workflow test pins that order in each repo.
    - The point is that none of the pull request's own code (`upstream.mjs`, dependency lifecycle scripts) runs before the base guard.
  - **No Node in our steps.** Right after `setup-bun`, each job puts a `node` stub first on `$GITHUB_PATH`. The stub fails with "node is not used here".
    - A leftover `node` call directly in a workflow step then fails CI instead of quietly running on the runner's Node.
    - Inside `bun run` and `bun --bun`, Bun puts its own `node` link first on PATH. A `node` call there runs on Bun, which is fine, and the stub never sees it.
    - The `rg` sweep, not the stub, is what finds leftover `node` calls in scripts and tests.
    - GitHub's JavaScript actions aren't affected: they run on the runner's own bundled Node, not the one on PATH.
    - A workflow test asserts the stub step is there.
  - **Workflow-test stub.** The workflow tests (`telescope/tests/helpers/workflow.ts:351` and `sf2e-data/test/helpers/workflow.ts`) put a fake `pnpm` on PATH today. It becomes a fake `bun`:
    - It logs and stubs `install`, `--filter … build` and `run …` the way the pnpm stub does now.
    - It hands `bun scripts/*.mjs` to the real Bun, so the scripts under test still run for real.
    - It accepts `--config`, `--no-env-file`, `--bun` and `--linker`.
  - **Test spawns.** Every test that starts `process.execPath` passes `--no-env-file`, so a developer's `.env` can't leak into a scratch environment (RELEASE-010). The env-scan test enforces this.

- **The committed `bunfig.toml`** holds `env = false`, `[install] linker = "isolated"` and `[run] bun = true`.
  - `env = false` stops every `bun run` from loading `.env`. Without it, a developer's `.env` would reach the e2e build's `env -i` environment (RELEASE-010). A committed `.env` setting something like `SKIP_BUF_GENERATE=1` could also skip a gate.
  - `[run] bun = true` makes `bun run` launch Node-shebang tools on Bun: tsc, eslint, prettier, oxlint, vite, svelte-kit, svelte-check, vitest and playwright.
  - Bun reads `bunfig.toml` only from the working directory, never from a parent. So each telescope workspace (`apps/web`, `packages/*`) commits its own `bunfig.toml` with `env = false` and `[run] bun = true`; the install settings stay at the root, where `bun install` runs. Workspace scripts then name their tools plainly (`vite build`, `vitest run`, `tsc -p tsconfig.json`), and so do the Playwright `webServer` commands, which run in `apps/web`. A repo test asserts the root file's exact contents and that every workspace has its file.
  - Lifecycle scripts that `bun install` runs ignore `[run] bun = true`, even with the workspace's file, so `apps/web`'s `prepare` stays `bun --bun svelte-kit sync`.
  - Tests that match Node's `ENOENT` wording are checked under Bun (`tests/site.test.ts:590`, `sf2e-data/test/site.test.ts:245`).
- **Shebangs.** `#!/usr/bin/env node` becomes `#!/usr/bin/env bun` in every script except the two files that can't be edited.
- **`scripts/setup-claude.sh`.** `npm install -g` becomes `bun add -g`, and `node -e` becomes `bun -e`. `bun -e '…' arg` puts `arg` at `process.argv[1]`, the same place Node does, so `user_plugin`'s argument handling doesn't change. The language server is installed with `typescript@6` alongside it. `typescript@7` ships no tsserver, and the unpinned `typescript` resolves to 7 now.

### CI (`ci.yml`, `publish.yml` in each repo)

- **CI follows Bun's guide** (https://bun.com/guides/runtime/cicd): `oven-sh/setup-bun@v2`, then `bun install`, then `bun`/`bunx` run steps.
  - Every package script and tool our steps launch runs on Bun: `[run] bun = true` in the committed `bunfig.toml`, with `--bun` passed explicitly where a step ignores that file.
  - There is no `node` shim. Only GitHub's own JavaScript actions (checkout, artifacts, Pages, `buf-action`, `setup-bun`) use the runner's built-in Node. GitHub runs them on its bundled Node, and that can't change.
  - buf's `protoc-gen-es` plugin runs on Bun through the wrapper described under User decisions.
- `actions/setup-node` and `pnpm/action-setup` are replaced by `oven-sh/setup-bun@v2`, with `bun-version` pinned in the workflow (see "CI guard version and order").
- The pnpm store cache is replaced by an `actions/cache` step keyed on `bun.lock`, which caches `~/.bun/install/cache`.
- **Installing dependencies.**
  - sf2e-schema installs with `bun install --frozen-lockfile`.
  - In telescope and sf2e-data, `upstream.mjs install` stays the install step, so no separate install step is added.
- `node scripts/X.mjs` becomes `bun scripts/X.mjs`, and `pnpm X` becomes `bun run X`.
- **Step order in each repo's `check` job:**
  1. checkout
  2. `setup-bun` (pinned)
  3. the `node` stub
  4. the per-commit guard
  5. the tree guard
  6. install (`upstream.mjs install`, or `bun install` in sf2e-schema)
  7. the remaining steps, in today's order

  In telescope, this moves the tree guard ahead of the install.

- **Which CI steps gate.** The per-commit guard runs the base commit's copy of `repo-guard.mjs` and `cli.mjs`, so a pull request can't weaken it; it is the gate. The tree-mode "Repo guard" step (`bun run guard`) and the `spec:check` step run the pull request's own scripts, so a pull request can change what they check. They are advisory, and DATA-006 says so.
- `pnpm --filter @telescope/web exec playwright install --with-deps chromium` becomes the Bun equivalent.

### Lint

- **Oxlint in all three repos.** It's the first step of `lint`.
  - In telescope, `.oxlintrc.json` is generated from the current ESLint config with `@oxlint/migrate`, so every rule from `js.configs.recommended` and `ts.configs.recommended` that Oxlint has stays on. This includes rules outside its correctness category, such as `no-explicit-any` and `prefer-const`.
    - `@oxlint/migrate` maps every rule except `no-undef` and `no-useless-assignment` (Oxlint has them only in its unstable nursery set) and `no-dupe-args` and `no-octal` (strict-mode syntax errors, which the parser already rejects). The first two stay in the trimmed ESLint (Goal 3) with their current file scope.
    - The config carries over the globals: node everywhere, and browser plus `__TELESCOPE_ISSUES_URL__` in `apps/web/src/**`.
    - Type-aware rules are added on top.
  - sf2e-schema and sf2e-data use the same rule set as telescope.
  - `scripts/cli.mjs` and `scripts/repo-guard.mjs` are linted. If either fails a rule, that rule is turned off for that one file, with a reason, because those files can't be edited.
  - It ignores the generated and build directories: `gen/`, `dist/`, `build/`, `.svelte-kit/`, `node_modules/`.
- **Per repo.**
  - sf2e-schema: `lint` becomes `oxlint --type-aware && buf lint && buf format --diff --exit-code`.
  - sf2e-data: gains a `lint` script and a CI step.
  - telescope: `lint` becomes `oxlint --type-aware && eslint . && prettier --check .`; the ESLint run is the Svelte-only config.
- **Engine-import ban (ARCH-001).** It moves to an Oxlint `overrides` block for `packages/*/src/**`, using `no-restricted-imports` with the same regex `patterns`.
  - It stays alongside the source scan in `tests/architecture.test.ts:59`.
  - A new fixture test runs Oxlint on an engine file that imports `svelte` and one that imports `#lib/x`, and expects both to fail.
- **Generated SvelteKit files.** Type-aware lint in telescope reads `apps/web`'s tsconfig. That file extends `$app/tsconfig`, which `svelte-kit sync` generates. It must still resolve under Bun's isolated `node_modules`. So `lint` first runs `bun --filter @telescope/web prepare`, which runs `svelte-kit sync` in `apps/web`, where the binary is installed (the root has none), and stops if it fails. The `prepare` script loses today's `|| echo ''`, which would hide a failure.
- **`format` in telescope** becomes `prettier --write . && oxlint --fix && eslint . --fix`.
- **Fixing what Oxlint finds.** Violations Oxlint turns up are fixed, not suppressed. A rule that disagrees with a deliberate pattern is turned off in `.oxlintrc.json` with a one-line reason.

### Tests and Node-specific behavior

- **Vitest on Bun.**
  - In root scripts, `vitest run` becomes `bun --bun vitest run`, which doesn't depend on the working directory's `bunfig.toml`. telescope's workspace scripts name vitest, svelte-check, vite and playwright plainly under their own `bunfig.toml`.
  - Tests that start `process.execPath` now start Bun, which is correct as it is.
- **The guard-git timing test** needs per-thread CPU time (`process.threadCpuUsage`).
  - If Bun lacks it, the test uses `process.cpuUsage()`.
  - It keeps the linear-scaling ratio bound, with headroom checked on CI over five runs.
- **guard-git: commands the hook refuses.** `tests/guard-git.test.ts:890-1007` checks that the hook blocks commands which set `NODE_OPTIONS=--import`. Those cases stay, and cases are added for the same command with `BUN_OPTIONS` and with `BUN_INSPECT_PRELOAD`. The hook's `KEEPS_HOOKS` allowlist (`guard-git.mjs:354`) already blocks both, as it blocks every variable it doesn't list.
- **guard-git: message wording.** The hook's messages say "the hooks' sh and node" (`guard-git.mjs:352,523`); that wording becomes "sh and bun".

### Specs and docs (living-spec-first)

- **Requirements that name `node`, `pnpm` or `pnpm-lock.yaml` are reworded for Bun.** The builder sweeps every spec in all three repos with `rg`. Known so far:
  - telescope: `RELEASE-001`, `RELEASE-006`, `RELEASE-008` (including "Node runs these files by stripping their types") and `REPO-003`;
  - sf2e-schema: `MODEL-013` and `SCHEMA-007`;
  - sf2e-data: `DATA-022` and `RELEASE-006`.
- **New requirement in each repo**, under that repo's own prefix (`REPO-` in telescope, `SCHEMA-` in sf2e-schema, `DATA-` in sf2e-data): "lint runs Oxlint with type-aware rules, and CI runs it". A workflow test cites it.
- **Other docs.** These are updated in all three repos:
  - `CLAUDE.md`, `README.md` and `docs/versioning.md`; today they mention Node 26 and pnpm 12;
  - `.github/pull_request_template.md`;
  - `.claude/skills/*/SKILL.md`, including the `Bash(node …)` entries in `allowed-tools`;
  - `.claude/agents/*.md`;
  - the `scripts/*.d.mts` doc comments;
  - anything else that `rg -w 'node|pnpm'` finds outside `node_modules`.

### Order and delivery

- **Order.** sf2e-schema, then sf2e-data, then telescope. Each is its own branch and PR. No cross-repo contract changes, but the smallest repo goes first, so its problems turn up before telescope's bigger change.
- **Board.** The card splits into three items, "Switch to Bun; Add Oxlint — <repo>". Each starts at Status Ready, with Repos set to its repo, and moves through In progress, In review, Done.
- **Verified with Bun 1.4.5.** Everything below was checked with a failing `node` stub first on PATH.
  - **Install.** The isolated linker, the `typescript7` alias and `overrides` on a `github:` dependency all work, in both telescope's workspace layout and sf2e-data's root layout. No `trustedDependencies` are needed.
  - **Lockfile migration.** `bun install` migrates `pnpm-lock.yaml` with every version unchanged. The schema's entry comes over as its 40-hex commit; `bun update` on that package (`--filter @telescope/ruleset` in telescope) re-resolves that entry alone to `#3833801`.
  - **Workspace config.** `--config=` and `--no-env-file` don't reach a `bun --filter` script's Bun or a lifecycle script's Bun; each reads its workspace's `bunfig.toml` and `.env`. Lifecycle scripts ignore `[run] bun = true`.
  - **Scripts across workspaces.** `bun run --filter '*' X` skips the root package and any workspace without the script. It errors if no workspace has the script, so it gets `--if-present` where that can happen.
  - **The toolchain.**
    - `bun install` runs workspace `prepare` scripts.
    - `bun run typecheck` works in all three repos.
    - So do svelte-check, `vite build` and the Playwright e2e run.
    - Generating with `protoc-gen-es` through the Bun wrapper reproduces the committed `gen/` byte for byte.
  - **Lint.**
    - Type-aware Oxlint loads every tsconfig, `apps/web`'s `$app/tsconfig` included, so the fallback isn't needed.
    - In `.svelte` files, Oxlint runs no type-aware rules and never reports `no-unused-vars`.
  - **Runtime behaviour.** `process.threadCpuUsage` is per-thread. `readFileSync` `ENOENT` wording matches Node's.
  - **Error wording that differs.** Bun words a missing executable (`Executable not found in $PATH: "x"`) and a module-not-found error differently from Node. Tests that match those strings are updated.

## User decisions

- **Schema-pin check (RELEASE-006).** `bun.lock` records a GitHub dependency with a 7-hex short object name. An example entry is `"@goodmustache/sf2e-schema@github:goodmustache/sf2e-schema#3833801"`.
  - For an annotated tag, like `v0.2.0`, that name is the tag object, not the commit.
  - The check accepts the entry when both of these hold:
    - the short name is a prefix, compared case-insensitively, of the 40-hex object the requested ref names. For an annotated tag that's the tag object `upstream.mjs` reads before peeling it; for a lightweight tag (`delta`) or a commit, it's the commit.
    - the installed `package.json` has the expected version.
  - This is weaker than today's exact match. The spec states that and why: Bun's lockfile format.
- **No token for installs.** The upstream install gets no GitHub token (RELEASE-010 is unchanged). If an unauthenticated download hits the api.github.com rate limit, the job fails and is re-run. The spec documents this accepted risk.
- **Node isn't needed locally either.** In `buf.gen.yaml`, the `protoc-gen-es` plugin runs through a committed wrapper script that `buf.gen.yaml` names by path, so buf can't pick up the npm shim on PATH: `scripts/protoc-gen-es` (`#!/bin/sh`, `exec bun <installed plugin entry> "$@"`). So `bun run generate` and the SCHEMA-004 regeneration test run on Bun. Anything else of ours that still reaches for `node` is fixed the same way.

- **A Bun-era release after the merge.** A manual semver rebuild checks out the highest release tag. Of the three repos, only sf2e-schema has one today (`v0.2.0`, from the pnpm era); telescope and sf2e-data are at `0.0.0` with no tags.
  - Once sf2e-schema's Bun PR merges, a separate release PR sets `0.2.1` and adds its `CHANGELOG.md` section. It is separate so that no workflow edit merges while a release is pending (`docs/versioning.md`). It has its own board card and is not part of the sf2e-schema plan.
  - After that, the highest tag is from the Bun era, and the rebuild path stays Bun-only.
  - So "No release" in Non-goals applies only to the Bun PRs themselves.
  - telescope keeps pinning schema `v0.2.0`. Task 0 checks that `bun install` installs that pnpm-era tag as a `github:` dependency.
- **TypeScript language server on Bun.** `scripts/setup-claude.sh` installs `typescript-language-server` with `bun add -g`. It then puts a `typescript-language-server` wrapper on PATH that runs it with Bun, so the TypeScript LSP plugin works without Node. The wrapper is global and starts in whatever project Claude Code opens, so it runs Bun the way the guards do, with `/dev/null` as the empty file: `exec env -u BUN_OPTIONS -u BUN_INSPECT -u BUN_INSPECT_PRELOAD -u BUN_INSPECT_CONNECT_TO bun --no-env-file --config=/dev/null --tsconfig-override=/dev/null <installed entry> "$@"`. A project's `bunfig.toml` `preload`, `.env` and `tsconfig.json` or `jsconfig.json` `paths` then can't run code in the server.
- **Fallback for apps/web** (not needed with the pinned Oxlint). If type-aware Oxlint can't load `apps/web`'s TS 6 / `$app/tsconfig` setup, `apps/web` gets Oxlint without type-aware rules, plus the Svelte ESLint. Everything else keeps type-aware rules. The spec says why. If type-aware Oxlint can't load one of the TS 7 tsconfigs, the same fallback applies to that scope, which extends this decision. Whatever falls back is reported in the PR.

## Requirement IDs

From this branch's diff of `docs/specs` against its base (`docs/specs/README.md` changes only its `node scripts/spec-check.mjs` command to `bun`):

- **Changes:** DATA-004, DATA-006 (Bun spelling; the tree-mode guard and `spec:check` are advisory), DATA-022 (hooks on Bun, the refused `BUN_*` variables, the allowlist), RELEASE-001, RELEASE-006, RELEASE-007 (setup-bun, the `No node` step, the cache), RELEASE-009, RELEASE-010 (Bun child processes, `writeBunStub`).
- **Adds:** DATA-023 (`bun run lint`, type-aware Oxlint).
- **Removes:** none.

## Left to the builder

- **Version pins:** Bun 1.4.x, oxlint, oxlint-tsgolint, @oxlint/migrate (a one-time run).
- **`trustedDependencies` entries.**
- **New requirement IDs:** the next free number under each repo's prefix.
- **sf2e-data's `bun.lock` checks.** They follow the same guarantees as telescope's. sf2e-data imports the schema from the root package rather than a `packages/ruleset` workspace (`sf2e-data/scripts/upstream.mjs:213`), and it passes a filtered environment.
- **Bun's spelling** of each pnpm filter and recursive command.
