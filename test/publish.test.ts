// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/release.md: what the publish jobs of publish.yml do, run in bash with a stub `gh`.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { latestBuild, uploadedNames } from "../scripts/delta.mjs";
import { chooseSites } from "../scripts/pages.mjs";
import { removeTempDirs, requireJq, runJob, shells, type State, type StubRelease } from "./helpers/workflow.js";

const OLD = "0".repeat(39) + "1";
const PREV = "a".repeat(40);
const SHA = "b".repeat(40);
const OTHER = "c".repeat(40);
const TAG_OBJECT = "d".repeat(40);
const RUN_ID = "7";

const commit = (sha: string) => ({ type: "commit", sha });
let nextAsset = 100;
const asset = (name: string, state?: string) => ({ id: nextAsset++, name, ...(state === undefined ? {} : { state }) });
const release = (id: number, tag_name: string, names: string[], over: Partial<StubRelease> = {}): StubRelease => ({
  id,
  tag_name,
  draft: false,
  prerelease: false,
  assets: names.map((name) => asset(name)),
  ...over,
});
/** A build's asset names. `id` is `<run>-<attempt>`. */
const build = (sha: string, id = `${RUN_ID}-1`) => [`site-${sha}-${id}.tar.gz`, `version-${sha}-${id}.json`, `sf2e-data-${sha}-${id}.tar.gz`];
const names = (state: State, tag: string) => {
  const found = state.releases.filter((r) => r.tag_name === tag && !r.draft);
  expect(found).toHaveLength(1);
  return found[0]!.assets.map((a) => a.name).sort();
};
const joined = (calls: string[][]) => calls.map((c) => c.join(" "));
const current = (state: State, sha: string) => latestBuild(uploadedNames(state.releases.find((r) => r.tag_name === "delta" && !r.draft)!.assets), sha)?.id;

// Each test starts a process per gh call.
vi.setConfig({ testTimeout: 30_000 });

beforeAll(requireJq);
afterAll(removeTempDirs);

/** Builds of PREV that a release may hold, as [name, asset state], and the id of the current one. */
const BUILDS: [string, [string, string?][], string | undefined][] = [
  ["one build", build(PREV, "5-1").map((n) => [n]), "5-1"],
  ["no build", [], undefined],
  ["runs 9 and 10", [...build(PREV, "10-1"), ...build(PREV, "9-1")].map((n) => [n]), "10-1"],
  ["attempts 9 and 10", [...build(PREV, "4-10"), ...build(PREV, "4-9")].map((n) => [n]), "4-10"],
  ["a higher attempt of a lower run", [...build(PREV, "3-8"), ...build(PREV, "4-1")].map((n) => [n]), "4-1"],
  ["runs a double can't tell apart", [...build(PREV, "9007199254740993-1"), ...build(PREV, "9007199254740992-1")].map((n) => [n]), "9007199254740993-1"],
  ["an incomplete newer build", [...build(PREV, "5-1"), ...build(PREV, "6-1").slice(0, 2)].map((n) => [n]), "5-1"],
  ["only incomplete builds", [...build(PREV, "5-1").slice(1), ...build(PREV, "6-1").slice(0, 2)].map((n) => [n]), undefined],
  ["a newer build not fully uploaded", [...build(PREV, "5-1").map((n): [string, string] => [n, "uploaded"]), ...build(PREV, "6-1").map((n, i): [string, string] => [n, i === 1 ? "starter" : "uploaded"])], "5-1"],
  ["a newer build of another commit", [...build(PREV, "5-1"), ...build(OTHER, "6-1")].map((n) => [n]), "5-1"],
  [
    "malformed names",
    [...build(PREV, "5-1"), ...build(PREV, "06-1"), ...build(PREV, "6-01"), ...build(PREV, "6"), `site-${PREV}-8-1.json`, `version-${PREV}-8-1.tar.gz`, `sf2e-data-${PREV}-8-1.tar.gz`].map((n) => [n]),
    "5-1",
  ],
];

describe("the builds the workflow and delta.mjs must agree on [RELEASE-004]", () => {
  it.each(BUILDS)("[RELEASE-004] %s", (_name, assets, id) => {
    expect(latestBuild(uploadedNames(assets.map(([n, s]) => asset(n, s))), PREV)?.id).toBe(id);
  });
});

