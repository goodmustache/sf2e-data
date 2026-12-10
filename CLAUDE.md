# sf2e-data

Versioned, machine-readable Starfinder Second Edition game data. It is authored as YAML in the proto3 JSON mapping (lowerCamelCase keys) of the sf2e-schema model, and grouped by source and release date. Every release is kept. Consumers pick releases, and later releases override earlier ones. Bundles are published to GitHub Pages at `https://goodmustache.github.io/sf2e-data/v1/` and fetched by Telescope at runtime.

## Layout

| Path | Contents |
|---|---|
| `sources/<sourceId>/source.yaml` | A source (book, scenario, errata document) |
| `sources/<sourceId>/<YYYY-MM-DD>/release.yaml` | One release of that source |
| `sources/<sourceId>/<YYYY-MM-DD>/entities/<id-prefix>/<id>.yaml` | One entity per file; `<id-prefix>` is the body member name with `_` as `-` (e.g. `entities/class-feature/class-feature.<slug>.yaml`) |
| `sources/<sourceId>/<YYYY-MM-DD>/overrides/<targetId>.yaml` | Overrides of entities from earlier releases |
| `fixtures/sources/` | Invented ORIGINAL test data, same layout, never published |
| `reserved-terms.yaml`, `fixtures/reserved-terms.yaml` | Reserved terms for `sources/` and `fixtures/sources/` (must sit next to the data root) |
| `tools/` | TypeScript tooling (load, validate, bundle, attribution), run directly by Bun |
| `scripts/`, `test/` | Scripts and their tests (Apache-2.0); `.github/workflows/publish.yml` runs the release scripts |
| `docs/specs/` | Living specs (`data-pipeline.md`, `release.md`); `docs/versioning.md` is the semver policy |
| `raw/` | Local extraction output. Gitignored and never committed |

Record shapes follow sf2e-schema v0.2.0; see `sources/README.md`.

## Licensing

- **Game data** (`sources/`, `fixtures/`, generated bundles) is licensed under the ORC License (`LICENSE`).
- **Tools** (`tools/`) are licensed under Apache-2.0 (`tools/LICENSE`).
- `LEGAL.md`, `LICENSE`, `NOTICE` and `tools/LICENSE` are never edited without the maintainer's explicit approval.

## Data rules

