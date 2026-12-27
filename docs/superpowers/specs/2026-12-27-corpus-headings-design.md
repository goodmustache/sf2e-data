# Corpus headings design

Issue: [telescope#336](https://github.com/goodmustache/telescope/issues/336), a sub-issue of [telescope#320](https://github.com/goodmustache/telescope/issues/320). Repos: sf2e-data (D), then sf2e-schema (S) for citations. Requirements changed: EXTRACT-010, 011, 013 (known limit only), 035, 039, 040 (D). Pages are PDF pages. Status: approved.

## Goal

Each block's path names the headings printed above it, so that ingesting Player Core (telescope#319) and every `Rules:` citation read the right place. Nothing is lost or added: the words on each page stay the same.

Absalom Station is out of scope: [telescope#340](https://github.com/goodmustache/telescope/issues/340) replaces its scanned copy with the original PDF, which is tagged like the other books, so rules for the scanned copy would have no use.

## Decisions

| #   | Question                                                     | Decision                                                                                          |
| --- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| 1   | Where does an archetype printed in a faction's pages belong? | Directly under the faction. Eight of the ten already are; Hellknight and AbadarCorp Rep join them |
| 2   | 22 art labels missing from Player Core and Tech Core         | Leave them, as a known limit. No rules text is affected, and a fix would let page furniture in    |

## Rules

| Fault                         | Pages                                                         | New rule                                                                                                                                                                                                       | Requirement     |
| ----------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| A title read as a caption     | Alien Core 57                                                 | A line with a trait line directly under it (overlapping it, gap up to its own size) is never a caption by part (a)                                                                                             | 039             |
| Body text read as headings    | Galaxy Guide 28, 30, 161, 162; Player Core 175, 399, 403, 425 | A candidate with lowercase letters is body text when it is over 150 characters or ends in one full stop. A tagged heading with lowercase letters is also body text when it is in the page's body font and size | 010, 011        |
| Archetypes too deep           | Galaxy Guide 109, 114, 115                                    | A heading that is larger than a level and has a higher tag closes that level, as one 1.2 times its size does. Placement by the outline is subject to this                                                      | 010 item 2, 040 |
| Entries under a table's title | Tech Core 126-130                                             | A struct heading that is larger than a level whose section so far holds only tables closes that level, whatever its tag                                                                                        | 035             |

## Approaches

- **Rules in the extractor (chosen).** Each fault has a cause that a general rule covers, and later books get it too.
- **Overrides.** `headings` corrects a path but not an entry, its id or the reading order (EXTRACT-021), and the archetypes alone need about 60.

For decision 1, the other reading follows the outline: Hellknight stays under Orders. It says nothing for AbadarCorp Rep, which the outline omits, and EXTRACT-010 already lets printed type correct the outline.

## Effect

- 103 rows of the comparison with `main` change: 65 for the archetypes and 38 for the first two faults, all in Alien Core, Galaxy Guide and Player Core.
- In Tech Core the paths of 217 blocks change, all in four sections: 55 in Medical Items, 38 in Medical Serums, 99 in Minibots and 25 in Virtual Items. Four blocks elsewhere in the book change only in their references to these.
- Block ids change with their paths. No override may go stale (`staleOverrides`).
- Two Hellknight expectations in `verify.yaml` change with decision 1.

## Order

1. D, test-first, one commit per row of the rules table. `verify.yaml` gets a check for each fault, and the versions of the changed stages are bumped.
2. All books are extracted before and after into scratch folders, and each changed row is explained.
3. S, after telescope#340: the citations under Hellknight, with the wording points of telescope#338. `corpus check-citations` runs from a scratch clone of D that holds the new output, for D, S and telescope.
4. The corpus in the main sf2e-data checkout is rebuilt once the user agrees.

## Limits

- The missing art labels (decision 2) are a known limit of EXTRACT-013.
- Seen, not in scope: headings such as "Envoy Page 102" (Player Core 102) and the formula label "Result" (394).
