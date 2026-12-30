// SPDX-License-Identifier: Apache-2.0
// `wf mutate`: whether the named tests fail for each mutant, run in a scratch copy of the working tree (GUARD-039, GUARD-052).
import {
  chmodSync,
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  normalize,
  relative,
  resolve,
} from "node:path";
import { parseArgs, stripVTControlCharacters } from "node:util";
import { errorForLog, escapeForLog } from "../log.mjs";
import {
  failures,
  git,
  onlyNamed,
  run as start,
  scratchDir,
  tryGit,
  withTestLock,
} from "./run.mjs";

export const usage = `usage: wf mutate <list.json|-> [--timeout seconds]
       wf mutate --changed [files…] [--base ref] [--max n] [--dry-run] [--timeout seconds]
A list entry is { label?, file, find, replace, tests: [files], name? }; paths are relative to the repository's top level, and
name is Vitest's test name pattern. --timeout (default 120) is for each test run. --changed mutates the lines added since base
(default origin/HEAD, origin/main or main), in the files if any are given; --max (default 20) caps its list, and a run that
leaves mutants out exits 1.`;

const DEFAULT_TIMEOUT = 120;
const DEFAULT_MAX = 20;

/** A bad argument or list: the command exits 2. */
class Refused extends Error {}

const shown = (text) =>
  /^[\w@%+=:,./^~-]+$/.test(text) ? text : escapeForLog(text);

/** The files of the working tree: tracked, or untracked and not ignored, that exist. */
async function treeFiles(root) {
  const { code, stdout, stderr } = await tryGit(
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: root },
  );
  if (code !== 0)
    throw new Error(`git ls-files failed: ${escapeForLog(stderr)}`);
  return [...new Set(stdout.split("\0").filter(Boolean))].filter((f) =>
    lstatSync(join(root, f), { throwIfNoEntry: false }),
  );
}

const isInside = (base, path) => {
  const rel = relative(base, path);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
};

/**
 * Makes `to` hold the node_modules of `from`, one link per package. A relative link to a directory of the repository (a
 * workspace package) is kept as it is, so it leads into the copy.
 */
function linkModules(root, from, to) {
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    // Other dot entries are caches that tools write; the copy gets its own.
    if (name.startsWith(".") && name !== ".bin" && name !== ".bun") continue;
    const source = join(from, name);
    const stat = lstatSync(source);
    if ((name === ".bin" || name.startsWith("@")) && stat.isDirectory()) {
      linkModules(root, source, join(to, name));
      continue;
    }
    let target = source;
    if (stat.isSymbolicLink()) {
      const link = readlinkSync(source);
      const path = resolve(from, link);
      if (
        !isAbsolute(link) &&
        isInside(root, path) &&
        !relative(root, path).split("/").includes("node_modules")
      )
        target = link;
    }
    symlinkSync(target, join(to, name));
  }
}

/** A copy of the working tree at `root` in a scratch directory, as a repository of its own with the same history. */
async function copyTree(root) {
  const copy = realpathSync(scratchDir("wf-mutate-copy-").path);
  await git(["clone", "--quiet", "--shared", "--no-checkout", root, copy]);
  // Nothing run in the copy can push to the repository it came from.
  await git(["remote", "remove", "origin"], { cwd: copy });
  const files = await treeFiles(root);
  for (const file of files) {
    const from = join(root, file);
    const to = join(copy, file);
    mkdirSync(dirname(to), { recursive: true });
    const stat = lstatSync(from);
    if (stat.isSymbolicLink()) symlinkSync(readlinkSync(from), to);
    else if (stat.isDirectory())
      cpSync(from, to, { recursive: true, verbatimSymlinks: true });
    else copyFileSync(from, to);
  }
  await git(["add", "--all", "--force"], { cwd: copy });
  const packages = files
    .filter((f) => /(^|\/)package\.json$/.test(f))
    .map((f) => dirname(f));
  for (const dir of new Set([".", ...packages])) {
    const modules = join(root, dir, "node_modules");
    if (existsSync(modules))
      linkModules(root, modules, join(copy, dir, "node_modules"));
  }
  return copy;
}

