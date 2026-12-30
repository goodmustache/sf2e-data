# Design: aon-check and verbatim coverage (S7b, sf2e-data)

Card: goodmustache project #1, S7b "aon-check" (telescope#407). It turns the rule "Use as much official text as possible, confirmed against Archives of Nethys" in `CLAUDE.md` into requirements and two commands. S7c (telescope#319) uses both while it ingests Player Core.

## Goal

- `bun run aon-check` compares corpus text with its Archives of Nethys (AoN) page, block by block, so a person reads differences instead of every line.
- `bun run coverage` reports, for each release, how many stored text blocks are verbatim, paraphrased or original.

## Not in scope

- Writing anything into `sources/`. S7c does that, after review.
- Finding AoN pages, fixing the extraction (telescope#344) or deciding errata.
- Pathfinder's AoN site. The eight listed Pathfinder entries were compared by hand.
- Statistics that the book prints only as rows of a shared table (weapons, armor, shields, improvements). See [Limits](#limits).

## Decisions

1. **The book is the source of truth.** The stored text is the book's wording, also on a match; the card's "from AoN's clean rendering" means layout only. Mechanics text that differs is still stored as `TEXT_ORIGIN_VERBATIM_ORC` once a person has checked it against the PDF, and the difference is logged.
2. **A match confirms wording and nothing else.** It never says that text is mechanics or may be published; the maintainer decides that when reviewing the data pull request. The corpus `class` can't decide that: lore inside an entry has class `orc`.
3. **A wrong `match` is the worst result.** When the tool can't tell, it says `differs`.
4. **Fetching is a capped, paced batch** from a hand-written list, which needs changes to the [project rules](#changes-to-project-rules).
5. **Everything with book or AoN text stays under `raw/aon/`**, lists included. Tests use invented text.
6. **No new dependency.** Pages are parsed with Bun's `HTMLRewriter`, which leaves character references such as `&#x2B;` undecoded, so the parser decodes them.

## What AoN pages look like

Seen on 22 pages on 2026-12-29: feats, a spell, creatures, a weapon, an armor, an upgrade, items with and without grades, actions, a condition, an ancestry and its heritages, a class, a background, an archetype, a hazard, a vehicle, and the licence, contact and support pages.

| Observation                                                                                                                                                                                                                                                                                                         | Consequence                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Pages are complete server-rendered HTML with the entry in `<main>`; an action page may have no `<h1>`                                                                                                                                                                                                               | No browser needed; only a first page needs a heading                    |
| Lists of entries are filled in by script                                                                                                                                                                                                                                                                            | The tool can't and doesn't discover pages                               |
| An activation or nested action can be a placeholder (`template-build-action` with an action id) that a browser fills from the action's page                                                                                                                                                                         | A list may name that action page; an unfilled placeholder is reported   |
| Heritages are on a sub-page of the ancestry                                                                                                                                                                                                                                                                         | An address may have one sub-page name                                   |
| Trait definitions, specialization effects, "Paizo Clarification" boxes, Recall Knowledge, elite and weak values, the creature family's table and text, and the lines "Archetypes", "Feats Requiring …", "Complexity Simple" and "Vehicle Type" surround the entry; "Complexity Complex" is the book's trait Complex | Left out as AoN additions; a clarification is reported as a triage hint |
| Labelled fields can be in another order (Frequency before Prerequisites)                                                                                                                                                                                                                                            | Fields are matched by label                                             |
| Each grade of an item has its own heading, "(Tactical) Item 3", with separate fields; the book prints "Type tactical; Level 3; Price …"                                                                                                                                                                             | Both are read as a grade heading                                        |
| Prices have a thousands separator on some pages only                                                                                                                                                                                                                                                                | Ignored in numbers                                                      |
| Commas and semicolons between fields are often drawn by style sheet                                                                                                                                                                                                                                                 | The parser adds them                                                    |
| The book's "Upgrade 3" is AoN's "Item 3", "Item 2" is "Item 2+", "3rd" is "Level 3"                                                                                                                                                                                                                                 | Headings compare by parsed parts, not words                             |
| Class and ancestry pages hold many corpus entries                                                                                                                                                                                                                                                                   | The entry is looked up by heading                                       |
| AoN drops or rewrites page references, not always the same way                                                                                                                                                                                                                                                      | [Cross-references](#cross-references)                                   |

No page seen, the licence, contact and support pages included, states terms for automated access. There is no `robots.txt`.

## Command: `aon-check`

```text
bun run aon-check --list <file> [--refresh | --offline] [--show]
bun run aon-check <corpus id> <url> [<url>…] [--refresh | --offline] [--show]
```

`<corpus id>` is an entry id or a block id. A block id serves the run-in paragraphs that have no entry of their own ("Carbon Skin: …"): the printed name before the colon is then the name, and the item also covers the paragraphs after it up to the next "Name:" paragraph or heading. A list is YAML, under `raw/aon/lists/`:

```yaml
- id: <corpus id>
  urls: [<page of the entry>, <page of a nested action>…]
  as: <the page's name, only when it differs from the book's>
```

The whole list is checked before the first request; one bad item refuses the run.

Exit codes: 0 every entry is confirmed; 1 anything else, so something needs reading; 2 the run could not finish.

### Fetching

- Addresses are `https://2e.aonsrd.com/<section>/<id>-<slug>`, where the section may have two parts and one sub-page name may follow. The slug is required, so a list shows what it names. A query, credentials, a port or an index page is refused.
- One request at a time, with at least 5 seconds between them, at most 25 per run and 100 in any 24 hours. A list that needs more pages than either limit leaves is refused before the first request. No option changes the limits.
- Runs share a lock and a request log in `raw/aon/`, so parallel or repeated runs keep to the same limits. Every request sent counts, 404s and redirects included. An unreadable log refuses the run. A lock names its process; one whose process is gone is taken over.
- Redirects are not followed; the new address is reported.
- 20 second timeout and 5 MB limit; the response must be HTML. No retries, no cookies. The User-Agent is `sf2e-data-aon-check`, with no contact details.
- A 404 or a redirect fails that page only. Any other failure stops the batch. After a 403 or 429, requests are refused for 24 hours, and after a 5xx for one hour. Pages already fetched are kept and compared.
- A cached page is used unless `--refresh` is given.
- If AoN publishes a `robots.txt` or terms on automated access, stop using the command and ask the maintainer.

### Comparing

1. **Identity.** The first page, or one heading in it, must have the entry's name (or `as`). An action page without a heading uses its action name. Otherwise the result is `wrong-page`, naming both, and nothing is compared. When several headings have the name, each is tried and the best is used and named. A different level, type or action is a difference of the heading, not a wrong page. A name bridged by `as` is always reported as a note, and as `differs` when an erratum is linked to the entry, which may be a rename. The word "Background" after a background's name needs no `as`.
2. **Further pages.** Each must be the target of a placeholder in the entry's part of the first page. Its text takes the placeholder's position. A nested action that is its own corpus entry is checked as its own item, with the action's page as its first page; for the parent it is a note.
3. **Segments.** The entry's part of the page ends at the next heading of the same or a higher level, or at a heading that is its own corpus entry below this one in the corpus path. It becomes a list, in page order: heading, traits, one segment per labelled field, paragraph, list item and table row. A line break starts a new segment.
4. **Normalizing** changes only the forms below, on both sides.
5. **Matching.** Blocks and segments are aligned in printed order. A block matches when it equals one or more whole neighbouring segments. Part of a segment is never enough, a segment is used once, and an equal segment out of order is `differs`, marked `moved`. Two refinements:
   - Within one unbroken run of labelled fields, a label that occurs once under its heading may be in another place. A heading, an ability's name or an activation ends the run, so a field never moves to another ability. Repeated labels and degrees of success keep the printed order and stay with their ability.
   - In an item with grades, a block matches only under its own grade. The book's "Type …; Level …; Price …" line compares with the grade's heading and fields; one line that covers several of AoN's grades is `differs`.

| Normalized                         | How                                                                                                                                                    |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Whitespace                         | Any run is one space; a space after a hyphen between letters is ignored                                                                                |
| Curly quotes, ellipsis character   | Plain form                                                                                                                                             |
| Dashes                             | Hyphen, minus and en dash become one form, em dash another; never removed. A dash that is a whole field or cell means "no value", whichever dash it is |
| Action icons                       | One token for each kind; spaces around it ignored; "to" and "or" between them kept                                                                     |
| Bullets                            | A leading bullet is dropped; a block that is only a bullet joins the next one                                                                          |
| Case                               | In headings, field labels and trait lines only                                                                                                         |
| Thousands separator                | A comma between a digit and exactly three digits is ignored                                                                                            |
| Printed name of a run-in paragraph | "Name:" is compared with the heading, the rest with the text                                                                                           |
| Punctuation between two fields     | Ignored at a segment boundary only                                                                                                                     |

Compared as printed: every word, digit, sign, die, unit and hyphen, punctuation and case inside prose, and an icon's kind and presence.

- **Headings** compare name, level and actions. "2" and "2+" are listed as a note, as are three type pairs that only AoN's naming explains: Upgrade, Augmentation or Crystal in the book, Item on AoN. Any other level or type is a difference: Cantrip against Spell is a rule.
- **Traits** compare as a set of whole traits with their values ("volley 30 ft."), split at commas outside brackets and compared as one string when a trait's own value holds commas ("versatile A, C, E, or F"). A value on one side only is `differs`, marked `trait-value`.
- **Tables** compare each cell with its column heading and row label, so swapped headings are a difference. A table that holds only traits is a trait line.

### Cross-references

A block whose only differences are page references gets `match-ref`, and the report lists each one. The accepted forms are exact:

- a parenthesis with nothing but an optional "see", "as described in" or "as explained in", an optional title (the name of a heading in the corpus), and "page N" or "on page N": "(page 238)", "(see Casting Spells on page 298)";
- a parenthesis with nothing but a book title and a number, "(Alien Core 209)", the title being one from `books.yaml` with or without "Starfinder" or "Pathfinder";
- the end of a parenthesis that also holds a rule: in "(hover; page 209)" only "; page 209" may be missing;
- "on page N" or "see page N" in a sentence, with a page range, several pages or "of <book>".

On the AoN side the reference may be missing, or be replaced by words that are all in the book's own reference. Any other link text is `differs`, as is anything added that holds a number. "(needing a DC 40 test, as described on page 12)" holds a rule and is not a reference. A missing whole sentence, a chapter, a title alone, or a block that is only a reference stays `differs`.

### Results

| Result                                 | Meaning                                                                                                                             |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `match`                                | Equal after normalizing                                                                                                             |
| `match-ref`                            | Equal but for the listed page references                                                                                            |
| `differs`                              | Closest segment found; the report has a word diff                                                                                   |
| `book-only`                            | No similar segment on the page                                                                                                      |
| `aon-only`                             | A segment that no block used: lost by the extraction, Reserved Material or AoN's own addition. Look it up in the PDF; never copy it |
| `wrong-page`, `no-page`, `placeholder` | Not compared: identity failed, the page couldn't be read, or a nested action's page wasn't listed                                   |

Every block is compared, whatever its class or kind, because rules text is sometimes classed `reserved` or read as a caption or map label. Each result shows the class and any `reserved-terms.yaml` term in the text.

**Notes** are listed but don't stop an entry from being confirmed: a caption that isn't a whole sentence, or a map label that isn't running text, when it is `book-only`; a heading or caption that only repeats the name of a matched heading, which is set aside before matching; each nested action or subheading that is its own entry, by name; a field under a grade that repeats the common part's field word for word; a "no value" field that the book leaves out; and, when a block id was given, the page's labelled fields, tables and sections under other headings. Description paragraphs and list items that the given blocks don't cover stay `aon-only`. A result of `differs` is never a note, and a heading with a level, type or action is always compared. Errata linked to the entry in `errata.jsonl` are noted for every result, without claiming that AoN follows them. An entry counts as confirmed when all its other results are `match` or `match-ref`.

### Output

`raw/aon/` in the main checkout, behind the corpus's output guard (EXTRACT-002): `pages/` with address and date, `results/<book>.jsonl` with the latest results of each entry, and `differences.md`. A result stores the block's `textSha`, and is reported as stale when a later extraction changes the text.

The terminal shows counts, ids and result names, and how many blocks aren't class `orc` or hold a reserved term. Error messages hold no page text, and names and addresses from a page are escaped. `--show` prints the text after the warning "Read, never paste". The summary and `differences.md` always say: "A match confirms wording only. The maintainer decides which part of each block is mechanics, class `orc` included."

## Command: `coverage`

`bun run coverage [<root>] [--json]`, default root `sources`. For each release in release order it counts the text blocks in that release's own files by origin and entity type, gives the verbatim share, and lists each other block by file, field path and origin.

- A PATCH counts only the text its field mask applies; a REMOVE has none. An override takes its entity type from its target's id.
- A REPLACE, or a PATCH of a list or a whole message, repeats text it doesn't change, and that text counts in both releases. The output says so.
- A release without text blocks shows no share.
- It prints no text, needs no `raw/`, so it can run in CI. It says that paraphrased Reserved Material is correct and 100% is not the goal.
- Exit 0; or 2 for a missing root, a file that doesn't load or doesn't fit the schema. An existing root without sources, as today, reports no releases and exits 0.

## Changes to project rules

These need the maintainer's approval with this design.

| Where                                                                                        | New text                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CLAUDE.md`, "Free, with no tracking"                                                        | "The app, the published site and the data contact no network origins beyond `'self'` and `goodmustache.github.io`. Of the local tools, only `bun run aon-check` reads a third-party rules site: Archives of Nethys, within the limits of AON-002. Development and release tools (`git`, `gh`, `bun install`) are outside this origin limit, not outside the ban on tracking. Any other new origin needs the maintainer's approval."                                                                                                                                                                      |
| `legal-check` and `data-reviewer`, for the "one page at a time" sentence                     | "Archives of Nethys (AoN) is read by hand, or with `bun run aon-check` in small paced batches from a hand-written list of the entries being worked on, within the limits of AON-002. Never crawl it, generate lists or addresses by script, run batches in a loop, or change those limits without the maintainer's approval. Hand-written includes a list that a Claude session writes item by item for the work at hand." In both files, "under the Community Use Policy" after "lore that AoN hosts" becomes "by its own arrangement with Paizo". `data-reviewer` adds: "This reviewer never runs it." |
| `legal-check`, "No new network origins"                                                      | Adds: "The local `aon-check` command may read `2e.aonsrd.com` within AON-002."                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Pull request template                                                                        | "No new network origins (AON-002 covers `aon-check`), analytics, or tracking"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `CLAUDE.md`, "Never paste corpus text"                                                       | "Never paste corpus text, AoN text or `raw/aon/` reports into repos, issues or PRs"; the rest of the sentence, on `class`, stays                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `CLAUDE.md`, "Use as much official text as possible", and `sources/README.md`, "Text origin" | The comparison steps become a pointer to `docs/specs/aon-check.md`. The storage rules stay, with one addition: "Text that AoN lacks, or that wasn't compared, is stored as `TEXT_ORIGIN_VERBATIM_ORC` only after a check against the PDF, and the pull request says so." They still include "AoN is never the source of a text the book doesn't contain"                                                                                                                                                                                                                                                 |
| `CLAUDE.md`, Layout and Commands                                                             | `raw/aon/` and the two commands                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

`LEGAL.md`, `LICENSE` and `NOTICE` don't change.

## Requirements

`docs/specs/aon-check.md`: AON-001 command and list; AON-002 fetch limits, changed only with the maintainer's approval; AON-003 output folder and cache; AON-004 page segments and AoN's additions; AON-005 identity and further pages; AON-006 normalizing; AON-007 matching; AON-008 cross-references; AON-009 results, report and exit codes; AON-010 only `tools/aon-check/fetch.ts` reaches the network, and tests never do. `docs/specs/data-pipeline.md`: DATA-043 coverage.

## Testing

- Invented pages with the markup above, character references included, and invented blocks. The request function, clock and sleep are passed in, so tests make no request and don't wait.
- Each of these must break a `match`: a changed digit, die, sign, unit, hyphen, comma or capital in prose; a removed "not"; another, missing or extra action icon; a changed trait value; swapped sentences; two grades with their effects swapped; swapped column headings; a dash against an empty cell; a change next to a page reference; a parenthesis with a rule and a page; link text with other words; an effect moved to the next grade; Cantrip against Spell; the same degree of success swapped between two abilities; a Frequency, Trigger or Requirements field moved to the next ability; a wrong level on the second of two headings; an added or removed trait; a changed level; a field under a grade that differs from the common part's.
- A paragraph missing from the book gives `aon-only` and exit 1; one missing from the page gives `book-only`. The same holds for the second paragraph of a description checked by block id. A plain heading that repeats a matched name doesn't stop confirmation.
- Fetching: the 26th page, the 101st in 24 hours, the pace across two runs, a redirect, a 429 and the wait after it, a second run at once, an address without a slug.
- Coverage: nested blocks, PATCH in and outside the mask, REPLACE, REMOVE, a missing root, a broken file.
- A local run on the sampled pages, each result read against the PDF. Ichor Lord must report its five known differences (Alien Core p. 135).

## Limits

- **Shared tables.** Base weapons, armor and shields print their statistics as rows of shared tables, in a different form from AoN's fields. Their descriptions can be checked by block id; their numbers are checked by hand.
- Class and ancestry statistic boxes (Hit Points, boosts, key attribute) are worded differently on AoN and mostly report `differs`.
- Alien Core abilities printed as "As <creature>, but …" (about 168 lines) are written out on AoN and report `differs`.
- A background's training line, a run-in paragraph that names several grades, and vehicles and hazards are worded or split differently on the pages seen, and may report `differs`.
- Afflictions, factions, settlements and starship scenes weren't seen on AoN. An unknown layout gives `differs`, not a wrong `match`.
- Chronicle Sheets, and text inside images and maps, are checked by hand.
- An error that AoN and the extraction share is not found.
- The tool can't say whether the book or AoN is newer.
- An error in the extraction's `class` is shown, not corrected.
