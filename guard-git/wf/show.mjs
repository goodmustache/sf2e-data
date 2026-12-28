// SPDX-License-Identifier: Apache-2.0
// `wf show` (GUARD-045): prints requirements and rulings by ID, read the way spec-check reads them.
import { readFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { escapeForLog } from "../log.mjs";
import {
  citedIds,
  isDirectory,
  isFile,
  parse,
  parseRulings,
  rulingsLog,
  TEST_FILE_RE,
  walk,
} from "../spec-check.mjs";

export const usage =
  "usage: wf show <ID>... [--tests] [--sibling <repo>=<dir>]...";

/** The options of `args`, or null when they are not as `usage` says. */
function parseArgs(args, root) {
  const opt = {
    ids: /** @type {string[]} */ ([]),
    tests: false,
    siblings: new Map(),
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--tests") opt.tests = true;
    else if (arg === "--sibling") {
      const value = args[++i] ?? "";
      const eq = value.indexOf("=");
      if (eq < 1 || eq === value.length - 1) return null;
      opt.siblings.set(value.slice(0, eq), resolve(root, value.slice(eq + 1)));
    } else if (arg.startsWith("-")) return null;
    else opt.ids.push(arg);
  }
  return opt.ids.length > 0 ? opt : null;
}

/** The definition files of one repository: `docs/specs`, else `docs/spec.md`, and the guard spec of its subtree. */
function specFiles(repo) {
  const specs = join(repo, "docs", "specs");
  const own = isDirectory(specs)
    ? walk(specs, null).filter(
        (f) => f.endsWith(".md") && basename(f) !== "README.md",
      )
    : [join(repo, "docs", "spec.md")];
  return [...own, join(repo, "guard-git", "docs", "spec.md")].filter(isFile);
}

/** The test files of one repository and of its guard subtree. */
function testFiles(repo) {
  const guard = join(repo, "guard-git");
  return [
    ...walk(repo, guard),
    ...(isDirectory(guard) ? walk(guard, null) : []),
  ].filter((f) => TEST_FILE_RE.test(basename(f)));
}

/** A path for the reader, quoted only when it holds what a log must not. */
function shown(path) {
  const quoted = escapeForLog(path);
  return quoted === `"${path}"` ? path : quoted;
}

export async function run(args, { root, out, err }) {
  const opt = parseArgs(args, root);
  if (opt === null) {
    err(usage);
    return 2;
  }
  const repos = [...new Set([root, ...opt.siblings.values()])];
  const rel = (file) => shown(relative(root, file));

  const found = new Map();
  const add = (id, file, line, lines) => {
    if (!found.has(id)) found.set(id, { file, line, lines });
  };
  for (const file of repos.flatMap(specFiles)) {
    for (const r of parse(readFileSync(file, "utf8")).requirements)
      add(r.id, file, r.line, r.lines);
  }
  const log = rulingsLog(root, opt.siblings.get("telescope") ?? null);
  if (log !== null && isFile(log)) {
    for (const [id, e] of parseRulings(readFileSync(log, "utf8")))
      add(id, log, e.line, e.lines);
  }

  const citations = new Map();
  if (opt.tests) {
    for (const file of new Set(repos.flatMap(testFiles))) {
      const lines = readFileSync(file, "utf8").split("\n");
      for (const [n, line] of lines.entries()) {
        for (const id of new Set(citedIds(line))) {
          if (!citations.has(id)) citations.set(id, []);
          citations.get(id).push(`  ${rel(file)}:${n + 1}`);
        }
      }
    }
  }

  let status = 0;
  for (const id of opt.ids) {
    const entry = found.get(id);
    if (entry === undefined) {
      err(`wf show: unknown ID ${escapeForLog(id)}`);
      status = 1;
      continue;
    }
    const text = entry.lines.join("\n").trimEnd();
    const words = text.split(/\s+/).filter(Boolean).length;
    const tests = opt.tests
      ? ["tests:", ...(citations.get(id) ?? ["  none"])]
      : [];
    out(
      [
        `${rel(entry.file)}:${entry.line}: ${id}, ${words} words`,
        text,
        ...tests,
        "",
      ].join("\n"),
    );
  }
  return status;
}