- **One file per entity**, with a canonical id of the form `<id-prefix>.<slug>` (e.g. `feat.quick-reload`), where the prefix is the body member name with `_` as `-`. The file name is the id and the folder is the prefix.
- **Every text block carries its text origin** (the `origin` field): `TEXT_ORIGIN_VERBATIM_ORC`, `TEXT_ORIGIN_PARAPHRASE` or `TEXT_ORIGIN_ORIGINAL`.
- **Verbatim text is mechanics only.** Lore, flavor, story, dialogue and setting description are Reserved Material: leave them out or paraphrase them.
- **Reserved-term check.** `bun run validate` scans author-written prose for the Reserved terms in `reserved-terms.yaml` (whole word, case-sensitive); a hit on an `allowAsName: false` term fails. Add terms there when Reserved Material is identified.
- **Proper nouns** appear only as names and descriptive references.
- **Boons keep their official names** and ids.
- **Every source** declares a verbatim `attribution` (title, ©, authors) and `trademarkNotice`. Run `bun run attribution` after changing a `source.yaml` and commit `ATTRIBUTION.md`.
- **Extraction output goes to `raw/`** (gitignored). Compare it against AoN (next rule) before reviewing it, and keep the comparison report in `raw/` too. Review both before anything moves into `sources/`. Extraction tooling arrives in roadmap S7a; the comparison is S7b's `aon-check`.
- **Use as much official text as possible, confirmed against Archives of Nethys** (AoN, https://2e.aonsrd.com). The book is the source of truth. For every mechanics text block:
  - Extract the book text, then compare it with the matching AoN page after normalizing whitespace, PDF hyphenation and line or page breaks, curly quotes, dashes and action glyphs. AoN rewrites the book's page cross-references ("see page 23") as links or chapter and step names; treat those as equivalent.
  - **Match:** store it verbatim as `TEXT_ORIGIN_VERBATIM_ORC`, using AoN's clean rendering (it avoids PDF extraction artifacts), with the book page in `page`. AoN reproduces the book faithfully, typos included, so don't silently fix a typo.
  - **Differs:** store the book text as `TEXT_ORIGIN_VERBATIM_ORC` and log the difference. It may be an errata or FAQ change, which S7b triages.
  - **Paraphrase** only Reserved Material (lore, flavor, story, dialogue, proper nouns beyond names) and text that can't be verified.
  - Aim for the most `TEXT_ORIGIN_VERBATIM_ORC` coverage, tracked per release. AoN is never the source of a text the book doesn't contain.
- Use the `data-reviewer` agent on data changes and the `legal-check` skill before merging.

## Commands

```sh
bun install
bun run validate              # validate sources/
bun run validate:fixtures     # validate fixtures/sources/
bun run test                  # vitest (tests cite [DATA-NNN] ids)
bun run typecheck             # tsc from typescript@7 (the native compiler)
bun run lint                  # type-aware Oxlint, .oxlintrc.json
bun run bundle                # dist/v1/ from sources/ (add --include-fixtures for a preview)
bun run attribution           # regenerate ATTRIBUTION.md (attribution:check in CI)
bun run spec:check            # spec traceability
bun run guard                 # no PDFs/raw tracked, legal notices present
bun run release:check         # package.json version vs. tags and CHANGELOG.md (CI runs it)
```

Scripts behind the release workflow: `bun scripts/release.mjs plan ...` (versions), `bun scripts/delta.mjs plan ...` (when delta rebuilds), `bun scripts/upstream.mjs install --channel <delta|semver> --out <file>` (resolves and installs the schema; overrides need `GITHUB_ACTIONS=true`), `bun scripts/build-site.mjs --channel <delta|semver> --commit <sha> --upstreams <file> --out <dir>` (a channel's site), `bun scripts/build-archive.mjs --site <dir> --prefix <name> --out <file>` (the bundle archive) and `bun scripts/pages.mjs --out <dir>` (assembles Pages from release assets; needs `GH_REPO` and `GH_TOKEN`). The site scripts need an absent or empty output directory. `bun scripts/guard-git-drift.mjs [--remote <url>]` checks that `guard-git/` is the tree of a guard-git tag (CI runs it); the maintainer pulls a new guard-git release with `git subtree pull` (see `guard-git/README.md`). `guard-git/` also provides `spec-check.mjs` (`bun run spec:check`), the Stop hook `stop-spec-check.mjs`, and the `spec-gap-audit` skill and `spec-auditor` agent, which `.claude/skills/spec-gap-audit` and `.claude/agents/spec-auditor.md` link to.

## Releases

Two channels, both published by `.github/workflows/publish.yml` (`docs/specs/release.md`):

- **delta**: every push to `main`. Prerelease and moving tag `delta`; Pages `/delta/`. Built with the schema's `delta`. `git fetch --tags` refuses to update an existing local `delta` without `--force`.
- **semver**: a push that changes `version`, usually a merged PR. A version below the highest merged release tag fails, unless it is already released, which releases nothing. Lightweight, unsigned tag and release `vX.Y.Z`; Pages root, which serves delta until a first semver release with a site exists. Built with the schema pinned in `package.json`.

A release is cut by merging a PR that sets `version` in `package.json` and the `## X.Y.Z` section of `CHANGELOG.md`. Nothing else is manual for a normal release (see `docs/versioning.md` for a refused tag and a force-push); `bun run release:check` enforces it. `version` stays `0.0.0` until the first data release.

Forks choose the schema with the variables `SF2E_SCHEMA_REPO` and `SF2E_SCHEMA_VERSION`; see `README.md`. Don't merge workflow edits while a release is pending: GitHub may refuse to tag a commit whose workflow files differ from `main`'s. Don't tag by hand otherwise.

## Project family

| Repo | Role |
|---|---|
| [telescope](https://github.com/goodmustache/telescope) | The SvelteKit SPA, plus pure-TypeScript engines (`ruleset`, `character`, `society`) |
| [sf2e-schema](https://github.com/goodmustache/sf2e-schema) | The data model: Protobuf as source of truth, plus generated TypeScript and JSON Schema |
| [sf2e-data](https://github.com/goodmustache/sf2e-data) | Versioned game data (YAML), grouped by source and release date, licensed under ORC |

The cross-repo roadmap is the GitHub Project [goodmustache #1](https://github.com/orgs/goodmustache/projects/1): one draft item per Superpowers cycle (S0, S1, …), with `Step`, `Repos` and `Status` fields. When a step's brainstorm starts, set its item's Status to In progress; when its living spec reaches `status: implemented`, set it to Done (`gh project item-edit`, which needs the `project` token scope).

## How work is done: Spec-Driven Development (mandatory)

Every feature and every bug fix follows this loop, using the **Superpowers** plugin:

1. **Brainstorm** with the `superpowers:brainstorming` skill. The design doc goes in `docs/superpowers/specs/` and must name the requirement IDs it adds, changes or removes.
2. **Update the living spec first.** Edit `docs/specs/<capability>.md` (conventions are in `docs/specs/README.md`) before writing any code.
3. **Plan** with `superpowers:writing-plans`. The plan goes in `docs/superpowers/plans/`. The last task of every plan is "update living specs and run spec-gap-audit".
4. **Implement with TDD** (`superpowers:test-driven-development`, `superpowers:subagent-driven-development`). Tests cite requirement IDs as `[AREA-NNN]`.
5. **Verify.** Run `bun run spec:check`, the `spec-gap-audit` skill (or the `spec-auditor` agent), and `bun scripts/repo-guard.mjs`. CodeQL code scanning runs on every PR; it must report no open alert in the PR's diff. Run `legal-check` when game data, UI text, branding, network calls or dependencies change.

**Bugs.** Classify each bug before fixing it: *spec missing*, *spec wrong* or *code violates spec*. Fix the spec where needed, then add a regression test that cites the ID.

**Cross-repo changes.** A schema change starts as an sf2e-schema spec and gets a semver tag. Consumers pin schema versions, and each consumer repo treats a version bump as its own spec.

## Hard rules

- **Never commit source PDFs** or raw extraction output (`*.pdf`, `raw/`). The user's books live outside the repos, at `~/Downloads/Starfinder PDFs`. The pre-commit and reference-transaction hooks in `guard-git/githooks/` (the `guard-git/` subtree, shared with the other repos; never edit it here, and never run `bun install` in it) refuse a commit or a branch update that would add them, a Claude Code hook (`guard-git/guard-git.mjs`) blocks commands that would add them or turn those hooks off, and CI is the gate: its per-commit step runs the base branch's copy of repo-guard over every commit a push or pull request brings, so the pull request can't change it. CI's "Repo guard" and `bun run spec:check` steps run the pull request's own scripts on its tree, so a pull request can change their result (it always could, by editing the scripts); like a manual run on an untrusted branch, they are advisory.
- **Legal.**
  - Keep the Paizo Community Use Policy (CUP) notice verbatim, along with the ORC notice and attribution in `LEGAL.md`. In telescope, the app's footer and `/legal` page also carry them.
  - Game *mechanics* text may be reproduced verbatim under ORC, with attribution.
  - Reserved Material can't be copied. That covers proper nouns, lore, flavor, story, dialogue, art and trade dress.
  - Proper nouns may appear only as names and descriptive references.
  - Don't use Paizo art, logos or trade dress.
- **Free, with no tracking.** No analytics, telemetry, ads, accounts, gates, third-party fonts or CDNs. Don't add network origins beyond `'self'` and `goodmustache.github.io`.
- **Companion, not a game engine.**
  - Telescope fully calculates the character's numbers. It applies every bonus and penalty from equipment, boons, feats, spell effects, conditions and so on, follows the stacking rules, and shows breakdowns.
  - It tracks state the player enters.
  - It doesn't adjudicate outcomes against the GM's numbers, and it doesn't run encounters or NPCs.
  - An optional dice roller is planned for later.
- **No force-pushes**, and only push when the user asks you to.

## Tooling
- Set `DO_NOT_TRACK=1` in your shell so Bun uploads no crash reports (`bunfig.toml` sets `telemetry = false`, but the guards, the Claude Code hooks, the language-server wrapper and the schema install run Bun with an empty `--config` that skips it, so they read only the variable); CI sets it at workflow level.
- Bun 1.4.5, Oxlint 1.96.0 with oxlint-tsgolint 7.0.2009 (type-aware lint), `jq` and `bash` (the workflow tests need them), `/bin/dash` (the test stubs run under it), `git`, `gh` and `tar` (the release scripts), and TypeScript 7 (native compiler, invoked as `tsc`).
- Run `scripts/setup-claude.sh` once per clone. It sets `core.hooksPath` to `guard-git/githooks` (the pre-commit and reference-transaction hooks; the Claude Code hook blocks commits and branch moves until it is set) and installs the Claude Code plugins enabled in `.claude/settings.json` (Superpowers and the TypeScript LSP).
