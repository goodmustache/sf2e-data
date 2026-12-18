// SPDX-License-Identifier: Apache-2.0
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

const SEP = " › ";
const EXTENSIONS = new Set([
  ".ts",
  ".mjs",
  ".js",
  ".md",
  ".yaml",
  ".yml",
  ".proto",
]);
const SKIP_DIRS = new Set(["node_modules", "gen", "dist", "raw"]);
/** Dated cycle records quote example citations; they are history, not code. */
const isCycleRecords = (parent: string, name: string): boolean =>
  name === "superpowers" && basename(parent) === "docs";

export interface Citation {
  file: string;
  line: number;
  book: string;
  headings: string[];
}
export interface Problem {
  file: string;
  line: number;
  citation: string;
  reason: "unknown-book" | "no-path" | "case";
  suggestion?: string;
}

const MARKER = /Rules: /g;
const LINE_RULE = /^([^›]+?) › (.+)$/;
const PROTO_HEAD =
  /rules\s*:\s*\{\s*book\s*:\s*"((?:[^"\\]|\\.)*)"[\s,]*headings\s*:\s*\[/g;
const QUOTED = /"((?:[^"\\]|\\.)*)"/g;

function unescape(s: string): string {
  return s.replace(/\\(.)/g, "$1");
}

function cut(s: string, ch: string): string {
  const i = s.indexOf(ch);
  return i < 0 ? s : s.slice(0, i);
}

/** Drops trailing comment closers, quotes, call syntax, table cells and code spans after a path. */
function trimTail(raw: string): string {
  let t = raw;
  for (let prev = ""; t !== prev;) {
    prev = t;
    t = trimOnce(t);
  }
  return t;
}

function trimOnce(raw: string): string {
  let t = cut(cut(raw, "`"), "|").trimEnd();
  for (const closer of ["*/", "-->"])
    if (t.endsWith(closer)) t = t.slice(0, -closer.length).trimEnd();
  let end = t.length;
  while (end > 0 && " \t,;)".includes(t[end - 1]!)) end--;
  if (end < t.length && end > 0 && `"'`.includes(t[end - 1]!))
    t = t.slice(0, end - 1);
  while (t.length > 0 && `"'`.includes(t[t.length - 1]!)) t = t.slice(0, -1);
  t = t.trimEnd();
  return t.endsWith(".") ? t.slice(0, -1) : t;
}

/** Matches that `.` in a regex does: any character but a line terminator. */
const isLineTerminator = (c: string): boolean =>
  c === "\n" || c === "\r" || c === "\u2028" || c === "\u2029";

/**
 * A proto `rules` option (a `book` string, then a `headings` list): the header is a regex and the list is scanned by hand, from the
 * `[` to the first `]` outside a quoted string. The scan state is only (position, inside a quote), so a position already
 * scanned to a dead end in that state is never scanned again and the whole text is read in linear time.
 */
function protoRules(
  text: string,
): { index: number; book: string; list: string }[] {
  const out: { index: number; book: string; list: string }[] = [];
  const dead = [new Uint8Array(0), new Uint8Array(0)];
  const head = new RegExp(PROTO_HEAD.source, "g");
  for (let m = head.exec(text); m !== null; m = head.exec(text)) {
    const from = head.lastIndex;
    let i = from;
    let quoted = 0;
    let end = -1;
    const seen: [number, number][] = [];
    while (i < text.length) {
      if (dead[quoted]![i] === 1) break;
      seen.push([quoted, i]);
      const c = text[i]!;
      if (quoted === 1) {
        if (c === "\\") {
          if (i + 1 >= text.length || isLineTerminator(text[i + 1]!)) break;
          i += 2;
          continue;
        }
        if (c === '"') quoted = 0;
      } else if (c === '"') quoted = 1;
      else if (c === "]") {
        end = i;
        break;
      }
      i++;
    }
    if (end < 0) {
      if (dead[0]!.length === 0) {
        dead[0] = new Uint8Array(text.length + 1);
        dead[1] = new Uint8Array(text.length + 1);
      }
      for (const [q, p] of seen) dead[q]![p] = 1;
      head.lastIndex = m.index + 1;
      continue;
    }
    out.push({ index: m.index, book: m[1]!, list: text.slice(from, end) });
    head.lastIndex = end + 1;
  }
  return out;
}

/** Citations in one file's text: every `Rules:` marker on a line, with its book and heading path ending at the next marker, and proto `rules` options with book and headings. A placeholder book starting with `<` is skipped, in either form. */
export function findCitations(file: string, text: string): Citation[] {
  const found: Citation[] = [];
  text.split("\n").forEach((raw, i) => {
    const marks = [...raw.matchAll(MARKER)];
    marks.forEach((mark, k) => {
      const start = mark.index + mark[0].length;
      const m = LINE_RULE.exec(
        raw.slice(start, marks[k + 1]?.index ?? raw.length),
      );
      if (!m || m[1]!.trim().startsWith("<")) return;
      const headings = trimTail(m[2]!)
        .split(SEP)
        .map((h) => h.trim())
        .filter((h) => h !== "");
      if (headings.length > 0)
        found.push({ file, line: i + 1, book: m[1]!.trim(), headings });
    });
  });
  for (const m of protoRules(text)) {
    const headings = [...m.list.matchAll(QUOTED)].map((q) => unescape(q[1]!));
    if (m.book.startsWith("<")) continue;
    const line = text.slice(0, m.index).split("\n").length;
    found.push({ file, line, book: unescape(m.book), headings });
  }
  return found.sort((a, b) => a.line - b.line);
}

