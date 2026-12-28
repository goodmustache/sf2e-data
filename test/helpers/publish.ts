// SPDX-License-Identifier: Apache-2.0
// What the tests of publish-delta and publish-semver share.
import { expect } from "vitest";
import { escapeForLog } from "../../scripts/cli.mjs";
import { wording } from "./wording.ts";
import {
  BAD_IDS,
  loadWorkflow,
  runJob,
  type GitObject,
  type State,
  type StubRelease,
} from "./workflow.js";

export const CUP_NOTICE = loadWorkflow("publish.yml").env!["CUP_NOTICE"]!;
export const OLD = "0".repeat(39) + "1";
export const SHA = "b".repeat(40);
export const OTHER = "c".repeat(40);
export const TAG_OBJECT = "d".repeat(40);
export const RUN_ID = "7";

export const commit = (sha: string) => ({ type: "commit", sha });
let nextAsset = 100;
/** An `updated_at` `minutes` ago, as GitHub writes it. */
export const ago = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000)
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z");
/** Uploaded a day ago, so pruning may delete it. */
export const UPLOADED = ago(24 * 60);
export const asset = (name: string, state?: string | null) => ({
  id: nextAsset++,
  name,
  updated_at: UPLOADED,
  ...(state === undefined ? {} : { state }),
});
export const release = (
  id: number,
  tag_name: string,
  names: string[],
  over: Partial<StubRelease> = {},
): StubRelease => ({
  id,
  tag_name,
  draft: false,
  prerelease: false,
  assets: names.map((name) => asset(name)),
  ...over,
});
/** A build's asset names. `id` is `<run>-<attempt>`. */
export const build = (sha: string, id = `${RUN_ID}-1`) => [
  `site-${sha}-${id}.tar.gz`,
  `version-${sha}-${id}.json`,
  `sf2e-data-${sha}-${id}.tar.gz`,
];
export const names = (state: State, tag: string) => {
  const found = state.releases.filter((r) => r.tag_name === tag && !r.draft);
  expect(found).toHaveLength(1);
  return found[0]!.assets.map((a) => a.name).sort();
};
const results = new Map<string, ReturnType<typeof runJob>>();
/** `runJob`, once for each distinct input: a run is hermetic and tests only read its result, so they share it. */
export const runShared: typeof runJob = (input) => {
  const key = JSON.stringify(input);
  const result = results.get(key) ?? runJob(input);
  results.set(key, result);
  return result;
};
export const joined = (calls: string[][]) => calls.map((c) => c.join(" "));
/** A run refused a value from tool output: it failed with a fixed error, and the value reached no call or log line. */
export const refused = (
  r: { ok: boolean; output: string; calls: string[][]; writes: string[][] },
  message: string,
) => {
  expect(r.ok).toBe(false);
  expect(r.output).toBe(`::error::${message}\n`);
  expect(
    r.calls
      .map((c) => c.join(" "))
      .filter((c) => c.includes("pwn") || c.includes("../")),
  ).toEqual([]);
  expect(r.writes).toEqual([]);
};
/** The rows of BAD_IDS that each place applying the id filter is run with. Only the filter refuses either one. */
export const PLACE_IDS = ["a string of digits", "above the safe integers"].map(
  (name) => BAD_IDS.find(([n]) => n === name)!,
);
/** A gh error message that would start workflow commands if it reached the log as written. */
export const HOSTILE = "x\n::error::pwn ##[error]y\u2028z";
/** A gh failure's stderr reached the log as one escaped line, and nothing in it started a workflow command. */
export const relayed = (output: string, message: string, status = 500) => {
  expect(output).toContain(
    `::error::gh failed: ${escapeForLog(`gh: ${message} (HTTP ${status})`)}\n`,
  );
  expect(output).not.toMatch(/^::error::pwn/m);
  expect(output).not.toContain("##[");
  expect(output).not.toContain("\u2028");
};
/** A jq error over hostile input reached the log as one escaped line. */
export const jqRelayed = (output: string) => {
  const line = output
    .split("\n")
    .find((l) => l.startsWith("::error::jq failed: "));
  expect(`${line}\n`).toMatch(wording('::error::jq failed: "', '"'));
  expect(line).toContain('::error::jq failed: "jq: error');
  expect(output).not.toContain("##[");
};
/** An asset name that isn't a string, which jq's error message would copy into the log. */
export const HOSTILE_NAME = { a: "##[error]pwn" } as unknown as string;
export const BLOB: GitObject = { type: "blob", sha: OTHER };
