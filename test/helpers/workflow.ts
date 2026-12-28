// SPDX-License-Identifier: Apache-2.0
// Loads .github/workflows/*.yml, evaluates its expressions and runs a job's steps against a stub `gh` and `bun`.
import { execFile, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { parse } from "yaml";
import { BUN_RUNTIME_VARIABLES, writeBunStub } from "./bun-stub.ts";
import { testEnv } from "./env.ts";

export const root = join(import.meta.dirname, "..", "..");

export interface Step {
  id?: string;
  name?: string;
  if?: string;
  uses?: string;
  run?: string;
  shell?: string;
  "continue-on-error"?: boolean;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
}

export interface Job {
  if?: string;
  name?: string;
  "continue-on-error"?: boolean;
  needs?: string | string[];
  permissions?: Record<string, string>;
  concurrency?: {
    group: string;
    queue?: string;
    "cancel-in-progress"?: boolean;
  };
  environment?: { name: string; url: string };
  outputs?: Record<string, string>;
  env?: Record<string, string>;
  "timeout-minutes"?: number;
  steps: Step[];
}

export interface Workflow {
  on: Record<string, unknown>;
  permissions?: Record<string, string>;
  concurrency?: unknown;
  defaults?: { run?: { shell?: string } };
  env?: Record<string, string>;
  jobs: Record<string, Job>;
}

export function loadWorkflow(name: string): Workflow {
  return parse(
    readFileSync(join(root, ".github", "workflows", name), "utf8"),
  ) as Workflow;
}

const which = (cmd: string) =>
  spawnSync("sh", ["-c", `command -v ${cmd}`], {
    encoding: "utf8",
    env: testEnv(),
  }).stdout.trim();

/** The bash on PATH, and the system bash where that is another one (3.2 on macOS). */
export const shells = [
  ...new Set(
    [which("bash"), "/bin/bash"]
      .filter((p) => p && existsSync(p))
      .map((p) => realpathSync(p)),
  ),
];

/** Throws if jq, which the publish jobs use, isn't installed. */
export function requireJq(): void {
  if (!which("jq"))
    throw new Error(
      "jq is not on PATH; install it to run the publish workflow tests",
    );
}

const dirs: string[] = [];
export function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
export function removeTempDirs(): void {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
}

export interface StubRelease {
  id: number;
  tag_name: string;
  /** GitHub sends booleans; a string tests that the scripts count only `true`. */
  draft: boolean | string;
  prerelease: boolean | string;
  /** The notes given to `release create` or `release edit`: `--notes`, else the content of `--notes-file`. Generated notes are not recorded. */
  body?: string;
  /** `updated_at` is when the asset was created or its upload finished, as GitHub writes it: ISO 8601 in UTC with no fraction. */
  assets: {
    id: number;
    name: string;
    state?: string | null;
    text?: string;
    updated_at?: string | null;
  }[];
}

export interface GitObject {
  type: string;
  sha: string;
}

/**
 * A tag ref's object and the tag objects behind it: `levels` annotated tags nested in one another, the
 * innermost pointing at `end`. With no levels, the ref's object is `end`.
 */
export function nestedTag(
  levels: number,
  end: GitObject,
): { object: GitObject; tags: Record<string, GitObject> } {
  const shas = Array.from(
    { length: levels },
    (_, i) => "e".repeat(38) + i.toString(16).padStart(2, "0"),
  );
  const tags = Object.fromEntries(
    shas.map((sha, i) => [
      sha,
      i + 1 < levels ? { type: "tag", sha: shas[i + 1]! } : end,
    ]),
  );
  return { object: levels === 0 ? end : { type: "tag", sha: shas[0]! }, tags };
}

/** A value from tool output that would start a workflow command if it reached the log. */
export const BAD = "x\n::error::pwn";
/** Tag object shas that both the workflow and `delta.mjs` must refuse. */
export const BAD_SHAS: [string, string][] = [
  ["a line break", BAD],
  ["a short sha", "abc"],
  ["upper case", "A".repeat(40)],
  ["a leading line break", `\n${"b".repeat(40)}`],
  ["a path", "../x"],
];
/**
 * Release and asset ids, as the text gh prints, that both the workflow and `delta.mjs` must refuse: anything
 * but a JSON number that is a safe positive integer, as `Number.isSafeInteger` reads it after `JSON.parse`.
 * Only `delta.mjs` refuses `01`: it isn't JSON, but jq reads it as 1.
 */
export const BAD_IDS: [string, string][] = [
  ["a path", '"1/../2"'],
  ["a leading zero", "01"],
  ["zero", "0"],
  ["negative", "-1"],
  ["a line break", '"::error::pwn\\n7"'],
  ["text", '"latest"'],
  ["a string of digits", '"7"'],
  ["a fraction", "1.5"],
  ["above the safe integers", "9007199254740993"],
  ["an exponent beyond the safe integers", "1e20"],
  ["null", "null"],
];
/** Release and asset ids, as the text gh prints, that both accept, with the id each puts in a path. */
export const GOOD_IDS: [string, string, string][] = [
  ["an integer", "7", "7"],
  ["a whole number with a fraction part", "7.0", "7"],
  ["an exponent", "7e2", "700"],
  ["the largest safe integer", "9007199254740991", "9007199254740991"],
];
/** `version.json` versions that both the workflow and `release.mjs` must refuse. */
export const BAD_VERSIONS: [string, unknown][] = [
  ["a line break", "0.3.0\n::error::pwn"],
  ["no patch", "0.3"],
  ["a leading zero", "00.3.0"],
  ["a value that isn't a string", { a: "pwn" }],
];

/** A stub answer printed as `raw`, as it is. */
export interface RawAnswer {
  raw: string;
}

/** One repository the stub `gh` answers from and writes to. `compare` maps `base...head` to a status; others are 404. */
export interface RepoState {
  refs: Record<string, GitObject>;
  tags: Record<string, GitObject>;
  compare: Record<string, string>;
  releases: StubRelease[];
  /**
   * Fixed answers, keyed by method and path below `repos/<owner>/<name>/` (e.g. `GET releases/tags/delta`), printed as
   * JSON. A `RawAnswer` is printed as its text, for JSON that `JSON.stringify` doesn't write, such as `7.0`.
   */
  answers?: Record<string, unknown>;
}

/** The running repository, `o/r`, and any other repository by `owner/name`. A repository that isn't listed is a 404. */
export interface State extends RepoState {
  repos: Record<string, Partial<RepoState>>;
  /**
   * Calls whose argv, joined by spaces, matches `match` fail with this HTTP status. With `after`, an
   * upload or a create first uploads that many files and leaves the next one half uploaded, and a
   * create leaves a draft.
   */
  fail: { match: string; status: number; message?: string; after?: number }[];
}

// Pages hold two items, so a script that reads only the first page is caught.
const STUB = `const fs = require("node:fs");
const path = require("node:path");
const dir = __dirname;
const argv = process.argv.slice(2);
fs.appendFileSync(path.join(dir, "calls.log"), JSON.stringify(argv) + "\\n");
const all = JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8"));
const save = () => fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify(all));
const httpError = (status, message) => {
  if (argv[0] === "api" && !argv.includes("--silent")) process.stdout.write(JSON.stringify({ message, status: String(status) }));
  process.stderr.write("gh: " + message + " (HTTP " + status + ")\\n");
  process.exit(1);
};
const die = (m) => { process.stderr.write(m + "\\n"); process.exit(1); };
if (!process.env.GH_TOKEN) die("GH_TOKEN must be set");
if (process.env.GH_REPO !== undefined && process.env.GH_REPO !== "o/r") die("GH_REPO must be the running repository");
const failure = all.fail.find((f) => new RegExp(f.match).test(argv.join(" ")));
const fail = () => { save(); httpError(failure.status, failure.message || "Server Error"); };
if (failure && failure.after === undefined) fail();
// The repository a call is for: GH_REPO for gh release, and the path's for gh api, as gh does.
let state;
const select = (name) => {
  const key = Object.keys(all.repos).find((k) => k.toLowerCase() === name.toLowerCase());
  if (key === undefined) httpError(404, "Not Found");
  state = all.repos[key];
};
const nextId = () => 1 + Math.max(1000, ...Object.values(all.repos).flatMap((s) => s.releases.flatMap((r) => [r.id, ...r.assets.map((a) => a.id)])));
const published = (tag) => state.releases.find((r) => r.draft !== true && r.tag_name === tag);
// As gh does: every check first, then (with --clobber) every delete, then the uploads one by one.
function attach(release, files, clobber) {
  for (const f of files) if (!fs.existsSync(f)) die("no matches found for " + f);
  const names = files.map((f) => path.basename(f));
  if (new Set(names).size !== names.length) die("duplicate asset names");
  if (release.assets.some((a) => names.includes(a.name))) {
    if (!clobber) die("asset under the same name already exists");
    release.assets = release.assets.filter((a) => !names.includes(a.name));
  }
  // GitHub stamps updated_at when it creates the asset and again when the upload finishes.
  const now = () => new Date().toISOString().replace(/\\.\\d{3}Z$/, "Z");
  files.forEach((f, i) => {
    const asset = { id: nextId(), name: path.basename(f), state: "starter", text: fs.readFileSync(f, "utf8"), updated_at: now() };
    release.assets.push(asset);
    if (failure && i === failure.after) fail();
    asset.state = "uploaded";
    asset.updated_at = now();
  });
}
function parseArgs(args, valued, bools) {
  const flags = {}, rest = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith("-")) rest.push(a);
    else if (bools.includes(a)) flags[a] = true;
    else if (valued.includes(a)) (flags[a] ||= []).push(args[++i]);
    else die("unknown flag " + a);
  }
  return { flags, rest };
}
if (argv[0] === "release" && (argv[1] === "create" || argv[1] === "upload")) {
  const { flags, rest } = parseArgs(argv.slice(2), ["--title", "--notes", "--notes-file", "--target", "--notes-start-tag"],
    ["--clobber", "--prerelease", "--latest=false", "--verify-tag", "--generate-notes"]);
  const [tag, ...files] = rest;
  if (!process.env.GH_REPO) die("GH_REPO must be set");
  select(process.env.GH_REPO);
  if (argv[1] === "upload") {
    const release = published(tag);
    if (!release) die("release not found");
    attach(release, files, flags["--clobber"]);
  } else {
    if (published(tag)) die("a release with the same tag name already exists: " + tag);
    if (flags["--notes-file"] && !fs.existsSync(flags["--notes-file"][0])) die("no notes file");
    if (flags["--verify-tag"] && !state.refs["tags/" + tag]) die("tag " + tag + " doesn't exist");
    const body = flags["--notes"] ? flags["--notes"][0] : flags["--notes-file"] ? fs.readFileSync(flags["--notes-file"][0], "utf8") : undefined;
    const release = { id: nextId(), tag_name: tag, draft: true, prerelease: !!flags["--prerelease"], body, assets: [] };
    state.releases.push(release);
    attach(release, files, false);
    release.draft = false;
    state.refs["tags/" + tag] ||= { type: "commit", sha: flags["--target"] ? flags["--target"][0] : "main" };
    // As gh does: the new release's URL, which holds the tag.
    process.stdout.write("https://github.com/" + process.env.GH_REPO + "/releases/tag/" + tag + "\\n");
  }
  save();
} else if (argv[0] === "release" && argv[1] === "edit") {
  const { flags, rest } = parseArgs(argv.slice(2), ["--notes"], []);
  if (!process.env.GH_REPO) die("GH_REPO must be set");
  select(process.env.GH_REPO);
  const release = published(rest[0]);
  if (!release) die("release not found");
  if (flags["--notes"]) release.body = flags["--notes"][0];
  save();
  process.stdout.write("https://github.com/" + process.env.GH_REPO + "/releases/tag/" + rest[0] + "\\n");
} else if (argv[0] === "api") {
  const { flags, rest } = parseArgs(argv.slice(1), ["-X", "-f", "-F", "-H"], ["--paginate", "--slurp", "--silent"]);
  const method = flags["-X"] ? flags["-X"][0] : "GET";
  const fields = Object.fromEntries([...(flags["-f"] || []), ...(flags["-F"] || [])].map((f) => f.split(/=(.*)/s).slice(0, 2)));
  const [url, query] = rest[0].split("?");
  const m0 = /^repos\\/([^/]+\\/[^/]+)\\/(.+)$/.exec(url);
  if (!m0) die("unexpected path " + url);
  select(m0[1]);
  const p = m0[2];
  const out = (x) => { if (!flags["--silent"]) process.stdout.write(JSON.stringify(x)); };
  const pages = (items) => {
    const list = [];
    for (let i = 0; i < items.length || i === 0; i += 2) list.push(items.slice(i, i + 2));
    if (!flags["--paginate"]) return out(list[0]);
    out(flags["--slurp"] ? list : list.flat());
  };
  let m;
  if (state.answers && Object.hasOwn(state.answers, method + " " + p)) {
    const answer = state.answers[method + " " + p];
    if (answer !== null && typeof answer === "object" && Object.hasOwn(answer, "raw")) process.stdout.write(answer.raw);
    else out(answer);
  }
  else if (method === "GET" && (m = /^git\\/matching-refs\\/(.+)$/.exec(p))) {
    pages(Object.keys(state.refs).filter((r) => r.startsWith(m[1])).map((r) => ({ ref: "refs/" + r, object: state.refs[r] })));
  } else if (method === "GET" && (m = /^git\\/ref\\/(.+)$/.exec(p))) {
    if (!state.refs[m[1]]) httpError(404, "Not Found");
    out({ ref: "refs/" + m[1], object: state.refs[m[1]] });
  } else if (method === "GET" && (m = /^git\\/tags\\/(.+)$/.exec(p))) {
    if (!state.tags[m[1]]) httpError(404, "Not Found");
    out({ object: state.tags[m[1]] });
  } else if (method === "GET" && (m = /^compare\\/(.+)$/.exec(p))) {
    if (new URLSearchParams(query).get("per_page") !== "1") die("compare without per_page=1 lists every commit");
    if (!state.compare[m[1]]) httpError(404, "No common ancestor");
    out({ status: state.compare[m[1]] });
  } else if (method === "GET" && p === "releases") pages(state.releases);
  else if (method === "GET" && (m = /^releases\\/tags\\/(.+)$/.exec(p))) {
    if (!published(m[1])) httpError(404, "Not Found");
    out(published(m[1]));
  } else if (method === "GET" && (m = /^releases\\/(\\d+)\\/assets$/.exec(p))) {
    const r = state.releases.find((r) => r.id === Number(m[1]));
    if (!r) httpError(404, "Not Found");
    pages(r.assets);
  } else if (method === "GET" && (m = /^releases\\/assets\\/(\\d+)$/.exec(p))) {
    const asset = state.releases.flatMap((r) => r.assets).find((a) => a.id === Number(m[1]));
    if (!asset) httpError(404, "Not Found");
    process.stdout.write(asset.text || "");
  } else if (method === "DELETE" && (m = /^releases\\/assets\\/(\\d+)$/.exec(p))) {
    const r = state.releases.find((r) => r.assets.some((a) => a.id === Number(m[1])));
    if (!r) httpError(404, "Not Found");
    r.assets = r.assets.filter((a) => a.id !== Number(m[1]));
    save();
  } else if (method === "DELETE" && (m = /^releases\\/(\\d+)$/.exec(p))) {
    if (!state.releases.some((r) => r.id === Number(m[1]))) httpError(404, "Not Found");
    state.releases = state.releases.filter((r) => r.id !== Number(m[1]));
    save();
  } else if (method === "PATCH" && (m = /^git\\/refs\\/(.+)$/.exec(p))) {
    if (!state.refs[m[1]]) httpError(422, "Reference does not exist");
    if (fields.force !== "true") httpError(422, "Update is not a fast forward");
    state.refs[m[1]] = { type: "commit", sha: fields.sha };
    save();
    out({});
  } else if (method === "POST" && p === "git/refs") {
    const ref = fields.ref.replace(/^refs\\//, "");
    if (state.refs[ref]) httpError(422, "Reference already exists");
    state.refs[ref] = { type: "commit", sha: fields.sha };
    save();
    out({});
  } else die("unexpected " + argv.join(" "));
} else die("unexpected " + argv.join(" "));
`;

// A stub bun that logs each call, whether it sees a GitHub token, and the schema version it is told to expect. The options
// --no-env-file, --bun, --config=, --tsconfig-override= and --linker are accepted ahead of the command. `install` links this
// repository's node_modules, so the real schema is installed, and an override in package.json is what bun.lock then records.
// A call whose first argument after the options is a .mjs or .ts path runs on the real Bun, with the BUN_* variables the
// caller set restored, so a step that forgets to unset one shows.
const BUN = `const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const argv = process.argv.slice(2);
let configFile = null;
let tsconfigOverride = false;
let i = 0;
for (; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--no-env-file" || a === "--bun") continue;
  if (a === "--linker") { i++; continue; }
  if (a.startsWith("--config=")) { configFile = a.slice("--config=".length); continue; }
  if (a.startsWith("--tsconfig-override=")) { tsconfigOverride = true; continue; }
  break;
}
const command = argv[i];
if (command === "install" && tsconfigOverride) {
  process.stderr.write("error: bun install has no --tsconfig-override flag.\\n");
  process.exit(1);
}
if (command !== undefined && /\\.(mjs|ts)$/.test(command)) {
  const env = { ...process.env };
  for (const name of ${JSON.stringify([...BUN_RUNTIME_VARIABLES])}) {
    if (("STUB_" + name) in process.env) env[name] = process.env["STUB_" + name];
  }
  const r = spawnSync(${JSON.stringify(process.execPath)}, ["--no-env-file", ...argv], { stdio: "inherit", env });
  process.exit(r.status ?? 1);
}
fs.appendFileSync(path.join(__dirname, "bun.log"), JSON.stringify({
  argv,
  configFile,
  configSize: configFile !== null && fs.existsSync(configFile) ? fs.statSync(configFile).size : null,
  ghToken: "GH_TOKEN" in process.env || "GITHUB_TOKEN" in process.env,
  expected: process.env.EXPECTED_SCHEMA_VERSION ?? null,
}) + "\\n");
if (command === "install") {
  const real = ${JSON.stringify(join(root, "node_modules"))};
  const modules = path.join(process.cwd(), "node_modules");
  fs.mkdirSync(modules, { recursive: true });
  for (const entry of fs.readdirSync(real)) {
    if (!fs.existsSync(path.join(modules, entry))) fs.symlinkSync(path.join(real, entry), path.join(modules, entry));
  }
  const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
  const m = /^github:([^#]+)#([0-9a-f]{40})$/.exec(pkg.overrides?.["@goodmustache/sf2e-schema"] ?? "");
  if (m) {
    const lock = fs.readFileSync("bun.lock", "utf8");
    const label = (m[1].replace("/", "-") + "-" + m[2].slice(0, 7)).toLowerCase();
    fs.writeFileSync("bun.lock", lock.replace(/(@goodmustache\\/sf2e-schema@github:)[^#"]+#[0-9a-f]+/, "$1" + m[1] + "#" + m[2].slice(0, 7)).replace(/"goodmustache-sf2e-schema-[0-9a-f]+"/, JSON.stringify(label)));
  }
} else if (command !== "run" && command !== "--filter") {
  process.stderr.write("unexpected " + argv.join(" ") + "\\n");
  process.exit(1);
}
`;

export interface BunCall {
  /** The arguments, options included, as the stub got them. */
  argv: string[];
  /** The path of the `--config=` option, or null. */
  configFile: string | null;
  /** The size of that file when the call was made, or null when it didn't exist. */
  configSize: number | null;
  /** Whether GH_TOKEN or GITHUB_TOKEN was set. */
  ghToken: boolean;
  /** EXPECTED_SCHEMA_VERSION, or null when unset. */
  expected: string | null;
}

export interface JobRun {
  ok: boolean;
  /** Name of the step that failed the job. */
  failed?: string;
  /** Names of failed steps that have continue-on-error. */
  tolerated: string[];
  output: string;
  calls: string[][];
  /** Calls that write to GitHub. */
  writes: string[][];
  state: State;
  /** The job's outputs, resolved from what its steps wrote. */
  outputs: Record<string, string>;
  /** Files of each uploaded artifact, by artifact name. */
  uploads: Record<string, string[]>;
  bun: BunCall[];
}

export interface JobInput {
  job: string;
  shell: string;
  state?: Partial<State>;
  sha?: string;
  runId?: string;
  attempt?: string;
  event?: string;
  /** The commit before the push. */
  before?: string;
  /** Jobs this one needs. */
  needs?: Record<string, Need>;
  /** Files each downloaded artifact holds, by artifact name. */
  artifacts?: Record<string, Record<string, string>>;
  /** Where the job runs: what actions/checkout leaves there. Empty by default. */
  work?: string;
  /** The repository variables, which are unset by default. */
  vars?: Record<string, string>;
  /** Runs these steps in place of the job's own. */
  steps?: Step[];
}

export interface Need {
  result?: string;
  outputs: Record<string, string>;
}

/** What `hashFiles()` returns here: the files aren't read. */
export const HASH_FILES = "0".repeat(64);

/**
 * Evaluates an Actions expression without its `${{ }}`: paths, strings, `== != && || !`, parentheses,
 * format(), hashFiles() (HASH_FILES) and cancelled() (never). `runner.os` is "Linux" unless the context sets
 * `runner`. An unset `vars` or `inputs` value, and a field the event's payload (`github.event`) lacks, is "", as
 * in Actions. Anything else, a context the context doesn't hold, another `github` or `runner` property it doesn't
 * set, and a missing job or step included, throws.
 */
export function evaluate(
  expr: string,
  context: Record<string, unknown>,
): string | boolean {
  const get = (path: string) => {
    const [head, name] = path.split(".");
    if (path === "runner.os" && context["runner"] === undefined) return "Linux";
    if (!Object.hasOwn(context, head!))
      throw new Error(`the harness has no "${head}" context`);
    let v: unknown = context;
    for (const key of path.split("."))
      v = (v as Record<string, unknown> | undefined)?.[key];
    if (
      (head === "needs" || head === "steps") &&
      (context[head] as Record<string, unknown>)?.[name!] === undefined
    ) {
      throw new Error(
        `"${path}" refers to a missing ${head === "needs" ? "job" : "step"}`,
      );
    }
    if ((head === "needs" || head === "steps") && v === undefined)
      throw new Error(`"${path}" doesn't exist`);
    const payload = head === "github" && name === "event";
    if (v === undefined && !payload && (head === "github" || head === "runner"))
      throw new Error(`"${path}" isn't set in the harness`);
    return v ?? "";
  };
  const hashFiles = () => HASH_FILES;
  const format = (text: string, ...args: unknown[]) =>
    text.replace(/\{(\d)\}/g, (_, i: string) => String(args[Number(i)]));
  const token =
    /\s*('[^']*'|==|!=|&&|\|\||[!(),]|[A-Za-z_][\w-]*(?:\.[\w-]+)*)/y;
  let js = "";
  while (token.lastIndex < expr.trimEnd().length) {
    const t = token.exec(expr)?.[1];
    if (t === undefined) throw new Error(`can't evaluate "${expr}"`);
    if (t.startsWith("'")) js += JSON.stringify(t.slice(1, -1));
    else if (t === "format" || t === "hashFiles" || t === "cancelled") js += t;
    else js += /^\w/.test(t) ? `get(${JSON.stringify(t)})` : t;
  }
  return new Function(
    "get",
    "format",
    "hashFiles",
    "cancelled",
    `return ${js};`,
  )(get, format, hashFiles, () => false) as string | boolean;
}

/** Replaces each `${{ }}` in `text`. */
export function interpolate(
  text: unknown,
  context: Record<string, unknown>,
): string {
  return String(text).replace(/\$\{\{(.*?)\}\}/g, (_, e: string) =>
    String(evaluate(e, context)),
  );
}

const isWrite = (c: string[]) => c[0] === "release" || c.includes("-X");

/** Runs a command without blocking, so tests can run concurrently. */
function exec(
  file: string,
  args: string[],
  opts: { cwd: string; env: Record<string, string> },
) {
  return new Promise<{ status: number; stdout: string; stderr: string }>(
    (done) => {
      execFile(
        file,
        args,
        { cwd: opts.cwd, env: opts.env },
        (e, stdout, stderr) =>
          done({
            status: e === null ? 0 : typeof e.code === "number" ? e.code : 1,
            stdout,
            stderr,
          }),
      );
    },
  );
}

/** Runs a job of publish.yml as Actions would: one bash per `run` step, sharing GITHUB_OUTPUT and GITHUB_ENV. */
export async function runJob(input: JobInput): Promise<JobRun> {
  const workflow = loadWorkflow("publish.yml");
  const job = workflow.jobs[input.job]!;
  const stub = tempDir("stub-");
  const work = input.work ?? tempDir("work-");
  const temp = tempDir("temp-");
  writeBunStub(stub, "gh", STUB);
  writeBunStub(stub, "bun", BUN);
  const repo = (s: Partial<RepoState> = {}): RepoState => ({
    refs: {},
    tags: {},
    compare: {},
    releases: [],
    ...s,
  });
  const { repos = {}, fail = [], ...own } = input.state ?? {};
  const stored = {
    repos: {
      ...Object.fromEntries(
        Object.entries(repos).map(([k, v]) => [k, repo(v)]),
      ),
      "o/r": repo(own),
    },
    fail,
  };
  writeFileSync(join(stub, "state.json"), JSON.stringify(stored));

  const steps: Record<string, { outputs: Record<string, string> }> = {};
  const event = input.event ?? "push";
  const github = {
    token: "t",
    repository: "o/r",
    event_name: event,
    sha: input.sha ?? "",
    event: { before: input.before ?? "" },
  };
  const context = {
    github,
    vars: input.vars ?? {},
    needs: input.needs ?? {},
    steps,
  };
  const githubPath = join(temp, "path");
  const expand = (env: Record<string, string> = {}) =>
    Object.fromEntries(
      Object.entries(env).map(([k, v]) => [k, interpolate(v, context)]),
    );
  const parseFile = (file: string) =>
    Object.fromEntries(
      (existsSync(file) ? readFileSync(file, "utf8") : "")
        .split("\n")
        .filter(Boolean)
        .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
    );

  let output = "";
  let failed: string | undefined;
  const tolerated: string[] = [];
  const uploads: Record<string, string[]> = {};
  const githubEnv = join(temp, "env");
  /** Directories steps added to GITHUB_PATH, last written first. */
  const pathDirs = () =>
    existsSync(githubPath)
      ? readFileSync(githubPath, "utf8").split("\n").filter(Boolean)
      : [];
  for (const [i, step] of (input.steps ?? job.steps).entries()) {
    if (step.if !== undefined && !evaluate(step.if, context)) continue;
    if (
      /^(actions\/(checkout|cache)|oven-sh\/setup-bun)@/.test(step.uses ?? "")
    )
      continue;
    if (step.uses?.startsWith("actions/upload-artifact@")) {
      const path = join(work, String(step.with?.["path"]));
      if (!existsSync(path)) throw new Error(`no files at ${path}`);
      uploads[String(step.with?.["name"])] = statSync(path).isDirectory()
        ? readdirSync(path).sort()
        : [String(step.with?.["path"])];
      continue;
    }
    if (step.uses?.startsWith("actions/download-artifact@")) {
      const name = String(step.with?.["name"]);
      const files = input.artifacts?.[name];
      if (!files) throw new Error(`no artifact "${name}"`);
      for (const [file, text] of Object.entries(files)) {
        const target = join(
          work,
          typeof step.with?.["path"] === "string" ? step.with["path"] : ".",
          file,
        );
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, text);
      }
      continue;
    }
    if (step.run === undefined)
      throw new Error(`the test harness can't run "${step.uses}"`);
    const script = join(temp, `step-${i}.sh`);
    const outputs = join(temp, `output-${i}`);
    writeFileSync(script, step.run);
    const r = await exec(
      input.shell,
      ["--noprofile", "--norc", "-eo", "pipefail", script],
      {
        cwd: work,
        env: testEnv({
          PATH: [...pathDirs().reverse(), stub, process.env["PATH"]].join(
            delimiter,
          ),
          HOME: work,
          RUNNER_TEMP: temp,
          GITHUB_ACTIONS: "true",
          GITHUB_REPOSITORY: "o/r",
          GITHUB_SERVER_URL: "https://github.com",
          GITHUB_EVENT_NAME: event,
          GITHUB_SHA: input.sha ?? "",
          GITHUB_RUN_ID: input.runId ?? "7",
          GITHUB_RUN_ATTEMPT: input.attempt ?? "1",
          GITHUB_OUTPUT: outputs,
          GITHUB_ENV: githubEnv,
          GITHUB_PATH: githubPath,
          ...parseFile(githubEnv),
          ...expand(workflow.env),
          ...expand(job.env),
          ...expand(step.env),
        }) as Record<string, string>,
      },
    );
    output += r.stdout + r.stderr;
    if (step.id) steps[step.id] = { outputs: parseFile(outputs) };
    if (r.status !== 0) {
      const name = step.name ?? step.id ?? `step ${i}`;
      if (step["continue-on-error"]) {
        tolerated.push(name);
        continue;
      }
      failed = name;
      break;
    }
  }
  const lines = (file: string) =>
    existsSync(file)
      ? readFileSync(file, "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l) as unknown)
      : [];
  const calls = lines(join(stub, "calls.log")) as string[][];
  const after = JSON.parse(readFileSync(join(stub, "state.json"), "utf8")) as {
    repos: Record<string, RepoState>;
    fail: State["fail"];
  };
  const { "o/r": ownAfter, ...othersAfter } = after.repos;
  return {
    ok: failed === undefined,
    ...(failed === undefined ? {} : { failed }),
    tolerated,
    output,
    calls,
    writes: calls.filter(isWrite),
    state: { ...ownAfter!, repos: othersAfter, fail: after.fail },
    outputs: failed === undefined ? expand(job.outputs) : {},
    uploads,
    bun: lines(join(stub, "bun.log")) as BunCall[],
  };
}
