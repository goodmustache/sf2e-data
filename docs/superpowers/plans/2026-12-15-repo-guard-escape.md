# repo-guard escapes the missing notice (sf2e-data) Implementation Plan

**Goal:** `scripts/repo-guard.mjs` prints a missing LEGAL.md notice through `escapeForLog`, as telescope's does, and gives LICENSE's scope clause and carve-out paragraph distinct messages.

**Spec:** DATA-031 in `docs/specs/data-pipeline.md`; telescope#229.

## Tasks

- [ ] Spec: DATA-031 states that the ERROR line is escaped and that the two LICENSE checks have distinct messages.
- [ ] Tests: each DATA-031 case asserts stdout is exactly `ERROR LEGAL.md is missing required notice text: <escapeForLog(notice)>`; one test per LICENSE message, plus one with both missing.
- [ ] Code: print the notice with `escapeForLog` (no hand-added quotes); split the LICENSE message in two.
- [ ] Run `bun scripts/repo-guard.mjs` and the checks (test, validate, validate:fixtures, typecheck, lint, spec:check, guard, attribution:check, release:check); run spec-gap-audit.
