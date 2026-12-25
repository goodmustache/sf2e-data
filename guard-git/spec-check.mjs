#!/usr/bin/env bun
// SPDX-License-Identifier: Apache-2.0
// The spec check (GUARD-011 to GUARD-014). Requirements are bullets that start with a bold, bracketed ID in a definition
// file, `- **[RULESET-003]** Later releases win…`; tests cite them as `[RULESET-003]` in a name or a comment. It fails on an ID
// defined twice, an ID cited but not defined, an ID of an implemented spec that no test cites, and a broken reference in a
// spec or a `--refs` file; it warns on an untested ID of a draft spec, an unverified cross-repo URL and a requirement over
// the word budget. Usage: spec-check.mjs [--specs <dir|file>] [--refs <path>...] [--skip <dir>] [--guard-spec <file>]
// [--sibling <repo>=<dir>]... [--quiet]. Exit 0: no ERROR; 1: an ERROR or a failure; 2: a usage error.
import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";

// ./log.mjs's helpers, loaded in the try at the end; until then, errors are quoted by a copy of its escapeForLog.
let errorForLog = (e) =>
  JSON.stringify(String(e?.message ?? e))
    .split("#")
    .join("\\u0023")
    .split("\u2028")
    .join("\\u2028")
    .split("\u2029")
    .join("\\u2029")
    .split("\u007f")
    .join("\\u007f");
let escapeForLog;

const ID_RE = /[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d{3}(?![0-9A-Za-z])/g;
const DEFINITION_RE = new RegExp(
  `^\\s*[-*]\\s+\\*\\*\\[(${ID_RE.source})\\]\\*\\*`,
);
const WHOLE_ID_RE = new RegExp(`^(?:${ID_RE.source})$`);
const CITATION_RE = new RegExp(`\\[(${ID_RE.source})\\]`, "g");
const TEST_FILE_RE =
  /\.(test|spec)\.[cm]?[jt]sx?$|^test_.*\.py$|_test\.(py|go)$/;
const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".svelte-kit",
  "gen",
  ".venv",
  "raw",
  ".cache",
  "coverage",
]);
const WORD_BUDGET = 800;
const GITHUB = "https://github.com/goodmustache/";

const usage = (message) => Object.assign(new Error(message), { usage: true });

function parseArgs(argv) {
  const o = {
    specs: "docs/specs",
    refs: [],
    skip: "guard-git",
    guardSpec: "guard-git/docs/spec.md",
    siblings: new Map(),
    quiet: false,
  };
  const seen = new Set();
  const once = (name) => {
    if (seen.has(name)) throw usage(`${escapeForLog(name)} is given twice`);
    seen.add(name);
  };
  const isOption = (a) => a !== undefined && a.startsWith("--");
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || isOption(v))
        throw usage(`${escapeForLog(name)} needs a value`);
      return v;
    };
    switch (name) {
      case "--quiet":
        once(name);
        o.quiet = true;
        break;
      case "--specs":
        once(name);
        o.specs = value();
        break;
      case "--skip":
        once(name);
        o.skip = value();
        break;
      case "--guard-spec":
        once(name);
        o.guardSpec = value();
        break;
      case "--refs":
        once(name);
        while (i + 1 < argv.length && !isOption(argv[i + 1]))
          o.refs.push(argv[++i]);
        if (o.refs.length === 0)
          throw usage(`${escapeForLog(name)} needs a value`);
        break;
      case "--sibling": {
        const v = value();
        const eq = v.indexOf("=");
        if (eq <= 0 || eq === v.length - 1)
          throw usage(
            `${escapeForLog(name)} needs <repo>=<dir>, not ${escapeForLog(v)}`,
          );
        o.siblings.set(v.slice(0, eq), v.slice(eq + 1));
        break;
      }
      default:
        throw usage(`unknown option ${escapeForLog(name)}`);
    }
  }
  return o;
}