describe.concurrent.each(shells)("publish-delta under %s [RELEASE-004]", (shell) => {
  const run = (state: Partial<State>, over: { sha?: string; runId?: string; attempt?: string } = {}) =>
    runJob({
      job: "publish-delta",
      shell,
      state,
      sha: SHA,
      runId: RUN_ID,
      ...over,
      artifacts: { delta: { "site.tar.gz": "x", "version.json": "x", "sf2e-data.tar.gz": "x" } },
    });
  const onMain = { [`main...${PREV}`]: "behind", [`main...${SHA}`]: "identical" };
  const published = (over: Partial<State> = {}): Partial<State> => ({
    refs: { "tags/delta": commit(PREV) },
    releases: [release(1, "delta", [...build(OLD, "4-1"), ...build(PREV, "5-1")], { prerelease: true })],
    compare: { ...onMain, [`${PREV}...${SHA}`]: "ahead" },
    ...over,
  });

  it("[RELEASE-004] the first publish creates the prerelease at the commit, with its assets", async () => {
    const r = await run({ compare: onMain });
    expect(r.output).toBe("");
    expect(r.ok).toBe(true);
    const create = r.writes.find((c) => c[1] === "create")!;
    expect(create.slice(0, 3)).toEqual(["release", "create", "delta"]);
    expect(create).toEqual(expect.arrayContaining(["--prerelease", "--latest=false", "--target", SHA]));
    expect(create.filter((a) => a.includes(SHA) && a !== SHA).map((a) => a.split("/").pop()).sort()).toEqual(build(SHA).sort());
    expect(r.writes[0]).toBe(create);
    expect(r.state.refs["tags/delta"]).toEqual(commit(SHA));
    expect(names(r.state, "delta")).toEqual(build(SHA).sort());
  });

  it("[RELEASE-004] a later publish uploads, then moves the tag, then prunes", async () => {
    const r = await run(published());
    expect(r.ok).toBe(true);
    expect(r.tolerated).toEqual([]);
    const writes = joined(r.writes);
    expect(writes[0]).toMatch(/^release upload delta /);
    expect(writes[0]).not.toContain("--");
    expect(writes[1]).toMatch(/^api -X PATCH repos\/o\/r\/git\/refs\/tags\/delta/);
    expect(writes.slice(2)).toHaveLength(3);
    for (const w of writes.slice(2)) expect(w).toMatch(/^api -X DELETE repos\/o\/r\/releases\/assets\/\d+/);
    expect(r.state.refs["tags/delta"]).toEqual(commit(SHA));
    expect(names(r.state, "delta")).toEqual([...build(PREV, "5-1"), ...build(SHA)].sort());
    expect(current(r.state, SHA)).toBe("7-1");
  });

  it.each(BUILDS)("[RELEASE-004] prunes all but the new build and the current one before it: %s", async (_name, assets, id) => {
    const listed = assets.map(([n, s]) => asset(n, s));
    const r = await run(published({ releases: [release(1, "delta", [], { prerelease: true, assets: listed })] }));
    expect(r.ok).toBe(true);
    expect(r.tolerated).toEqual([]);
    const isBuild = (n: string) => /^((site|sf2e-data)-[0-9a-f]{40}-(0|[1-9]\d*)-(0|[1-9]\d*)\.tar\.gz|version-[0-9a-f]{40}-(0|[1-9]\d*)-(0|[1-9]\d*)\.json)$/.test(n);
    const unrelated = assets.map(([n]) => n).filter((n) => !isBuild(n));
    expect(names(r.state, "delta")).toEqual([...(id === undefined ? [] : build(PREV, id)), ...unrelated, ...build(SHA)].sort());
  });

  it("[RELEASE-004] pruning deletes only delta asset names", async () => {
    const keep = ["notes.txt", "site.tar.gz", "site-4-1.tar.gz", `site-${OLD}.tar.gz`, `site-${OLD}-4-1.tar.gz.sig`, `x-site-${OLD}-4-1.tar.gz`, "site-abc-4-1.tar.gz", `other-${OLD}-4-1.json`, `version-${OLD}-4-1.tar.gz`];
    const r = await run(published({ releases: [release(1, "delta", [...keep, ...build(OLD, "4-1"), ...build(PREV, "5-1")], { prerelease: true })] }));
    expect(r.ok).toBe(true);
    expect(names(r.state, "delta")).toEqual([...keep, ...build(PREV, "5-1"), ...build(SHA)].sort());
  });

  it("[RELEASE-004] a failed prune doesn't fail the job, and the next publish prunes the leftovers", async () => {
    const r = await run(published({ fail: [{ match: "-X DELETE repos/o/r/releases/assets/", status: 500 }] }));
    expect(r.ok).toBe(true);
    expect(r.tolerated).toEqual(["Prune old assets"]);
    expect(r.output).toContain("HTTP 500");
    expect(r.state.refs["tags/delta"]).toEqual(commit(SHA));
    expect(names(r.state, "delta")).toEqual([...build(OLD, "4-1"), ...build(PREV, "5-1"), ...build(SHA)].sort());

    const compare = { [`main...${SHA}`]: "behind", [`main...${OTHER}`]: "identical", [`${SHA}...${OTHER}`]: "ahead" };
    const next = await run({ ...r.state, fail: [], compare }, { sha: OTHER, runId: "8" });
    expect(next.ok).toBe(true);
    expect(next.tolerated).toEqual([]);
    expect(names(next.state, "delta")).toEqual([...build(SHA), ...build(OTHER, "8-1")].sort());
  });

  const draft = release(2, "delta", [], { draft: true });
  it.each<[string, Partial<State>]>([
    ["a commit behind delta", { compare: { [`main...${PREV}`]: "identical", [`main...${SHA}`]: "behind", [`${PREV}...${SHA}`]: "behind" } }],
    ["a discarded commit, ahead of delta", { compare: { ...onMain, [`main...${SHA}`]: "ahead", [`${PREV}...${SHA}`]: "ahead" } }],
    ["a discarded commit, diverged from main", { compare: { ...onMain, [`main...${SHA}`]: "diverged", [`${PREV}...${SHA}`]: "ahead" } }],
    ["an unrelated history", { compare: { [`main...${PREV}`]: "behind" } }],
    ["a discarded commit when there is no delta", { refs: {}, releases: [draft], compare: { [`main...${SHA}`]: "ahead" } }],
  ])("[RELEASE-004] %s isn't published, writes nothing and succeeds", async (_name, over) => {
    const r = await run(published({ releases: [...published().releases!, draft], ...over }));
    expect(r.ok).toBe(true);
    expect(r.output).toMatch(/^::notice::.*isn't published/m);
    expect(r.writes).toEqual([]);
  });

  it.each<[string, Record<string, string>]>([
    ["identical to delta", { ...onMain, [`main...${PREV}`]: "identical", [`${PREV}...${SHA}`]: "identical" }],
    ["diverged from delta", { ...onMain, [`main...${SHA}`]: "behind", [`${PREV}...${SHA}`]: "diverged" }],
    ["behind a delta that main discarded (a reset fork)", { ...onMain, [`main...${PREV}`]: "ahead", [`${PREV}...${SHA}`]: "behind" }],
    ["behind a delta that diverged from main", { ...onMain, [`main...${PREV}`]: "diverged", [`${PREV}...${SHA}`]: "behind" }],
    ["on main when delta's commit is of another history", { [`main...${SHA}`]: "identical" }],
  ])("[RELEASE-004] a commit %s is published", async (_name, compare) => {
    const r = await run(published({ compare }));
    expect(r.ok).toBe(true);
    expect(r.state.refs["tags/delta"]).toEqual(commit(SHA));
    expect(names(r.state, "delta")).toEqual([...build(PREV, "5-1"), ...build(SHA)].sort());
  });

  it("[RELEASE-004] an annotated delta tag is compared by its commit", async () => {
    const annotated = { refs: { "tags/delta": { type: "tag", sha: TAG_OBJECT } }, tags: { [TAG_OBJECT]: commit(PREV) } };
    const behind = await run(published({ ...annotated, compare: { ...onMain, [`${PREV}...${SHA}`]: "behind" } }));
    expect(behind.ok).toBe(true);
    expect(behind.writes).toEqual([]);
    const ahead = await run(published(annotated));
    expect(ahead.ok).toBe(true);
    expect(names(ahead.state, "delta")).toEqual([...build(PREV, "5-1"), ...build(SHA)].sort());
  });

  it.each([
    ["whether the commit is on main", `compare/main\\.\\.\\.${SHA}`],
    ["the delta tag", "git/ref/tags/delta"],
    ["whether delta is on main", `compare/main\\.\\.\\.${PREV}`],
    ["the comparison with delta", `compare/${PREV}`],
    ["the release list", "releases\\?"],
    ["the asset list", "releases/1/assets\\?"],
  ])("[RELEASE-004] an error other than 404 reading %s fails and writes nothing", async (_name, match) => {
    const r = await run(published({ fail: [{ match, status: 500 }] }));
    expect(r.ok).toBe(false);
    expect(r.output).toContain("HTTP 500");
    expect(r.writes).toEqual([]);
  });

  it("[RELEASE-004] a missing tag object fails and writes nothing", async () => {
    const r = await run(published({ refs: { "tags/delta": { type: "tag", sha: TAG_OBJECT } } }));
    expect(r.ok).toBe(false);
    expect(r.writes).toEqual([]);
  });

  it.each([0, 1, 2])("[RELEASE-004] an upload that fails after %i files leaves the tag and the current build, and a re-run publishes", async (after) => {
    const r = await run(published({ fail: [{ match: "^release upload", status: 500, after }] }));
    expect(r.ok).toBe(false);
    expect(r.state.refs["tags/delta"]).toEqual(commit(PREV));
    expect(names(r.state, "delta")).toEqual(expect.arrayContaining([...build(OLD, "4-1"), ...build(PREV, "5-1")]));
    expect(current(r.state, PREV)).toBe("5-1");
    expect(current(r.state, SHA)).toBeUndefined();

    const again = await run({ ...r.state, fail: [] }, { attempt: "2" });
    expect(again.ok).toBe(true);
    expect(again.state.refs["tags/delta"]).toEqual(commit(SHA));
    expect(names(again.state, "delta")).toEqual([...build(PREV, "5-1"), ...build(SHA, "7-2")].sort());
  });

  it("[RELEASE-004] a first publish that fails part way leaves no release, and a re-run publishes", async () => {
    const r = await run({ compare: onMain, fail: [{ match: "^release create", status: 500, after: 1 }] });
    expect(r.ok).toBe(false);
    expect(r.state.refs["tags/delta"]).toBeUndefined();
    const again = await run({ ...r.state, fail: [] }, { attempt: "2" });
    expect(again.ok).toBe(true);
    expect(again.state.releases).toHaveLength(1);
    expect(names(again.state, "delta")).toEqual(build(SHA, "7-2").sort());
  });

  it("[RELEASE-004] publishing the same commit again adds a build and keeps the one before", async () => {
    const first = await run(published());
    const compare = { ...onMain, [`${SHA}...${SHA}`]: "identical" };
    const again = await run({ ...first.state, compare }, { attempt: "2" });
    expect(again.ok).toBe(true);
    expect(again.state.refs["tags/delta"]).toEqual(commit(SHA));
    expect(names(again.state, "delta")).toEqual([...build(SHA, "7-1"), ...build(SHA, "7-2")].sort());
    expect(current(again.state, SHA)).toBe("7-2");
  });

  it("[RELEASE-004] a run that stopped before moving the tag can be repeated", async () => {
    const stopped = await run(published({ fail: [{ match: "git/refs/tags/delta", status: 500 }] }));
    expect(stopped.ok).toBe(false);
    expect(current(stopped.state, PREV)).toBe("5-1");
    const again = await run({ ...stopped.state, fail: [] }, { attempt: "2" });
    expect(again.ok).toBe(true);
    expect(again.state.refs["tags/delta"]).toEqual(commit(SHA));
    expect(names(again.state, "delta")).toEqual([...build(PREV, "5-1"), ...build(SHA, "7-2")].sort());
  });

  it("[RELEASE-004] leftover delta drafts are deleted before the upload, and no other draft is", async () => {
    const filler = [release(11, "v0.1.0", []), release(12, "v0.2.0", [])];
    const other = release(3, "v9.9.9", [], { draft: true });
    const r = await run(published({ releases: [...filler, ...published().releases!, release(2, "delta", ["x"], { draft: true }), other] }));
    expect(r.ok).toBe(true);
    expect(joined(r.writes)[0]).toBe("api -X DELETE repos/o/r/releases/2 --silent");
    expect(r.state.releases.map((x) => x.id)).toEqual([11, 12, 1, 3]);
  });

  it("[RELEASE-004] a tag without a release gets one, and then moves", async () => {
    const r = await run(published({ releases: [] }));
    expect(r.ok).toBe(true);
    expect(joined(r.writes)[0]).toMatch(/^release create delta/);
    expect(r.state.refs["tags/delta"]).toEqual(commit(SHA));
  });

  it.each<[string, State["fail"]]>([
    ["422 Reference does not exist", []],
    ["404", [{ match: "-X PATCH", status: 404, message: "Not Found" }]],
  ])("[RELEASE-004] a release without a tag gets the tag after the upload (%s)", async (_name, fail) => {
    const r = await run(published({ refs: {}, fail }));
    expect(r.ok).toBe(true);
    const writes = joined(r.writes);
    expect(writes[0]).toMatch(/^release upload delta/);
    expect(writes[1]).toMatch(/^api -X PATCH repos\/o\/r\/git\/refs\/tags\/delta /);
    expect(writes[2]).toMatch(/^api -X POST repos\/o\/r\/git\/refs /);
    expect(r.state.refs["tags/delta"]).toEqual(commit(SHA));
    expect(names(r.state, "delta")).toEqual(build(SHA).sort());
  });

  it.each([
    [500, "Server Error"],
    [403, "Resource not accessible by integration"],
    [422, "Object does not exist"],
  ])("[RELEASE-004] any other failure to move the tag fails: %i %s", async (status, message) => {
    const r = await run(published({ fail: [{ match: "-X PATCH", status, message }] }));
    expect(r.ok).toBe(false);
    expect(r.failed).toBe("Move the tag");
    expect(r.output).toContain(message);
    expect(joined(r.writes).filter((w) => w.includes("POST"))).toEqual([]);
    expect(r.state.refs["tags/delta"]).toEqual(commit(PREV));
  });
});

describe.concurrent.each(shells)("publish-semver under %s [RELEASE-003]", (shell) => {
  const TAG = "v0.3.0";
  const ASSETS = ["site.tar.gz", "version.json", `sf2e-data-${TAG}.tar.gz`];
  const info = (over: Record<string, unknown> = {}) => JSON.stringify({ channel: "semver", version: "0.3.0", commit: SHA, upstreams: {}, ...over });
  const run = (state: Partial<State>, over: { notes?: string; info?: string; rebuild?: boolean; attempt?: string } = {}) =>
    runJob({
      job: "publish-semver",
      shell,
      state: { compare: { [`main...${SHA}`]: "identical" }, ...state },
      // A manual run's commit on main, which a rebuild must not use.
      sha: OTHER,
      runId: RUN_ID,
      ...(over.attempt === undefined ? {} : { attempt: over.attempt }),
      needs: { "plan-semver": { outputs: { release: String(!over.rebuild), rebuild: String(!!over.rebuild), tag: TAG } } },
      artifacts: {
        semver: { [ASSETS[0]!]: "x", [ASSETS[1]!]: over.info ?? info(), [ASSETS[2]!]: "x" },
        notes: { "notes.md": over.notes ?? "Added things." },
      },
    });

  const create = (calls: string[][]) => {
    expect(calls).toHaveLength(1);
    const [c] = calls;
    expect(c!.slice(0, 3)).toEqual(["release", "create", TAG]);
    return c!;
  };
  const value = (c: string[], flag: string) => (c.includes(flag) ? c[c.indexOf(flag) + 1] : undefined);

  it("[RELEASE-003] a first release targets the built commit, without generated notes", async () => {
    const r = await run({});
    expect(r.output).toBe("");
    expect(r.ok).toBe(true);
    const c = create(r.writes);
    expect(value(c, "--target")).toBe(SHA);
    expect(value(c, "--title")).toBe(TAG);
    expect(value(c, "--notes-file")).toMatch(/(^|\/)notes\.md$/);
    for (const flag of ["--verify-tag", "--generate-notes", "--notes-start-tag", "--latest=false"]) expect(c).not.toContain(flag);
    expect(names(r.state, TAG)).toEqual([...ASSETS].sort());
    expect(r.state.refs[`tags/${TAG}`]).toEqual(commit(SHA));
  });

  const refs = (...tags: string[]) => ({ refs: Object.fromEntries(tags.map((x) => [`tags/${x}`, commit(OLD)])) });
  it.each<[string, string[], string | undefined]>([
    ["the version before", ["v0.1.0", "v0.2.0"], "v0.2.0"],
    ["a re-run after a higher release", ["v0.1.0", "v0.2.0", "v0.4.0", "v1.0.0"], "v0.2.0"],
    ["the highest by number, not by text", ["v0.2.10", "v0.2.9", "v0.1.11"], "v0.2.10"],
    ["not a higher minor by text", ["v0.2.0", "v0.10.0"], "v0.2.0"],
    ["only strict versions", ["v0.1.0", "v0.2.0-rc.1", "v00.2.0", "v0.02.0", "v0.2", "v0.2.0.1", "vendor"], "v0.1.0"],
    ["its own tag doesn't count", ["v0.1.0", TAG], "v0.1.0"],
    ["only malformed and higher tags", ["v0.4.0", "vendor", "v0.2.9-x"], undefined],
    ["more than one page", [...Array.from({ length: 120 }, (_, i) => `v0.1.${i}`), "v0.0.1"], "v0.1.119"],
  ])("[RELEASE-003] generated notes start at the highest lower tag: %s", async (_name, tags, previous) => {
    const r = await run({ ...refs(...tags), ...(tags.includes(TAG) ? { refs: { ...refs(...tags).refs, [`tags/${TAG}`]: commit(SHA) } } : {}) });
    expect(r.ok).toBe(true);
    const c = create(r.writes);
    expect(value(c, "--notes-start-tag")).toBe(previous);
    expect(c.includes("--generate-notes")).toBe(previous !== undefined);
    expect(value(c, "--notes-file")).toMatch(/notes\.md$/);
  });

  it.each<[string, StubRelease[], boolean]>([
    ["no other release", [], false],
    ["lower releases", [release(1, "v0.2.0", []), release(2, "v0.2.10", [])], false],
    ["a higher release", [release(1, "v0.4.0", []), release(2, "v0.1.0", [])], true],
    ["a higher release by number", [release(1, "v0.10.0", [])], true],
    ["a higher release on the second page", [release(1, "v0.1.0", []), release(2, "v0.2.0", []), release(3, "v1.0.0", [])], true],
    ["a higher prerelease", [release(1, "v0.4.0", [], { prerelease: true })], false],
    ["a higher draft", [release(1, "v0.4.0", [], { draft: true })], false],
    ["tags that aren't versions", ["delta", "v1.0.0-rc.1", "v01.0.0", "vendor", "v9"].map((x, i) => release(i + 1, x, [])), false],
  ])("[RELEASE-003] is marked latest unless a higher version is published: %s", async (_name, releases, higher) => {
    const r = await run({ releases });
    expect(r.ok).toBe(true);
    const c = r.writes.find((x) => x[1] === "create")!;
    expect(c.includes("--latest=false")).toBe(higher);
  });

  it("[RELEASE-003] compares v0.9.1 with v0.10.0 by number", async () => {
    const tag = "v0.9.1";
    const r = await runJob({
      job: "publish-semver",
      shell,
      state: { compare: { [`main...${SHA}`]: "behind" }, ...refs("v0.9.0", "v0.10.0", "v0.8.12"), releases: [release(1, "v0.10.0", [])] },
      needs: { "plan-semver": { outputs: { release: "true", rebuild: "false", tag } } },
      artifacts: {
        semver: { "site.tar.gz": "x", "version.json": info({ version: "0.9.1" }), [`sf2e-data-${tag}.tar.gz`]: "x" },
        notes: { "notes.md": "Fixed things." },
      },
    });
    expect(r.ok).toBe(true);
    const [c] = r.writes;
    expect(value(c!, "--notes-start-tag")).toBe("v0.9.0");
    expect(c).toContain("--latest=false");
  });

  it.each([
    ["a lightweight", { refs: { [`tags/${TAG}`]: commit(SHA) } }],
    ["an annotated", { refs: { [`tags/${TAG}`]: { type: "tag", sha: TAG_OBJECT } }, tags: { [TAG_OBJECT]: commit(SHA) } }],
  ])("[RELEASE-002] %s tag at the built commit without a release gets one", async (_name, state) => {
    const r = await run(state);
    expect(r.ok).toBe(true);
    const c = create(r.writes);
    expect(c).toContain("--verify-tag");
    expect(c).not.toContain("--target");
  });

  it.each([
    ["lightweight", { refs: { [`tags/${TAG}`]: commit(OTHER) } }],
    ["annotated", { refs: { [`tags/${TAG}`]: { type: "tag", sha: TAG_OBJECT } }, tags: { [TAG_OBJECT]: commit(OTHER) } }],
  ])("[RELEASE-002] a %s tag at another commit fails and writes nothing", async (_name, state) => {
    const r = await run({ ...state, releases: [release(1, TAG, ASSETS), release(2, TAG, [], { draft: true })] });
    expect(r.ok).toBe(false);
    expect(r.output).toContain(TAG);
    expect(r.output).toContain(OTHER);
    expect(r.output).toContain(SHA);
    expect(r.writes).toEqual([]);
  });

  it.each([
    ["the tag", `git/ref/tags/${TAG}`],
    ["the release list", "releases\\?"],
    ["the tags", "git/matching-refs/tags/v"],
  ])("[RELEASE-002] an error other than 404 reading %s fails and writes nothing", async (_name, match) => {
    const r = await run({ fail: [{ match, status: 500 }] });
    expect(r.ok).toBe(false);
    expect(r.output).toContain("HTTP 500");
    expect(r.writes).toEqual([]);
  });

  it("[RELEASE-002] a missing tag object fails and writes nothing", async () => {
    const r = await run({ refs: { [`tags/${TAG}`]: { type: "tag", sha: TAG_OBJECT } } });
    expect(r.ok).toBe(false);
    expect(r.writes).toEqual([]);
  });

  it("[RELEASE-002] leftover drafts for the tag are deleted before the release is created", async () => {
    const filler = [release(11, "v0.1.0", []), release(12, "v0.2.0", [])];
    const other = release(3, "v9.9.9", [], { draft: true });
    const r = await run({ releases: [...filler, release(2, TAG, ["site.tar.gz"], { draft: true }), other] });
    expect(r.ok).toBe(true);
    const writes = joined(r.writes);
    expect(writes).toHaveLength(2);
    expect(writes[0]).toBe("api -X DELETE repos/o/r/releases/2 --silent");
    expect(writes[1]).toMatch(/^release create/);
    expect(names(r.state, TAG)).toEqual([...ASSETS].sort());
    expect(r.state.releases.filter((x) => x.draft).map((x) => x.id)).toEqual([3]);
  });

  const comparisons = (calls: string[][]) => joined(calls).filter((c) => c.includes("/compare/"));

  it.each(["identical", "behind"])("[RELEASE-002] a build whose commit is on main is released: %s", async (status) => {
    const r = await run({ compare: { [`main...${SHA}`]: status } });
    expect(r.output).toBe("");
    expect(r.ok).toBe(true);
    expect(comparisons(r.calls)).toHaveLength(1);
    create(r.writes);
  });

  it.each<[string, Partial<State>]>([
    ["ahead of main", { compare: { [`main...${SHA}`]: "ahead" } }],
    ["diverged from main", { compare: { [`main...${SHA}`]: "diverged" } }],
    ["without a common history", { compare: {} }],
    ["diverged from main, but tagged", { compare: { [`main...${SHA}`]: "diverged" }, refs: { [`tags/${TAG}`]: commit(SHA) } }],
  ])("[RELEASE-002] a build of a commit %s fails before any write", async (_name, state) => {
    const r = await run({ ...state, releases: [release(2, TAG, [], { draft: true })] });
    expect(r.ok).toBe(false);
    expect(r.output).toMatch(/^::error::.*not on main/m);
    expect(r.output).toContain(SHA);
    expect(r.writes).toEqual([]);
  });

  it("[RELEASE-002] an error other than 404 comparing with main fails and writes nothing", async () => {
    const r = await run({ releases: [release(2, TAG, [], { draft: true })], fail: [{ match: "/compare/", status: 500 }] });
    expect(r.ok).toBe(false);
    expect(r.output).toContain("HTTP 500");
    expect(r.output).not.toContain("not on main");
    expect(r.writes).toEqual([]);
  });

  const OFF_MAIN = { compare: { [`main...${SHA}`]: "diverged" }, refs: { [`tags/${TAG}`]: commit(SHA) } };

  it("[RELEASE-005] a rebuild of a tag off main isn't compared with main", async () => {
    const site = await run({ ...OFF_MAIN, releases: [release(1, TAG, ASSETS)] }, { rebuild: true });
    expect(site.ok).toBe(true);
    expect(joined(site.writes)).toEqual([expect.stringMatching(/^release upload/)]);
    const whole = await run(OFF_MAIN, { rebuild: true });
    expect(whole.ok).toBe(true);
    create(whole.writes);
    expect(comparisons([...site.calls, ...whole.calls])).toEqual([]);
  });

  it.each([["with a site", ASSETS, 0], ["without a site", ["version.json"], 1]] as const)("[RELEASE-005] a re-run of a published release %s isn't compared with main", async (_name, assets, writes) => {
    const r = await run({ ...OFF_MAIN, releases: [release(1, TAG, [...assets])] });
    expect(r.ok).toBe(true);
    expect(r.writes).toHaveLength(writes);
    expect(comparisons(r.calls)).toEqual([]);
  });

  const NEW_SITE = `site-${RUN_ID}-1.tar.gz`;
  const existing = (over: Partial<StubRelease> = {}, names: string[] = ASSETS): Partial<State> => ({
    refs: { [`tags/${TAG}`]: commit(SHA) },
    releases: [release(1, TAG, names, over)],
  });

  it.each(["Added things.", ""])("[RELEASE-005] a rebuild only adds a site (notes %j)", async (notes) => {
    const r = await run(existing(), { notes, rebuild: true });
    expect(r.ok).toBe(true);
    expect(r.writes).toHaveLength(1);
    const [c] = r.writes;
    expect(c!.slice(0, 3)).toEqual(["release", "upload", TAG]);
    expect(c!.slice(3).map((a) => a.split("/").pop())).toEqual([NEW_SITE]);
    expect(names(r.state, TAG)).toEqual([...ASSETS, NEW_SITE].sort());
    expect(chooseSites({ releases: r.state.releases, deltaCommit: undefined }).root.asset).toBe(NEW_SITE);
  });

  it("[RELEASE-005] a rebuild that fails during the upload leaves the old site, and a re-run adds one", async () => {
    const before = existing();
    const r = await run({ ...before, fail: [{ match: "^release upload", status: 500, after: 0 }] }, { rebuild: true });
    expect(r.ok).toBe(false);
    expect(r.state.releases[0]!.assets).toEqual(expect.arrayContaining(before.releases![0]!.assets));
    expect(chooseSites({ releases: r.state.releases, deltaCommit: undefined }).root.asset).toBe("site.tar.gz");
    const again = await run({ ...r.state, fail: [] }, { rebuild: true, attempt: "2" });
    expect(again.ok).toBe(true);
    expect(chooseSites({ releases: again.state.releases, deltaCommit: undefined }).root.asset).toBe(`site-${RUN_ID}-2.tar.gz`);
  });

  it.each([["site.tar.gz", ASSETS], ["a rebuilt site", ["notes.txt", "version.json", "site-3-1.tar.gz"]]])("[RELEASE-005] a published release that has %s is left alone", async (_name, assets) => {
    const r = await run({ ...existing({}, assets), releases: [release(8, "v0.1.0", []), ...existing({}, assets).releases!] });
    expect(r.ok).toBe(true);
    expect(r.output).toMatch(/^::notice::/m);
    expect(r.writes).toEqual([]);
  });

  it.each<[string, Partial<StubRelease>]>([
    ["no assets", { assets: [] }],
    ["other assets", { assets: ["version.json", "my-site.tar.gz", "site.tar.gz.sig", "site-x.tar.gz", "site-01-1.tar.gz"].map((n) => asset(n)) }],
    ["a site that isn't uploaded", { assets: [asset("site.tar.gz", "starter")] }],
  ])("[RELEASE-005] a published release with %s gets a site", async (_name, over) => {
    const r = await run(existing(over));
    expect(r.ok).toBe(true);
    expect(joined(r.writes).map((w) => w.replace(/ \S*\//, " "))).toEqual([`release upload ${TAG} ${NEW_SITE}`]);
    expect(chooseSites({ releases: r.state.releases, deltaCommit: undefined }).root.asset).toBe(NEW_SITE);
  });

  it("[RELEASE-005] leftover drafts are deleted before a site is added", async () => {
    const r = await run({ ...existing(), releases: [...existing().releases!, release(2, TAG, [], { draft: true })] }, { rebuild: true });
    expect(r.ok).toBe(true);
    expect(joined(r.writes)[0]).toBe("api -X DELETE repos/o/r/releases/2 --silent");
    expect(joined(r.writes)[1]).toMatch(/^release upload/);
  });

  it("[RELEASE-002] a rebuild of a tag without a release creates it", async () => {
    const r = await run({ refs: { [`tags/${TAG}`]: commit(SHA) } }, { rebuild: true });
    expect(r.ok).toBe(true);
    create(r.writes);
    expect(names(r.state, TAG)).toEqual([...ASSETS].sort());
  });

  it("[RELEASE-005] a release that fails part way stays unpublished, and a re-run creates it", async () => {
    const r = await run({ fail: [{ match: "^release create", status: 500, after: 1 }] });
    expect(r.ok).toBe(false);
    expect(r.state.releases.every((x) => x.draft)).toBe(true);
    const again = await run({ ...r.state, fail: [] }, { attempt: "2" });
    expect(again.ok).toBe(true);
    expect(names(again.state, TAG)).toEqual([...ASSETS].sort());
  });

  it.each(["", "\n \n"])("[RELEASE-003] empty notes %j fail before any write", async (notes) => {
    const r = await run({ releases: [release(2, TAG, [], { draft: true })] }, { notes });
    expect(r.ok).toBe(false);
    expect(r.output).toMatch(/CHANGELOG\.md.*## 0\.3\.0/);
    expect(r.writes).toEqual([]);
  });

  it("[RELEASE-002] a build of another version fails before any call", async () => {
    const r = await run({}, { info: info({ version: "0.2.0" }) });
    expect(r.ok).toBe(false);
    expect(r.output).toMatch(/0\.2\.0.*v0\.3\.0/);
    expect(r.calls).toEqual([]);
  });

  it.each([["missing", "{}"], ["malformed", info({ commit: "main" })]])("[RELEASE-005] a %s commit in version.json fails before any call", async (_n, text) => {
    const r = await run({}, { info: text });
    expect(r.ok).toBe(false);
    expect(r.calls).toEqual([]);
  });
});
