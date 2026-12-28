#!/usr/bin/env bun
// SPDX-License-Identifier: Apache-2.0
// The spec check (GUARD-011 to GUARD-014). Requirements are bullets that start with a bold, bracketed ID in a definition
// file, `- **[RULESET-003]** Later releases win…`; tests cite them as `[RULESET-003]` in a name or a comment. It fails on an ID
// defined twice or cited but not defined, an untested ID of an implemented spec, a broken reference in a spec or a
// `--refs` file, a requirement over the word budget, a test file's header naming an ID of this repo that none of its tests
// cites, and a cited ruling that does not name the requirement back; it warns on an untested ID of a draft spec and an unverified
// cross-repo URL. Usage: spec-check.mjs [--specs <dir|file>] [--refs <path>...] [--skip <dir>] [--guard-spec <file>]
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
// A span of requirement IDs, `ID to ID` or `ID..NNN`; both ends are in it.
const RANGE_RE = new RegExp(
  `(${ID_RE.source})\\s*(?:to\\s|\\.\\.)\\s*(?:(${ID_RE.source})|(\\d{3})(?![0-9A-Za-z]))`,
  "g",
);
const RULING_RE = /RULING-\d{3}(?![0-9A-Za-z])/g;
const WHOLE_RULING_RE = /^RULING-\d{3}$/;
const RULING_HEADING_RE = /^ {0,3}### (RULING-\d{3})[ \t]*$/;
const SECTION_END_RE = /^ {0,3}#{1,3}([ \t]|$)/;
const IMPLEMENTED_IN = "- **Implemented in:**";
// Where the rulings log is, under telescope's root.
const RULINGS = "docs/rulings.md";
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

/** The links, bare IDs and cited rulings of one line of Markdown, ignoring code spans and `~~...~~`; IDs of link text and destinations are not bare. A code span cites a ruling when it holds nothing else. */
function inline(line) {
  const links = [];
  let plain = "";
  const rulings = [];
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
      const span = end === -1 ? "" : line.slice(i + n, end).trim();
      if (WHOLE_RULING_RE.test(span)) rulings.push(span);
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
        const text = line.slice(i + 1, close);
        links.push({ text, dest: target.dest });
        rulings.push(...inline(text).rulings);
        plain += " ";
        i = target.end;
      }
    } else {
      plain += c;
      i++;
    }
  }
  rulings.push(...(plain.match(RULING_RE) ?? []));
  return { links, ids: plain.match(ID_RE) ?? [], rulings };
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
const HEADING_RE = /^ {0,3}#{1,6}([ \t].*)?$/;

/** Takes a file's lines in order and tells whether each is a code fence or inside one. */
function fenceReader() {
  let fence = null;
  return (line) => {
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
    return fence !== null || f !== null;
  };
}

/** The text of an ATX heading from what follows its opening marks, without a closing run of `#` after a space or tab. A scan, since a pattern anchored only at the end takes quadratic time. */
function headingText(rest) {
  const text = rest.trim();
  let end = text.length;
  while (text[end - 1] === "#") end--;
  if (end === 0) return "";
  return text[end - 1] === " " || text[end - 1] === "\t"
    ? text.slice(0, end).trimEnd()
    : text;
}

/** The IDs one line of a test file cites as `[ID]`, and the rulings it names. */
const citedIds = (line) => [
  ...[...line.matchAll(CITATION_RE)].map((m) => m[1]),
  ...(line.match(RULING_RE) ?? []),
];

/** Adds one line to a requirement. */
function extend(requirement, line) {
  requirement.lines.push(line);
  requirement.words += line.split(/\s+/).filter(Boolean).length;
}

/** The requirement IDs that `text` names, a range standing for every ID in it. */
function namedIds(text) {
  const ids = new Set(text.match(ID_RE));
  for (const [, first, last, number] of text.matchAll(RANGE_RE)) {
    const area = first.slice(0, -3);
    const end = Number(number ?? (last.startsWith(area) ? last.slice(-3) : 0));
    for (let n = Number(first.slice(-3)); n <= end; n++)
      ids.add(area + String(n).padStart(3, "0"));
  }
  return ids;
}

/** The entries of a rulings log by ID: first line, text, and the requirements its "Implemented in" field names. */
function parseRulings(text) {
  const entries = new Map();
  let entry = null;
  let field = null;
  const close = () => {
    if (entry === null) return;
    entry.implementedIn = namedIds(field?.join(" ") ?? "");
    entry = null;
    field = null;
  };
  let open = false;
  const fenced = fenceReader();
  for (const [n, line] of text.split(/\r?\n/).entries()) {
    const code = fenced(line);
    if (!code && SECTION_END_RE.test(line)) {
      close();
      const heading = RULING_HEADING_RE.exec(line);
      if (heading !== null) {
        entry = { line: n + 1, lines: [] };
        entries.set(heading[1], entry);
      }
    }
    if (entry === null) continue;
    entry.lines.push(line);
    if (!code && line.startsWith(IMPLEMENTED_IN)) {
      field = [line.slice(IMPLEMENTED_IN.length)];
      open = true;
    } else if (!code && open && line.startsWith("  ")) field.push(line);
    else open = false;
  }
  close();
  return entries;
}

