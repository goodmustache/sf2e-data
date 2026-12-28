---
name: spec-gap-audit
description: Audit the current branch for gaps between the living specs (docs/specs) and the code and tests. Use before finishing any feature or bug fix, before opening a PR, or when asked whether specs and code agree. Skip it when no source file and no requirement changed.
allowed-tools: Read Grep Glob Bash(git diff *) Bash(git log *) Bash(git status *) Bash(git show *) Bash(git ls-files *) Bash(bun run spec:check) Bash(bun run spec:check *)
---

# Spec Gap Audit

The goal is to make sure that every behavior change on this branch is described in the living specs, every requirement is tested, and nothing is stale. The specs are `docs/specs/*.md`, or the spec file the host names (guard-git: `docs/spec.md`).

## Steps

1. **Collect the change.**
   - Run `git diff --stat origin/main...HEAD` and `git diff origin/main...HEAD`.
   - If the working tree has uncommitted changes, also run `git status` and `git diff`.
   - **Base ref:** when the caller gives one, use it in place of `origin/main`.
   - **Full audit:** when the caller asks for the whole spec, or there is no diff (no `origin/main`, or a head-state review), skip this step and step 3 and go from every requirement to its tests (step 4).
2. **Run the mechanical check:** `bun run spec:check`. Record every ERROR and warning.
3. **Map changes to requirements.** For each changed source file (not tests or docs), list:
   - the behavior that changed, in one line each;
   - the requirement ID(s) in the specs that describe it.

   For a change to docs or tests only, map each changed requirement to its citing tests to their assertions instead.

4. **Check what the tests assert.** `spec:check` only proves that a test cites `[ID]`. For each requirement (each changed one, in a branch audit), open the citing tests and compare their assertions with the requirement's distinct facts; list each fact no assertion checks. Probe each fact by keyword across the whole test directory, however large: a test for one requirement often sits under another's `describe`, so don't trust describe-level tags, and don't call a fact untested until the probe finds nothing.
   - A requirement split into children: an index parent (a table or one-line summary) keeps at least one citing test, and its children's facts are cited by the child ID, not the parent.
5. **Check citations in code.** `spec:check` counts a bracketed `[ID]` anywhere in a test file, including comments and `describe` titles, as a citation, and reads no source file or bare ID. Grep for requirement IDs in source comments, test file headers and `describe` titles, and compare each with the current spec: the ID exists and states what the comment says.
6. **Check cross-repo references.** For each `[X ID](url)` or "Per X ID", read the target requirement and confirm it states the cited fact; follow an index parent to its children.
7. **Classify each gap:**
   - **Unspecced behavior:** the code changed behavior, and no requirement describes the new behavior.
   - **Spec drift:** a requirement's text no longer matches what the code does.
   - **Untested requirement:** the requirement exists, but no test cites `[ID]`.
   - **Cited, not checked:** a test cites the ID, but no assertion checks one of the requirement's facts.
   - **Mis-tagged citation:** a test cites an ID whose requirement doesn't state what the test checks, such as a split parent instead of its child.
   - **Orphan spec change:** the spec changed, but no code or test changed to match. That's fine only if the change is purely editorial.
   - **Stale ID:** a test cites an ID that doesn't exist.
   - **Broken reference:** `bun run spec:check` reports a link or ID in a spec that doesn't resolve, or a reference's target doesn't state the cited fact (step 6).
   - **Design doc mismatch:** the relevant `docs/superpowers/specs/*-design.md` promised requirements that are missing from the living specs.
8. **Report** a table with the columns Gap type | Severity (Critical, Important or Minor) | File:line | ID | Evidence | Suggested fix. The table may be long; keep one row per gap. End with a verdict:
   - **IN SYNC**, or
   - **GAPS FOUND (n)**, with the counts by severity (for example, 0 Critical, 2 Important, 5 Minor), so "no requirement lost" can be read from it.

Don't edit files during the audit. Propose spec text for unspecced behavior so the user or main agent can apply it. Return the report as text unless the caller names an output path.