const isFile = (p) => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};
const isDirectory = (p) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** The files under `dir`, sorted, without the skipped directories and without following symbolic links. */
function walk(dir, skip, out = []) {
  let entries;
  try {
    entries = readdirSync(dir).sort();
  } catch {
    return out;
  }
  for (const name of entries) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    if (p === skip) continue;
    const st = lstatSync(p);
    if (st.isDirectory()) walk(p, skip, out);
    else if (st.isFile()) out.push(p);
  }
  return out;
}

/** Where a run of `n` backticks closes in `s` at or after `from`, or -1. */
function closingRun(s, from, n) {
  for (let k = s.indexOf("`", from); k !== -1; k = s.indexOf("`", from)) {
    let m = 0;
    while (s[k + m] === "`") m++;
    if (m === n) return k;
    from = k + m;
  }
  return -1;
}

/** Where the `]` that closes the `[` at `open` is, or -1; code spans and escaped characters are skipped. */
function closingBracket(s, open) {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    const c = s[i];
    if (c === "\\") i++;
    else if (c === "`") {
      let n = 0;
      while (s[i + n] === "`") n++;
      const end = closingRun(s, i + n, n);
      if (end !== -1) i = end + n - 1;
      else i += n - 1;
    } else if (c === "[") depth++;
    else if (c === "]" && --depth === 0) return i;
  }
  return -1;
}

/** The destination of the link whose `(` is at `open` and the index after its `)`, or null. */
function linkDestination(s, open) {
  let i = open + 1;
  const space = () => {
    while (s[i] === " " || s[i] === "\t") i++;
  };
  space();
  let dest;
  if (s[i] === "<") {
    const end = s.indexOf(">", i);
    if (end === -1) return null;
    dest = s.slice(i + 1, end);
    i = end + 1;
  } else {
    const start = i;
    let depth = 0;
    for (; i < s.length && s[i] !== " " && s[i] !== "\t"; i++) {
      if (s[i] === "\\") i++;
      else if (s[i] === "(") depth++;
      else if (s[i] === ")" && depth-- === 0) break;
    }
    dest = s.slice(start, i);
  }
  space();
  const quote = s[i] === "(" ? ")" : s[i] === '"' || s[i] === "'" ? s[i] : null;
  if (quote !== null) {
    const end = s.indexOf(quote, i + 1);
    if (end === -1) return null;
    i = end + 1;
    space();
  }
  return s[i] === ")" ? { dest, end: i + 1 } : null;
}

/** The links and bare IDs of one line of Markdown, ignoring code spans and `~~...~~`; IDs of link text and destinations are not bare. */
function inline(line) {
  const links = [];
  let plain = "";
  let i = 0;
  while (i < line.length) {
    const c = line[i];
    if (c === "\\") {
      plain += line.slice(i, i + 2);
      i += 2;
    } else if (c === "`") {
      let n = 0;
      while (line[i + n] === "`") n++;
      const end = closingRun(line, i + n, n);
      plain += end === -1 ? line.slice(i, i + n) : " ";
      i = end === -1 ? i + n : end + n;
    } else if (
      c === "~" &&
      line[i + 1] === "~" &&
      line.indexOf("~~", i + 2) !== -1
    ) {
      plain += " ";
      i = line.indexOf("~~", i + 2) + 2;
    } else if (c === "[") {
      const close = closingBracket(line, i);
      const target =
        close !== -1 && line[close + 1] === "("
          ? linkDestination(line, close + 1)
          : null;
      if (target === null) {
        plain += c;
        i++;
      } else {
        links.push({ text: line.slice(i + 1, close), dest: target.dest });
        plain += " ";
        i = target.end;
      }
    } else {
      plain += c;
      i++;
    }
  }
  return { links, ids: plain.match(ID_RE) ?? [] };
}

/** The heading slug of ATX heading text, as GitHub makes it (without the `-n` suffix of a repeat). */
const slug = (text) =>
  text
    .split("`")
    .join("")
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, "")
    .split(" ")
    .join("-");

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const HEADING_RE = /^ {0,3}#{1,6}(?:[ \t]+(.*?))?[ \t]*$/;

