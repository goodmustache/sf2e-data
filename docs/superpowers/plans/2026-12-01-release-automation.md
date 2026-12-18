# sf2e-data Release Automation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Publish sf2e-data's delta and semver channels from GitHub Actions, each built against the matching sf2e-schema channel, with no manual step in upstream or in forks.

**Architecture:** sf2e-schema's release scripts, workflow and tests are copied into `scripts/` and `test/` and changed only where this repo differs. New: `upstream.mjs` resolves and installs the schema, and `build-site`/`build-archive` turn `tools/bundle.ts` output into release assets.

**Tech Stack:** Node 26 `.mjs` with `.d.mts`, TypeScript 7 for `tools/`, vitest 5, pnpm 12.23, GitHub Actions, `gh`, `jq`, `bash`.

**Spec:** `docs/superpowers/specs/2026-12-01-release-automation-design.md` (and its parent, sf2e-schema's `docs/superpowers/specs/2026-11-30-release-automation-design.md`); living spec `docs/specs/release.md`. Source of the copies: `../sf2e-schema` at `8aafdf0`.

## Global Constraints

- Scripts use only Node built-ins, `git`, `gh`, `pnpm` and `tar`. Each has a `.d.mts`, runs its CLI under `import.meta.main`, parses options with `scripts/cli.mjs` `parseOptions`, and starts with `// SPDX-License-Identifier: Apache-2.0` (after a shebang). `LICENSE`, `NOTICE`, `LEGAL.md` and `tools/LICENSE` are not edited.
- Copied files differ from sf2e-schema's only as each task lists; Task 8 diffs them.
- Actions: `checkout@v7`, `setup-node@v7`, `pnpm/action-setup@v6`, `upload-artifact@v7`, `download-artifact@v8`, `configure-pages@v6`, `upload-pages-artifact@v5`, `deploy-pages@v5`. Node 26.
- Asset names. Delta: `site-<sha>-<run>-<attempt>.tar.gz`, `version-<sha>-<run>-<attempt>.json`, `sf2e-data-<sha>-<run>-<attempt>.tar.gz`. Semver: `site.tar.gz`, `version.json`, `sf2e-data-vX.Y.Z.tar.gz`; a rebuild adds `site-<run>-<attempt>.tar.gz`. Assets are only added.
- `version.json`: `{ "channel", "version": "X.Y.Z", "commit", "upstreams": { "sf2e-schema": { "repo", "ref", "commit" } } }`. `ref` is the tag for semver and `delta` for delta.
- Variables: `SF2E_SCHEMA_REPO` (default: the pin's repo), `SF2E_SCHEMA_VERSION` (semver only; default: the pin's tag). Empty means unset. The pin is `package.json`'s `github:<owner>/<name>#vX.Y.Z`.
- Workflow values reach shell through `env`, never `${{ }}` inside `run`. Every job has `timeout-minutes` (10; builds and deploy 15).
- Tests cite `[RELEASE-NNN]` or `[DATA-NNN]`, use no network, build child environments from scratch, and put temporary repositories and clones under the OS temp directory, never inside the repository.
- RED is the failing output of the new tests against the old code, saved in the task report before implementing. Every Minor a task review finds is fixed in that task.
- Specs, commits and docs carry no history of how decisions were made. Commits are signed; a failed signature is retried up to 3 times, then stop and ask.

## Lessons from sf2e-schema's reviews

Each task review gets this table and the task's mutants as its checklist. The mutants run in a clone before the review.

| Found in sf2e-schema                                                              | Rule here                                                                                          |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Live assets replaced; non-atomic clobber                                          | Add-only build ids; tests for one commit rebuilt and an older run finishing late                   |
| Force-push, reset fork, discarded commit, reverted bump, forgotten failed release | Copied with the real-repository tests; `0.0.0` has its own test                                    |
| Deletion guards on output directories                                             | Nothing in `scripts/` deletes; outputs must be absent or empty                                     |
| Tag read after releases; uploading assets counted                                 | Tag first, `state: uploaded` only, with request-order tests                                        |
| Ad hoc option parsing; unescaped values in logs                                   | `parseOptions`; `escapeForLog`                                                                     |
| Structure-only workflow tests                                                     | Wiring tests run the real scripts, HEAD differs from `GITHUB_SHA`, fixtures copy whole directories |
| A check disabled by `if` or `continue-on-error`                                   | Tested for `release:check` and every upstream step                                                 |
| False docs                                                                        | Every changed sentence checked against the code                                                    |
| RED shown by hiding finished code; Minors deferred                                | RED from the old code first; Minors fixed in their task                                            |

## Review Focus

1. **A fork's variable with odd characters** (`a/b/c`, `../x`, `owner/.`, a newline, `%0A`): rejected before any `gh` call, printed so it can't start a workflow command. _(Task 2)_
2. **The schema's `delta` mid-publish** (tag moved, assets for the new commit still uploading): delta resolution fails naming the repo, rather than installing a commit with no complete build. _(Task 3)_
3. **A lockfile that resolves the schema twice** (importer at one commit, a stale `packages` entry at another): the assertion fails. _(Task 3)_
4. **`pnpm-workspace.yaml` already holding settings** (and no `overrides:`): the override is appended, the old keys survive, and the file stays Prettier-clean. _(Task 3)_
5. **Running the site build locally into `dist/` or the repo root**: refused, nothing deleted. _(Task 4)_

---

### Task 1: Specs, design and this plan

**Files:** Create `docs/superpowers/specs/2026-12-01-release-automation-design.md`, `docs/superpowers/plans/2026-12-01-release-automation.md`, `docs/specs/release.md` (`status: draft`). Modify `docs/specs/data-pipeline.md` (DATA-005, DATA-017).

- [ ] `docs/specs/release.md`: copy sf2e-schema's; rename the bundle to `sf2e-data`; RELEASE-006 says what the design's "Upstream resolution" says (variables, defaults, validation, delta checks, install, assertion, report; only the upstream steps and `plan-delta` see the variables; no other variable is read); RELEASE-008 is the archive contents. Drop sf2e-schema's documented-pins and buf clauses.
- [ ] DATA-005: the landing page's links name the publishing repository (`goodmustache/sf2e-data` by default); "at schema version 0.2.0" becomes "at the installed schema's version". DATA-017: the pin is `package.json`'s exact `vX.Y.Z` tag; `schemaVersion` equals the installed schema's version, which is the pin's unless a publish or CI override applies (RELEASE-006).
- [ ] Run `pnpm spec:check`; expect only "no test" warnings for RELEASE-*. Commit: `docs(release): specify delta and semver publishing`.

### Task 2: Version logic, option parsing and request parsing

**Files:** Copy `scripts/{cli,release}.{mjs,d.mts}`, `test/{cli,release}.test.ts`. Create `scripts/upstream-request.{mjs,d.mts}`, `test/upstream-request.test.ts`, `CHANGELOG.md` (`# Changelog` only). Modify `package.json` (`release:check`: `node scripts/release.mjs check`), `tsconfig.json` (include `scripts/*.d.mts`, `test/**/*.ts`), `.gitignore` (`_site/`, `_out/`, `notes.md`).

**Produces:**

```ts
// upstream-request.d.mts
export interface SchemaPin {
  repo: string;
  tag: string;
}
export function parsePin(spec: string): SchemaPin; // github:<owner>/<name>#vX.Y.Z, else throws
export function readPin(root?: string): SchemaPin; // package.json dependencies["@goodmustache/sf2e-schema"]
export function validRepo(text: string): boolean; // owner/name, [A-Za-z0-9_.-]+ each, neither "." nor ".."
export function schemaRequest(i: {
  channel: "delta" | "semver";
  env: Record<string, string | undefined>;
  pin: SchemaPin;
}): { repo: string; tag?: string; overridden: boolean }; // delta: no tag; overridden when repo or tag differs from the pin's (repo case-insensitively)
export function escapeForLog(text: string): string; // JSON.stringify, then % : \r \n percent-encoded
```

- [ ] Copy the release files with the SPDX header added; `release.test.ts` drops nothing (its repos are temporary).
- [ ] Write failing `test/upstream-request.test.ts`: `[RELEASE-006]` unset and empty variables give the pin; `acme/sf2e-schema` and `v0.1.0` override; `SF2E_SCHEMA_VERSION` is ignored for delta; `a/b/c`, `acme`, `../x`, `acme/..`, `acme/.`, `a b/c`, `acme/x\n::error::`, `0.1.0`, `v01.0.0`, `v0.1.0-rc.1` throw, and the message contains `escapeForLog(value)` and no raw newline; `parsePin` rejects `github:a/b`, `github:a/b#main`, `^0.2.0`; `overridden` is false for `GOODMUSTACHE/sf2e-schema` with the pin's tag. `[DATA-017]` `readPin()` on the repo is an exact `vX.Y.Z` tag.
- [ ] Run `pnpm vitest run test`; save the failures. Implement. Run `pnpm test && pnpm typecheck && pnpm release:check`; expect pass.
- [ ] Mutants (in a clone): `validRepo` without the `.`/`..` check; `escapeForLog` returning its input; delta honoring `SF2E_SCHEMA_VERSION`; case-sensitive `overridden`. Each fails a test.
- [ ] Commit: `feat(release): plan semver releases and parse the schema request (RELEASE-001 to RELEASE-003, RELEASE-006)`.

### Task 3: Delta planning and upstream install

**Files:** Copy `scripts/delta.{mjs,d.mts}`, `test/delta.test.ts`. Create `scripts/upstream.{mjs,d.mts}`, `test/upstream.test.ts`.

**Consumes:** Task 2's `readPin`, `schemaRequest`, `escapeForLog`.

**Produces:**

```ts
// delta.d.mts (changes from sf2e-schema)
export interface Build {
  run: number;
  attempt: number;
  id: string;
  site: string;
  version: string;
  bundle: string;
}
export function parseAssetName(
  name: string,
  bundle?: string,
):
  | {
      kind: "site" | "version" | "bundle";
      sha?: string;
      run: number;
      attempt: number;
    }
  | undefined; // bundle defaults to "sf2e-data"
export function compareAssetNames(
  a: string,
  b: string,
  bundle?: string,
): number;
export function latestBuild(
  assetNames: string[],
  commit: string,
  bundle?: string,
): Build | undefined;
export function buildVersionText(
  repo: string,
  commit: string,
  bundle?: string,
): string | undefined; // version file of the commit's current build on the delta release
// upstream.d.mts
export interface Upstream {
  repo: string;
  ref: string;
  commit: string;
}
export function resolveUpstream(i: {
  channel: "delta" | "semver";
  repo: string;
  tag?: string;
}): { upstream: Upstream; version: string };
export function workspaceWithOverride(
  text: string | undefined,
  spec: string,
): string; // throws if text has a top-level overrides:
export function assertLocked(
  lockText: string,
  i: { repo: string; commit: string },
): void;
export function install(i: {
  channel: "delta" | "semver";
  env: Record<string, string | undefined>;
  root: string;
  out: string;
}): { upstream: Upstream; version: string };
```

`delta.mjs plan` on a schedule reads `schemaRequest({ channel: "delta", env, pin: readPin() })`, then `deltaCommit(repo)`; an absent upstream tag plans `build=true`; otherwise it passes `{ "sf2e-schema": commit }` to `needsDelta`. `upstream.mjs install --channel --out` prints `sf2e-schema: <repo>@<ref> (<commit>)`, appends `EXPECTED_SCHEMA_VERSION=X.Y.Z` to `GITHUB_ENV` when set, and writes `{ "sf2e-schema": Upstream }` to `--out`.

- [ ] Copy `delta` with the SPDX header; rename the bundle kind in tests; fix `noUncheckedIndexedAccess` at `delta.test.ts:100,140`.
- [ ] Write failing tests. `delta.test.ts` `[RELEASE-004]`: `sf2e-schema-…` names parse only with `bundle: "sf2e-schema"`; `Build.bundle`; schedule with the upstream moved builds, unmoved doesn't, absent upstream tag builds, upstream repo from `SF2E_SCHEMA_REPO`; the stub `gh` records requests per repository. `upstream.test.ts` `[RELEASE-006]`:
  - resolve semver: lightweight and annotated tags; missing tag fails naming the repo; a 500 fails with gh's text.
  - resolve delta: tag read before the release (request order); missing tag, missing release, only a non-`uploaded` or incomplete build, unreadable `version.json`, `version.json` with another commit or channel `semver`: each fails naming the repo.
  - `workspaceWithOverride`: absent file; file with other keys; existing `overrides:` throws; output has `"@goodmustache/sf2e-schema": github:…` quoted key and passes `prettier --check` semantics (two-space indent, trailing newline).
  - `assertLocked` over the real lockfile: passes for `goodmustache/sf2e-schema`@`8e2fed8…`, and for `GoodMustache/SF2E-schema`; fails for another commit, another repo, a missing `snapshots` entry, an importer and `packages` that disagree, and a lockfile whose project document is the second.
  - `install` with a stub `pnpm` and `gh` on `PATH`, `env` built from scratch and a temporary `GITHUB_ENV`: default semver runs `install --frozen-lockfile` and checks the tag names the locked commit (moved tag fails); an override outside `GITHUB_ACTIONS=true` throws before writing; `GH_TOKEN` is absent from pnpm's environment; a wrong installed version fails; `EXPECTED_SCHEMA_VERSION` comes from the tag or delta's `version.json`, never the installed package.
- [ ] Run; save failures. Implement. Run `pnpm test && pnpm typecheck`.
- [ ] Mutants: lockfile assertion removed; delta `version.json` commit check removed; variables ignored; upstream commit not passed to the schedule plan; assets listed before the tag; non-uploaded assets counted; repo compared case-sensitively or owner dropped; `GH_TOKEN` passed to pnpm; `EXPECTED_SCHEMA_VERSION` from the installed package; override allowed outside Actions. Each fails a test.
- [ ] Commit: `feat(release): resolve the schema upstream and decide when delta is rebuilt (RELEASE-004, RELEASE-006)`.

### Task 4: Site, archive and version-aware tests

**Files:** Modify `tools/bundle.ts`, `tools/test/bundle.test.ts`, `tools/test/schema.test.ts`. Create `scripts/build-site.{mjs,d.mts}`, `scripts/build-archive.{mjs,d.mts}`, `test/site.test.ts`, `test/archive.test.ts`.

**Produces:**

```ts
// tools/bundle.ts
export interface BundleOptions {
  roots: string[];
  outDir: string;
  repository?: string;
} // default "goodmustache/sf2e-data"; validated with validRepo
export function writeBundle(o: BundleOptions): BundleResult; // never deletes; outDir must be absent or empty
export function bundle(o: BundleOptions): BundleResult; // clears outDir, then writeBundle (pnpm bundle)
// build-site.d.mts
export function buildSite(i: {
  channel: "delta" | "semver";
  commit: string;
  upstreams: Record<string, Upstream>;
  repository?: string;
  root?: string;
  out: string;
}): void;
// build-archive.d.mts
export function buildArchive(i: {
  site: string;
  prefix: string;
  root?: string;
  out: string;
}): void;
```

CLIs: `build-site.mjs --channel --commit --upstreams <file> --out` (repository from `GITHUB_REPOSITORY`, empty = unset); `build-archive.mjs --site --prefix --out`.

- [ ] Write failing tests. `[DATA-005]` landing page with a fork repository: only the three hrefs and the visible link change; with the URLs put back it equals `tools/site/index.html`; a malformed repository throws before writing. `[DATA-017]` bundle and schema tests expect `process.env.EXPECTED_SCHEMA_VERSION ?? <readPin().tag without v>`. `[RELEASE-005]` `buildSite`: real sources only (no `fixture-core` in `v1/index.json`); `version.json` shape with upstreams; non-empty `out` (the repo root, `dist`, a stale dir) refused and untouched; a symlinked `out` refused; invalid channel, commit or upstream file writes nothing. `[RELEASE-008]` `buildArchive`: `tar -tzf` lists exactly `<prefix>/v1/**`, `<prefix>/LICENSE`, `NOTICE`, `LEGAL.md`, `ATTRIBUTION.md` (no `._*`, no `index.html`, no `version.json`); a missing legal file or a symlink fails and writes nothing.
- [ ] Run; save failures. Implement: `build-archive` stages a temp directory and runs `tar -C <stage> -czf` with `COPYFILE_DISABLE=1`. Run `pnpm test && pnpm typecheck && pnpm bundle`.
- [ ] Run once with `GITHUB_ACTIONS=true EXPECTED_SCHEMA_VERSION=0.2.0 pnpm test`; expect pass.
- [ ] Mutants: `--include-fixtures` roots in `buildSite`; a legal file dropped; `bundle()`'s delete reachable from `buildSite`; `EXPECTED_SCHEMA_VERSION` ignored. Each fails a test.
- [ ] Commit: `feat(release): build a channel's site and archive (DATA-005, DATA-017, RELEASE-005, RELEASE-008)`.

### Task 5: Pages assembly

**Files:** Copy `scripts/pages.{mjs,d.mts}`, `test/pages.test.ts`.

- [ ] Copy with the SPDX header; rename the bundle in fixtures; fix `pages.test.ts:101`. `pages.mjs` keeps calling `latestBuild` without a bundle name.
- [ ] Run `pnpm vitest run test/pages.test.ts && pnpm typecheck`; expect pass (a copy has no RED; the PR #7 mutant "tag read after releases" is rerun instead and must fail a test).
- [ ] Commit: `feat(release): assemble Pages (RELEASE-005)`.

### Task 6: Workflows

**Files:** Create `.github/workflows/publish.yml`, `test/workflow.test.ts`, `test/publish.test.ts`, `test/helpers/workflow.ts`. Modify `.github/workflows/ci.yml`. Delete `.github/workflows/pages.yml`.

**Consumes:** every script above.

- [ ] Copy the helper and tests. Helper: stub `gh` state keyed by repository (`GH_REPO` or the `repos/<owner>/<name>/` prefix), and `runJob` takes `vars: Record<string, string>`. Rename the bundle (`BUILD_ASSET` regex, upload names, archive prefix). Drop the buf, documented-pin and changelog-backfill tests.
- [ ] Replace tests: "builds" and "produces the assets" run both build jobs' steps after the upstream step against a stub `pnpm`/`gh`, in a temp repo where HEAD differs from `GITHUB_SHA`, and check the artifact holds `site.tar.gz`, `version.json` (with upstreams) and the archive; the scheduled wiring test covers the upstream moved and unmoved, default and overridden repo; `[RELEASE-006]` `vars.` appears only in the exact allowlist: `plan-delta`'s plan step (`SF2E_SCHEMA_REPO`), both builds' and CI's upstream step (both variables); `GH_TOKEN` likewise only in those steps, the publish jobs and `deploy`'s assemble step; `ALLOWED_ENV` adds `GITHUB_ACTIONS`, `GITHUB_ENV`, `SF2E_SCHEMA_REPO`, `SF2E_SCHEMA_VERSION`, read only by `upstream-request.mjs`'s callers' CLIs.
- [ ] New `[RELEASE-007]`/`[RELEASE-001]` tests: the upstream step in CI and both builds, and `release:check`, have no `if` or `continue-on-error`, nor do their jobs; the upstream file is `$RUNNER_TEMP/upstreams.json`; CI's checkout has `fetch-depth: 0` and `persist-credentials: false`, its job is `check`, and it runs on push to `main` and pull requests.
- [ ] Run; save failures. Write `publish.yml` (sf2e-schema's with the changes above; build steps: upstream install, `guard`, `typecheck`, `test`, `validate`, `validate:fixtures`, `attribution:check`, site, archive) and `ci.yml`. Run `pnpm test && pnpm typecheck`.
- [ ] Rerun PR #7's mutants B1-B11, D (all) and F5 against this workflow, plus: `if` on the upstream step; `continue-on-error` on it; `vars` given to another step. Each fails a test.
- [ ] Commit: `feat(release): publish delta and semver channels (RELEASE-002 to RELEASE-007)`.

### Task 7: Docs, specs and verification

**Files:** Modify `README.md`, `CLAUDE.md`, `docs/specs/release.md`, `docs/specs/data-pipeline.md` (status lines only if needed). Create `docs/versioning.md`.

- [ ] `docs/versioning.md`: bump rules from the design; cutting a release (`version`, `## X.Y.Z` section); channels table with when each builds; the force-push, refused-tag and failed-release paragraphs adapted from sf2e-schema's final text; variables and the manual run after changing one. README: channels and URLs, forking (Actions, schedule, Pages source, immutable releases off, `LEGAL.md` contact, the two variables, fork PRs use the defaults), license scope of `scripts/` and `test/`. CLAUDE.md: commands (`release:check`, `node scripts/…`), releases section, `jq` and `bash`.
- [ ] Check every changed sentence against the code; set `docs/specs/release.md` to `implemented`; run spec-gap-audit and `legal-check`.
- [ ] Run every CI command: `pnpm install --frozen-lockfile`, `guard`, `spec:check`, `release:check`, `typecheck`, `test`, `validate`, `validate:fixtures`, `attribution:check`, `bundle`. Scratch-clone runs with `GITHUB_ACTIONS=true`: default semver; delta against the live schema (8aafdf0, 0.2.0); semver override `v0.1.0`, which installs that commit and fails DATA-020; after the override, `pnpm guard` passes and only the schema lines and `overrides` changed in the lockfile.
- [ ] Commit: `docs: describe the release channels and forking`.

### After Task 7

The controller's own gate (every CI command, all mutants, the scratch runs, the diff against sf2e-schema's copies, a docs-versus-code pass), then a fresh no-context review of the whole branch. Critical, Important or Minor findings go back through plan mode and a new reviewer; nits only are listed for the user. Push only when the user asks; the PR ends with an "Extended merge description".