/** What `lstat` says of each entry below `dir`: a write, a rename or a change of mode shows in it. */
function state(dir, at = "", found = new Map()) {
  for (const name of readdirSync(join(dir, at))) {
    const path = join(at, name);
    const stat = lstatSync(join(dir, path), { bigint: true });
    found.set(path, signature(stat));
    if (!stat.isDirectory()) continue;
    // A run may leave a directory that can't be listed or emptied.
    const mode = Number(stat.mode & 0o7777n);
    if ((mode & 0o700) !== 0o700) chmodSync(join(dir, path), mode | 0o700);
    state(dir, path, found);
  }
  return found;
}

const signature = (stat) =>
  stat.isDirectory()
    ? `d${stat.mode & 0o7777n}`
    : `${stat.mode} ${stat.size} ${stat.ino} ${stat.ctimeNs} ${stat.mtimeNs}`;

/** Keeps a snapshot of `copy` beside it, and returns the function that makes `copy` that again. */
function snapshot(copy) {
  const pristine = realpathSync(scratchDir("wf-mutate-pristine-").path);
  cpSync(copy, pristine, {
    recursive: true,
    verbatimSymlinks: true,
    mode: constants.COPYFILE_FICLONE,
  });
  const made = state(copy);
  return () => {
    for (const [path, is] of state(copy)) {
      const was = made.get(path);
      if (was === is) continue;
      if (was?.startsWith("d") && is.startsWith("d"))
        chmodSync(join(copy, path), Number(was.slice(1)));
      else rmSync(join(copy, path), { recursive: true, force: true });
    }
    // Parents come before what they hold.
    for (const [path, was] of made) {
      const to = join(copy, path);
      if (lstatSync(to, { throwIfNoEntry: false })) continue;
      const from = join(pristine, path);
      if (was.startsWith("d")) {
        mkdirSync(to);
        chmodSync(to, Number(was.slice(1)));
      } else if (lstatSync(from).isSymbolicLink())
        symlinkSync(readlinkSync(from), to);
      else copyFileSync(from, to, constants.COPYFILE_FICLONE);
      made.set(path, signature(lstatSync(to, { bigint: true })));
    }
  };
}

/** `path` of a list entry, as a path inside the copy to a file there; throws what is wrong with it. */
function inCopy(copy, path) {
  if (typeof path !== "string" || path === "") throw "a path is not a string";
  const clean = normalize(path);
  const parts = clean.split("/");
  if (
    isAbsolute(path) ||
    path.startsWith("-") ||
    parts.includes("..") ||
    parts.includes(".git") ||
    parts.includes("node_modules")
  )
    throw `${shown(path)} is not a path of the working tree`;
  const full = join(copy, clean);
  if (!existsSync(full) || !lstatSync(realpathSync(full)).isFile())
    throw `${shown(path)} is not a file of the working tree`;
  if (!isInside(copy, realpathSync(full)))
    throw `${shown(path)} leads out of the working tree`;
  return clean;
}

function checkEntry(copy, entry, index) {
  try {
    if (typeof entry !== "object" || entry === null)
      throw "it is not an object";
    const { label, find, replace, tests, name } = entry;
    for (const [key, value] of Object.entries({ find, replace }))
      if (typeof value !== "string") throw `${key} is not a string`;
    if (find === "") throw "find is empty";
    if (find === replace) throw "replace is the same as find";
    for (const [key, value] of Object.entries({ label, name }))
      if (value !== undefined && typeof value !== "string")
        throw `${key} is not a string`;
    if (!Array.isArray(tests) || tests.length === 0) throw "it names no tests";
    const file = inCopy(copy, entry.file);
    return {
      label: label ?? file,
      file,
      find,
      replace,
      name,
      tests: tests.map((t) => inCopy(copy, t)),
    };
  } catch (e) {
    if (typeof e !== "string") throw e;
    throw new Refused(`mutant ${index + 1}: ${e}`);
  }
}

/** The nearest directory above `file` in the copy that holds `path`, or the copy itself. */
function nearest(copy, file, path) {
  let dir = dirname(join(copy, file));
  while (dir !== copy && !existsSync(join(dir, path))) dir = dirname(dir);
  return dir;
}