/** What spec-check reads from one Markdown file: its status, definitions, requirement sizes, heading slugs, headings that are a whole ID, and references. */
function parse(text) {
  const lines = text.split(/\r?\n/);
  let status = "draft";
  let from = 0;
  if (lines[0] === "---") {
    const end = lines.indexOf("---", 1);
    if (end !== -1) {
      for (const l of lines.slice(1, end))
        if (l.startsWith("status:")) status = l.slice(7).trim();
      from = end + 1;
    }
  }
  const out = {
    implemented: status === "implemented",
    definitions: [],
    requirements: [],
    slugs: new Set(),
    headingIds: new Set(),
    items: [],
  };
  const repeats = new Map();
  let fence = null;
  let requirement = null;
  for (let n = from; n < lines.length; n++) {
    const line = lines[n];
    const f = FENCE_RE.exec(line);
    if (fence !== null) {
      if (
        f !== null &&
        f[1][0] === fence[0] &&
        f[1].length >= fence.length &&
        f[2].trim() === ""
      )
        fence = null;
    } else if (f !== null && !(f[1][0] === "`" && f[2].includes("`")))
      fence = f[1];
    if (fence !== null || f !== null) {
      if (requirement !== null)
        requirement.words += line.split(/\s+/).filter(Boolean).length;
      continue;
    }
    const heading = HEADING_RE.exec(line);
    if (heading !== null) {
      requirement = null;
      const title = (heading[1] ?? "").trim();
      if (WHOLE_ID_RE.test(title)) out.headingIds.add(title);
      const base = slug(title);
      const seen = repeats.get(base) ?? 0;
      repeats.set(base, seen + 1);
      out.slugs.add(seen === 0 ? base : `${base}-${seen}`);
    }
    const definition = DEFINITION_RE.exec(line);
    if (definition !== null) {
      out.definitions.push({ id: definition[1], line: n + 1 });
      requirement = { id: definition[1], words: 0 };
      out.requirements.push(requirement);
    }
    if (requirement !== null)
      requirement.words += line.split(/\s+/).filter(Boolean).length;
    out.items.push({ line: n + 1, ...inline(line) });
  }
  return out;
}

const decode = (s) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

