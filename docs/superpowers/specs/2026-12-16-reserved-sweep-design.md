# Reserved-terms sweep tool

## Intent

`reserved-terms.yaml` lists Paizo proper nouns. `allowAsName: true` marks the ones the ORC mechanics text itself uses; validation (DATA-016) flags the others in author-written prose.

Today the list comes from a throwaway program and hand calls that nobody can rerun:

- a Go program kept outside the repository;
- notes in gitignored `raw/orc-cup/sweep.md`;
- prose rules in `sources/README.md`.

When a book or errata joins the corpus, the list must be regenerated the same way, with the earlier hand calls kept. This tool makes that one command.

## Goals

- `bun run reserved:sweep` reads the local corpus (`raw/corpus/<book>/blocks.jsonl`, books from `raw/corpus/manifest.json`). It recomputes `allowAsName` for every unpinned entry, adds and drops derived phrases, and rewrites `reserved-terms.yaml`.
- It prints one line per change, with evidence: the book id, printed page and block id of the first own hit, never corpus text.
- `--check` writes nothing and exits 1 if the file would change.
- Hand calls are pinned in the list: an optional `pinned: "<reason>"` on an entry. The sweep never changes or drops a pinned entry.
- On today's corpus, with today's hand calls pinned, `--check` exits 0. The only diff the tool PR makes to the list is the added `pinned` fields.

## Non-goals

- Archives of Nethys lookups. They stay manual (one page at a time, names only) and their outcomes are pins.
- Choosing new candidate terms. A maintainer adds a new book's setting names as `allowAsName: false` entries; the sweep decides them.
- Running in CI. CI has no corpus; it runs the fixture tests only.

## Anti-goals

- Corpus text never leaves the corpus: not in output, tests, fixtures, commits or PR text.
- No Paizo proper noun appears under `tools/`. That code is Apache-2.0, and Reserved Material belongs only in the carved-out list. Any rule in the Go program that names a setting term becomes a pin or a generic rule instead: plane names, iconic characters, NPC heading drops. Book ids come from the manifest, not code.
- No silent change to a hand call.

## Constraints

- The list format stays: printable ASCII, sorted by term, one `- { term: "...", allowAsName: bool }` entry per line, apostrophe twins as one term. `pinned` adds an optional third key.
- The `#` legal header is kept byte-for-byte.
- `tools/reserved.ts` accepts `pinned` (a non-empty string) and rejects other unknown keys as before. The fixture list stays valid.
- Never read `Supplement/`; the extractor already skips it.
- Matching is whole-word and case-sensitive, apostrophes folded, longest term first. A hit inside a longer listed term is shielded by it.

## Approaches

1. **Port the Go program's rules to TypeScript, with pins for hand calls (chosen).** It is reproducible and tested, and pins record judgement the heuristics can't make. The user chose pins in the list and a rewrite-plus-report run.
2. **Report-only tool.** It prints proposals and a person edits the file. Rejected: the hand edits drift, and nothing checks the list against the corpus.
3. **Separate overrides file.** Rejected: a second file of Paizo names would need the LICENSE and NOTICE carve-out extended.

## Design

The tool is a new set of modules under `tools/reserved-sweep/` with a CLI entry point, plus the package script `reserved:sweep`. The Go program (to be copied into the plan as reference rules, not committed) gives the rules below.

1. **Load the blocks** of every manifest book. A table's text is its cells joined by `|` within a row and `;` between rows.

2. **Find rules entries** (per `entry` id). An entry is a rules entry when any of these holds:
   - its heading ends in a rules suffix: FEAT, ITEM, SPELL, CANTRIP, CREATURE, HAZARD, STARSHIP, VEHICLE, BACKGROUND, RITUAL, DISEASE, COMPUTER, RESEARCH, ARMOR, WEAPON, DRONE, with an optional level;
   - its path is a heritage path;
   - it is the parent of a DEDICATION entry;
   - it has a trait line, or a rules or stat block that opens with a label word (Prerequisites, Trigger, Requirements, Frequency, Usage, …);
   - its heading is LANGUAGES or ADDITIONAL LANGUAGES.

   Some flags change what counts:
   - spell, ritual and spell-list entries count their rules blocks whole, and so does a languages entry;
   - CREATURE, HAZARD, STARSHIP, VEHICLE and COMPUTER entries count no rules blocks;
   - hacking sample stat blocks count every rules block except the lead-in (`#rules-1`);
   - RESEARCH entries count only their lead-in rules block, and none of their sidebar or stat blocks.

3. **Select the mechanics text** of each block:
   - **Skipped:** blocks of class `reserved`; paths for the ORC notice, credits, table of contents, examples of play, sample characters and ads; settlement stat lines (Population).
   - **Headings:** a heading of a rules entry counts as a name.
   - **Whole blocks:** trait lines, tables and outcomes.
   - **Stat blocks:** only in rules entries. One that opens with a stat label counts whole. A long block with no digits keeps only its marker sentences.
   - **Forms:** a short form cell (10 words or fewer, no final period) counts as a name; a longer one keeps its marker sentences.
   - **Rules and errata blocks:**
     - a glossary block counts only as a trait definition, which contains "(trait)" and is not a page list;
     - label-led blocks count whole, with the Usage/Bulk prefix sentence-filtered;
     - otherwise, keep only marker sentences.
   - **Marker sentences:** a sentence counts when it holds a marker word: gains, trained, bonus, penalty, resist…, DC n, Strike, saving throw, proficiency, immune, Hit Points, languages, Choose, attribute boost, Activate, Trigger, Requirements, Prerequisites, Frequency, +N, NdN. This is the clause-by-clause rule in its mechanical form; story tails that slip through are pinned.