/** The runs `tests` need: one Vitest run per package, with its files relative to the package. */
function testRuns(copy, { tests, name }) {
  const byDir = new Map();
  for (const test of [...new Set(tests)].sort((a, b) => a.localeCompare(b))) {
    const dir = nearest(copy, test, "package.json");
    byDir.set(dir, [...(byDir.get(dir) ?? []), test]);
  }
  return [...byDir].map(([dir, files]) => ({ dir, files, name }));
}

/** The Vitest that serves `dir`. */
function installed(copy, dir) {
  let at = dir;
  while (at !== copy && !existsSync(join(at, "node_modules/vitest/vitest.mjs")))
    at = dirname(at);
  const vitest = join(at, "node_modules/vitest/vitest.mjs");
  if (!existsSync(vitest)) throw new Error("vitest is not installed");
  return vitest;
}

/** Runs Bun in `dir` of the copy, with a log of its own and ended after the time limit. */
async function bun(context, dir, args) {
  const { logs, timeout } = context;
  context.runs += 1;
  const log = join(logs, `${context.runs}.log`);
  const began = performance.now();
  const { code } = await start(process.execPath, ["--no-env-file", ...args], {
    cwd: dir,
    log,
    timeout: timeout * 1000,
  });
  const timedOut = code !== 0 && performance.now() - began >= timeout * 1000;
  return { code, timedOut, log };
}

/**
 * What Vitest has to be told to run the named files of a run and no others, or how listing them failed; asked once, of the
 * unmutated copy.
 */
async function selected(context, { dir, files }) {
  const { copy, logs, listed } = context;
  const key = JSON.stringify([dir, files]);
  if (listed.has(key)) return listed.get(key);
  const json = join(logs, `${context.runs + 1}.list.json`);
  const filters = files.map((f) => relative(dir, join(copy, f)));
  context.restore();
  const result = await bun(context, dir, [
    "--bun",
    installed(copy, dir),
    "list",
    "--filesOnly",
    `--json=${json}`,
    ...filters,
  ]);
  let found = { ...result, passed: new Map(), failed: [], missing: [] };
  if (result.code === 0) {
    const { missing, exclude } = onlyNamed(
      readFileSync(json, "utf8"),
      files.map((f) => join(copy, f)),
    );
    found = {
      log: result.log,
      args: [...filters, ...exclude],
      missing: missing.map((path) => relative(copy, path)),
    };
  }
  listed.set(key, found);
  return found;
}

/**
 * One Vitest run of the named files under one test lock slot, on a pristine copy that `apply` then changes. `outside` is
 * the first file that failed though none of its tests did, and some passed, with the `message` of its error, which is empty when
 * a describe failed. Vitest reports a worker that died after them the same way, but counts it as an unhandled error.
 */
async function runTests(context, one, apply) {
  const { dir, files, name } = one;
  const { copy, logs } = context;
  return withTestLock(async () => {
    const select = await selected(context, one);
    if (select.args === undefined || select.missing.length > 0) return select;
    context.restore();
    apply?.();
    const named = new Map(files.map((f) => [realpathSync(join(copy, f)), f]));
    const report = join(logs, `${context.runs + 1}.json`);
    const result = await bun(context, dir, [
      "--bun",
      installed(copy, dir),
      "run",
      "--reporter=default",
      "--reporter=json",
      `--outputFile.json=${report}`,
      ...(name === undefined ? [] : [`--testNamePattern=${name}`]),
      ...select.args,
    ]);
    let results;
    try {
      results = JSON.parse(readFileSync(report, "utf8"));
    } catch {
      results = undefined;
    }
    const passed = new Map(files.map((f) => [f, 0]));
    const failed = [];
    let outside;
    for (const {
      name: path,
      status: state,
      message,
      assertionResults,
    } of results?.testResults ?? []) {
      const file = named.get(path);
      if (file === undefined) continue;
      const has = (status) => assertionResults.some((t) => t.status === status);
      if (
        state === "failed" &&
        has("passed") &&
        !has("failed") &&
        !has("pending")
      )
        outside ??= { file, message };
      for (const { status, fullName } of assertionResults)
        if (status === "failed") failed.push(fullName.trim());
        else if (status === "passed") passed.set(file, passed.get(file) + 1);
    }
    const { counts } = failures(readFileSync(result.log, "utf8"));
    if (counts.some((line) => line.startsWith("Errors"))) outside = undefined;
    return { ...result, passed, failed, outside, missing: [] };
  });
}

