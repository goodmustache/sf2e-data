# sources/

Real game data lives here, one folder per source. This folder is empty until the first source is added (roadmap S7a).
Invented test data lives in [`fixtures/sources/`](../fixtures/sources/) and uses the same layout.

## Layout

```
sources/
  <sourceId>/
    source.yaml                       # Source
    <YYYY-MM-DD>/                     # one folder per release; every release is kept
      release.yaml                    # SourceRelease
      entities/<id-prefix>/<id>.yaml # one Entity per file, e.g. entities/feat/feat.quick-reload.yaml
      overrides/<targetId>.yaml       # Override of an entity from an earlier release
```

- `<sourceId>` is lowercase kebab-case and equals `source.yaml`'s `id`.
- The release folder name equals `release.yaml`'s `releaseDate`.
- Entity ids are canonical `<id-prefix>.<slug>` (e.g. `feat.quick-reload`). The id prefix is the entity's body member name with `_` changed to `-` (`class_feature` becomes `class-feature`). The file name is the id, and the folder is the id prefix (`entities/class-feature/class-feature.<slug>.yaml`).
- Dates (`releaseDate`, `retrievedOn`, `provenance.releaseDate`, `supersedes[].releaseDate`) are quoted strings, e.g. `"2026-01-01"`.
- Enum values use their full schema names, e.g. `SOURCE_KIND_RULEBOOK`, `LICENSE_ORC`, `TEXT_ORIGIN_VERBATIM_ORC`, `OVERRIDE_OP_REPLACE`.
- Consumers choose which sources to use. Sources are additive: a source changes another only through the relations its `source.yaml` declares (`amends` for errata and FAQs, `revises` for remasters), and needs another only through `requires` or the core source (`core: true`). See sf2e-schema `docs/model.md` "Release order".

## Records

The shape of every record (`Source`, `SourceRelease`, `Entity`, `Override`) and its body members is defined by [sf2e-schema](https://github.com/goodmustache/sf2e-schema) (pinned at v0.9.0); see its `model.md`. YAML keys are the proto3 JSON names (lowerCamelCase). `bun run validate` checks each file against the strict JSON Schema, `fromJson` and protovalidate, then each assembled release as a `ReleaseBundle`.

## Reserved terms

`reserved-terms.yaml` sits next to the data root: `<repo>/reserved-terms.yaml` for `sources/` and `fixtures/reserved-terms.yaml` for `fixtures/sources/`. It is a list of `{ term, allowAsName }` entries. A whole-word, case-sensitive hit on an `allowAsName: false` term in author-written prose is a validation error. `allowAsName: true` terms are known names and are allowed everywhere. The check scans the prose fields only (text blocks, including those of notes and the feat prerequisite/frequency/trigger/requirements text, labels, prompts, action activity text, item usage, trait values, override reasons and errata refs, release labels), not names, ids or references. The real list holds the setting terms of every attributed work (names only; `allowAsName: true` entries cover names the works' ORC text uses). When a book or errata joins the corpus, rerun the ORC-text sweep. First add the new book's setting names as candidate terms (`allowAsName: false`), alongside the existing terms. Then, for every term of every class, search only the mechanics text of every book: a rules entry's name (its heading) and the blocks that state its effects (trait, prerequisite, frequency, trigger and requirements lines, action and check text, granted skills, Lore and languages, item stat lines, starship and vehicle ability lines, the check, threshold, vulnerability and countermeasure lines of hacking and research stat blocks, spell effect text, trait definitions, language tables), including table cells. Descriptive lead-ins, faction, ancestry, settlement and creature lore, GM advice, worked examples, sidebars, item flavour and adventure text are never mechanics. Match marker words case-sensitively as printed. A term with a hit of its own in mechanics text is `allowAsName: true`; otherwise it stays `false`. A banned name inside a rules name gives a true phrase (feat, heritage, archetype, creature, item, boon or language name) and leaves the bare term false, and a heading-derived phrase takes the casing the mechanics text uses (list both casings when both occur). A Lore skill that a rules option grants (background, feat or heritage) is listed as its whole phrase "X Lore", true, and leaves the bare noun as it is. Any other Lore skill named in mechanics text, such as one in an example or a list, is named for a proper noun plus "Lore": look the proper noun up on Archives of Nethys without "Lore", and list "X Lore" as true only when the noun is hosted there. A heritage name printed only as its all-caps heading (no running-text form in any book) is listed in title case and in Paizo's running-text casing (proper noun capitalised, ancestry noun lowercase), unless a true term already covers the title case. Mechanics is judged clause by clause: a story tail or introduction clause inside an effect or rules block is not mechanics text, so a term that only such a clause names stays `false`. Explain any hand-made exception in the description of the pull request that changes `reserved-terms.yaml`. Terms stay printable ASCII, sorted, one per entry, and apostrophe twins (straight and curly) are one term. The fixture list holds one invented `allowAsName: true` term. A missing or malformed list is an error. The real list starts with a legal statement in `#` comments (the loader ignores them): it lists Paizo proper nouns, which are Reserved Material, used only as descriptive references under Paizo's Community Use Policy, and it is not game data and is not licensed under the ORC License. Keep the statement when the list is regenerated.

Every text block has an `origin` of `TEXT_ORIGIN_VERBATIM_ORC`, `TEXT_ORIGIN_PARAPHRASE` or `TEXT_ORIGIN_ORIGINAL`. Verbatim text is mechanics only. Reserved Material (lore, flavor, story, dialogue, and proper nouns beyond names and descriptive references) must be left out or paraphrased. See [LEGAL.md](../LEGAL.md) and [CLAUDE.md](../CLAUDE.md).

Prefer `TEXT_ORIGIN_VERBATIM_ORC` wherever the text is mechanics. Each extracted block is compared with the matching Archives of Nethys (AoN) page. If they match after normalizing layout artifacts and AoN's cross-reference wording, the block is stored verbatim in the book's own wording (AoN's rendering is used for layout clean-up only), with the book page. If they differ, the book wins and the difference is logged for errata and FAQ triage. The full rule is in [CLAUDE.md](../CLAUDE.md) ("Use as much official text as possible").

Run `bun run validate` before committing, and `bun run attribution` after adding or changing a `source.yaml`.
