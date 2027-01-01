# sf2e-data

Versioned, machine-readable Starfinder Second Edition game data, authored as YAML in the proto3 JSON mapping (lowerCamelCase keys) of the sf2e-schema model and grouped by source and release date. Every release is kept. Consumers pick sources; releases apply in release order, and sources combine only through the relations each `source.yaml` declares (`core`, `requires`, `amends`, `revises`). Bundles are published to GitHub Pages at `https://goodmustache.github.io/sf2e-data/v1/` and fetched by Telescope at runtime.

## Layout

- `sources/<sourceId>/source.yaml`: a source (book, scenario, errata document).
- `sources/<sourceId>/<YYYY-MM-DD>/release.yaml`: one release of that source.
- `sources/<sourceId>/<YYYY-MM-DD>/entities/<id-prefix>/<id>.yaml`: one entity per file; `<id-prefix>` is the body member name with `_` as `-` (e.g. `entities/class-feature/class-feature.<slug>.yaml`).
- `sources/<sourceId>/<YYYY-MM-DD>/overrides/<targetId>.yaml`: overrides of entities from earlier releases.
- `fixtures/sources/`: invented ORIGINAL test data, same layout, never published.
- `reserved-terms.yaml`, `fixtures/reserved-terms.yaml`: Reserved terms for `sources/` and `fixtures/sources/` (must sit next to the data root).
- `tools/`: TypeScript tooling (load, validate, bundle, attribution, extract, corpus), run directly by Bun; book titles in `tools/extract/books.yaml`.
- `scripts/`, `test/`: scripts and their tests (Apache-2.0); `.github/workflows/publish.yml` runs the release scripts.
- `docs/specs/`: living specs (`data-pipeline.md`, `release.md`, …); `docs/versioning.md` covers releases.
- `raw/`: local extraction output; `raw/corpus/` is the rules corpus (`<book>/blocks.jsonl`, `toc.md`, per-section pages) built by `bun run extract`. Gitignored, never committed. `raw/aon/` holds the lists, cached pages and results of `bun run aon-check` ([docs/specs/aon-check.md](docs/specs/aon-check.md)).

Record shapes follow the schema version pinned in `package.json`; see `sources/README.md`.

## Licensing

- **Game data** (`sources/`, `fixtures/`, generated bundles) is under the ORC License (`LICENSE`); **tools** (`tools/`) under Apache-2.0 (`tools/LICENSE`).
- `LEGAL.md`, `LICENSE`, `NOTICE` and `tools/LICENSE` are never edited without the maintainer's explicit approval.

## Data rules

Specified in [DATA-001](docs/specs/data-pipeline.md) (one file per entity, id `<id-prefix>.<slug>`, e.g. `feat.quick-reload`), [DATA-003](docs/specs/data-pipeline.md) (`origin` on every text block), [DATA-004](docs/specs/data-pipeline.md) (verbatim `attribution` and `trademarkNotice` per source; run `bun run attribution` after changing a `source.yaml` and commit `ATTRIBUTION.md`) and [DATA-016](docs/specs/data-pipeline.md) (Reserved terms in `reserved-terms.yaml`; add terms when Reserved Material is identified).