/**
 * The error under the first `FAIL` line of `file` in Vitest's summary, or
 * undefined. Vitest prints a project's name before the path, and the path
 * relative to its own root, so the longest end of `file` that is printed counts.
 */
function errorOf(text, file) {
  // What the tests print comes before the summary.
  const summary = text.lastIndexOf(" Failed Suites ");
  if (summary === -1) return undefined;
  const { lines } = failures(text.slice(summary));
  const printed = lines.map((line) =>
    line.startsWith(" FAIL ") ? line.split(/ (?:>|\[) /, 1)[0] : "",
  );
  for (const parts = file.split("/"); parts.length > 0; parts.shift()) {
    const path = parts.join("/");
    const at = printed.findIndex(
      (p) => p.endsWith(` ${path}`) || p.endsWith(`/${path}`),
    );
    // Files that fail with the same error share the line after their `FAIL` lines.
    if (at !== -1)
      return lines.find((l, i) => i > at && !l.startsWith(" FAIL "));
  }
  return undefined;
}

/** The first line of a run's output that says why it failed, or why `outside` did. */
function reason({ log, code, passed, outside }) {
  // A thrown value need not be an Error, so its message can be anything.
  const thrown = typeof outside?.message === "string" ? outside.message : "";
  const message = stripVTControlCharacters(thrown).trim();
  if (message !== "") return escapeForLog(message.split("\n", 1)[0].trim());
  const text = stripVTControlCharacters(readFileSync(log, "utf8"));
  const { lines } = failures(text);
  const line =
    (outside && errorOf(text, outside.file)) ??
    lines.find((l) => /Error\b/.test(l)) ??
    text.split("\n").find((l) => /Error\b|No test files found/.test(l));
  if (line !== undefined) return escapeForLog(line.trim());
  return code === 0 && total(passed) === 0 ? "no test ran" : `exit ${code}`;
}

const total = (passed) => [...passed.values()].reduce((a, b) => a + b, 0);

const named = (names) => {
  const some = names.slice(0, 3).map(escapeForLog).join(", ");
  return names.length > 3 ? `${some} and ${names.length - 3} more` : some;
};

/** Why the unmutated run can't be used, or undefined. With `every`, each of its files needs a test that passes. */
function unusable(result, timeout, every) {
  if (result.missing.length > 0)
    return `: ${shown(result.missing[0])} is not run by the runner`;
  if (result.timedOut) return ` timed out after ${timeout} s`;
  if (result.failed.length > 0) return ` fails: ${named(result.failed)}`;
  if (result.code !== 0) return ` ${reason(result)}`;
  if (total(result.passed) === 0) return " matches no test";
  for (const [file, count] of result.passed)
    if (every && count === 0) return `: ${shown(file)} has no test that passes`;
  return undefined;
}

/** `[verdict, detail]` of one mutant that is already written to the copy. */
async function verdict(context, mutant, apply) {
  let error;
  let passed = 0;
  for (const one of testRuns(context.copy, mutant)) {
    const result = await runTests(context, one, apply);
    if (result.timedOut)
      return ["killed", `: timed out after ${context.timeout} s`];
    if (result.failed.length > 0)
      return ["killed", `: ${named(result.failed)}`];
    if (result.outside !== undefined)
      return [
        "killed",
        `: ${shown(result.outside.file)} failed outside its tests: ${reason(result)}`,
      ];
    if (result.code !== 0) error ??= `: ${reason(result)}; log: ${result.log}`;
    passed += total(result.passed);
  }
  if (error !== undefined) return ["ERROR", error];
  if (passed === 0) return ["ERROR", ": no test ran"];
  return ["SURVIVED", `; log: ${join(context.logs, `${context.runs}.log`)}`];
}

const occurrences = (text, find) => {
  let count = 0;
  for (let i = text.indexOf(find); i !== -1; i = text.indexOf(find, i + 1))
    count++;
  return count;
};

const LOADERS = {
  js: "js",
  mjs: "js",
  cjs: "js",
  jsx: "jsx",
  ts: "ts",
  mts: "ts",
  cts: "ts",
  tsx: "tsx",
};

/** The shell that reads `source`, which a `#!` line names before the extension does, or undefined when it is neither sh nor bash. */
function shellOf(file, source) {
  if (!source.startsWith("#!"))
    return /\.(?:ba)?sh$/.test(file) ? "bash" : undefined;
  const words = source.slice(2).split("\n", 1)[0].split(/\s+/);
  return words
    .map((word) => basename(word))
    .find((word) => word === "sh" || word === "bash");
}

/** Why `source` does not parse as `file`, null when it does, or undefined when nothing here can parse the file. */
async function syntaxError(file, source) {
  const kind = extname(file).slice(1);
  try {
    if (kind === "json") JSON.parse(source);
    else if (kind === "yml" || kind === "yaml") Bun.YAML.parse(source);
    else if (Object.hasOwn(LOADERS, kind))
      new Bun.Transpiler({ loader: LOADERS[kind] }).transformSync(source);
    else {
      const shell = shellOf(file, source);
      if (shell === undefined) return undefined;
      const result = await start(shell, ["-n"], { input: source }).catch(
        () => ({ code: null }),
      );
      if (result.code === null) return undefined;
      if (result.code !== 0)
        return escapeForLog(result.stderr.trim().split("\n")[0]);
    }
  } catch (e) {
    return escapeForLog(String(e.errors?.[0]?.message ?? e.message));
  }
  return null;
}

/** Runs the mutants of `list` in `copy`, printing a line each; returns whether every one was killed. */
async function mutateAll({ copy, list, timeout, every, out }) {
  const logs = mkdtempSync(join(tmpdir(), "wf-mutate-log-"));
  const context = {
    copy,
    logs,
    timeout,
    runs: 0,
    listed: new Map(),
    restore: snapshot(copy),
  };
  const mutants = list.map((mutant) => {
    const source = readFileSync(join(copy, mutant.file), "utf8");
    return { ...mutant, source, count: occurrences(source, mutant.find) };
  });
  const baselines = new Map();
  for (const mutant of mutants.filter((m) => m.count === 1))
    for (const one of testRuns(copy, mutant))
      baselines.set(JSON.stringify(one), one);
  for (const one of baselines.values()) {
    const result = await runTests(context, one);
    const why = unusable(result, timeout, every);
    if (why !== undefined) {
      const which =
        one.name === undefined ? "" : ` -t ${escapeForLog(one.name)}`;
      out(
        `BASELINE ${one.files.map(shown).join(" ")}${which} unmutated${why}; log: ${result.log}`,
      );
      return false;
    }
  }
  const tally = {
    killed: 0,
    SURVIVED: 0,
    "NOT APPLIED": 0,
    ERROR: 0,
    UNCHECKED: 0,
  };
  for (const mutant of mutants) {
    const { label, file, source, find, replace, count } = mutant;
    let result = ["NOT APPLIED", `: find occurs ${count} times`];
    if (count === 1) {
      const at = source.indexOf(find);
      const mutated =
        source.slice(0, at) + replace + source.slice(at + find.length);
      // Only a parser that takes the file as it is can tell whether the mutant broke it.
      const broken =
        (await syntaxError(file, source)) === null
          ? await syntaxError(file, mutated)
          : undefined;
      if (typeof broken === "string")
        result = ["ERROR", `: ${shown(file)} does not parse: ${broken}`];
      else
        result = await verdict(context, mutant, () =>
          writeFileSync(join(copy, file), mutated),
        );
      if (broken === undefined && result[0] === "killed")
        result = [
          "UNCHECKED",
          `${result[1]}; ${shown(file)} was not checked to parse`,
        ];
    }
    const [kind, detail] = result;
    tally[kind] += 1;
    out(`${kind} ${escapeForLog(label)}${detail}`);
  }
  out(
    `${mutants.length} mutants: ${tally.killed} killed, ${tally.SURVIVED} survived, ${tally["NOT APPLIED"]} not applied, ${tally.ERROR} errors, ${tally.UNCHECKED} unchecked; logs: ${logs}`,
  );
  context.restore();
  return tally.killed === mutants.length;
}

const SCRIPT = /\.[cm]?[jt]sx?$/;
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

/** A file whose added lines are mutated: source code, not tests, their helpers, settings, generated files or the subtree. */
const isSource = (file) =>
  SCRIPT.test(file) &&
  !/\.d\.[cm]?ts$/.test(file) &&
  !TEST_FILE.test(file) &&
  !/\.config\.[cm]?[jt]s$/.test(file) &&
  !/(^|\/)(?:test|tests|e2e|__tests__|fixtures|docs|gen|dist)\//.test(file) &&
  !file.startsWith("guard-git/");

/** `line` with its string contents and comments blanked, so a mutation is only made in code. */
function codeOf(line) {
  if (/^\s*(?:\/\/|\/\*|\*)/.test(line)) return "";
  return line.replace(
    /(["'`])((?:\\.|(?!\1)[^\\])*)\1|\/\/.*|\/\*.*?\*\//g,
    (match, quote, body) =>
      quote === undefined
        ? " ".repeat(match.length)
        : quote + "_".repeat(body.length) + quote,
  );
}

/** The index of the bracket closing the one at `open`, and the commas directly inside them; undefined when not on the line. */
function brackets(code, open) {
  let depth = 0;
  const commas = [];
  for (let i = open; i < code.length; i++) {
    if ("([{".includes(code[i])) depth++;
    else if (")]}".includes(code[i])) {
      depth--;
      if (depth === 0) return { close: i, commas };
    } else if (code[i] === "," && depth === 1) commas.push(i);
  }
  return undefined;
}

const SWAPS = { "<": "<=", "<=": "<", ">": ">=", ">=": ">" };
const KEYWORDS = new Set(["if", "for", "while", "switch", "catch", "function"]);

/** The mutations of one line, as `[what, mutated line]`. */
function mutations(line) {
  const code = codeOf(line);
  const found = [];
  const splice = (from, to, text) =>
    line.slice(0, from) + text + line.slice(to);
  const condition = /\bif \(/.exec(code);
  if (condition !== null) {
    const open = condition.index + 3;
    const pair = brackets(code, open);
    if (pair !== undefined) {
      const inner = line.slice(open + 1, pair.close);
      found.push([
        "negate the condition",
        splice(open + 1, pair.close, `!(${inner})`),
      ]);
      if (
        /^\s*$/.test(code.slice(0, condition.index)) &&
        /^\s*return\b[^{}]*;\s*$/.test(code.slice(pair.close + 1))
      )
        found.push(["drop the return guard", ""]);
    }
  }
  // Only a comparison with spaces around it, as the formatter writes it, so generics and arrows are left alone.
  const compare = / (<=?|>=?) /.exec(code);
  if (compare !== null) {
    const [, operator] = compare;
    const from = compare.index + 1;
    found.push([
      `${operator} to ${SWAPS[operator]}`,
      splice(from, from + operator.length, SWAPS[operator]),
    ]);
  }
  for (const call of code.matchAll(/([\w$]+)\(/g)) {
    if (KEYWORDS.has(call[1])) continue;
    if (/\bfunction\s*\*?\s*$/.test(code.slice(0, call.index))) continue;
    const pair = brackets(code, call.index + call[1].length);
    if (pair === undefined || pair.commas.length === 0) continue;
    // A method or function declaration.
    if (/^\s*(?:\{|:|=>)/.test(code.slice(pair.close + 1))) continue;
    const last = pair.commas.at(-1);
    if (code.slice(last + 1, pair.close).trim() === "") continue;
    found.push(["drop the last argument", splice(last, pair.close, "")]);
    break;
  }
  return found;
}

/** A find and replace for line `i` of `lines`: the line, with as many lines around it as make it occur once. */
function unique(text, lines, i, mutated) {
  let from = i;
  let to = i + 1;
  const block = () => lines.slice(from, to).join("\n");
  while (occurrences(text, block()) > 1 && (from > 0 || to < lines.length)) {
    if (from > 0) from--;
    else to++;
  }
  return {
    find: block(),
    replace: [...lines.slice(from, i), mutated, ...lines.slice(i + 1, to)].join(
      "\n",
    ),
  };
}

/** The numbers, from 0, of the lines of `file` added since `since`; every line of an untracked file. */
async function addedLines(root, since, file, untracked, count) {
  if (untracked) return Array.from({ length: count }, (_, i) => i);
  const diff = await git(
    [
      "diff",
      "--unified=0",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      since,
      "--",
      `:(literal)${file}`,
    ],
    { cwd: root },
  );
  return [...diff.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)].flatMap(
    ([, at, length = "1"]) =>
      Array.from({ length: Number(length) }, (_, i) => Number(at) - 1 + i),
  );
}

async function baseCommit(root, base) {
  for (const ref of base
    ? [base]
    : [
        "refs/remotes/origin/HEAD",
        "refs/remotes/origin/main",
        "refs/heads/main",
      ]) {
    const { code } = await tryGit(
      ["rev-parse", "--verify", "--quiet", "--end-of-options", ref],
      { cwd: root },
    );
    if (code === 0) return git(["merge-base", ref, "HEAD"], { cwd: root });
  }
  throw new Refused(
    base ? `no commit ${shown(base)}` : "no base found: give --base",
  );
}

/** The files each file is imported by, following relative specifiers and the names of the repository's packages. */
function importers(root, files) {
  const known = new Set(files);
  const packages = new Map();
  for (const file of files.filter((f) => /(^|\/)package\.json$/.test(f))) {
    const json = JSON.parse(readFileSync(join(root, file), "utf8"));
    if (json.name) packages.set(json.name, { dir: dirname(file), json });
  }
  const file = (path) => {
    const stem = path.replace(/\.([cm]?)js(x?)$/, ".$1ts$2");
    return [
      path,
      stem,
      ...["ts", "mts", "mjs", "js", "tsx", "svelte"].flatMap((x) => [
        `${path}.${x}`,
        `${path}/index.${x}`,
      ]),
    ]
      .map((p) => normalize(p))
      .find((p) => known.has(p));
  };
  const target = (from, specifier) => {
    if (specifier.startsWith(".")) return file(join(dirname(from), specifier));
    for (const [name, { dir, json }] of packages) {
      if (specifier !== name && !specifier.startsWith(`${name}/`)) continue;
      const sub = `.${specifier.slice(name.length)}`;
      let entry =
        typeof json.exports === "string"
          ? sub === "." && json.exports
          : (json.exports?.[sub] ?? (sub === "." && json.exports?.["."]));
      while (typeof entry === "object" && entry !== null)
        entry = entry.import ?? entry.default ?? entry.types;
      return file(join(dir, entry || (sub === "." ? json.main : sub) || sub));
    }
    return undefined;
  };
  const by = new Map();
  for (const from of files) {
    if (!SCRIPT.test(from) && !from.endsWith(".svelte")) continue;
    const text = readFileSync(join(root, from), "utf8").replace(
      /\b(?:import|export)\s+type\s[^;"']*["'][^"']*["']/g,
      "",
    );
    for (const [, specifier] of text.matchAll(
      /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"'\n]+)["']/g,
    )) {
      const to = target(from, specifier);
      if (to !== undefined) by.set(to, [...(by.get(to) ?? []), from]);
    }
  }
  return by;
}

/** The test files that import `file`, directly or through other modules. */
function testsOf(by, file) {
  const seen = new Set([file]);
  for (const at of seen) for (const from of by.get(at) ?? []) seen.add(from);
  return [...seen]
    .filter((f) => TEST_FILE.test(f) && !/(^|\/)e2e\//.test(f))
    .sort((a, b) => a.localeCompare(b));
}

/**
 * The list `--changed` builds, and the changed modules with mutations that no test imports; of the `named` files alone, if
 * there are any.
 */
async function changedList(root, base, named) {
  const since = await baseCommit(root, base);
  const files = await treeFiles(root);
  const wanted = new Map(named.map((path) => [normalize(path), path]));
  for (const [file, path] of wanted)
    if (!files.includes(file))
      throw new Refused(`${shown(path)} is not a file of the working tree`);
  const unread = (file) => {
    if (wanted.has(file))
      throw new Refused(
        `--changed reads no lines of ${shown(wanted.get(file))}`,
      );
  };
  const names = async (args) => {
    const { code, stdout, stderr } = await tryGit(args, { cwd: root });
    if (code !== 0) throw new Error(`git failed: ${escapeForLog(stderr)}`);
    return new Set(stdout.split("\0").filter(Boolean));
  };
  const changed = await names([
    "diff",
    "--name-only",
    "-z",
    "--no-renames",
    since,
    "--",
  ]);
  const untracked = await names([
    "ls-files",
    "-z",
    "--others",
    "--exclude-standard",
  ]);
  const by = importers(root, files);
  const list = [];
  const untested = [];
  for (const file of files.sort((a, b) => a.localeCompare(b))) {
    if (wanted.size > 0 && !wanted.has(file)) continue;
    if (
      !isSource(file) ||
      !(changed.has(file) || untracked.has(file)) ||
      !lstatSync(join(root, file)).isFile()
    ) {
      unread(file);
      continue;
    }
    const text = readFileSync(join(root, file), "utf8");
    const lines = text.split("\n");
    const added = await addedLines(
      root,
      since,
      file,
      untracked.has(file),
      lines.length,
    );
    if (text === "" || added.length === 0) unread(file);
    const mutants = added.flatMap((i) =>
      mutations(lines[i] ?? "").map(([what, mutated]) => ({
        label: `${file}:${i + 1} ${what}`,
        file,
        ...unique(text, lines, i, mutated),
      })),
    );
    if (mutants.length === 0) continue;
    const tests = testsOf(by, file);
    if (tests.length === 0) untested.push({ file, count: mutants.length });
    else list.push(...mutants.map((m) => ({ ...m, tests })));
  }
  return { list, untested };
}

const positive = (text, fallback, option) => {
  if (text === undefined) return fallback;
  const value = Number(text);
  if (!(value > 0) || !Number.isFinite(value))
    throw new Refused(`${option} takes a positive number`);
  return value;
};

function parse(args) {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: {
        changed: { type: "boolean" },
        base: { type: "string" },
        max: { type: "string" },
        "dry-run": { type: "boolean" },
        timeout: { type: "string" },
      },
    });
  } catch (e) {
    throw new Refused(errorForLog(e));
  }
  const { values, positionals } = parsed;
  if (!values.changed && positionals.length !== 1)
    throw new Refused("give one list, or --changed");
  if (
    !values.changed &&
    (values.base !== undefined || values.max !== undefined || values["dry-run"])
  )
    throw new Refused("--base, --max and --dry-run go with --changed");
  return {
    ...values,
    source: positionals[0],
    files: positionals,
    timeout: positive(values.timeout, DEFAULT_TIMEOUT, "--timeout"),
    max: Math.floor(positive(values.max, DEFAULT_MAX, "--max")),
  };
}

function readList(root, source) {
  let list;
  try {
    list = JSON.parse(
      readFileSync(source === "-" ? 0 : resolve(root, source), "utf8"),
    );
  } catch (e) {
    throw new Refused(`cannot read the list: ${errorForLog(e)}`);
  }
  if (!Array.isArray(list) || list.length === 0)
    throw new Refused("the list is not a non-empty array");
  return list;
}

export async function run(args, { root, out, err }) {
  try {
    const options = parse(args);
    const { timeout, max } = options;
    let list;
    let untested = [];
    let over = 0;
    if (options.changed) {
      ({ list, untested } = await changedList(
        root,
        options.base,
        options.files,
      ));
      over = Math.max(0, list.length - max);
      list = list.slice(0, max);
    } else list = readList(root, options.source);
    const skipped = [
      ...untested.map(
        ({ file, count }) =>
          `NO TESTS ${escapeForLog(file)}: no test imports it; ${count} mutants not run`,
      ),
      ...(over > 0 ? [`left out ${over} mutants over --max ${max}`] : []),
    ];
    if (options["dry-run"]) {
      out(JSON.stringify(list, null, 2));
      for (const line of skipped) err(line);
      return 0;
    }
    for (const line of skipped) out(line);
    if (list.length === 0) {
      out("no mutants to run: nothing was checked");
      return untested.length === 0 && over === 0 ? 0 : 1;
    }
    const copy = await copyTree(root);
    const entries = list.map((entry, i) => checkEntry(copy, entry, i));
    const all = await mutateAll({
      copy,
      list: entries,
      timeout,
      every: !options.changed,
      out,
    });
    return all && untested.length === 0 && over === 0 ? 0 : 1;
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    err(`${e.message}\n${usage}`);
    return 2;
  }
}
