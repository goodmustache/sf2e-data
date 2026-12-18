# sf2e-data

Versioned, machine-readable Starfinder Second Edition game data. It is authored as YAML in the proto3 JSON mapping (lowerCamelCase keys) of the sf2e-schema model, and grouped by source and release date. Every release is kept. Consumers pick sources; releases apply in release order, and sources combine only through the relations each `source.yaml` declares (`core`, `requires`, `amends`, `revises`). Bundles are published to GitHub Pages at `https://goodmustache.github.io/sf2e-data/v1/` and fetched by Telescope at runtime.

## Layout

| Path                                                             | Contents                                                                                                                                |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `sources/<sourceId>/source.yaml`                                 | A source (book, scenario, errata document)                                                                                              |
| `sources/<sourceId>/<YYYY-MM-DD>/release.yaml`                   | One release of that source                                                                                                              |
| `sources/<sourceId>/<YYYY-MM-DD>/entities/<id-prefix>/<id>.yaml` | One entity per file; `<id-prefix>` is the body member name with `_` as `-` (e.g. `entities/class-feature/class-feature.<slug>.yaml`)    |
| `sources/<sourceId>/<YYYY-MM-DD>/overrides/<targetId>.yaml`      | Overrides of entities from earlier releases                                                                                             |
| `fixtures/sources/`                                              | Invented ORIGINAL test data, same layout, never published                                                                               |
| `reserved-terms.yaml`, `fixtures/reserved-terms.yaml`            | Reserved terms for `sources/` and `fixtures/sources/` (must sit next to the data root)                                                  |
| `tools/`                                                         | TypeScript tooling (load, validate, bundle, attribution), run directly by Bun                                                           |
| `scripts/`, `test/`                                              | Scripts and their tests (Apache-2.0); `.github/workflows/publish.yml` runs the release scripts                                          |
| `docs/specs/`                                                    | Living specs (`data-pipeline.md`, `release.md`); `docs/versioning.md` is the semver policy                                              |
| `raw/corpus/`                                                    | Generated rules corpus (`<book>/blocks.jsonl`, `toc.md`, per-section pages), built by `bun run extract`. Gitignored and never committed |
| `raw/`                                                           | Local extraction output. Gitignored and never committed                                                                                 |

Record shapes follow sf2e-schema v0.9.0; see `sources/README.md`.

## Licensing

- **Game data** (`sources/`, `fixtures/`, generated bundles) is licensed under the ORC License (`LICENSE`).
- **Tools** (`tools/`) are licensed under Apache-2.0 (`tools/LICENSE`).
- `LEGAL.md`, `LICENSE`, `NOTICE` and `tools/LICENSE` are never edited without the maintainer's explicit approval.

## Data rules

Specified in [DATA-001](docs/specs/data-pipeline.md) (one file per entity, id `<id-prefix>.<slug>`, e.g. `feat.quick-reload`), [DATA-003](docs/specs/data-pipeline.md) (`origin` on every text block), [DATA-004](docs/specs/data-pipeline.md) (verbatim `attribution` and `trademarkNotice` per source; run `bun run attribution` after changing a `source.yaml` and commit `ATTRIBUTION.md`) and [DATA-016](docs/specs/data-pipeline.md) (Reserved terms in `reserved-terms.yaml`; add terms there when Reserved Material is identified).