- **Verbatim text is mechanics only.** Lore, flavor, story, dialogue and setting description are Reserved Material: leave them out or paraphrase them. Proper nouns appear only as names and descriptive references. Boons keep their official names and ids.
- **Extraction output goes to `raw/`.** Book text comes from `raw/corpus/<book>/blocks.jsonl`. Review it before anything moves into `sources/`, and compare questionable text with AoN first (next rule). Comparison reports stay in `raw/` too.
- **Use as much official text as possible.** The book is the source of truth. Mechanics text is stored as `TEXT_ORIGIN_VERBATIM_ORC` in the book's wording, with the book page in `page`. Aim for the most such coverage, tracked per release.
  - **Text that isn't questionable** is stored from the corpus without a comparison.
  - **Questionable text** is compared with Archives of Nethys (AoN, https://2e.aonsrd.com) as [docs/specs/aon-check.md](docs/specs/aon-check.md) sets out. Text is questionable when one of these holds; don't compare whole books or chapters.
    - Its block is marked `needsReview`, it reads wrong (a broken or misplaced sentence, a glued or split word, a missing or odd action icon), a value looks wrong for its level or beside its neighbors, or a reviewer doubts it.
    - It takes numbers from a table, such as the statistics of a weapon or armor. Numbers that the tool can't compare are checked against the PDF.
    - Its entry may hold Reserved words: a term of `reserved-terms.yaml` with `allowAsName: false`, or a proper noun the list lacks.
  - After the comparison:
    - **Match:** store it, using AoN's rendering for layout clean-up only. AoN reproduces the book faithfully, typos included, so don't silently fix a typo.
    - **Differs, or AoN lacks it:** check the book text against the PDF, then store it and log the difference; it may be an errata or FAQ change to triage. The pull request names text that AoN lacks.
    - **Possibly Reserved words:** that AoN prints a word is evidence, not permission. The pull request names the entry, each word and whether AoN prints it, and the maintainer decides if the verbatim text is allowed. An allowed word is recorded in `reserved-terms.yaml` (DATA-016); until then, paraphrase the text without it.
  - **Paraphrase** only Reserved Material and text that can't be verified. AoN is never the source of a text the book doesn't contain.
- **Pathfinder data is limited to a list.** The Pathfinder Player Core may be read only for its license page and for what a Starfinder book names, or points to on a page of it, and only Pathfinder prints. The only thing pointed to so far is the table of regional languages (Player Core p. 51). `tools/extract/books.yaml` is the list of what that is: entries, and names read by hand from a table ([EXTRACT-045](docs/specs/extraction.md)); `namedIn` records where a Starfinder book names or points to each. Only what is on the list may be entered, in the source that names or points to it, with `printedIn` ([DATA-042, DATA-046](docs/specs/data-pipeline.md)).
- Use the `data-reviewer` agent on data changes and the `legal-check` skill before merging.

## Commands

```sh
bun install
bun run validate              # validate sources/
bun run validate:fixtures     # validate fixtures/sources/
bun run test                  # vitest (tests cite [DATA-NNN] ids)
bun run wf <command> [--help]  # guard-git's workflow commands: gate, t, show, mutate, commit, ship, land, ci-fail, wt
bun run typecheck             # tsrs
bun run lint                  # type-aware Oxlint and bun fmt --check together (fix: bun run format)
bun run bundle                # dist/v1/ from sources/ (--include-fixtures for a preview)
bun run attribution           # regenerate ATTRIBUTION.md (attribution:check in CI)
bun run coverage [<root>] [--json]   # verbatim, paraphrased and original text blocks per release (default root sources/)
bun run spec:check            # spec traceability
bun run draft <book> <type> [--out <dir>] | <book> --ids   # draft records, or the list of ids, from the corpus to raw/draft/
bun run text:check [<sourceId>] [--id <entity id>…]   # compare verbatim text in sources/ with the corpus; quote only its summary
bun run extract [--pdfs <dir>] [--out <dir>] [--force]   # build raw/corpus/ from the PDFs
bun run corpus find|grep|blocks|show|page|cite|errata|check-citations   # read the corpus; -e takes several queries, --brief/--width shorten; cite prints the Rules: line
bun run extract:verify        # check the built corpus
bun run aon-check --list <file> | <corpus id> <url>… [--refresh | --offline] [--show]   # compare corpus text with its AoN pages (limits: AON-002)
bun run reserved:sweep [--check]   # recompute reserved-terms.yaml from raw/corpus (pins kept); --check only reports
bun run guard                 # no PDFs/raw tracked, legal notices present
bun run release:check         # package.json version vs. tags and CHANGELOG.md
bun run checks                # spec:check, release:check, lint, typecheck, validate, validate:fixtures and attribution:check together
```

**Releases.** Delta publishes on every push to `main`, semver on a push that changes `version` (`.github/workflows/publish.yml`; rules [docs/specs/release.md](docs/specs/release.md)). Cutting a release, recovery, the release scripts and the fork variables (`SF2E_SCHEMA_REPO`, `SF2E_SCHEMA_VERSION`): [docs/versioning.md](docs/versioning.md). Don't merge workflow edits while a release is pending, and don't tag by hand (a refused tag is the one exception).

## How work is done: Spec-Driven Development (mandatory)

[telescope's docs/workflow.md](https://github.com/goodmustache/telescope/blob/main/docs/workflow.md) covers the board (GitHub Project [goodmustache #1](https://github.com/orgs/goodmustache/projects/1)), plans, reviews, subagents, commits and pull requests for all repos; the spec loop is [docs/specs/README.md](docs/specs/README.md).

- Spec first: update the living spec **before** code. Tests cite requirement IDs as `[AREA-NNN]`.
- CodeQL (`.github/workflows/codeql.yml`) must report no open alert in the PR's diff. Run `legal-check` when game data, UI text, branding, network calls or dependencies change.
- A schema change starts as an sf2e-schema spec and gets a semver tag; each consumer treats a pin bump as its own spec.
- **Cite rules in code.** Code implementing a rule, modifier, adjustment or errata carries one `Rules: <book title> › <level> › … › <entry>` line per source (e.g. `Rules: Starfinder Player Core › Conditions Appendix › List of Conditions › Off-Guard`; `bun run corpus cite <id>` prints it). Every printed level in title case; a heading printed again below a same-named level is its own level; no level from the PDF bookmarks or table of contents alone (Chronicle Sheet is the one exception); parentheses kept; boxed sidebars count; chapter numbers and side tabs omitted; no page, line or gloss. The book title comes from `tools/extract/books.yaml`. Check each new proper-noun level against `reserved-terms.yaml` (DATA-016). Rule-shaped code with no book source says `Modelling choice: <why>`. Errata and Society rulings cite their document and section.
- **Rulings log.** [telescope's `docs/rulings.md`](https://github.com/goodmustache/telescope/blob/main/docs/rulings.md) is the single record of rulings against the official rules (books silent, ambiguous or conflicting, or a deliberate deviation). Work here that makes or depends on a ruling adds or updates its entry there, in a telescope PR. Data authored under a ruling (e.g. the "1 + Int (if it's positive)" language counts) links the ruling's heading (`https://github.com/goodmustache/telescope/blob/main/docs/rulings.md#ruling-nnn`), never the bare `RULING-NNN` ID.

## Hard rules

- **Never commit source PDFs** or raw extraction output (`*.pdf`, `raw/`). The books live in `Starfinder PDFs/` beside the repo checkouts. Hooks and CI gate: GUARD-001, GUARD-004, [DATA-006](docs/specs/data-pipeline.md), [DATA-022](docs/specs/data-pipeline.md).
- **Read rules from the corpus** (`raw/corpus/`); PDFs are the fallback for tables, icons and `needsReview` blocks.
  - Never paste corpus text, AoN text or `raw/aon/` reports into repos, issues or PRs; a block's `class` is a heuristic, not legal clearance.
  - Never read the PDF folder's `Supplement/` subfolder (`extract` skips it via books.yaml `skipDirs`).
  - Society scenario PDFs contribute only their Chronicle Sheet pages (pages with a Chronicle Code); never extract or read the other pages, except that a scenario's ORC attribution may be read from any page.
  - Run from a linked worktree, `bun run extract` still writes the main checkout's `raw/corpus/`; copy that folder first if you need the old one.
  - A PDF added to the folder has its date (`YYYY-MM-DD`) in the filename when it is an errata, FAQ or web page, and one saved from the web carries its source URL in its metadata.
- **Never edit `guard-git/`** (a subtree shared with the other repos), and never run `bun install` in it. CI's `bun scripts/guard-git-drift.mjs` checks it is the tree of a guard-git tag; the maintainer pulls releases with `git subtree pull -S` (`guard-git/README.md`).
- **Legal.** Keep the Paizo Community Use Policy notice, the ORC notice and attribution in `LEGAL.md` verbatim. Mechanics text may be reproduced verbatim under ORC, with attribution; Reserved Material (proper nouns beyond names, lore, flavor, story, dialogue, art, trade dress) can't be copied. No Paizo art, logos or trade dress.
- **Free, with no tracking.** No analytics, telemetry, ads, accounts, gates, third-party fonts or CDNs. The app, the published site and the data contact no network origins beyond `'self'` and `goodmustache.github.io`. Of the local tools, only `bun run aon-check` reads a third-party rules site: Archives of Nethys, within the limits of AON-002. Development and release tools (`git`, `gh`, `bun install`) are outside this origin limit, not outside the ban on tracking. Any other new origin needs the maintainer's approval.
- **Companion, not a game engine.** Telescope calculates the character's numbers with breakdowns and tracks state the player enters; it doesn't adjudicate outcomes or run encounters or NPCs.
- **Never force-push `main`.** On a pull request branch, `git push --force-with-lease` may replace pushed commits, never plain `--force`. Push only when the user asks.
- `docs/superpowers/**` are dated cycle records, not current behaviour; `docs/specs` wins on conflict.

## Tooling

- Set `DO_NOT_TRACK=1` in your shell so Bun uploads no crash reports (`bunfig.toml` sets `telemetry = false`, but the guards, the Claude Code hook, the language-server wrapper and the schema install run Bun with an empty `--config` that skips it); CI sets it at workflow level.
- Bun, Oxlint and tsrs (versions pinned in `package.json`; `tsrs-lint` runs the type-aware lint), `jq` and `bash` (the workflow tests), `/bin/dash` (the test stubs), `git`, `gh` and `tar` (the release scripts).
- Run `scripts/setup-claude.sh` once per clone: it sets `core.hooksPath` to `guard-git/githooks` (the Claude Code hook blocks commits and branch moves until it is set) and installs the plugins enabled in `.claude/settings.json`.