/** sf2e-data's own `test/` and `tools/test/` hold invented fixtures; a `test` folder in any other repo, or deeper, holds real code and is walked. */
function isFixtureDir(dir: string, name: string): boolean {
  if (name !== "test") return false;
  const parent = dirname(dir);
  const own = (root: string): boolean =>
    existsSync(join(root, "tools", "extract", "books.yaml"));
  return own(dir) || (basename(dir) === "tools" && own(parent));
}

function collectFiles(path: string, out: string[]): void {
  if (!statSync(path).isDirectory()) {
    out.push(path);
    return;
  }
  for (const d of readdirSync(path, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const child = join(path, d.name);
    if (d.isDirectory()) {
      if (
        !SKIP_DIRS.has(d.name) &&
        !d.name.startsWith(".") &&
        !isCycleRecords(path, d.name) &&
        !isFixtureDir(path, d.name)
      )
        collectFiles(child, out);
    } else if (
      EXTENSIONS.has(extname(d.name)) &&
      statSync(child, { throwIfNoEntry: false })?.isFile()
    )
      out.push(child);
  }
}

function corpusPaths(db: DatabaseSync, bookIds: string[]): string[][] {
  const seen = new Map<string, string[]>();
  for (const table of ["entries", "blocks"]) {
    const stmt = db.prepare(
      `SELECT DISTINCT headings FROM ${table} WHERE book = ?`,
    );
    for (const id of bookIds) {
      for (const row of stmt.all(id) as { headings: string }[]) {
        if (seen.has(row.headings)) continue;
        const parsed: unknown = JSON.parse(row.headings);
        if (Array.isArray(parsed)) seen.set(row.headings, parsed.map(String));
      }
    }
  }
  return [...seen.values()];
}

const lower = (a: string[]): string => a.join(SEP).toLowerCase();

/** Checks every citation under `paths` against the corpus database. */
export function checkCitations(
  paths: string[],
  db: DatabaseSync,
): { ok: number; problems: Problem[] } {
  const files: string[] = [];
  for (const p of paths) collectFiles(p, files);
  const idsByTitle = new Map<string, string[]>();
  const titleByLower = new Map<string, string>();
  for (const row of db.prepare("SELECT id, title FROM books").all() as {
    id: string;
    title: string;
  }[]) {
    idsByTitle.set(row.title, [...(idsByTitle.get(row.title) ?? []), row.id]);
    titleByLower.set(row.title.toLowerCase(), row.title);
  }
  const pathCache = new Map<string, string[][]>();
  let ok = 0;
  const problems: Problem[] = [];
  for (const file of files) {
    for (const c of findCitations(file, readFileSync(file, "utf8"))) {
      const citation = [c.book, ...c.headings].join(SEP);
      const title = idsByTitle.has(c.book)
        ? c.book
        : titleByLower.get(c.book.toLowerCase());
      const ids = title === undefined ? undefined : idsByTitle.get(title);
      if (title === undefined || !ids) {
        problems.push({ file, line: c.line, citation, reason: "unknown-book" });
        continue;
      }
      let all = pathCache.get(title);
      if (!all) pathCache.set(title, (all = corpusPaths(db, ids)));
      const cited = c.headings.join(SEP);
      if (all.some((p) => p.join(SEP) === cited)) {
        if (title === c.book) ok++;
        else
          problems.push({
            file,
            line: c.line,
            citation,
            reason: "case",
            suggestion: [title, ...c.headings].join(SEP),
          });
        continue;
      }
      const same = all.filter((p) => lower(p) === cited.toLowerCase());
      if (same.length > 0) {
        problems.push({
          file,
          line: c.line,
          citation,
          reason: "case",
          suggestion: [title, ...same[0]!].join(SEP),
        });
        continue;
      }
      const last = c.headings[c.headings.length - 1]!.toLowerCase();
      const cands = all.filter((p) => p[p.length - 1]?.toLowerCase() === last);
      const problem: Problem = {
        file,
        line: c.line,
        citation,
        reason: "no-path",
      };
      if (cands.length === 1)
        problem.suggestion = [title, ...cands[0]!].join(SEP);
      problems.push(problem);
    }
  }
  return { ok, problems };
}

/** `<file>:<line> <reason> <citation>[ → <suggestion>]` */
export function formatProblem(p: Problem): string {
  return `${p.file}:${p.line} ${p.reason} ${p.citation}${p.suggestion ? ` → ${p.suggestion}` : ""}`;
}
