---
name: spec-gap-audit
description: Audit the current branch for gaps between the living specs (docs/specs) and the code and tests. Use before finishing any feature or bug fix, before opening a PR, or when asked whether specs and code agree.
allowed-tools: Read Grep Glob Bash(git diff *) Bash(git log *) Bash(git status *) Bash(git show *) Bash(git ls-files *) Bash(bun run spec:check) Bash(bun run spec:check *)
---

# Spec Gap Audit

The goal is to make sure that every behavior change on this branch is described in the living specs, every requirement is tested, and nothing is stale. The specs are `docs/specs/*.md`, or the spec file the host names (guard-git: `docs/spec.md`).

## Steps

1. **Collect the change.**
   - Run `git diff --stat origin/main...HEAD` and `git diff origin/main...HEAD`.
   - If the working tree has uncommitted changes, also run `git status` and `git diff`.
2. **Run the mechanical check:** `bun run spec:check`. Record every ERROR and warning.
3. **Map changes to requirements.** For each changed source file (not tests or docs), list:
   - the behavior that changed, in one line each;
   - the requirement ID(s) in the specs that describe it.
4. **Check what the tests assert.** `spec:check` only proves that a test cites `[ID]`. For each requirement (each changed one, in a branch audit), open the citing tests and compare their assertions with the requirement's distinct facts; list each fact no assertion checks. Probe by keyword across the whole test directory: a test often sits under another requirement's tag.
   - A requirement split into children: an index parent (a table or one-line summary) keeps at least one citing test, and its children's facts are cited by the child ID, not the parent.
5. **Check cross-repo references.** For each `[X ID](url)` or "Per X ID", read the target requirement and confirm it states the cited fact; follow an index parent to its children.
6. **Classify each gap:**
   - **Unspecced behavior:** the code changed behavior, and no requirement describes the new behavior.
   - **Spec drift:** a requirement's text no longer matches what the code does.
   - **Untested requirement:** the requirement exists, but no test cites `[ID]`.
   - **Cited, not checked:** a test cites the ID, but no assertion checks one of the requirement's facts.
   - **Mis-tagged citation:** a test cites an ID whose requirement doesn't state what the test checks, such as a split parent instead of its child.
   - **Orphan spec change:** the spec changed, but no code or test changed to match. That's fine only if the change is purely editorial.
   - **Stale ID:** a test cites an ID that doesn't exist.
   - **Broken reference:** `bun run spec:check` reports a link or ID in a spec that doesn't resolve, or a reference's target doesn't state the cited fact (step 5).
   - **Design doc mismatch:** the relevant `docs/superpowers/specs/*-design.md` promised requirements that are missing from the living specs.
7. **Report** a table with the columns Gap type | File/ID | Evidence | Suggested fix. End with a verdict:
   - **IN SYNC**, or
   - **GAPS FOUND (n)**.

Don't edit files during the audit. Propose spec text for unspecced behavior so the user or main agent can apply it. Return the report as text unless the caller names an output path.
