#!/usr/bin/env bun
// SPDX-License-Identifier: Apache-2.0
// Spec traceability check (zero dependencies).
//
// Living specs live in docs/specs/*.md. Each requirement is a bullet that
// starts with a bold, bracketed ID:   - **[RULESET-003]** Later releases win…
// Tests reference requirements by putting the ID in brackets in the test
// name or a comment:                  it("[RULESET-003] later release wins", …)
//
// Fails when:
//   1. a test references an ID that no spec defines (stale/typo'd ID),
//   2. an ID is defined twice,
//   3. a spec with `status: implemented` has an ID no test references.
// Warns (does not fail) for untested IDs in `status: draft` specs.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, basename } from "node:path";
import { errorForLog, escapeForLog } from "./cli.mjs";

function main() {
  const root = process.cwd();
  const quiet = process.argv.includes("--quiet");
  const SPEC_DIR = join(root, "docs", "specs");
  const ID = "[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\\d{3}";
  const DEF_RE = new RegExp(`^\\s*[-*]\\s+\\*\\*\\[(${ID})\\]\\*\\*`, "gm");
  const REF_RE = new RegExp(`\\[(${ID})\\]`, "g");
  const TEST_FILE_RE = /(\.(test|spec)\.[cm]?[jt]sx?$)|(^test_.*\.py$)|(_test\.(py|go)$)/;
  const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".svelte-kit", "gen", ".venv", "raw", ".cache", "coverage"]);

  // guard-git/ is a subtree with its own specs and GUARD IDs, which aren't this repository's.
  const SUBTREE = join(root, "guard-git");

  function walk(dir, out = []) {
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      return out;
    }
    for (const name of entries) {
      if (SKIP_DIRS.has(name)) continue;
      const p = join(dir, name);
      if (p === SUBTREE) continue;
      const st = statSync(p);
      if (st.isDirectory()) walk(p, out);
      else out.push(p);
    }
    return out;
  }

  const defs = new Map(); // id -> { file, status }
  const errors = [];
  const warnings = [];

  for (const file of walk(SPEC_DIR).filter((f) => f.endsWith(".md") && basename(f) !== "README.md")) {
    const text = readFileSync(file, "utf8");
    const status = /^status:\s*(\w+)/m.exec(text)?.[1] ?? "draft";
    for (const m of text.matchAll(DEF_RE)) {
      const id = m[1];
      if (defs.has(id)) errors.push(`${id} is defined twice (${escapeForLog(relative(root, defs.get(id).file))}, ${escapeForLog(relative(root, file))})`);
      defs.set(id, { file, status });
    }
  }

  const refs = new Map(); // id -> [files]
  for (const file of walk(root).filter((f) => TEST_FILE_RE.test(basename(f)))) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(REF_RE)) {
      const id = m[1];
      if (!refs.has(id)) refs.set(id, new Set());
      refs.get(id).add(relative(root, file));
    }
  }

  for (const [id, files] of refs) {
    if (!defs.has(id)) errors.push(`${id} is referenced by ${[...files].map((f) => escapeForLog(f)).join(", ")} but not defined in any spec`);
  }
  for (const [id, { file, status }] of defs) {
    if (refs.has(id)) continue;
    const msg = `${id} (${escapeForLog(relative(root, file))}) has no test`;
    if (status === "implemented") errors.push(msg);
    else warnings.push(msg);
  }

  if (!quiet) {
    console.log(`spec-check: ${defs.size} requirement(s), ${refs.size} referenced by tests`);
    for (const w of warnings) console.log(`  warn  ${w}`);
  }
  for (const e of errors) console.log(`  ERROR ${e}`);
  process.exit(errors.length ? 1 : 0);
}

try {
  main();
} catch (e) {
  console.error(`spec-check: ${errorForLog(e)}`);
  process.exit(1);
}