/** The rulings log: the project's own, else telescope's when its directory is known, else null. */
function rulingsLog(root, telescope) {
  const own = join(root, RULINGS);
  if (isFile(own)) return own;
  return telescope === null ? null : join(telescope, RULINGS);
}

/** The leading comments of a source file, without their markers, and everything after them. */
function splitHeader(text, python) {
  const comments = [];
  let i = 0;
  if (text.startsWith("#!")) i = lineEnd(text, 0);
  for (;;) {
    while (/\s/.test(text[i] ?? "")) i++;
    let end;
    if (python ? text[i] === "#" : text.startsWith("//", i)) {
      end = lineEnd(text, i);
      comments.push(text.slice(i + (python ? 1 : 2), end));
    } else if (!python && text.startsWith("/*", i)) {
      const close = text.indexOf("*/", i + 2);
      end = close === -1 ? text.length : close + 2;
      for (const line of text.slice(i + 2, close).split("\n"))
        comments.push(line.replace(/^\s*\*/, ""));
    } else break;
    i = end;
  }
  return { header: comments.join(" "), rest: text.slice(i) };
}

const lineEnd = (text, from) => {
  const end = text.indexOf("\n", from);
  return end === -1 ? text.length : end;
};

/** The requirement IDs a test file's header names, ranges apart, that nothing after the header cites. */
function staleHeaderIds(text, file) {
  const { header, rest } = splitHeader(text, file.endsWith(".py"));
  const cited = new Set([...rest.matchAll(CITATION_RE)].map((m) => m[1]));
  return [...new Set(header.replace(RANGE_RE, " ").match(ID_RE))].filter(
    (id) => !id.startsWith("RULING-") && !cited.has(id),
  );
}

/** What spec-check reads from one Markdown file: its status, definitions, requirements (first line, size, text and cited rulings), heading slugs, headings that are a whole ID, and references. */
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
  const fenced = fenceReader();
  let requirement = null;
  for (let n = from; n < lines.length; n++) {
    const line = lines[n];
    if (fenced(line)) {
      if (requirement !== null) extend(requirement, line);
      continue;
    }
    const heading = HEADING_RE.exec(line);
    if (heading !== null) {
      requirement = null;
      const title = headingText(heading[1] ?? "");
      if (WHOLE_ID_RE.test(title)) out.headingIds.add(title);
      if (title !== "") {
        const base = slug(title);
        const seen = repeats.get(base) ?? 0;
        repeats.set(base, seen + 1);
        out.slugs.add(seen === 0 ? base : `${base}-${seen}`);
      }
    }
    const definition = DEFINITION_RE.exec(line);
    if (definition !== null) {
      out.definitions.push({ id: definition[1], line: n + 1 });
      requirement = {
        id: definition[1],
        line: n + 1,
        words: 0,
        lines: [],
        rulings: new Set(),
      };
      out.requirements.push(requirement);
    }
    const item = inline(line);
    if (requirement !== null) {
      extend(requirement, line);
      for (const r of item.rulings) requirement.rulings.add(r);
    }
    out.items.push({ line: n + 1, ...item });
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

  // An ID is this repo's when a definition here has its prefix.
  const prefix = (id) => id.slice(0, -3);
  const prefixes = new Set([...defs.keys()].map(prefix));

  const cited = new Map();
  for (const file of walk(root, skip).filter((f) =>
    TEST_FILE_RE.test(basename(f)),
  )) {
    const text = readFileSync(file, "utf8");
    for (const id of staleHeaderIds(text, file))
      if (prefixes.has(prefix(id)))
        errors.push(
          `${rel(file)}: the header names ${escapeForLog(id)}, which no test in it cites`,
        );
    for (const m of text.matchAll(CITATION_RE)) {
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
  const telescope = opt.siblings.get("telescope");
  const log = rulingsLog(root, telescope === undefined ? null : at(telescope));
  const rulings =
    log !== null && isFile(log)
      ? parseRulings(readFileSync(log, "utf8"))
      : new Map();
  for (const file of definitionFiles) {
    for (const { id, words, rulings: cites } of read(file).requirements) {
      if (defs.get(id)?.file !== file) continue;
      const where = `${escapeForLog(id)} (${rel(file)})`;
      if (words > WORD_BUDGET)
        errors.push(
          `${where} has ${words} words, over the ${WORD_BUDGET}-word budget`,
        );
      if (log === null) continue;
      for (const ruling of cites) {
        const entry = rulings.get(ruling);
        if (entry === undefined)
          errors.push(
            `${where} cites ${escapeForLog(ruling)}, which ${rel(log)} has no entry for`,
          );
        else if (!entry.implementedIn.has(id))
          errors.push(
            `${where} cites ${escapeForLog(ruling)}, whose "Implemented in" does not name it`,
          );
      }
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

export {
  citedIds,
  isDirectory,
  isFile,
  parse,
  parseRulings,
  rulingsLog,
  TEST_FILE_RE,
  walk,
};

// Imported, this file does nothing.
if (import.meta.main) {
  try {
    ({ errorForLog, escapeForLog } = await import("./log.mjs"));
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    console.error(`spec-check: ${errorForLog(e)}`);
    process.exitCode = e?.usage === true ? 2 : 1;
  }
}
