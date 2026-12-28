// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/release.md: what publish-semver of publish.yml does, run in bash with a stub `gh`.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { chooseSites } from "../scripts/pages.mjs";
import {
  compareVersions,
  parseVersion,
  tagVersion,
} from "../scripts/release.mjs";
import {
  BAD,
  BAD_SHAS,
  BAD_VERSIONS,
  nestedTag,
  removeTempDirs,
  requireJq,
  runJob,
  shells,
  type State,
  type StubRelease,
} from "./helpers/workflow.js";
import {
  BLOB,
  CUP_NOTICE,
  HOSTILE,
  HOSTILE_NAME,
  OLD,
  OTHER,
  PLACE_IDS,
  RUN_ID,
  SHA,
  TAG_OBJECT,
  asset,
  commit,
  joined,
  jqRelayed,
  names,
  refused,
  relayed,
  release,
  runShared,
} from "./helpers/publish.ts";

// Each test starts a process per gh call.
vi.setConfig({ testTimeout: 30_000 });

beforeAll(requireJq);
afterAll(removeTempDirs);

describe.concurrent.each([shells[0]!])(
  "publish-semver under %s [RELEASE-003]",
  (shell) => {
    const TAG = "v0.3.0";
    const ASSETS = ["site.tar.gz", "version.json", `sf2e-data-${TAG}.tar.gz`];
    const info = (over: Record<string, unknown> = {}) =>
      JSON.stringify({
        channel: "semver",
        version: "0.3.0",
        commit: SHA,
        upstreams: {},
        ...over,
      });
    const run = (
      state: Partial<State>,
      over: {
        notes?: string;
        info?: string;
        rebuild?: boolean;
        attempt?: string;
      } = {},
    ) =>
      runShared({
        job: "publish-semver",
        shell,
        state: { compare: { [`main...${SHA}`]: "identical" }, ...state },
        // A manual run's commit on main, which a rebuild must not use.
        sha: OTHER,
        runId: RUN_ID,
        ...(over.attempt === undefined ? {} : { attempt: over.attempt }),
        needs: {
          "plan-semver": {
            outputs: {
              release: String(!over.rebuild),
              rebuild: String(!!over.rebuild),
              tag: TAG,
            },
          },
        },
        artifacts: {
          semver: {
            [ASSETS[0]!]: "x",
            [ASSETS[1]!]: over.info ?? info(),
            [ASSETS[2]!]: "x",
          },
          notes: { "notes.md": over.notes ?? "Added things." },
        },
      });

    const create = (calls: string[][]) => {
      expect(calls).toHaveLength(1);
      const [c] = calls;
      expect(c!.slice(0, 3)).toEqual(["release", "create", TAG]);
      return c!;
    };
    const value = (c: string[], flag: string) =>
      c.includes(flag) ? c[c.indexOf(flag) + 1] : undefined;

    it("[RELEASE-003] a first release targets the built commit, without generated notes", async () => {
      const r = await run({});
      expect(r.output).toBe("");
      expect(r.ok).toBe(true);
      const c = create(r.writes);
      expect(value(c, "--target")).toBe(SHA);
      expect(value(c, "--title")).toBe(TAG);
      expect(value(c, "--notes-file")).toMatch(/(^|\/)notes\.md$/);
      for (const flag of [
        "--verify-tag",
        "--generate-notes",
        "--notes-start-tag",
        "--latest=false",
      ])
        expect(c).not.toContain(flag);
      expect(names(r.state, TAG)).toEqual([...ASSETS].sort());
      expect(r.state.refs[`tags/${TAG}`]).toEqual(commit(SHA));
    });

    it("[RELEASE-003] semver release notes are the CHANGELOG section, then the CUP notice and LEGAL.md link", async () => {
      const r = await run({});
      expect(r.ok).toBe(true);
      expect(r.state.releases.find((x) => x.tag_name === TAG)!.body).toBe(
        `Added things.\n\n${CUP_NOTICE}\n\nLegal notices: https://github.com/o/r/blob/${SHA}/LEGAL.md`,
      );
    });

    it("[RELEASE-003] an empty CHANGELOG section still fails the release", async () => {
      const r = await run({}, { notes: "  \n" });
      expect(r.ok).toBe(false);
      expect(r.output).toBe(
        '::error::CHANGELOG.md on main has no "## 0.3.0" section, so v0.3.0 has no release notes\n',
      );
      expect(r.writes).toEqual([]);
    });

    const refs = (...tags: string[]) => ({
      refs: Object.fromEntries(tags.map((x) => [`tags/${x}`, commit(OLD)])),
    });
    it.each<[string, string[], string | undefined]>([
      ["the version before", ["v0.1.0", "v0.2.0"], "v0.2.0"],
      [
        "a re-run after a higher release",
        ["v0.1.0", "v0.2.0", "v0.4.0", "v1.0.0"],
        "v0.2.0",
      ],
      [
        "the highest by number, not by text",
        ["v0.2.10", "v0.2.9", "v0.1.11"],
        "v0.2.10",
      ],
      ["not a higher minor by text", ["v0.2.0", "v0.10.0"], "v0.2.0"],
      [
        "only strict versions",
        [
          "v0.1.0",
          "v0.2.0-rc.1",
          "v00.2.0",
          "v0.02.0",
          "v0.2",
          "v0.2.0.1",
          "vendor",
        ],
        "v0.1.0",
      ],
      ["its own tag doesn't count", ["v0.1.0", TAG], "v0.1.0"],
      [
        "only malformed and higher tags",
        ["v0.4.0", "vendor", "v0.2.9-x"],
        undefined,
      ],
      [
        "more than one page",
        [...Array.from({ length: 120 }, (_, i) => `v0.1.${i}`), "v0.0.1"],
        "v0.1.119",
      ],
    ])(
      "[RELEASE-003] generated notes start at the highest lower tag: %s",
      async (_name, tags, previous) => {
        const lower = tags.filter(
          (t) =>
            tagVersion(t) !== undefined &&
            compareVersions(tagVersion(t)!, tagVersion(TAG)!) < 0,
        );
        expect(
          lower.sort((a, b) =>
            compareVersions(tagVersion(b)!, tagVersion(a)!),
          )[0],
        ).toBe(previous);
        const r = await run({
          ...refs(...tags),
          ...(tags.includes(TAG)
            ? { refs: { ...refs(...tags).refs, [`tags/${TAG}`]: commit(SHA) } }
            : {}),
        });
        expect(r.ok).toBe(true);
        const c = create(r.writes);
        expect(value(c, "--notes-start-tag")).toBe(previous);
        expect(c.includes("--generate-notes")).toBe(previous !== undefined);
        expect(value(c, "--notes-file")).toMatch(/notes\.md$/);
      },
    );

    it.each<[string, StubRelease[], boolean]>([
      ["no other release", [], false],
      [
        "lower releases",
        [release(1, "v0.2.0", []), release(2, "v0.2.10", [])],
        false,
      ],
      [
        "a higher release",
        [release(1, "v0.4.0", []), release(2, "v0.1.0", [])],
        true,
      ],
      ["a higher release by number", [release(1, "v0.10.0", [])], true],
      [
        "a higher release on the second page",
        [
          release(1, "v0.1.0", []),
          release(2, "v0.2.0", []),
          release(3, "v1.0.0", []),
        ],
        true,
      ],
      [
        "a higher prerelease",
        [release(1, "v0.4.0", [], { prerelease: true })],
        false,
      ],
      ["a higher draft", [release(1, "v0.4.0", [], { draft: true })], false],
      // Kills `select((.draft | not) and (.prerelease | not))`: "false" is truthy to jq, so the release would not count.
      [
        'a higher release with a draft and prerelease of "false"',
        [release(1, "v0.4.0", [], { draft: "false", prerelease: "false" })],
        true,
      ],
      [
        "tags that aren't versions",
        ["delta", "v1.0.0-rc.1", "v01.0.0", "vendor", "v9"].map((x, i) =>
          release(i + 1, x, []),
        ),
        false,
      ],
    ])(
      "[RELEASE-003] is marked latest unless a higher version is published: %s",
      async (_name, releases, higher) => {
        const published = releases.filter(
          (x) =>
            x.draft !== true &&
            x.prerelease !== true &&
            tagVersion(x.tag_name) !== undefined,
        );
        expect(
          published.some(
            (x) =>
              compareVersions(tagVersion(x.tag_name)!, tagVersion(TAG)!) > 0,
          ),
        ).toBe(higher);
        // No releases is the stub's default, so that row shares the plain run.
        const r = await run(releases.length ? { releases } : {});
        expect(r.ok).toBe(true);
        const c = r.writes.find((x) => x[1] === "create")!;
        expect(c.includes("--latest=false")).toBe(higher);
      },
    );

    it("[RELEASE-003] compares v0.9.1 with v0.10.0 by number", async () => {
      const tag = "v0.9.1";
      const r = await runJob({
        job: "publish-semver",
        shell,
        state: {
          compare: { [`main...${SHA}`]: "behind" },
          ...refs("v0.9.0", "v0.10.0", "v0.8.12"),
          releases: [release(1, "v0.10.0", [])],
        },
        needs: {
          "plan-semver": {
            outputs: { release: "true", rebuild: "false", tag },
          },
        },
        artifacts: {
          semver: {
            "site.tar.gz": "x",
            "version.json": info({ version: "0.9.1" }),
            [`sf2e-data-${tag}.tar.gz`]: "x",
          },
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
      [
        "an annotated",
        {
          refs: { [`tags/${TAG}`]: { type: "tag", sha: TAG_OBJECT } },
          tags: { [TAG_OBJECT]: commit(SHA) },
        },
      ],
    ])(
      "[RELEASE-002] %s tag at the built commit without a release gets one",
      async (_name, state) => {
        const r = await run(state);
        expect(r.ok).toBe(true);
        const c = create(r.writes);
        expect(c).toContain("--verify-tag");
        expect(c).not.toContain("--target");
      },
    );

    it.each([
      ["lightweight", { refs: { [`tags/${TAG}`]: commit(OTHER) } }],
      [
        "annotated",
        {
          refs: { [`tags/${TAG}`]: { type: "tag", sha: TAG_OBJECT } },
          tags: { [TAG_OBJECT]: commit(OTHER) },
        },
      ],
    ])(
      "[RELEASE-002] a %s tag at another commit fails and writes nothing",
      async (_name, state) => {
        const r = await run({
          ...state,
          releases: [
            release(1, TAG, ASSETS),
            release(2, TAG, [], { draft: true }),
          ],
        });
        expect(r.ok).toBe(false);
        expect(r.output).toBe(
          `::error::${TAG} is at ${OTHER}, but the build is from ${SHA}\n`,
        );
        expect(r.writes).toEqual([]);
      },
    );

    it.each([
      ["the tag", `git/ref/tags/${TAG}`],
      ["the release list", "releases\\?"],
      ["the tags", "git/matching-refs/tags/v"],
      ["the tag object", "git/tags/"],
    ])(
      "[RELEASE-002] an error other than 404 reading %s fails, relays it escaped and writes nothing",
      async (_name, match) => {
        const r = await run({
          refs: { [`tags/${TAG}`]: { type: "tag", sha: TAG_OBJECT } },
          tags: { [TAG_OBJECT]: commit(SHA) },
          fail: [{ match, status: 500, message: HOSTILE }],
        });
        expect(r.ok).toBe(false);
        relayed(r.output, HOSTILE);
        expect(r.writes).toEqual([]);
      },
    );

    it.each<[string, Partial<State>, string, boolean]>([
      [
        "deleting a draft",
        { releases: [release(2, TAG, [], { draft: true })] },
        "-X DELETE repos/o/r/releases/2",
        false,
      ],
      ["creating the release", {}, "^release create", false],
      [
        "adding a site",
        {
          refs: { [`tags/${TAG}`]: commit(SHA) },
          releases: [release(1, TAG, ASSETS)],
        },
        "^release upload",
        true,
      ],
    ])(
      "[RELEASE-009] a gh failure %s is relayed escaped",
      async (_name, state, match, rebuild) => {
        const r = await run(
          { ...state, fail: [{ match, status: 500, message: HOSTILE }] },
          { rebuild },
        );
        expect(r.failed).toBe("Publish the release");
        relayed(r.output, HOSTILE);
      },
    );

    it("[RELEASE-009] a jq error over a release tag that isn't a string is relayed escaped", async () => {
      const r = await run({ releases: [release(1, HOSTILE_NAME, [])] });
      expect(r.failed).toBe("Check the build, the tag and the notes");
      jqRelayed(r.output);
      expect(r.writes).toEqual([]);
    });

    it.each([1, 5])(
      "[RELEASE-002] a tag nested %i annotated tags deep is peeled",
      async (levels) => {
        const { object, tags } = nestedTag(levels, commit(SHA));
        const r = await run({ refs: { [`tags/${TAG}`]: object }, tags });
        expect(r.ok).toBe(true);
        expect(
          joined(r.calls).filter((c) => c.includes("git/tags/")),
        ).toHaveLength(levels);
        expect(create(r.writes)).toContain("--verify-tag");
      },
    );

    it("[RELEASE-002] a tag nested 6 annotated tags deep fails with a fixed error after 5 reads", async () => {
      const { object, tags } = nestedTag(6, commit(SHA));
      const r = await run({ refs: { [`tags/${TAG}`]: object }, tags });
      expect(r.ok).toBe(false);
      expect(r.output).toBe(
        `::error::${TAG} is an annotated tag nested more than 5 levels\n`,
      );
      expect(
        joined(r.calls).filter((c) => c.includes("git/tags/")),
      ).toHaveLength(5);
      expect(r.writes).toEqual([]);
    });

    it.each([0, 2])(
      "[RELEASE-009] a tag whose object %i tags deep is a blob fails with a fixed error",
      async (levels) => {
        const { object, tags } = nestedTag(levels, BLOB);
        const r = await run({ refs: { [`tags/${TAG}`]: object }, tags });
        expect(r.ok).toBe(false);
        expect(r.output).toBe(
          `::error::${TAG}'s object must be a commit or a tag\n`,
        );
        expect(r.writes).toEqual([]);
      },
    );

    it("[RELEASE-002] a missing tag object fails and writes nothing", async () => {
      const r = await run({
        refs: { [`tags/${TAG}`]: { type: "tag", sha: TAG_OBJECT } },
      });
      expect(r.ok).toBe(false);
      expect(r.writes).toEqual([]);
    });

    it("[RELEASE-002] leftover drafts for the tag are deleted before the release is created", async () => {
      const filler = [release(11, "v0.1.0", []), release(12, "v0.2.0", [])];
      const other = release(3, "v9.9.9", [], { draft: true });
      const r = await run({
        releases: [
          ...filler,
          release(2, TAG, ["site.tar.gz"], { draft: true }),
          other,
        ],
      });
      expect(r.ok).toBe(true);
      const writes = joined(r.writes);
      expect(writes).toHaveLength(2);
      expect(writes[0]).toBe("api -X DELETE repos/o/r/releases/2 --silent");
      expect(writes[1]).toMatch(/^release create/);
      expect(names(r.state, TAG)).toEqual([...ASSETS].sort());
      expect(r.state.releases.filter((x) => x.draft).map((x) => x.id)).toEqual([
        3,
      ]);
    });

    const comparisons = (calls: string[][]) =>
      joined(calls).filter((c) => c.includes("/compare/"));

    it.each(["identical", "behind"])(
      "[RELEASE-002] a build whose commit is on main is released: %s",
      async (status) => {
        const r = await run({ compare: { [`main...${SHA}`]: status } });
        expect(r.output).toBe("");
        expect(r.ok).toBe(true);
        expect(comparisons(r.calls)).toHaveLength(1);
        create(r.writes);
      },
    );

    it.each<[string, Partial<State>]>([
      ["ahead of main", { compare: { [`main...${SHA}`]: "ahead" } }],
      ["diverged from main", { compare: { [`main...${SHA}`]: "diverged" } }],
      ["without a common history", { compare: {} }],
      [
        "diverged from main, but tagged",
        {
          compare: { [`main...${SHA}`]: "diverged" },
          refs: { [`tags/${TAG}`]: commit(SHA) },
        },
      ],
    ])(
      "[RELEASE-002] a build of a commit %s fails before any write",
      async (_name, state) => {
        const r = await run({
          ...state,
          releases: [release(2, TAG, [], { draft: true })],
        });
        expect(r.ok).toBe(false);
        expect(r.output).toBe(
          `::error::${SHA} is not on main, so ${TAG} isn't released\n`,
        );
        expect(r.writes).toEqual([]);
      },
    );

    it("[RELEASE-002] an error other than 404 comparing with main fails and writes nothing", async () => {
      const r = await run({
        releases: [release(2, TAG, [], { draft: true })],
        fail: [{ match: "/compare/", status: 500 }],
      });
      expect(r.ok).toBe(false);
      relayed(r.output, "Server Error");
      expect(r.output).not.toContain("not on main");
      expect(r.writes).toEqual([]);
    });

    const OFF_MAIN = {
      compare: { [`main...${SHA}`]: "diverged" },
      refs: { [`tags/${TAG}`]: commit(SHA) },
    };

    it("[RELEASE-005] a rebuild of a tag off main isn't compared with main", async () => {
      const site = await run(
        { ...OFF_MAIN, releases: [release(1, TAG, ASSETS)] },
        { rebuild: true },
      );
      expect(site.ok).toBe(true);
      expect(joined(site.writes)).toEqual([
        expect.stringMatching(/^release upload/),
      ]);
      const whole = await run(OFF_MAIN, { rebuild: true });
      expect(whole.ok).toBe(true);
      create(whole.writes);
      expect(comparisons([...site.calls, ...whole.calls])).toEqual([]);
    });

    it.each([
      ["with a site", ASSETS, 0],
      ["without a site", ["version.json"], 1],
    ] as const)(
      "[RELEASE-005] a re-run of a published release %s isn't compared with main",
      async (_name, assets, writes) => {
        const r = await run({
          ...OFF_MAIN,
          releases: [release(1, TAG, [...assets])],
        });
        expect(r.ok).toBe(true);
        expect(r.writes).toHaveLength(writes);
        expect(comparisons(r.calls)).toEqual([]);
      },
    );

    const NEW_SITE = `site-${RUN_ID}-1.tar.gz`;
    const existing = (
      over: Partial<StubRelease> = {},
      names: string[] = ASSETS,
    ): Partial<State> => ({
      refs: { [`tags/${TAG}`]: commit(SHA) },
      releases: [release(1, TAG, names, over)],
    });
    const EXISTING = existing();

    it.each(["Added things.", ""])(
      "[RELEASE-005] a rebuild only adds a site (notes %j)",
      async (notes) => {
        const r = await run(EXISTING, { notes, rebuild: true });
        expect(r.ok).toBe(true);
        expect(r.writes).toHaveLength(1);
        const [c] = r.writes;
        expect(c!.slice(0, 3)).toEqual(["release", "upload", TAG]);
        expect(c!.slice(3).map((a) => a.split("/").pop())).toEqual([NEW_SITE]);
        expect(names(r.state, TAG)).toEqual([...ASSETS, NEW_SITE].sort());
        expect(
          chooseSites({ releases: r.state.releases, deltaCommit: undefined })
            .root.asset,
        ).toBe(NEW_SITE);
      },
    );

    it("[RELEASE-005] a rebuild that fails during the upload leaves the old site, and a re-run adds one", async () => {
      const before = existing();
      const r = await run(
        {
          ...before,
          fail: [{ match: "^release upload", status: 500, after: 0 }],
        },
        { rebuild: true },
      );
      expect(r.ok).toBe(false);
      expect(r.state.releases[0]!.assets).toEqual(
        expect.arrayContaining(before.releases![0]!.assets),
      );
      expect(
        chooseSites({ releases: r.state.releases, deltaCommit: undefined }).root
          .asset,
      ).toBe("site.tar.gz");
      const again = await run(
        { ...r.state, fail: [] },
        { rebuild: true, attempt: "2" },
      );
      expect(again.ok).toBe(true);
      expect(
        chooseSites({ releases: again.state.releases, deltaCommit: undefined })
          .root.asset,
      ).toBe(`site-${RUN_ID}-2.tar.gz`);
    });

    it.each([
      ["site.tar.gz", ASSETS],
      ["a rebuilt site", ["notes.txt", "version.json", "site-3-1.tar.gz"]],
    ])(
      "[RELEASE-005] a published release that has %s is left alone",
      async (_name, assets) => {
        const r = await run({
          ...existing({}, assets),
          releases: [
            release(8, "v0.1.0", []),
            ...existing({}, assets).releases!,
          ],
        });
        expect(r.ok).toBe(true);
        expect(r.output).toMatch(/^::notice::/m);
        expect(r.writes).toEqual([]);
      },
    );

    it.each<[string, Partial<StubRelease>]>([
      ["no assets", { assets: [] }],
      [
        "other assets",
        {
          assets: [
            "version.json",
            "my-site.tar.gz",
            "site.tar.gz.sig",
            "site-x.tar.gz",
            "site-01-1.tar.gz",
          ].map((n) => asset(n)),
        },
      ],
      [
        "a site that isn't uploaded",
        { assets: [asset("site.tar.gz", "starter")] },
      ],
    ])(
      "[RELEASE-005] a published release with %s gets a site",
      async (_name, over) => {
        const r = await run(existing(over));
        expect(r.ok).toBe(true);
        expect(joined(r.writes).map((w) => w.replace(/ \S*\//, " "))).toEqual([
          `release upload ${TAG} ${NEW_SITE}`,
        ]);
        expect(
          chooseSites({ releases: r.state.releases, deltaCommit: undefined })
            .root.asset,
        ).toBe(NEW_SITE);
      },
    );

    it.each<
      [string, [string, (string | null)?][], boolean, Partial<StubRelease>?]
    >([
      ["site.tar.gz", [["site.tar.gz"]], true],
      ["site.tar.gz uploaded", [["site.tar.gz", "uploaded"]], true],
      ["site.tar.gz with a null state", [["site.tar.gz", null]], true],
      ["site.tar.gz not uploaded", [["site.tar.gz", "starter"]], false],
      ["a rebuilt site", [["site-3-1.tar.gz"]], true],
      ["a rebuilt site not uploaded", [["site-3-1.tar.gz", "starter"]], false],
      ["a rebuilt site with a leading zero", [["site-03-1.tar.gz"]], false],
      ["a rebuilt site without an attempt", [["site-3.tar.gz"]], false],
      ["a delta site", [[`site-${SHA}-3-1.tar.gz`]], false],
      [
        "other names",
        [["my-site.tar.gz"], ["site.tar.gz.sig"], ["site.tgz"]],
        false,
      ],
      // Kills `(.draft | not)` in the workflow's jq or `!r.draft` in pages.mjs: "false" is truthy to both.
      [
        'site.tar.gz on a draft of "false"',
        [["site.tar.gz"]],
        true,
        { draft: "false" },
      ],
      // Kills `(.draft or .prerelease) | not` in the workflow's jq or `!r.prerelease` in pages.mjs.
      [
        'site.tar.gz on a prerelease of "false"',
        [["site.tar.gz"]],
        true,
        { prerelease: "false" },
      ],
    ])(
      "[RELEASE-005] the workflow and pages.mjs agree whether a published release has a site: %s",
      async (_name, listed, site, over = {}) => {
        const releases = [
          release(1, TAG, [], {
            assets: listed.map(([n, s]) => asset(n, s)),
            ...over,
          }),
        ];
        const pages = (() => {
          try {
            return (
              chooseSites({ releases, deltaCommit: undefined }).root.tag === TAG
            );
          } catch {
            return false;
          }
        })();
        expect(pages).toBe(site);
        const r = await run({
          refs: { [`tags/${TAG}`]: commit(SHA) },
          releases,
        });
        expect(r.ok).toBe(true);
        expect(r.writes).toHaveLength(site ? 0 : 1);
      },
    );

    it("[RELEASE-005] leftover drafts are deleted before a site is added", async () => {
      const r = await run(
        {
          ...existing(),
          releases: [
            ...existing().releases!,
            release(2, TAG, [], { draft: true }),
          ],
        },
        { rebuild: true },
      );
      expect(r.ok).toBe(true);
      expect(joined(r.writes)[0]).toBe(
        "api -X DELETE repos/o/r/releases/2 --silent",
      );
      expect(joined(r.writes)[1]).toMatch(/^release upload/);
    });

    it('[RELEASE-005] a rebuild of a release with a draft of "false" adds the site and deletes nothing', async () => {
      // Kills `select(.draft and .tag_name == $tag)` in the leftover-draft cleanup: "false" is truthy to jq.
      const want = await run(EXISTING, { rebuild: true });
      const r = await run(
        {
          ...EXISTING,
          releases: EXISTING.releases!.map((x) => ({ ...x, draft: "false" })),
        },
        { rebuild: true },
      );
      expect(r.ok).toBe(true);
      expect(joined(r.writes)).toEqual(joined(want.writes));
    });

    it("[RELEASE-002] a rebuild of a tag without a release creates it", async () => {
      const r = await run(
        { refs: { [`tags/${TAG}`]: commit(SHA) } },
        { rebuild: true },
      );
      expect(r.ok).toBe(true);
      create(r.writes);
      expect(names(r.state, TAG)).toEqual([...ASSETS].sort());
    });

    it("[RELEASE-005] a release that fails part way stays unpublished, and a re-run creates it", async () => {
      const r = await run({
        fail: [{ match: "^release create", status: 500, after: 1 }],
      });
      expect(r.ok).toBe(false);
      expect(r.state.releases.map((x) => x.draft)).toEqual([true]);
      const again = await run({ ...r.state, fail: [] }, { attempt: "2" });
      expect(again.ok).toBe(true);
      expect(names(again.state, TAG)).toEqual([...ASSETS].sort());
    });

    it.each(["", "\n \n"])(
      "[RELEASE-003] empty notes %j fail before any write",
      async (notes) => {
        const r = await run(
          { releases: [release(2, TAG, [], { draft: true })] },
          { notes },
        );
        expect(r.ok).toBe(false);
        expect(r.output).toBe(
          '::error::CHANGELOG.md on main has no "## 0.3.0" section, so v0.3.0 has no release notes\n',
        );
        expect(r.writes).toEqual([]);
      },
    );

    it("[RELEASE-002] a build of another version fails before any call", async () => {
      const r = await run({}, { info: info({ version: "0.2.0" }) });
      expect(r.ok).toBe(false);
      expect(r.output).toBe(
        "::error::the build is version 0.2.0, but the tag is v0.3.0\n",
      );
      expect(r.calls).toEqual([]);
    });

    it.each([
      ["missing", "{}"],
      ["malformed", info({ commit: "main" })],
    ])(
      "[RELEASE-005] a %s commit in version.json fails before any call",
      async (_n, text) => {
        const r = await run({}, { info: text });
        expect(r.ok).toBe(false);
        expect(r.calls).toEqual([]);
      },
    );
    it.each([
      [
        "a commit with a line break",
        { commit: BAD },
        "version.json has no commit",
      ],
      [
        "a commit that isn't a sha",
        { commit: "../x" },
        "version.json has no commit",
      ],
      ...BAD_VERSIONS.map(
        ([n, version]): [string, Record<string, unknown>, string] => [
          `a version with ${n}`,
          { version },
          "version.json has no version",
        ],
      ),
    ])(
      "[RELEASE-009] version.json with %s fails with a fixed error before any call",
      async (_n, over, message) => {
        const r = await run({}, { info: info(over) });
        refused(r, message);
        expect(r.calls).toEqual([]);
      },
    );
    it.each(BAD_VERSIONS)(
      "[RELEASE-009] release.mjs refuses a version with %s, as the workflow does",
      (_n, version) => {
        expect(parseVersion(version as string)).toBeUndefined();
      },
    );
    it("[RELEASE-009] release.mjs and the workflow accept the same X.Y.Z version", () => {
      expect(parseVersion("0.3.0")).toBeDefined();
    });

    describe.each(BAD_SHAS)("a tag object with %s [RELEASE-009]", (_n, bad) => {
      it.each([
        ["a ref commit", () => ({ refs: { [`tags/${TAG}`]: commit(bad) } })],
        [
          "a ref tag",
          () => ({ refs: { [`tags/${TAG}`]: { type: "tag", sha: bad } } }),
        ],
        [
          "a peeled commit",
          () => ({
            refs: { [`tags/${TAG}`]: { type: "tag", sha: TAG_OBJECT } },
            tags: { [TAG_OBJECT]: commit(bad) },
          }),
        ],
        [
          "a peeled tag",
          () => ({
            refs: { [`tags/${TAG}`]: { type: "tag", sha: TAG_OBJECT } },
            tags: { [TAG_OBJECT]: { type: "tag", sha: bad } },
          }),
        ],
      ])(
        "[RELEASE-009] %s is refused before any call uses it",
        async (_m, state) => {
          refused(await run(state()), `${TAG}'s object has no sha`);
        },
      );
    });

    it.each(PLACE_IDS)(
      "[RELEASE-009] a draft id that is %s is refused before anything is deleted",
      async (_n, text) => {
        const listed = `[[{"id":${text},"tag_name":"${TAG}","draft":true}]]`;
        const r = await run({
          answers: { "GET releases": { raw: listed } },
        });
        refused(r, "a draft release has no id");
      },
    );
  },
);