4. **Derive phrases:**
   - From each rules-entry heading, take the heading with its suffix removed, in title case (small words kept lowercase), with each listed term's casing restored. Keep it when it is 1–6 words, contains a listed term and is not itself a listed term.
   - For those phrases and for every listed multi-word term, add each other casing found in non-heading mechanics text.
   - Single-word derived phrases are dropped.

5. **Match:**
   - Order all terms longest first and scan each mechanics block.
   - A hit covers its span; a later, shorter hit inside a covered span is shielded.
   - Heading and name blocks match case-insensitively. Other blocks match as printed.
   - The Go program limited glossary blocks to plane names. Here glossary trait definitions count for every term, and the differences against today's list become pins.

6. **Decide** each unpinned entry:
   - **True when:** it has at least one own (unshielded) hit, or it is a multi-word term whose lowercase form has a true casing twin.
   - **Granted Lore:** a Lore skill that a rules option grants (background, feat or heritage) is the whole phrase "X Lore", true.
   - **Other Lore:** a Lore skill named in mechanics text without a grant is reported as needing a manual lookup; it is added only as a pin.
   - **Dropped as redundant:**
     - a true phrase all of whose listed terms are true;
     - a false phrase that contains a listed false term;
     - a derived phrase with no hit.
   - **All-caps headings:** a heritage name printed only as an all-caps heading is listed in title case and in running-text casing (proper noun capitalised, ancestry noun lowercase), unless a true term already covers the title case.

7. **Write** the header, then the sorted entries, keeping `pinned` on each pinned entry. Print the changes:
   - `+ <term> <bool> <book> p<page> <block id>`
   - `- <term> (redundant|no hit)`
   - `~ <term> <old>-><new> <evidence>`

   Exit codes:
   - 0: written, or `--check` found no changes;
   - 1: `--check` found changes;
   - 2: no corpus, or a malformed list.

## Pins to add in the tool PR

Each pin's reason is a short phrase such as "iconic character", "boon name equals scenario title", "AoN: hosted" or "narrative tail, #234":

- the hand calls in `raw/orc-cup/sweep.md`;
- every Lore entry decided by an Archives of Nethys lookup;
- #234's calls: Azlanti Star Empire false, Invasion's Edge true;
- the entries #234's all-caps-heading rule added, if the tool doesn't derive them;
- every other entry the tool can't reproduce. List each in the PR description, grouped by cause.

## Tests

Fixtures are invented corpora: a tiny `manifest.json` and `blocks.jsonl` files with made-up names. Write at least one test per rule:

- entry detection;
- each mechanics-text case;
- the marker-sentence filter;
- the skips;
- phrase derivation and casing;
- shielding;
- the decision rules;
- Lore;
- the all-caps heading rule;
- pins never change;
- header kept;
- sort, ASCII and twins;
- report lines carry ids only;
- `--check` exits 0 and 1;
- exit 2 cases.

## Docs and specs

- `sources/README.md`: replace "rerun the ORC-text sweep" prose with the command, the pin rule and the review step: read the change report and pin any judgement the rules miss.
- DATA-016 points to the sweep requirement.
- A new requirement for the sweep, with the next free DATA id, states the inputs, the pins, the output, the report and the exit codes. Its tests cite it.

## Decisions from the builder check

- **Reference rules.** The Go program is at `raw/orc-cup/sw3-main.go` in the main sf2e-data checkout (gitignored, never committed or pasted: it names setting terms). Its full regexes and lists are the reference; where it and this summary differ, the program wins. It recognised:
  - glossary blocks by a heading path containing "glossary";
  - hacking and research by entry path, `#rules-1` meaning the lead-in;
  - a long block as 25 or more words with no digit.

  `raw/orc-cup/sweep.md` holds names and reasons only. The builder may read it and copies names and reasons only. Both were run on every book in the corpus manifest. The extractor already keeps only Chronicle pages of scenarios and skips Supplement/.

- **Header.** The writer copies the file's `#` header as it is. The tool PR updates the lines describing the format and the rerun step, to mention `pinned` and the command. The legal paragraph (the first 8 lines) stays byte-identical. (my call)
- **New entries** (user's call): when the tool derives an entry today's list lacks, the tool PR accepts it. Each one is listed with its evidence in the PR description. Such an entry can only allow more names.
- **Pinned entries** take part in matching, phrase derivation and the redundancy rules like any listed term, with their pinned value. They're only exempt from being changed or dropped. (my call)
- **Pending Lore lookups.** A Lore skill named in mechanics text without a grant and without a pin is a pending change: the report names it, and `--check` exits 1 until a lookup's pin is added. (my call)
- **Hazard "Description" lines.** A stat-block line that starts with the label "Description" is flavour and never mechanics. The extractor keeps such lines as `stat-block` because they are labelled stat lines (#238). (my call)
- **Starting point.** Build from origin/main; the local main checkout is behind.

## Left to the builder

- Module split and names.
- How to share the corpus block reader with `tools/extract/cli.ts`.
- The exact report formatting within the shapes above.
- Whether derived phrases and the Lore check are separate passes.
