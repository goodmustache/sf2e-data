# Original Absalom Station PDF design

Issue: [telescope#340](https://github.com/goodmustache/telescope/issues/340). Repo: sf2e-data, on top of the heading fixes of telescope#336. Pages are PDF pages.

## Goal

The corpus of Absalom Station comes from the original PDF, read like every other tagged book. Everything that existed only for the scanned copy goes. Afterwards the scanned file can be deleted and "(Original)" dropped from the new file's name.

## What the original is

- A tagged InDesign file with an outline and page labels. Its fonts, action icons and inner page size (603×783) are those of the core books, so the `tagged` profile reads it as is.
- It has no text the scanned copy lacks or the reverse, apart from words the scan broke.
- Its ORC notice and attribution (page 163) equal the scanned copy's, and all three `LEGAL.md` files state them word for word. No legal text changes.

## Decisions to approve

| #   | Question                                                                                                                                                                                                                                     | Recommendation                                                                                                                                                                     |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | The PDF's own outline misplaces 20 headings: the 12 months, six Vesk Quarter places, Eyeswide Detective and Eyeswide Gear. Correct them?                                                                                                     | Yes, with a small `outline` key in `books.yaml` that renames or moves an outline node. It takes nine entries. Paths become citations, and the scanned copy had these right         |
| 2   | 283 spaces are missing in the six other tagged books where the style changes in a line ("EffectThe"), and 23 here. Fix them in this issue?                                                                                                   | Yes, as a commit of its own. It is one number, and otherwise the new copy has faults the old one didn't. It changes 212 blocks in the other books; no added space is inside a word |
| 3   | `glyphMap` is left with no user but test fixtures. Remove it too?                                                                                                                                                                            | Yes. You asked for defunct code to go                                                                                                                                              |
| 4   | Each neighbourhood has a box named like its section. It isn't read as a box, so text on the next page is filed under it. The boxes of 14 worlds in GM Core and six factions in Galaxy Guide have the same fault. Fix it for all three books? | Yes, with one general rule                                                                                                                                                         |
| 5   | Each of these boxes has the trait line "Neighborhood", so the Reserved-term sweep would take it for a rules entry and allow 13 setting names it bans now. Keep them banned?                                                                  | Yes: that trait line alone doesn't make a rules entry                                                                                                                              |

## Rules

| Fault                                                                                      | Pages                                                    | Rule                                                                                                                                                                                                                                                                                                                                                                             | Requirement |
| ------------------------------------------------------------------------------------------ | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| Chapter titles set twice on one spot, so their text is doubled and matches no outline node | 1, 5, 99, 117, 143                                       | An item that prints the string before it again in the same font and size, at most 0.5 pt away, is dropped                                                                                                                                                                                                                                                                        | 013         |
| Labels on art read as headings                                                             | nine pages, 24-88                                        | A styled line alone in its Sect, that names no outline node and is directly followed by a larger styled line that opens another Sect, is a caption                                                                                                                                                                                                                               | 039         |
| Boxes named like their section                                                             | 20 neighbourhoods; GM Core 153-178, Galaxy Guide 107-122 | A heading that opens a later Sect of its page, isn't alone in it, and has the name of an open level, titles a box. The box sits directly under that level and ends as other boxes do, except that a caption outside its columns doesn't end it                                                                                                                                   | 032         |
| The "Neighborhood" trait line                                                              | the 20 boxes                                             | An entry whose only sign of rules is this trait line is not a rules entry                                                                                                                                                                                                                                                                                                        | DATA-032    |
| Misplaced outline nodes                                                                    | 13-14, 29-30, 133-136                                    | `outline` in a book's `books.yaml` entry lists corrections. Each names a node by title and page and gives it another title, or another parent, also by title and page. The node moves with its children and takes its place among the parent's children by page, last on its page. Titles match as in EXTRACT-010. A node or parent that matches none or several fails the build | 006, 010    |
| Missing spaces at a style change                                                           | all tagged books                                         | A printed space is dropped only where the gap is under 0.07 × the type size, instead of 0.15                                                                                                                                                                                                                                                                                     | 008         |

"Tour of Absalom Station" is not printed as a title anywhere, so by EXTRACT-030 it stays out of the paths, as before.

## What goes

- **Code:** `profiles/absalom.ts`, its branches in `book.ts`, the profile name in `types.ts` and `config.ts`, the unit fields `minor`, `statBox` and `peakSize` with their branches in `paths.ts`, and `glyphMap` with its reader (decision 3).
- **Config:** the scanned copy's entry and the `absalom` profile in `books.yaml`.
- **Specs:** EXTRACT-016, 038 and 040 are retired with a struck-through line, as `docs/specs/README.md` says. The clauses about the scanned copy leave EXTRACT-006, 008, 010, 013, 015, 028, 029 and 039.
- **Tests:** `absalom.test.ts`, the tests of EXTRACT-040, and the private-use-font fixture. A small untagged fixture stays for EXTRACT-008.
- **Stays,** because other books use it: captions, `proseFonts`, `keepCaps`, and the width limit for bogus glyph widths, whose comment gets a source-neutral reason.

## Approaches

- **Tagged profile, PDF outline (chosen).** Four general rules and one config key, and no code for this book alone.
- **Tagged profile, outline from the contents pages (EXTRACT-038).** Would keep code for one book, and the PDF has an outline.
- **Overrides instead of `outline` corrections.** One entry per block, so dozens instead of nine.

## Effect

- Absalom Station is rebuilt: about 3,400 blocks, none marked for review. Three of the seven cited Absalom paths stay. The four citations of Assault Briefcase in sf2e-schema change from "Franchise Manager" to "Corporate Tech Gear", the title printed on page 122; telescope#338 has that change ready and follows this one.
- Other tagged books change by the restored spaces, and by what follows from them: kind, block number, class, confidence, variants and references of the same text. In GM Core and Galaxy Guide the boxes become kind `sidebar`, and the text after a box returns to its section. In Player Core two shield tables (page 252) move from under Shield Traits to Shields › Shields, since print repeats the title there, and the next table's title, Shield Improvements, sits under it.
- `reserved-terms.yaml` changes in one point: "Ghost Levels" becomes a banned name, and "Ghost Levels Lore", the skill that a background gives, an allowed one. No data uses either.
- `verify.yaml`: the seven Absalom entries are pinned again, with new ones for each chapter, a corrected outline node, a caption, a feat, an item and a restored space.

## Deleting the old file

- Books are registered by content, so the new file's name doesn't matter. A test with a renamed file shows that nothing is rebuilt.
- While the scanned file is still in the folder, `bun run extract` adds it as a second, unregistered book. So, after the merge and with your approval, the shared corpus is rebuilt from a folder of links without it, and the local text expectations (`raw/verify/text.yaml`), which name one Absalom block, are updated. After it is deleted, a plain run is right.

## Limits

- The trait line on 20, 24, 28, 32, 36, 40, 44 and 80 follows the first paragraph, as tagged.
- A real heading set exactly like a label on art, with no outline node, would be read as a caption. None is in the seven books.
