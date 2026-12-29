// SPDX-License-Identifier: Apache-2.0
// A stub `gh` that answers `gh api` reads for several repositories from a state file.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BUN_RUNTIME_VARIABLES, writeBunStub } from "./bun-stub.ts";

export interface GitObject {
  type: string;
  sha: string;
}

export interface StubAsset {
  id: number;
  name: string;
  state?: string;
  /** What downloading the asset returns. */
  text?: string;
}

export interface StubRelease {
  id: number;
  tag_name: string;
  draft?: boolean;
  prerelease?: boolean;
  assets: StubAsset[];
}

export interface StubRepo {
  /** By ref without `refs/`, such as `tags/v1.0.0`. */
  refs?: Record<string, GitObject>;
  /** Annotated tag objects by sha. */
  tags?: Record<string, GitObject>;
  releases?: StubRelease[];
}

export interface GhState {
  /** By `owner/name`, matched case-insensitively as GitHub does. A missing repository is a 404. */
  repos: Record<string, StubRepo>;
  /** Calls whose argv, joined by spaces, matches `match` fail with this HTTP status. */
  fail?: { match: string; status: number; message?: string }[];
  /** Fixed answers, printed as they are, by path without its query. */
  raw?: Record<string, string>;
}

/**
 * Names the stub leaves out of its env record: the one macOS adds to every process, and `PWD`, which the shell of the
 * `writeBunStub` shim sets whether or not its caller did. Every other name reaches the record as the caller passed it.
 * A `STUB_<name>` the shim saved is recorded as the caller's `<name>`.
 */
export const UNRECORDED_ENV = ["__CF_USER_TEXT_ENCODING", "PWD"];

// Pages hold two items, so a script that reads only the first page is caught.
const STUB = `const fs = require("node:fs");
const path = require("node:path");
const argv = process.argv.slice(2);
fs.appendFileSync(path.join(__dirname, "calls.log"), JSON.stringify(argv) + "\\n");
const saved = ${JSON.stringify(BUN_RUNTIME_VARIABLES.map((v) => `STUB_${v}`))};
const names = Object.keys(process.env)
  .filter((k) => !${JSON.stringify(UNRECORDED_ENV)}.includes(k))
  .map((k) => (saved.includes(k) ? k.slice("STUB_".length) : k))
  .sort();
fs.appendFileSync(path.join(__dirname, "envs.log"), JSON.stringify(names) + "\\n");
const state = JSON.parse(fs.readFileSync(path.join(__dirname, "state.json"), "utf8"));
const httpError = (status, message) => {
  process.stdout.write(JSON.stringify({ message, status: String(status) }));
  process.stderr.write("gh: " + message + " (HTTP " + status + ")\\n");
  process.exit(1);
};
const die = (m) => { process.stderr.write(m + "\\n"); process.exit(1); };
if (!process.env.GH_TOKEN) die("GH_TOKEN must be set");
const failure = (state.fail || []).find((f) => new RegExp(f.match).test(argv.join(" ")));
if (failure) httpError(failure.status, failure.message || "Server Error");
if (argv[0] !== "api") die("unexpected " + argv.join(" "));
const flags = {}, rest = [];
for (let i = 1; i < argv.length; i++) {
  const a = argv[i];
  if (!a.startsWith("-")) rest.push(a);
  else if (a === "--paginate" || a === "--slurp") flags[a] = true;
  else if (a === "-H") flags[a] = argv[++i];
  else die("unknown flag " + a);
}
const [url] = rest[0].split("?");
if (state.raw && Object.hasOwn(state.raw, url)) {
  process.stdout.write(state.raw[url]);
  process.exit(0);
}
const m0 = /^repos\\/([^/]+\\/[^/]+)\\/(.+)$/.exec(url);
if (!m0) die("unexpected path " + url);
const key = Object.keys(state.repos).find((k) => k.toLowerCase() === m0[1].toLowerCase());
if (key === undefined) httpError(404, "Not Found");
const repo = { refs: {}, tags: {}, releases: [], ...state.repos[key] };
const p = m0[2];
const out = (x) => process.stdout.write(JSON.stringify(x));
const pages = (items) => {
  const list = [];
  for (let i = 0; i < items.length || i === 0; i += 2) list.push(items.slice(i, i + 2));
  if (!flags["--paginate"]) return out(list[0]);
  out(flags["--slurp"] ? list : list.flat());
};
const published = (tag) => repo.releases.find((r) => !r.draft && r.tag_name === tag);
let m;
if ((m = /^git\\/matching-refs\\/(.+)$/.exec(p))) {
  pages(Object.keys(repo.refs).filter((r) => r.startsWith(m[1])).map((r) => ({ ref: "refs/" + r, object: repo.refs[r] })));
} else if (p === "releases") {
  pages(repo.releases.map((r) => ({ ...r, assets: r.assets.map(({ text, ...a }) => a) })));
} else if ((m = /^git\\/ref\\/(.+)$/.exec(p))) {
  if (!repo.refs[m[1]]) httpError(404, "Not Found");
  out({ ref: "refs/" + m[1], object: repo.refs[m[1]] });
} else if ((m = /^git\\/tags\\/(.+)$/.exec(p))) {
  if (!repo.tags[m[1]]) httpError(404, "Not Found");
  out({ object: repo.tags[m[1]] });
} else if ((m = /^releases\\/tags\\/(.+)$/.exec(p))) {
  const r = published(m[1]);
  if (!r) httpError(404, "Not Found");
  out({ id: r.id, tag_name: r.tag_name, draft: !!r.draft });
} else if ((m = /^releases\\/(\\d+)\\/assets$/.exec(p))) {
  const r = repo.releases.find((r) => r.id === Number(m[1]));
  if (!r) httpError(404, "Not Found");
  pages(r.assets.map(({ text, ...a }) => a));
} else if ((m = /^releases\\/assets\\/(\\d+)$/.exec(p))) {
  const asset = repo.releases.flatMap((r) => r.assets).find((a) => a.id === Number(m[1]));
  if (!asset) httpError(404, "Not Found");
  if (flags["-H"] !== "Accept: application/octet-stream") die("asset read without Accept: application/octet-stream");
  process.stdout.write(asset.text || "");
} else die("unexpected " + argv.join(" "));
`;

/** Writes the stub `gh` (through `writeBunStub`) and its state into `dir`, which goes first on PATH. */
export function writeGhStub(dir: string, state: GhState): void {
  writeBunStub(dir, "gh", STUB);
  writeFileSync(join(dir, "state.json"), JSON.stringify(state));
}

/** The argv of each call the stub in `dir` received, in order. */
export function ghCalls(dir: string): string[][] {
  const log = join(dir, "calls.log");
  if (!existsSync(log)) return [];
  return readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as string[]);
}

/** The env names of each call the stub in `dir` received, sorted and without the `UNRECORDED_ENV` names, in call order. */
export function ghEnvs(dir: string): string[][] {
  const log = join(dir, "envs.log");
  if (!existsSync(log)) return [];
  return readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as string[]);
}
