---
status: implemented
owner: goodmustache
---

# Comparison with Archives of Nethys

`bun run aon-check` (`tools/aon-check/`) compares corpus text ([extraction.md](extraction.md)) with its page on Archives of Nethys (AoN, `https://2e.aonsrd.com`), block by block, so a person reads differences instead of every line. The book is the source of truth: the stored text is the book's wording, also on a match, and AoN serves only for layout. Mechanics text that differs is still stored as `TEXT_ORIGIN_VERBATIM_ORC` once a person has checked it against the PDF, and the difference is logged. A match confirms wording and nothing else: it never says that text is mechanics or may be published, which the maintainer decides when reviewing the data pull request; the corpus `class` can't decide that, because lore inside an entry has class `orc`. A wrong `match` is the worst result, so when the tool can't tell, it says `differs`. It writes nothing into `sources/`, finds no pages, decides no errata and doesn't read Pathfinder's AoN site.

## Requirements

- **[AON-001]** The command takes a list, or one corpus id with its addresses:

  ```text
  bun run aon-check --list <file> [--refresh | --offline] [--show]
  bun run aon-check <corpus id> <url> [<url>…] [--refresh | --offline] [--show]
  ```

  - `<corpus id>` is an entry id or a block id. A block id serves a run-in paragraph that has no entry of its own ("Copper Shell: …"): the printed name before the colon is then the name, and the item also covers the paragraphs after it up to the next "Name:" paragraph or heading.
  - A list is hand-written YAML under `raw/aon/lists/`. Each item has `id` (a corpus id), `urls` (the page of the entry, then the pages of its nested actions) and, only when the page's name differs from the book's, `as` (the page's name).
  - The whole list is checked before the first request, and one bad item refuses the run: an unknown key, a missing `id` or `urls`, an empty `urls`, a repeated id, an id that the corpus lacks or an address that AON-002 refuses. The message lists every bad item. Once the list itself is valid, an id without a printed name to compare, or a block id that isn't a "Name:" paragraph, refuses the run in the same way.
  - `--refresh` and `--offline` exclude each other, and an unknown option is refused.

- **[AON-002]** Requests stay within fixed limits. No option changes them, and they change only with the maintainer's approval.
  - An address is `https://2e.aonsrd.com/<section>/<id>-<slug>`, where the section may have two parts and one sub-page name may follow. The slug is required, so a list shows what it names. Anything else is refused: another host or scheme, a query, a fragment, credentials, a port, an index page, `..` or an encoded slash.
  - One request runs at a time, and two start at least half a second apart, so at most 120 a minute. At most 300 are sent in a run. A list that needs more is refused before the first request. A page that several items name is requested and counted once; a page read from the cache doesn't count, and with `--refresh` every page does.
  - Runs share a lock and a request log in `raw/aon/`, so parallel or repeated runs keep to the same pace. Every request sent is logged before it is sent, 404s and redirects included. An unreadable log refuses the run, and so does a log with times later than the clock's. A lock names its process: a live process's lock refuses the run, and one whose process is gone is taken over.
  - Redirects are not followed; the new address is reported.
  - A request has a 20 second timeout and a 5 MB limit, enforced while the body is read, and the response must be HTML. There are no cookies and no retries, and each request has its own connection, because the runtime resends a request on a reused one. The User-Agent is `sf2e-data-aon-check`, with no contact details.
  - A 404 or a redirect fails that page only. Any other failure stops the batch. After a 403 or 429, requests are refused for 24 hours, and after a 5xx for one hour. Pages already fetched are kept and compared.
  - If AoN publishes a `robots.txt` or terms on automated access, stop using the command and ask the maintainer.

- **[AON-003]** Everything that holds book or AoN text, lists included, stays under `raw/aon/` in the main checkout, also when the command runs in a linked worktree. The folder passes the output guard of EXTRACT-002, so one that git doesn't ignore is refused.
  - `pages/` holds each page read, with its address and date. A cached page is used unless `--refresh` is given; `--offline` makes no request, and a page that isn't cached is `no-page`.
  - `results/<book>.jsonl` holds the latest results of each entry: checking an entry again replaces all of its results and keeps the other entries'. An entry with a page that was neither requested nor cached isn't stored, so its earlier results stay. `differences.md` is written from all stored results. It leaves out a `match` of class `orc` that has no note, mark, Reserved term or linked erratum.
  - Pages, results and `differences.md` are written to a temporary name and renamed, so an interrupted run leaves a whole file or none.

- **[AON-004]** A page is read from its server-rendered HTML; the entry is in `<main>`. Character references are decoded once.
  - The page becomes a list of segments in page order: heading, ability name, traits, and one segment for each labelled field, paragraph, list item and table row. A line break starts a new segment. A degree of success is a labelled field, and a creature's six ability scores are one field, as the book prints them.
  - Commas and semicolons that the style sheet draws between fields or list entries are added. Action icons become tokens such as `[one-action]`. A superscript is written with `^` and a subscript with `_`, except an ordinal's ending.
  - Each grade of an item has its own heading, such as "(Tactical) Item 3", with its own fields. That heading and the book's "Type tactical; Level 3; Price …" are both read as a grade heading.
  - AoN's additions are left out: trait definitions, specialization effects, "Paizo Clarification" boxes, Recall Knowledge, elite and weak values, the creature family's table and text, sources and page navigation, the site's agreement banner, linked images, the mark for Society play, and the lines "Archetypes", "Feats Requiring …", "Complexity Simple" and "Vehicle Type", an action's "Skill" and a spell's "Deities". "Complexity Complex" is read as the trait Complex, which the book prints. A clarification is reported as a triage hint.
  - An activation or nested action that a browser fills from the action's page is a placeholder that names that page. One that stays unfilled is reported (AON-009).
  - Markup that the parser doesn't know keeps its text, so it shows as `aon-only` or `differs`. Something left out by the list above is left out only in the exact shape that AoN prints it in. An image without alt text becomes `[image without text]` and every row of a table whose columns can't be resolved starts with `[unclear table]`, so neither can match.

- **[AON-005]** Before any text is compared, the first page, or one heading in it, must have the entry's name (or `as`). Otherwise the result is `wrong-page`, naming both, and nothing is compared.
  - An action page without a heading uses its action name. The word "Background" after a background's name needs no `as`.
  - When several headings have the name (with `as`, that name or the book's), each is tried, and the best is used and named. The text of every other one is `aon-only`. Only when both headings have a type, and AON-007 doesn't treat the two types as equal, is the other one just a note.
  - A different level, type or action is a difference of the heading, not a wrong page.
  - A name bridged by `as` is always reported as a note, and as `differs` when an erratum is linked to the entry, which may be a rename. The page's heading is then compared as if it had the entry's name; level, type and actions are still compared.
  - The entry's part of the page ends at the next heading of the same or a higher level. A section under a heading that is its own corpus entry below this one in the corpus path is left out, up to the next heading of that heading's level or higher, and is a note.
  - Each further page must be the target of a placeholder in the entry's part of the first page, and its text takes the placeholder's position. The two pages stay apart there: neither a match nor a run of fields crosses the place where a page's text begins or ends, and the entry's text after the action still belongs to the entry. One that no placeholder names is `wrong-page`, so the entry isn't confirmed. A nested action that is its own corpus entry is checked as its own item, with the action's page as its first page; for the parent it is a note, and it separates the text around it in the same way.

- **[AON-006]** Normalizing changes only these forms, on both sides:
  - Whitespace: any run is one space, and a space after a hyphen between letters is ignored.
  - Curly quotes and the ellipsis character take their plain form.
  - Dashes: hyphen, minus and en dash become one form, em dash another; none is removed. A dash that is a whole field or cell means "no value", whichever dash it is.
  - Action icons: one token for each kind. Spaces around it are ignored, and "to" and "or" between icons are kept.
  - Bullets: a leading bullet is dropped, and a block that is only a bullet joins the next one.
  - Case is ignored in headings, field labels and trait lines only.
  - Thousands separator: a comma between a digit and exactly three digits is ignored.
  - Printed name of a run-in paragraph: "Name:" is compared with the heading, the rest with the text.
  - Punctuation at the end of a labelled field is ignored in two cases: one comma or semicolon before another field, degrees of success included; and a run of full stops, commas and semicolons at the end of the block or before another labelled field that isn't a degree of success. Everywhere else, as before a paragraph, a list item or an ability's name and at the end of a degree of success, it is compared as printed.

  Everything else is compared as printed: every word, digit, sign, die, unit and hyphen, punctuation and case inside prose, and an icon's kind and presence. The cells of a shared table have a few more equal forms (AON-012).

- **[AON-007]** Blocks and segments are aligned in printed order. A block matches when it equals one or more whole neighbouring segments. Only AON-014 splits a block. Part of a segment is never enough, a segment is used once, and an equal segment out of order is `differs`, marked `moved`.
  - **Joined paragraphs.** Two or more neighbouring blocks also match when their texts, joined by one space in printed order, equal exactly one whole paragraph of the page. Each of these blocks must be plain text, of kind `rules`, `flavor` or `sidebar`: any other kind, such as a heading, trait line, table, caption, map label, list or degree of success, ends the run, and so do a bullet and another grade. No page reference may be missing, and closing punctuation is compared as printed. Each block's `match` has a note that says so. When all of these blocks also match without joining, that is preferred.
  - **Field order.** Within one unbroken run of labelled fields, a label may be in another place when it is a known statistic or activation label (`SORTABLE_LABELS`) and occurs once under its heading; a run that repeats any label keeps its order. A heading, an ability's name or an activation ends the run, so a field never moves to another ability. Repeated labels and degrees of success keep the printed order and stay with their ability.
  - **Grades.** In an item with grades, a block matches only under its own grade. The book's "Type …; Level …; Price …" line compares with the grade's heading and fields; one such line that covers several of AoN's grades is `differs`. A paragraph that covers several grades follows AON-014, and a row with a grade AON-013.
  - **Headings** compare name, level and actions by their parsed parts, not as words: "3rd" is "Level 3". Two differences are only a note: "2" against "2+", and Upgrade, Augmentation or Crystal in the book against Item on AoN. Any other level or type is a difference; Cantrip against Spell is a rule.
  - **Traits** compare as a set of whole traits with their values ("tether 30 ft."), split at commas outside brackets, and as one string when a trait's own value holds commas ("switchable A, B, or C"). When two or more traits hold a value, the lines compare as printed, order included, except in a row of a shared table (AON-012). A value on one side only is `differs`, marked `trait-value`.
  - **Tables** compare each cell with its column heading and row label, so swapped headings are a difference. A table that holds only traits is a trait line. A shared table isn't a block of the item: its rows follow AON-011 to AON-013.
  - Each of these prevents a `match`: a changed digit, die, sign, unit, hyphen, comma or capital in prose; a removed "not"; another, missing or extra action icon; a changed, added or removed trait or trait value; swapped sentences; the effects of two grades swapped, or one moved to the next grade; a grade's field that differs from the common part's; swapped column headings; a dash against an empty cell; a changed level, also on the second of two headings; a degree of success swapped between two abilities; and a Frequency, Trigger or Requirements field moved to the next ability.

- **[AON-008]** A block whose only differences are page references is `match-ref`, and the report lists each reference. The accepted forms are exact:
  - a parenthesis with nothing but an optional "see", "as described in" or "as explained in", an optional title (the name of a heading in the corpus, starting with a capital or a digit), and "page N" or "on page N": "(page 12)", "(see Signal Flares on page 12)";
  - a parenthesis with nothing but a book title and a number, the title being one from `books.yaml` with or without "Starfinder" or "Pathfinder";
  - the end of a parenthesis that also holds a rule: in "(tethered; page 12)" only "; page 12" may be missing;
  - "on page N" or "see page N" in a sentence, with a page range, several pages or "of <book>".

  On the AoN side the reference may be missing, or be replaced by words that are all in the book's own reference. The words left keep the book's order and its parentheses, and at least one of them must name something (not only "see" or "page"). Several pages are read as a reference only in rising order, and a list that ends in "and N" only before punctuation or the end, because N may count something. Any other link text is `differs`, as is anything added that holds a number, and any change beside a reference. "(needing a DC 40 test, as described on page 12)" holds a rule and is not a reference. A missing whole sentence, a chapter, a title alone, or a block that is only a reference stays `differs`.

- **[AON-009]** Every block is compared and reported (rows of shared tables as in AON-012), whatever its class or kind, because rules text is sometimes classed `reserved` or read as a caption or map label.
  - Results: `match`, equal after normalizing; `match-ref`, equal but for the listed page references; `differs`, with a word diff against the closest segment; `book-only`, no similar segment on the page; `aon-only`, a segment that no block used; `wrong-page`, `no-page` and `placeholder`, not compared because identity failed, the page couldn't be read, or a nested action's page wasn't listed. `aon-only` text was lost by the extraction, is Reserved Material or is AoN's own addition: look it up in the PDF, never copy it.
  - Each result shows the block's class and every `reserved-terms.yaml` term in its text (DATA-016), also one printed all in capitals, and an entry's results store the kind and `textSha` of each of its blocks in order. Stored results of every book, whichever books the run checks, are reported as stale, and no longer as confirmed, when a later extraction changes a block's text, kind or place, adds or removes a block, or drops the entry. Results made in the current run are fresh.
  - An entry is confirmed when at least one block matched and all its results other than notes are `match` or `match-ref`. These are notes:
    - a caption or map label that is `book-only` and is plainly a name or a distance: up to four words, each capitalized or a small word such as "of", none of them a common verb or a negation, or only a distance ("1 square = 5 feet"). Any other one stays `book-only`, and for a block id every `book-only` block does;
    - a heading that only repeats the name of a matched heading, with nothing but headings of the same name or captions between the two, or a caption that repeats it; the heading may also repeat the matched heading's level, type and actions, all of them equal. Both are set aside after matching, so they still separate the paragraphs around them;
    - the entry's first block when it is a heading with nothing but the entry's name and a later heading with that name matched, as in a creature entry that prints its name above the description and again with the level. The page's first heading is then a note too when it is only the name or equals the matched heading;
    - each nested action or subheading that is its own entry, by name;
    - a field under a grade that repeats the common part's field word for word. The common part holds the item's own fields before the first grade, ability, action or section, and a grade's field counts only before the first ability, action or section under that grade;
    - a "no value" field that the book leaves out, except a Bulk, Price, Reload or Hands of equipment (AON-012);
    - for a block id, the page heading's level and type (a rarity is a difference), text and headings under other headings, and these labelled fields: the grade in a "Type" (AON-013), and for anything but equipment Duration, Frequency, Requirements, Targets, Trigger and a known statistic (AON-012). Any other label, a field in the same run as one that a block matched, and every row of a table stay `aon-only`. Description paragraphs and list items that the given blocks don't cover stay `aon-only`.
  - A `differs` is never a note, and a heading with a level, type or action is always compared, except one that repeats a matched heading in full and, for a block id, one with another item's name.
  - Each result shows the address of the page that it is from. `wrong-page`, and `no-page` for a page that can't be parsed, say that `--refresh` reads a cached page again. A page that a stopped run didn't reach, or that `--offline` doesn't find in the cache, is noted as not read in this run.
  - Errata linked to the entry in `errata.jsonl` are noted for every result, without claiming that AoN follows them; the output says that no linked erratum doesn't mean there is none.
  - The terminal shows counts, ids and result names, and how many blocks aren't class `orc` or hold a Reserved term. `--show` prints the text after the warning "Read, never paste". Error messages hold no page text, and names and addresses from a page are escaped.
  - The summary and `differences.md` always say: "A match confirms wording only. The maintainer decides which part of each block is mechanics, class `orc` included."
  - Exit codes: 0, every entry is confirmed; 1, something needs reading; 2, the run could not finish, a refused or stopped one included.

- **[AON-010]** Only `tools/aon-check/fetch.ts` reaches the network. The request function, clock and sleep are passed in, so tests don't wait and make no request, except to a server they start on 127.0.0.1 to prove that the runtime sends no request twice. Tests use invented pages and blocks only. The command adds no dependency: pages are parsed with Bun's `HTMLRewriter`.

- **[AON-011]** Weapons, armor, shields and gear print their statistics as rows of shared tables. The rows of an item, whether it is named by entry id or block id, are found in its own book and kept apart from its blocks.
  - **Tables.** A table counts when its header starts with a known first column and has at least two other known equipment columns, both from fixed lists. A column of it that isn't in the list is unknown. Lists of feats, creatures and hazards share names with entries and are never used.
  - **Name.** A row belongs to the item when its first cell is "Name", "Name, grade" or "Name (grade)". A variant or a quantity, such as "(handheld)" or "(10)", is part of the row's identity and never dropped. A row that names the item in another form is `differs`; for an entry without a type, traits or item fields, which is prose about a kind of thing, it is left out instead. The rules of the critical specialization effects never have rows, though some have the name of a weapon.
  - **Header.** The columns come from the nearest header row above, also when a header is repeated in mid-table. Category and type ("Martial", "Ranged") come from the nearest band row (a row with one filled cell that names them), else from the table's header, else from the section's heading. When none gives them, the row is `differs`.
  - **Footnote marks.** A mark is removed only when a note defines it, in the same table or in the next table or block under the same heading. A mark whose note states a trait, such as a "T" for tech, is a statistic and is compared as that trait. A note that speaks of a trait in any other way, or only names a known one, is `differs`. In the AC Bonus column a digit after the second bonus is a mark, so "+3/+42" is +3/+4 with note 2. Anywhere else a digit after a digit stays.
  - **Problems.** Each of these is `differs`, with a note that says why: a statistic that AoN shows and no row or matching block of the item holds, two rows that disagree, an unknown column, a row of the wrong width, and an empty cell. Rows that are equal in every cell count as one.

- **[AON-012]** Each cell of a row is compared with AoN's field of the same meaning, by a fixed list of column names. A column that holds two statistics, such as "HP (BT)", is compared as two. The level compares with the page's heading, or with the first row of the page's grade table when the heading has no level, and category and type with AoN's fields of those names.
  - Beyond AON-006, only these forms are equal: "N" and "N credits" in a price, "ft." and "feet" in a distance, also in a Speed Penalty and in traits, and "4" and "+4" in a Dex Cap. AoN's dash is equal to 0 in its Upgrades field and in the Upgrades column of its grade table, and nowhere else.
  - Traits compare as a set, each together with its value, because AoN sorts them in another order. The order means nothing while every value is a single number, bonus, distance or die, or one word in parentheses, such as "tracking +1", "volley 30 ft.", "deadly d8" or "area (cone)". When two or more traits hold a value and one of them is a letter, another word or a list, or when a piece may belong to another trait's value ("capacity 4, 6"), the cell is compared as printed, order included. When only a footnote mark gives gear or a grenade its trait, that trait matches if the page's trait line, which a block of the item matched, has it; a printed column of traits always compares as a whole.
  - An AoN statistic without a book cell is `differs`, and so is a level in the page's heading that no matching heading, row or grade line of the item gives. A book value without an AoN field is `book-only` and the item isn't confirmed.
  - A dash in the book without an AoN field is only a note, except in Bulk, Price, Reload and Hands, where a dash has a meaning ("negligible", "can't be bought"): there it is `book-only` and the item isn't confirmed.
  - A statistic that the book prints both in the item's text and in a table must agree with AoN in both places.
  - Each result names the table's block, the row and the column. A field that was compared with a cell is not also reported as unused, nor noted as a labelled field of the page.
  - A kind of item whose layout on AoN the tool doesn't know is `differs`.
  - AON-009 applies to rows with these changes. Reserved terms are looked for in the item's row, not in the whole table. Errata linked to a row of the item, or to any row of a table among its blocks, are noted like those linked to the entry. The results also store the kind and `textSha` of every table that was used, an improvement table of another book included, and of every block whose note defined a mark. They are stale when one of these changes or the item uses others. For a block id of equipment, a known statistic, or a row of any table, is never a note, wherever the page shows it: also below an ability or another heading and in the heading of a grade. Only the level in a heading with another item's name is one. An item whose entry has no type is equipment when it has rows, when the page's heading has the type Item, or when the page shows a statistic that only equipment has, such as a Price or Hands.

- **[AON-013]** The grades of an item pair one to one with AoN's, whether AoN prints them under headings of their own or as rows of a grade table. A field "Type" under a grade's heading that holds anything but the grade is a statistic. A different set of grades is `differs`, and a cell matches only under its own grade. When the page's common part shows another value for the same statistic, the grade's cell is `differs`, and a note says where that value stands.
  - **Printed grades win.** The book's grade lines ("Type …; Level …; Price …") are used before any improvement table, also where the two disagree. An item with such lines takes nothing from the improvement tables, except a specific shield of Tech Core, whose other grades do. A "Grade" line that only names a grade, such as "Grade superior knife", states the starting grade.
  - **Improvement tables.** Otherwise the higher grades of a weapon, armor or shield are computed from the three improvement tables, for armor, shields and weapons. Only Player Core prints them, and they serve the items of every book:

    | Statistic                                                         | Value at a higher grade                                                                                                          |
    | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
    | Price of armor                                                    | the table's total price for armor that starts at commercial; for other armor no total is certain, so it is `differs` with a note |
    | Price of a weapon or shield; upgrades, AC bonus, Hardness, HP, BT | the item's own value plus the difference between the table's rows; a dash in the Commercial row is 0                             |
    | Level, number of damage dice, tracking value, resilient value     | the table's value                                                                                                                |
    | Bulk and every other statistic                                    | unchanged                                                                                                                        |

    So a weapon that costs 450 at its starting grade costs 1,100 at the next when the table's totals are 350 and 1,000. The weapon and shield tables say in a note that their totals leave out the base item's price (Player Core 267 and 251).

    AoN's upgrade price of a grade is compared with the price step that the table prints for it, not with a difference of totals. The starting grade has a dash there.

  - **Starting grade.** It comes from the row's name, the table's header, a "Grade" line, or level 0, which is commercial. Anything else, such as a grade named only in prose, is uncertain and `differs`. So is a named grade that doesn't fit the item's level and its tracking or resilient value.
  - An item whose base weapon is in another book is `differs`.
  - Any row or cell of AoN's grade table that wasn't compared keeps the item from being confirmed.
  - For an item listed by entry id, AoN's heading above the grade table is a note only when it is exactly "Improvements", the table follows it directly, its section holds nothing else, and every cell of the table was compared with a value of the book. Otherwise it stays `aon-only`.

- **[AON-014]** A paragraph of the book that covers several grades may be split where AoN prints its parts under the grades' headings.
  - It is split only at the ends of sentences, and only when every piece equals one whole AoN paragraph, in printed order, with nothing left over in the block. A period inside an abbreviation such as "ft." doesn't end a sentence.
  - The first piece stands in the common part or under a grade it names. Each later piece names its grade and stands under that grade's heading on AoN.
  - A piece names a grade only when its first sentence starts with the grade and the item's name, such as "A tactical claw kit adds …". The article is optional. The name is the page's full name, its plural, or "medical toolkit" or its plural for "Medkit", and nothing else, such as a possessive. The next word must be one of a fixed list of verbs ("is", "has", "adds", "gives", "grants", "provides", "emits" and "counteracts", with their plurals), because any other word may continue the name of another item ("tactical claw kit case"). A grade's word anywhere else doesn't count. A piece that also names another grade, with or without a heading on the page, names none.
  - The `match` has a note that says so. When the whole paragraph also matches without splitting, that is preferred. When any condition fails, the paragraph is `differs`.

## Limits

- A kind of equipment whose AoN layout the tool doesn't know reports `differs`; its numbers are checked by hand.
- A specific weapon, armor or shield whose grades the book prints as grade lines reports `differs`; the values of its higher grades are checked by hand.
- A grenade reports `differs`: the tool doesn't know the column "Critical" of its table, and AoN gives the damage only in its text, so the row's damage stays `book-only`.
- An item whose base weapon is in another book, and one whose starting grade is stated only in prose or doesn't fit its level, report `differs`.
- Class and ancestry statistic boxes (Hit Points, boosts, key attribute) are worded differently on AoN and mostly report `differs`.
- Creature abilities that the book prints as "As <creature>, but …" are written out on AoN and report `differs`.
- A background's training line, a run-in paragraph that names several grades in one sentence, and vehicles and hazards may be worded or split differently and report `differs`.
- The layout of afflictions, factions, settlements, starship scenes and starship weapons on AoN is unknown. An unknown layout gives `differs`, not a wrong `match`.
- An item with grades that the book prints as a run-in paragraph reports `differs`: the block id doesn't cover the grade lines after it.
- AoN adds text to some entries that the book prints elsewhere or not at all: a condition's sidebar rules, an ancestry's mechanics, names and heritages, and a class's key terms. It stays `aon-only`.
- An action that AoN prints as an activation has its traits in parentheses and an "Effect" label, and reports `differs`.
- An ancestry's or class's sections are mostly entries of their own and are checked by their own ids; one check of the whole page is rarely confirmed.
- Pages two levels below an ancestry (its heritages) can't be listed (AON-002).
- A page that prints the entry's name twice at the same heading level is not confirmed, unless the types differ (AON-005).
- When the book prints a nested action and then a block that holds only fields, nothing in the book says whether they belong to the action or the entry. They match when the page gives them to the entry.
- In an item with grades, an action that the book prints with a heading, and the entry's text after it, can report `differs`. For a block id, a field of the entry right after an action's matched field stays `aon-only`.
- Text above the entry's heading, where AoN prints the page's path, isn't compared or reported.
- A cached page that AoN answered wrongly but with status 200, such as a notice, stays in use until `--refresh`.
- Chronicle Sheets, and text inside images and maps, are checked by hand.
- An error that AoN and the extraction share is not found, and the tool can't say whether the book or AoN is newer.
- An error in the extraction's `class` is shown, not corrected.
