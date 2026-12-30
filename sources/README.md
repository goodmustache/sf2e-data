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

The shape of every record (`Source`, `SourceRelease`, `Entity`, `Override`) and its body members is defined by [sf2e-schema](https://github.com/goodmustache/sf2e-schema) (pinned at v0.12.0); see its `model.md`. YAML keys are the proto3 JSON names (lowerCamelCase). `bun run validate` checks each file against the strict JSON Schema, `fromJson` and protovalidate, then each assembled release as a `ReleaseBundle`.

## Hands and grenades

Every weapon and shield sets `hands`, 0 included. An unarmed attack that needs no hand leaves it unset. A weapon in `weapon-group.grenade` has the `grenade` trait. `bun run validate` checks these ([DATA-002, DATA-015](../docs/specs/data-pipeline.md)). Where a book prints no value in the usual place, the data uses these:

| Item                                                                                                                                                                               | Value               | Basis                                                                                                                                                                                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A shield that is held (PC p. 250)                                                                                                                                                  | `hands: 1`          | Printed on the shield bash row (PC p. 264), whose statistics a shield attacks with (PC p. 250); the shield table has no Hands column (PC p. 251) ([RULING-065](https://github.com/goodmustache/telescope/blob/main/docs/rulings.md#ruling-065)) |
| A shield with the `compact` or `retractable` trait: the compact, irising and phase shields (PC p. 251), the beauty barrier, overlord buckle and watchful timepiece (TC p. 93)      | `hands: 1`          | Inferred: it doesn't occupy the hand, but raising it needs that hand (PC pp. 250–251) ([RULING-065](https://github.com/goodmustache/telescope/blob/main/docs/rulings.md#ruling-065))                                                            |
| A shield that isn't held: the deflecting field and any other with the `installed` trait (PC pp. 250–252), the independent obstructobot (TC p. 93), the Chitinous Shield (GA p. 39) | `hands: 0`          | Inferred from the text ([RULING-065](https://github.com/goodmustache/telescope/blob/main/docs/rulings.md#ruling-065))                                                                                                                           |
| The fist (PC p. 264)                                                                                                                                                               | `hands: 1`          | Printed                                                                                                                                                                                                                                         |
| The solar strike (GG p. 164)                                                                                                                                                       | `hands: 1`          | Inferred from the text, which asks for a free hand. A character with their energy wings out needs none; `hands` can't say so ([RULING-065](https://github.com/goodmustache/telescope/blob/main/docs/rulings.md#ruling-065))                     |
| Installed weapons (TC p. 111)                                                                                                                                                      | `hands: 0`          | Inferred; their table has no Hands column ([RULING-043](https://github.com/goodmustache/telescope/blob/main/docs/rulings.md#ruling-043), [RULING-065](https://github.com/goodmustache/telescope/blob/main/docs/rulings.md#ruling-065))          |
| The injection shotgun (TC p. 100)                                                                                                                                                  | `hands: 2`          | A default: the cell is blank, and this is the value on Archives of Nethys ([RULING-065](https://github.com/goodmustache/telescope/blob/main/docs/rulings.md#ruling-065))                                                                        |
| The grenade launcher (PC p. 281)                                                                                                                                                   | no weapon `groupId` | Printed without a group or the grenade trait. Its `hands` is printed, 2                                                                                                                                                                         |

PC is Player Core, TC Tech Core, GA Galactic Ancestries and GG Galaxy Guide.

## Reserved terms

`reserved-terms.yaml` sits next to the data root: `<repo>/reserved-terms.yaml` for `sources/` and `fixtures/reserved-terms.yaml` for `fixtures/sources/`. It is a list of `{ term, allowAsName }` entries, each optionally `pinned: "<reason>"`. A whole-word, case-sensitive hit on an `allowAsName: false` term in author-written prose is a validation error. `allowAsName: true` terms are known names and are allowed everywhere. The check scans the prose fields only (text blocks, including those of notes and the feat prerequisite/frequency/trigger/requirements text, labels, prompts, action activity text, item usage, trait values, override reasons and errata refs, release labels), not names, ids or references. The real list holds the setting terms of every attributed work (names only; `allowAsName: true` entries cover names the works' ORC text uses). When a book or errata joins the corpus, add the new book's setting names as candidate terms (`allowAsName: false`) and run `bun run reserved:sweep` ([DATA-032](../docs/specs/data-pipeline.md); `--check` reports without writing). Read the change report; pin any judgement the rules miss, with a short reason (`pinned: "<reason>"`), and the sweep keeps it. For a `? X Lore` line, look X up on Archives of Nethys: if it hosts X, list `X Lore` as true, pinned `AoN: hosted`; if not, list it as false, pinned `AoN: not hosted`. Explain each pin in the description of the pull request that changes `reserved-terms.yaml`. Terms stay printable ASCII, sorted, one per entry, and apostrophe twins (straight and curly) are one term. The fixture list holds one invented `allowAsName: true` term. A missing or malformed list is an error. The real list starts with a legal statement in `#` comments (the loader ignores them): it lists Paizo proper nouns, which are Reserved Material, used only as descriptive references under Paizo's Community Use Policy, and it is not game data and is not licensed under the ORC License. Keep the statement when the list is regenerated.

### Other files of Paizo names

Prefer `reserved-terms.yaml`. A new file listing Paizo proper nouns outside `tools/` (which the ORC grant doesn't cover) needs a legal statement like that list's and its own exception in `LICENSE` and `NOTICE`. Those two change only with the maintainer's explicit approval, together with the wording `scripts/repo-guard.mjs` requires.

## Text origin

Every text block has an `origin` of `TEXT_ORIGIN_VERBATIM_ORC`, `TEXT_ORIGIN_PARAPHRASE` or `TEXT_ORIGIN_ORIGINAL`. Verbatim text is mechanics only. Reserved Material (lore, flavor, story, dialogue, and proper nouns beyond names and descriptive references) must be left out or paraphrased. See [LEGAL.md](../LEGAL.md) and [CLAUDE.md](../CLAUDE.md).

Prefer `TEXT_ORIGIN_VERBATIM_ORC` wherever the text is mechanics. Each extracted block is compared with the matching Archives of Nethys (AoN) page as [docs/specs/aon-check.md](../docs/specs/aon-check.md) sets out. If they match, the block is stored verbatim in the book's own wording (AoN's rendering is used for layout clean-up only), with the book page. If they differ, the book wins: the block is checked against the PDF, stored in the book's wording, and the difference is logged for errata and FAQ triage. Text that AoN lacks, or that wasn't compared, is stored as `TEXT_ORIGIN_VERBATIM_ORC` only after a check against the PDF, and the pull request says so. The full rule is in [CLAUDE.md](../CLAUDE.md) ("Use as much official text as possible").

Run `bun run validate` before committing, and `bun run attribution` after adding or changing a `source.yaml`.
