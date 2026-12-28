# Living Specs

This folder describes how the system behaves **today**. Its files are the source of truth for behavior, and every feature and bug fix keeps them current.

| Kind        | Where                                                 | Describes                                                                |
| ----------- | ----------------------------------------------------- | ------------------------------------------------------------------------ |
| Living spec | `docs/specs/<capability>.md`                          | Current behavior, written as numbered requirements                       |
| Design doc  | `docs/superpowers/specs/YYYY-MM-DD-<topic>-design.md` | A proposed **change** (Superpowers brainstorming output)                 |
| Plan        | `docs/superpowers/plans/YYYY-MM-DD-<feature>.md`      | The implementation steps for a change (Superpowers writing-plans output) |

A plan is deleted in its card's last pull request; design docs stay.

## File format

```markdown
---
status: draft | implemented
owner: <github handle or team>
---

# <Capability name>

<One paragraph: what this capability is and why it exists.>

## Requirements

- **[EXAMPLE-001]** Releases are applied in ascending `release_date` order.
- **[EXAMPLE-002]** When two releases define the same entity id, the later release wins.
```

- A **requirement ID** is `<AREA>-<NNN>`; GUARD-011 (in `guard-git/docs/spec.md`) states its format and the definition, citation and uniqueness rules, and GUARD-012 states `spec-check`'s options and output, GUARD-013 its reference rules and GUARD-014 the requirement size budget. IDs are never reused or renumbered. If you remove a requirement, keep a strikethrough line with `(removed YYYY-MM-DD: reason)` and leave the bold-bracket ID markup off it.
- `docs/superpowers/**` are dated cycle records, not current behaviour; `docs/specs` wins on conflict.
- A requirement over 800 words is split as in [telescope's README](https://github.com/goodmustache/telescope/blob/main/docs/specs/README.md); spec-check warns above the budget (GUARD-014).
- Text another repo owns is referenced by its ID, as a link (GUARD-013), not restated. In "Per [T ID](url); here: ..." the delta replaces T where they differ, and a bare ID inside another repo's file is that repo's. guard-git's IDs are cited bare, because spec-check verifies them against the vendored `guard-git/docs/spec.md`.
- `status: implemented` means every requirement in the file has at least one test. `guard-git/spec-check.mjs` (`bun run spec:check`) enforces this in CI (GUARD-011).
- **Tests** cite requirements by putting the ID in brackets in the test name, e.g. `it("[EXAMPLE-002] later release wins", …)`.

## Workflow

1. Brainstorm with Superpowers. The resulting design doc lists the requirement IDs it adds, changes or removes.
2. Update the living spec **first**, before writing code.
3. Write tests that cite the IDs, then implement (TDD).
4. Finish by running `bun run spec:check` and the `spec-gap-audit` skill.

### Rulings

[telescope's `docs/rulings.md`](https://github.com/goodmustache/telescope/blob/main/docs/rulings.md) is the project's single record of rulings against the official rules. Where the books are silent, ambiguous or conflicting, or where we deviate on purpose, the ruling goes there. When this repo's work makes or depends on a ruling, add or update its entry there, in a telescope PR. Data authored under a ruling links the ruling's heading, never the bare ID.

### Bug fixes

Classify the bug before you fix it:

- **Spec missing.** Add the requirement it reveals.
- **Spec wrong.** Correct the requirement. Note what changed in the PR.
- **Code violates spec.** No spec change is needed.

In every case, add a regression test that cites the requirement ID.
