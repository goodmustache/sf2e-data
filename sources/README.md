# sources/

Real game data lives here, one folder per source.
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

The shape of every record (`Source`, `SourceRelease`, `Entity`, `Override`) and its body members is defined by [sf2e-schema](https://github.com/goodmustache/sf2e-schema) (pinned at v0.14.0); see its `model.md`. YAML keys are the proto3 JSON names (lowerCamelCase). `bun run validate` checks each file against the strict JSON Schema, `fromJson` and protovalidate, then each assembled release as a `ReleaseBundle`.

## Hands and grenades

Every weapon and shield sets `hands`, 0 included. A free-hand weapon keeps the number that its table prints. A printed choice such as "1 or 2" is no number: the draft leaves `hands` out with a TODO, and the author settles it. An unarmed attack that needs no hand leaves it unset. A weapon in `weapon-group.grenade` has the `grenade` trait. `bun run validate` checks these ([DATA-002, DATA-015](../docs/specs/data-pipeline.md)). Where a book prints no value in the usual place, the data uses these:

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

Prefer `TEXT_ORIGIN_VERBATIM_ORC` wherever the text is mechanics, in the book's own wording, typos included. Text is stored from the corpus. Only questionable text is compared with Archives of Nethys; [CLAUDE.md](../CLAUDE.md) ("Use as much official text as possible") says which text that is and what follows from the comparison.

## Authoring rules

`bun run draft` writes draft records from the corpus to `raw/draft/` ([DATA-045](../docs/specs/data-pipeline.md)). A run replaces the type's earlier drafts, so copy a draft out before you edit it. A person finishes each one by these rules, and `bun run text:check` compares the stored text with the corpus ([DATA-044](../docs/specs/data-pipeline.md)).

### Ids

- The slug is the printed name without apostrophes, straight or curly: `item.smugglers-grip`.
- `name` is in title case, as the book prints its headings, also where a glossary or a table cell prints small letters: `Aberration`. Small words such as "of", "the" and "with" stay small inside a name.
- When one book prints a name for several entities of a type, each gets the name of what owns it: `class-feature.weapon-specialization-envoy`. A feat that a book prints once for several owners is one entity.
- When a book entered later prints a different entity with a name already used, the first keeps its slug. The later one gets its owner's name, or the book's when it has no owner: `background.gambler-galaxy-guide`.
- Traits resolve by name, so a trait name stays one entity.
- An action printed on its own inside a class feature is a `class-feature` that its parent grants, because archetypes grant some of them. When it has its parent's name, one entity holds both texts.
- An option that a table names and that has no entry in the book, such as "Mystic Luminary" (PC p. 121), isn't entered.
- An action that the book prints as an entry of its own outside a class, feat, ancestry or item is an `action`. Cast a Spell and Activate an Item are general rules, not entries.
- A later book's reprint of an action, ritual or material already entered isn't entered again. A different action of the same name gets its owner's name in the slug.
- A material is named without "Ammunition": `material.cold-iron`.

### Text

1. Mechanics text is verbatim, in the book's order. A line that has a field (traits, prerequisites, frequency, trigger, requirements, traditions, and a ritual's cost, secondary casters, primary check and secondary checks) isn't repeated in `text`. When a field holds only a part of a line, that part is left out and the rest of the line stays, such as the Cost after a spell's Cast. An action's Skills line isn't repeated either, unless it ends in "others", which no field holds: then the whole line stays.
2. Whole sentences that carry no rule are left out, usually the first one or two. So are deity titles, Areas of Concern, and the setting's names in the Lore skill's lists: a sentence or list item with such a name is left out whole when it carries no rule, else paraphrased without the name. A sentence is never cut. One that mixes a rule with Reserved Material is paraphrased, in a block of its own.
3. An entity has one text block for each entry and origin, with the page where the block starts. An entity can hold several entries: a trait that the book defines more than once, a feat or class feature and its action of the same name, an ancestry, skill or condition and the text printed under its heading, such as abilities and boxes, or an action and the general text of the section of its name ([DATA-049](../docs/specs/data-pipeline.md)). A skill's printed actions are entities of their own. A table or statistics block that the book prints apart from its entry is a further block with its own page. In a table cell, and as the mark at the start of a table's note, a raised footnote mark is stored as a superscript digit, such as `item¹`.
4. An action that the book prints twice is one entity. Its fields come from the main list (PC pp. 408–411, 430–432), and the other printing is a further block. A second printing that another entity already holds, such as Push Off in `condition.untethered`, stays there only.
5. A box or table with a rule goes by this order. What an entity already holds stays only there. Else a box or table with a rule for named actions or rituals is a further block, with its page, on each of them. Else it isn't entered: lists, story, advice and general rules.
6. The grade lines of a material stay in `text` beside the fields, because only they hold the craft requirements.
7. Action icons are written as the corpus writes them, `[one-action]`.
8. An entry whose description is only flavor, such as most weapons, armor and shields, gets one original sentence. It is written from the name and the statistics, not from the description. A trait that the book uses and never defines gets one too.
9. The corpus's `orc` class is a hint, not a clearance. A name in rules text that isn't in `reserved-terms.yaml` is added there as a candidate ([Reserved terms](#reserved-terms)) before the entry that needs it. An ordinary word that the book also uses as a name, such as Heaven or the Void, is allowed and isn't listed.
10. A printed label that opens a rule but isn't part of its sentence, such as "Exploit:" or a key term's name, is an original text block of its own when `text:check` refuses it in front of the rule. The verbatim block with the rule follows it, and both have the page of the rule. The label block holds only the printed label (`subclass.ghost`) or, where the bare label would be unclear, a short lead-in that names the term (`class.operative`, "gun"). It never restates the rule.

### Effects

- Every effect that a field can express is entered, at every level. Text that only changes play gets no effect. A bonus that depends on the situation is a note on its statistic.
- `automation` is full when the fields hold all that the sheet shows, partial when a note holds some of it, and none when the entry is text only.
- The text of a note that sums up a printed rule is `TEXT_ORIGIN_PARAPHRASE`. A note that repeats the printed sentence is `TEXT_ORIGIN_VERBATIM_ORC` with its page.
- A frequency is text. `resource` is for pools.
- Conditions get their value, maximum and overrides, and no effects.
- A choice that the text has the player make during daily preparations sets `remadeDaily`. Only `choiceSet`, `grantFeatSlot` and `grantLanguage` can have it. Prepared spells, invested items and resources that return daily don't.
- A choice of one language from a printed group is an option list in which each option gates one fixed language. Languages that the character already knows from the same entry are left out of the list.
- A Speed that the text gives as an ancestry's base land Speed is entered as that ancestry's number.
- Every grant that trains a skill sets `onRedundant: ON_REDUNDANT_CHOOSE_SKILL` ([RULING-002](https://github.com/goodmustache/telescope/blob/main/docs/rulings.md#ruling-002)). Two cases differ: `ON_REDUNDANT_CHOOSE_ANY_SKILL` where the entry prints any skill as the replacement for its Lore ([RULING-078](https://github.com/goodmustache/telescope/blob/main/docs/rulings.md#ruling-078)), and `ON_REDUNDANT_GRANT_ENTITY` with a `redundantGrant` where it prints a feat as the replacement: Harmonic Sensitivity (PC p. 64) and Akitonian Ysoki (PC p. 79).
- A fixed grant of a named feat that has prerequisites sets `ignorePrerequisites`, also when the entry prints no waiver or itself gives what the feat needs: the builder judges the prerequisites before the player's picks are made. A feat that the player picks, or gains through an archetype feat, gets it only when the entry waives the prerequisites ([RULING-066](https://github.com/goodmustache/telescope/blob/main/docs/rulings.md#ruling-066)). No check finds a missing one.
- A language count of "1 + Int (if it's positive)" is the `Expr` 1 + max(0, Intelligence modifier) ([RULING-010](https://github.com/goodmustache/telescope/blob/main/docs/rulings.md#ruling-010)).
- On an item with the invested trait ([RULING-021](https://github.com/goodmustache/telescope/blob/main/docs/rulings.md#ruling-021)), no check catches a mistake in these:
  - A benefit that needs investing is `ACTIVATION_WHILE_INVESTED`, or `ACTIVATION_TOGGLED` when the player turns it on. Each toggled effect needs the item invested too, also one for a mundane benefit.
  - Any other mundane benefit needs no investing. It is `ACTIVATION_PASSIVE` or another `ACTIVATION_WHILE_*`.
  - When the printed usage is worn or held, the `when` of each `ACTIVATION_WHILE_INVESTED` and `ACTIVATION_TOGGLED` effect has a `GEAR` term for that usage. Left out are `grantSlot`, `grantHands` and a `modifyItem` with `grade`, whose `when` can't read gear. A resonant power of an aeon stone is the exception: its term names the host in place of the usage, with `host: true` and the stone in `hasInstalledIds`. A weapon with the aeon trait needs no state ([RULING-098](https://github.com/goodmustache/telescope/blob/main/docs/rulings.md#ruling-098)); a host that works only while worn, such as aeon armor, needs `worn`.

### Entries that another game's book prints

The Pathfinder Player Core may be read only for its license page and for what a Starfinder book names, or points to on a page of it, and only Pathfinder prints. The only thing pointed to so far is the table of regional languages (Player Core p. 51). `tools/extract/books.yaml` is the list of what that is: entries, and names read by hand from a table ([EXTRACT-045](../docs/specs/extraction.md)); `namedIn` records where a Starfinder book names or points to each. Only what is on the list may be entered. Such an entry is an entity of the source that names or points to it, with `provenance.printedIn` and an entry in the source's `reprints` ([DATA-042, DATA-046](../docs/specs/data-pipeline.md)). Its pages are that book's. The credit line and trademark notice of a `reprints` entry are copied word for word from the license page of the copy in use and compared with `LEGAL.md`. A difference goes to the maintainer.

- A spell gets its printed traditions only when Starfinder makes it generally available, because every caster of a tradition is offered its spells. Otherwise the printed traditions line stays in `text` ([RULING-074](https://github.com/goodmustache/telescope/blob/main/docs/rulings.md#ruling-074)).
- A name that no Starfinder book prints and that isn't on the list in `tools/extract/books.yaml` stays a note ([RULING-072](https://github.com/goodmustache/telescope/blob/main/docs/rulings.md#ruling-072)).

## Before committing

Run `bun run validate` before committing, and `bun run attribution` after adding or changing a `source.yaml`.
