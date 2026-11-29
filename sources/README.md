# sources/

Real game data lives here, one folder per source. This folder is empty until the first source is added (roadmap S7a).
Invented test data lives in [`fixtures/sources/`](../fixtures/sources/) and uses the same layout.

> **Provisional shape.** The field names below are a provisional version of the proto3 JSON mapping (lowerCamelCase keys) of the [sf2e-schema](https://github.com/goodmustache/sf2e-schema) model. They will be finalized by sf2e-schema S1, and JSON Schema validation is wired in at S2.

## Layout

```
sources/
  <sourceId>/
    source.yaml                       # Source
    <YYYY-MM-DD>/                     # one folder per release; every release is kept
      release.yaml                    # SourceRelease
      entities/<type>/<id>.yaml       # one Entity per file, e.g. entities/feat/feat.quick-reload.yaml
      overrides/<targetId>.yaml       # Override of an entity from an earlier release
```

- `<sourceId>` is lowercase kebab-case and equals `source.yaml`'s `id`.
- The release folder name equals `release.yaml`'s `releaseDate`.
- Entity ids are canonical `<type>.<slug>` (e.g. `feat.quick-reload`). The file name is the id, and the folder is the type.
- Consumers choose which releases to use. Later releases override earlier ones.

## Records

| Record | Fields |
|---|---|
| Source | `id`, `title`, `kind`, `productCode`, `publisher`, `license`, `attribution` (verbatim), `trademarkNotice` (verbatim), `authors[]` |
| SourceRelease | `sourceId`, `releaseDate`, `label`, `retrievedOn`, `supersedes[]` |
| Entity | `id`, `type`, `name`, `level`, `traits[{name, value}]`, `text[{origin, markdown, page}]`, `provenance{sourceId, releaseDate, page}` |
| Override | `targetId`, `op` (`REPLACE`, `PATCH`, `REMOVE` or `ADD`), `reason`, plus `entity` (REPLACE/ADD) or `patch` (PATCH) |

Every text block has an `origin` of `VERBATIM_ORC`, `PARAPHRASE` or `ORIGINAL`. Verbatim text is mechanics only. Reserved Material (lore, flavor, story, dialogue, and proper nouns beyond names and descriptive references) must be left out or paraphrased. See [LEGAL.md](../LEGAL.md) and [CLAUDE.md](../CLAUDE.md).

Prefer `VERBATIM_ORC` wherever the text is mechanics. Each extracted block is compared with the matching Archives of Nethys (AoN) page. If they match after normalizing layout artifacts and AoN's cross-reference wording, the block is stored verbatim from AoN's clean rendering, with the book page. If they differ, the book wins and the difference is logged for errata and FAQ triage. The full rule is in [CLAUDE.md](../CLAUDE.md) ("Use as much official text as possible").

Run `pnpm validate` before committing, and `pnpm attribution` after adding or changing a `source.yaml`.