function main(argv) {
  const root = process.cwd();
  const opt = parseArgs(argv);
  const at = (p) => resolve(root, p);
  const rel = (p) => escapeForLog(relative(root, p));
  const skip = opt.skip === "none" ? null : at(opt.skip);
  const errors = [];
  const warnings = [];

  const cache = new Map();
  const read = (file) => {
    if (!cache.has(file)) cache.set(file, parse(readFileSync(file, "utf8")));
    return cache.get(file);
  };
  const markdown = (dir) => walk(dir, skip).filter((f) => f.endsWith(".md"));

  const definitionFiles = [];
  const checked = [];
  const specs = at(opt.specs);
  if (isFile(specs)) {
    definitionFiles.push(specs);
    checked.push(specs);
  } else if (isDirectory(specs)) {
    const files = markdown(specs);
    definitionFiles.push(...files.filter((f) => basename(f) !== "README.md"));
    checked.push(...files);
  } else errors.push(`${escapeForLog(opt.specs)} does not exist`);
  for (const r of opt.refs) {
    const p = at(r);
    if (isFile(p)) checked.push(p);
    else if (isDirectory(p)) checked.push(...markdown(p));
    else errors.push(`${escapeForLog(r)} does not exist`);
  }

  const defs = new Map();
  for (const file of definitionFiles) {
    const spec = read(file);
    for (const { id } of spec.definitions) {
      if (defs.has(id))
        errors.push(
          `${escapeForLog(id)} is defined twice (${rel(defs.get(id).file)}, ${rel(file)})`,
        );
      else defs.set(id, { file, implemented: spec.implemented });
    }
  }

  const guardSpec = at(opt.guardSpec);
  const guardIds = new Set(
    isFile(guardSpec) ? read(guardSpec).definitions.map((d) => d.id) : [],
  );

  const cited = new Map();
  for (const file of walk(root, skip).filter((f) =>
    TEST_FILE_RE.test(basename(f)),
  )) {
    for (const m of readFileSync(file, "utf8").matchAll(CITATION_RE)) {
      if (!cited.has(m[1])) cited.set(m[1], new Set());
      cited.get(m[1]).add(file);
    }
  }
  for (const [id, files] of cited) {
    if (!defs.has(id))
      errors.push(
        `${escapeForLog(id)} is referenced by ${[...files].map(rel).join(", ")} but not defined in any spec`,
      );
  }
  for (const [id, { file, implemented }] of defs) {
    if (cited.has(id)) continue;
    (implemented ? errors : warnings).push(
      `${escapeForLog(id)} (${rel(file)}) has no test`,
    );
  }
  for (const file of definitionFiles) {
    for (const { id, words } of read(file).requirements) {
      if (defs.get(id)?.file === file && words > WORD_BUDGET)
        warnings.push(
          `${escapeForLog(id)} (${rel(file)}) has ${words} words, over the ${WORD_BUDGET}-word budget`,
        );
    }
  }

  const definesIn = (file, id) =>
    read(file).headingIds.has(id) ||
    read(file).definitions.some((d) => d.id === id);
  for (const file of checked) {
    const spec = read(file);
    for (const { line, links, ids } of spec.items) {
      const where = `${rel(file)}:${line}: `;
      for (const { text, dest } of links) {
        const hash = dest.indexOf("#");
        let path = hash === -1 ? dest : dest.slice(0, hash);
        const anchor = hash === -1 ? null : decode(dest.slice(hash + 1));
        let target = null;
        if (path.startsWith(GITHUB)) {
          const [repo, blob, main, ...rest] = path
            .slice(GITHUB.length)
            .split("/");
          const file = rest.join("/");
          if (
            blob !== "blob" ||
            main !== "main" ||
            !decode(file).endsWith(".md")
          )
            continue;
          if (!opt.siblings.has(repo)) {
            warnings.push(
              `${where}${escapeForLog(dest)} is unverified: no --sibling for ${escapeForLog(repo)}`,
            );
            continue;
          }
          target = join(at(opt.siblings.get(repo)), decode(file));
        } else if (/^[A-Za-z][A-Za-z0-9+.-]*:|^\/\//.test(path)) continue;
        else if (path === "") {
          if (anchor === null || anchor === "") continue;
          target = file;
        } else {
          path = decode(path);
          if (!path.endsWith(".md")) continue;
          target = path.startsWith("/")
            ? join(root, path)
            : resolve(dirname(file), path);
        }
        if (!isFile(target)) {
          errors.push(`${where}link to ${escapeForLog(dest)}: no such file`);
          continue;
        }
        if (anchor !== null && anchor !== "" && !read(target).slugs.has(anchor))
          errors.push(
            `${where}link to ${escapeForLog(dest)}: no heading #${escapeForLog(anchor)}`,
          );
        for (const id of inline(text).ids) {
          if (!definesIn(target, id))
            errors.push(
              `${where}link text names ${escapeForLog(id)}, which ${escapeForLog(dest)} does not define`,
            );
        }
      }
      for (const id of ids) {
        if (!defs.has(id) && !guardIds.has(id))
          errors.push(
            `${where}${escapeForLog(id)} is not defined here or in ${rel(guardSpec)}`,
          );
      }
    }
  }

  if (!opt.quiet) {
    console.log(
      `spec-check: ${defs.size} requirement(s), ${cited.size} referenced by tests`,
    );
    for (const w of warnings) console.log(`  warn  ${w}`);
  }
  for (const e of errors) console.log(`  ERROR ${e}`);
  return errors.length > 0 ? 1 : 0;
}

try {
  ({ errorForLog, escapeForLog } = await import("./log.mjs"));
  process.exitCode = main(process.argv.slice(2));
} catch (e) {
  console.error(`spec-check: ${errorForLog(e)}`);
  process.exitCode = e?.usage === true ? 2 : 1;
}