- **Verbatim text is mechanics only.** Lore, flavor, story, dialogue and setting description are Reserved Material: leave them out or paraphrase them. Proper nouns appear only as names and descriptive references. Boons keep their official names and ids.
- **Extraction output goes to `raw/`** (gitignored). Compare it against AoN (next rule) before reviewing it, and keep the comparison report in `raw/` too. Review both before anything moves into `sources/`. S7b and S7c read the book text from `raw/corpus/<book>/blocks.jsonl`; the comparison is S7b's `aon-check`.
- **Use as much official text as possible, confirmed against Archives of Nethys** (AoN, https://2e.aonsrd.com). The book is the source of truth. For every mechanics text block:
  - Extract the book text, then compare it with the matching AoN page after normalizing whitespace, PDF hyphenation and line or page breaks, curly quotes, dashes and action glyphs. AoN rewrites the book's page cross-references ("see page 23") as links or chapter and step names; the comparison treats those as matching, but the stored text keeps the book's own wording.
  - **Match:** store it verbatim as `TEXT_ORIGIN_VERBATIM_ORC`, using the book's wording with AoN's rendering for layout clean-up only (it avoids PDF extraction artifacts), with the book page in `page`. AoN reproduces the book faithfully, typos included, so don't silently fix a typo.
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
bun run typecheck             # tsrs (type check)
bun run lint                  # type-aware Oxlint (.oxlintrc.json), then bun fmt --check
bun run format                # bun fmt, oxlint --fix, then bun fmt
bun run bundle                # dist/v1/ from sources/ (add --include-fixtures for a preview)
bun run attribution           # regenerate ATTRIBUTION.md (attribution:check in CI)
bun run spec:check            # spec traceability
bun run extract [--pdfs <dir>] [--out <dir>] [--force]   # build raw/corpus/ from the PDFs
bun run corpus find|grep|show|page|cite|errata|check-citations   # read the corpus; cite prints the Rules: line
bun run extract:verify        # check the built corpus
bun run reserved:sweep [--check]   # recompute reserved-terms.yaml from raw/corpus (pins kept); --check only reports
bun run guard                 # no PDFs/raw tracked, legal notices present
bun run release:check         # package.json version vs. tags and CHANGELOG.md (CI runs it)
```

Release scripts (rules: [docs/specs/release.md](docs/specs/release.md), which builds on [telescope's release spec](https://github.com/goodmustache/telescope/blob/main/docs/specs/release.md)): `bun scripts/release.mjs plan ...` (versions), `bun scripts/delta.mjs plan ...` (when delta rebuilds; `--event schedule` needs `GH_REPO` and `GH_TOKEN`), `bun scripts/upstream.mjs install --channel <delta|semver> --out <file>` (resolves and installs the schema; overrides need `GITHUB_ACTIONS=true`), `bun scripts/build-site.mjs --channel <delta|semver> --commit <sha> --upstreams <file> --out <dir>` (a channel's site), `bun scripts/build-archive.mjs --site <dir> --prefix <name> --out <file>` (the bundle archive), `bun scripts/pages.mjs --out <dir>` (assembles Pages from release assets; needs `GH_REPO` and `GH_TOKEN`). The site scripts need an absent or empty output directory. `bun scripts/guard-git-drift.mjs [--remote <url>]` checks that `guard-git/` is the tree of a guard-git tag (CI runs it); the maintainer pulls a new guard-git release with `git subtree pull -S` (see `guard-git/README.md`). `guard-git/` also provides `spec-check.mjs` (`bun run spec:check`), the Stop hook `stop-spec-check.mjs`, and the `spec-gap-audit` skill and `spec-auditor` agent, which `.claude/skills/spec-gap-audit` and `.claude/agents/spec-auditor.md` link to.

## Releases

Two channels, both published by `.github/workflows/publish.yml`: delta on every push to `main`, semver on a push that changes `version`. Rules: [docs/specs/release.md](docs/specs/release.md); cutting a release, recovery and channels: [docs/versioning.md](docs/versioning.md). Forks choose the schema with `SF2E_SCHEMA_REPO` and `SF2E_SCHEMA_VERSION` (see `README.md`). Don't merge workflow edits while a release is pending. Don't tag by hand otherwise (a refused tag is the one exception; see [docs/versioning.md](docs/versioning.md)).

## Project family

[telescope](https://github.com/goodmustache/telescope) (the SPA), [sf2e-schema](https://github.com/goodmustache/sf2e-schema) (the data model) and sf2e-data (this repo: versioned game data, ORC). Roadmap: GitHub Project [goodmustache #1](https://github.com/orgs/goodmustache/projects/1); see [telescope's CLAUDE.md](https://github.com/goodmustache/telescope/blob/main/CLAUDE.md) for the roadmap workflow and project-wide rules.

## How work is done: Spec-Driven Development (mandatory)

[telescope's workflow doc](https://github.com/goodmustache/telescope/blob/main/docs/workflow.md) covers the board, plans, reviews, subagents, commits and pull requests for all the repos.

Brainstorm, update the living spec first, plan, TDD, then verify, as in [docs/specs/README.md](docs/specs/README.md) with the Superpowers skills. Design docs go in `docs/superpowers/specs/` and plans in `docs/superpowers/plans/`; a plan's last task is "update living specs and run spec-gap-audit", followed only by spec compaction and the pre-PR review. Tests cite requirement IDs as `[AREA-NNN]`. Verify with `bun run spec:check`, the `spec-gap-audit` skill (or the `spec-auditor` agent), `bun scripts/repo-guard.mjs` and CodeQL (`.github/workflows/codeql.yml`; no open alert in the PR's diff); run `legal-check` when game data, UI text, branding, network calls or dependencies change. Classify each bug as _spec missing_, _spec wrong_ or _code violates spec_ before fixing it. A schema change starts as an sf2e-schema spec and gets a semver tag; each consumer treats a pin bump as its own spec.

Code implementing a rule, modifier, adjustment or errata cites its book source in a comment or doc-string, one line per source: `Rules: <book title> › <level> › … › <entry>` (e.g. `Rules: Starfinder Player Core › Conditions Appendix › List of Conditions › Off-Guard`; `bun run corpus cite <id>` prints the line). Every printed level, in title case; a heading printed again below a same-named level is its own level; no level comes from the PDF bookmarks or table of contents alone (Chronicle Sheet is the one named exception); parentheses kept; boxed sidebars count as levels; chapter numbers and side tabs are omitted; never page or line; no glosses beside the line. The book title comes from `tools/extract/books.yaml`. Check each new proper-noun level against `reserved-terms.yaml` (DATA-016). Rule-shaped code with no book source says `Modelling choice: <why>`. Errata and Society rulings cite their document and section instead of a book.

**Rulings log.** [telescope's `docs/rulings.md`](https://github.com/goodmustache/telescope/blob/main/docs/rulings.md) is the project's single record of rulings against the official rules. Where the books are silent, ambiguous or conflicting, or where we deviate on purpose, the ruling goes there. When this repo's work makes or depends on a ruling, add or update its entry there, in a telescope PR. Data authored under a ruling (e.g. the "1 + Int (if it's positive)" language counts) links the ruling's heading, such as `https://github.com/goodmustache/telescope/blob/main/docs/rulings.md#ruling-nnn`, never the bare `RULING-NNN` ID.

## Hard rules

- **Never commit source PDFs** or raw extraction output (`*.pdf`, `raw/`). The books live outside the repos, in the `Starfinder PDFs/` folder beside the repo checkouts. Read rules from the corpus (`raw/corpus/`); the PDFs are the fallback for tables, icons and `needsReview` blocks. `bun run extract` skips the PDF folder's `Supplement/` subfolder (books.yaml `skipDirs`); never read those PDFs. Society scenario PDFs contribute only their Chronicle Sheet pages (pages with a Chronicle Code); never extract or read the other scenario pages, except that a scenario's ORC attribution may be read from any page. Run from a linked worktree, `bun run extract` still writes the main checkout's `raw/corpus/`, so copy that folder first if you need the old one. A PDF added to the folder has its date (`YYYY-MM-DD`) in the filename when it is an errata, FAQ or web page, and one saved from the web carries its source URL in its metadata. Never paste corpus text into repos, issues or PRs; a block's `class` is a heuristic, not legal clearance. The hooks and CI gate are GUARD-001, GUARD-004, [DATA-006](docs/specs/data-pipeline.md) and [DATA-022](docs/specs/data-pipeline.md).
- **Never edit `guard-git/`** (a subtree shared with the other repos), and never run `bun install` in it.
- **Legal.** Keep the Paizo Community Use Policy notice, the ORC notice and attribution in `LEGAL.md` verbatim. Mechanics text may be reproduced verbatim under ORC, with attribution; Reserved Material (proper nouns beyond names, lore, flavor, story, dialogue, art, trade dress) can't be copied. No Paizo art, logos or trade dress.
- **Free, with no tracking.** No analytics, telemetry, ads, accounts, gates, third-party fonts or CDNs. Add no network origins beyond `'self'` and `goodmustache.github.io`.
- **Companion, not a game engine.** Telescope calculates the character's numbers with breakdowns and tracks state the player enters; it doesn't adjudicate outcomes or run encounters or NPCs.
- **Never force-push `main`.** On a pull request branch, `git push --force-with-lease` may replace commits already pushed, never plain `--force`. Push only when the user asks you to.
- `docs/superpowers/**` are dated cycle records, not current behaviour; `docs/specs` wins on conflict.

## Tooling

- Set `DO_NOT_TRACK=1` in your shell so Bun uploads no crash reports (`bunfig.toml` sets `telemetry = false`, but the guards, the Claude Code hooks, the language-server wrapper and the schema install run Bun with an empty `--config` that skips it, so they read only the variable); CI sets it at workflow level.
- Bun 1.4.5, Oxlint 1.97.0 with tsrs 7.1.0-rc.5 (its `tsrs-lint` runs the type-aware lint), `jq` and `bash` (the workflow tests need them), `/bin/dash` (the test stubs run under it), `git`, `gh` and `tar` (the release scripts).
- Run `scripts/setup-claude.sh` once per clone. It sets `core.hooksPath` to `guard-git/githooks` (the Claude Code hook blocks commits and branch moves until it is set) and installs the Claude Code plugins enabled in `.claude/settings.json` (Superpowers and the TypeScript LSP).
