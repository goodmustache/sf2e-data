---
name: spec-gap-audit
description: Audit the current branch for gaps between the living specs (docs/specs) and the code/tests. Use before finishing any feature or bug fix, before opening a PR, or when asked whether specs and code are in sync.
allowed-tools: Read Grep Glob Bash(git diff *) Bash(git log *) Bash(git status *) Bash(node scripts/spec-check.mjs *) Bash(node scripts/spec-check.mjs)
---

# Spec Gap Audit

The goal is to make sure that every behavior change on this branch is described in `docs/specs/`, every requirement is tested, and nothing is stale.

## Steps

1. **Collect the change.**
   - Run `git diff --stat origin/main...HEAD` and `git diff origin/main...HEAD`.
   - If the working tree has uncommitted changes, also run `git status` and `git diff`.
2. **Run the mechanical check:** `node scripts/spec-check.mjs`. Record every ERROR and warning.
3. **Map changes to requirements.** For each changed source file (not tests or docs), list:
   - the behavior that changed, in one line each;
   - the requirement ID(s) in `docs/specs/*.md` that describe it.
4. **Classify each gap:**
   - **Unspecced behavior:** the code changed behavior, and no requirement describes the new behavior.
   - **Spec drift:** a requirement's text no longer matches what the code does.
   - **Untested requirement:** the requirement exists, but no test cites `[ID]`.
   - **Orphan spec change:** the spec changed, but no code or test changed to match. That's fine only if the change is purely editorial.
   - **Stale ID:** a test cites an ID that doesn't exist.
   - **Design doc mismatch:** the relevant `docs/superpowers/specs/*-design.md` promised requirements that are missing from the living specs.
5. **Report** a table with the columns Gap type | File/ID | Evidence | Suggested fix. End with a verdict:
   - **IN SYNC**, or
   - **GAPS FOUND (n)**.

Don't edit files during the audit. Propose spec text for unspecced behavior so the user or main agent can apply it.
