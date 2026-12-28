// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/release.md: what the publish jobs of publish.yml do, run in bash with a stub `gh`.
import { spawnSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { escapeForLog } from "../scripts/cli.mjs";
import {
  latestBuild,
  parseAssetName,
  uploadedNames,
} from "../scripts/delta.mjs";
import { chooseSites } from "../scripts/pages.mjs";
import {
  compareVersions,
  parseVersion,
  tagVersion,
} from "../scripts/release.mjs";
import { testEnv } from "./helpers/env.ts";
import { byCode } from "./helpers/sort.ts";
import { wording } from "./helpers/wording.ts";
import {
  BAD,
  BAD_IDS,
  BAD_SHAS,
  BAD_VERSIONS,
  GOOD_IDS,
  loadWorkflow,
  nestedTag,
  removeTempDirs,
  requireJq,
  runJob,
  shells,
  type GitObject,
  type State,
  type StubRelease,
} from "./helpers/workflow.js";

const CUP_NOTICE = loadWorkflow("publish.yml").env!["CUP_NOTICE"]!;
const OLD = "0".repeat(39) + "1";
const PREV = "a".repeat(40);
const SHA = "b".repeat(40);
const OTHER = "c".repeat(40);
const TAG_OBJECT = "d".repeat(40);
const RUN_ID = "7";

const commit = (sha: string) => ({ type: "commit", sha });
let nextAsset = 100;
/** An `updated_at` `minutes` ago, as GitHub writes it. */
const ago = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000)
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z");
/** Uploaded a day ago, so pruning may delete it. */
const UPLOADED = ago(24 * 60);
const asset = (name: string, state?: string | null) => ({
  id: nextAsset++,
  name,
  updated_at: UPLOADED,
  ...(state === undefined ? {} : { state }),
});
const release = (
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
const build = (sha: string, id = `${RUN_ID}-1`) => [
  `site-${sha}-${id}.tar.gz`,
  `version-${sha}-${id}.json`,
  `sf2e-data-${sha}-${id}.tar.gz`,
];
const names = (state: State, tag: string) => {
  const found = state.releases.filter((r) => r.tag_name === tag && !r.draft);
  expect(found).toHaveLength(1);
  return found[0]!.assets.map((a) => a.name).sort();
};
const results = new Map<string, ReturnType<typeof runJob>>();
/** `runJob`, once for each distinct input: a run is hermetic and tests only read its result, so they share it. */
const runShared: typeof runJob = (input) => {
  const key = JSON.stringify(input);
  const result = results.get(key) ?? runJob(input);
  results.set(key, result);
  return result;
};
const joined = (calls: string[][]) => calls.map((c) => c.join(" "));
const current = (state: State, sha: string) =>
  latestBuild(
    uploadedNames(
      state.releases.find((r) => r.tag_name === "delta" && !r.draft)!.assets,
    ),
    sha,
  )?.id;

/** A run refused a value from tool output: it failed with a fixed error, and the value reached no call or log line. */
const refused = (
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
const PLACE_IDS = ["a string of digits", "above the safe integers"].map(
  (name) => BAD_IDS.find(([n]) => n === name)!,
);
/** A gh error message that would start workflow commands if it reached the log as written. */
const HOSTILE = "x\n::error::pwn ##[error]y\u2028z";
/** A gh failure's stderr reached the log as one escaped line, and nothing in it started a workflow command. */
const relayed = (output: string, message: string, status = 500) => {
  expect(output).toContain(
    `::error::gh failed: ${escapeForLog(`gh: ${message} (HTTP ${status})`)}\n`,
  );
  expect(output).not.toMatch(/^::error::pwn/m);
  expect(output).not.toContain("##[");
  expect(output).not.toContain("\u2028");
};
/** A jq error over hostile input reached the log as one escaped line. */
const jqRelayed = (output: string) => {
  const line = output
    .split("\n")
    .find((l) => l.startsWith("::error::jq failed: "));
  expect(`${line}\n`).toMatch(wording('::error::jq failed: "', '"'));
  expect(line).toContain('::error::jq failed: "jq: error');
  expect(output).not.toContain("##[");
};
/** An asset name that isn't a string, which jq's error message would copy into the log. */
const HOSTILE_NAME = { a: "##[error]pwn" } as unknown as string;
const BLOB: GitObject = { type: "blob", sha: OTHER };

// Each test starts a process per gh call.
vi.setConfig({ testTimeout: 30_000 });

beforeAll(requireJq);
afterAll(removeTempDirs);

/** Builds of PREV that a release may hold, as [name, asset state], and the id of the current one. */
const BUILDS: [string, [string, (string | null)?][], string | undefined][] = [
  ["one build", build(PREV, "5-1").map((n) => [n]), "5-1"],
  ["no build", [], undefined],
  [
    "runs 9 and 10",
    [...build(PREV, "10-1"), ...build(PREV, "9-1")].map((n) => [n]),
    "10-1",
  ],
  [
    "attempts 9 and 10",
    [...build(PREV, "4-10"), ...build(PREV, "4-9")].map((n) => [n]),
    "4-10",
  ],
  [
    "a higher attempt of a lower run",
    [...build(PREV, "3-8"), ...build(PREV, "4-1")].map((n) => [n]),
    "4-1",
  ],
  [
    "runs a double can't tell apart",
    [
      ...build(PREV, "9007199254740993-1"),
      ...build(PREV, "9007199254740992-1"),
      ...build(PREV, "9007199254740992-2"),
    ].map((n) => [n]),
    "9007199254740993-1",
  ],
  [
    "an incomplete newer build",
    [...build(PREV, "5-1"), ...build(PREV, "6-1").slice(0, 2)].map((n) => [n]),
    "5-1",
  ],
  [
    "only incomplete builds",
    [...build(PREV, "5-1").slice(1), ...build(PREV, "6-1").slice(0, 2)].map(
      (n) => [n],
    ),
    undefined,
  ],
  [
    "a newer build not fully uploaded",
    [
      ...build(PREV, "5-1").map((n): [string, string] => [n, "uploaded"]),
      ...build(PREV, "6-1").map((n, i): [string, string] => [
        n,
        i === 1 ? "starter" : "uploaded",
      ]),
    ],
    "5-1",
  ],
  [
    "a build whose assets have a null state",
    build(PREV, "5-1").map((n) => [n, null]),
    "5-1",
  ],
  [
    "a newer build of another commit",
    [...build(PREV, "5-1"), ...build(OTHER, "6-1")].map((n) => [n]),
    "5-1",
  ],
  [
    "malformed names",
    [
      ...build(PREV, "5-1"),
      ...build(PREV, "06-1"),
      ...build(PREV, "6-01"),
      ...build(PREV, "6"),
      `site-${PREV}-8-1.json`,
      `version-${PREV}-8-1.tar.gz`,
      `sf2e-data-${PREV}-8-1.tar.gz`,
    ].map((n) => [n]),
    "5-1",
  ],
];

/** Runs publish-delta's "Find the current build" alone over a delta release holding `assets`, and returns its `previous`. */
async function findCurrentBuild(assets: StubRelease["assets"]) {
  const find = {
    ...loadWorkflow("publish.yml").jobs["publish-delta"]!.steps.find(
      (s) => s.name === "Find the current build",
    )!,
    env: { PREVIOUS: PREV },
  };
  delete find.if;
  const r = await runJob({
    job: "publish-delta",
    shell: shells[0]!,
    steps: [
      find,
      {
        env: { FOUND: "${{ steps.builds.outputs.previous }}" },
        run: 'echo "$FOUND"',
      },
    ],
    state: {
      releases: [release(1, "delta", [], { prerelease: true, assets })],
    },
  });
  expect(r.ok).toBe(true);
  return r.output;
}

describe.concurrent(
  "the builds the workflow and delta.mjs must agree on [RELEASE-004]",
  () => {
    it.each(BUILDS)("[RELEASE-004] %s", async (_name, assets, id) => {
      const listed = assets.map(([n, s]) => asset(n, s));
      expect(latestBuild(uploadedNames(listed), PREV)?.id).toBe(id);
      expect(await findCurrentBuild(listed)).toBe(
        id === undefined ? "\n" : `${PREV}-${id}\n`,
      );
    });
  },
);

describe("the ids the workflow and delta.mjs must agree on [RELEASE-009]", () => {
  it("[RELEASE-009] the workflow's id filter writes each id of the shared tables as delta.mjs reads it", () => {
    // jq reads the invalid JSON 01 as 1, so that row can't reach the workflow as written; delta.mjs refuses it as not JSON.
    const bad = BAD_IDS.filter(([, text]) => text !== "01");
    const texts = [...bad, ...GOOD_IDS].map(([, text]) => text);
    const r = spawnSync(
      shells[0]!,
      ["-c", 'eval "$GH_HELPERS"; jq -r "$id_jq"\'.[] | id\''],
      {
        encoding: "utf8",
        env: testEnv({
          GH_HELPERS: loadWorkflow("publish.yml").env!["GH_HELPERS"]!,
        }),
        input: `[${texts.join(",")}]`,
      },
    );
    expect(r.stderr).toBe("");
    const lines = r.stdout.trimEnd().split("\n");
    expect(lines).toHaveLength(texts.length);
    for (const [i, [name]] of bad.entries())
      expect(lines[i], name).toMatch(/^invalid /);
    expect(lines.slice(bad.length)).toEqual(GOOD_IDS.map(([, , id]) => id));
  });
});

describe.concurrent.each([shells[0]!])(
  "publish-delta under %s [RELEASE-004]",
  (shell) => {
    const run = (
      state: Partial<State>,
      over: { sha?: string; runId?: string; attempt?: string } = {},
    ) =>
      runShared({
        job: "publish-delta",
        shell,
        state,
        sha: SHA,
        runId: RUN_ID,
        ...over,
        artifacts: {
          delta: {
            "site.tar.gz": "x",
            "version.json": "x",
            "sf2e-data.tar.gz": "x",
          },
        },
      });
    const onMain = {
      [`main...${PREV}`]: "behind",
      [`main...${SHA}`]: "identical",
    };
    const published = (over: Partial<State> = {}): Partial<State> => ({
      refs: { "tags/delta": commit(PREV) },
      releases: [
        release(1, "delta", [...build(OLD, "4-1"), ...build(PREV, "5-1")], {
          prerelease: true,
        }),
      ],
      compare: { ...onMain, [`${PREV}...${SHA}`]: "ahead" },
      ...over,
    });
    // `published()` numbers its assets anew each time, so the tests that publish over it unchanged share this one.
    const PUBLISHED = published();

    it("[RELEASE-004] the first publish creates the prerelease at the commit, with its assets", async () => {
      const r = await run({ compare: onMain });
      expect(r.output).toBe("");
      expect(r.ok).toBe(true);
      const create = r.writes.find((c) => c[1] === "create")!;
      expect(create.slice(0, 3)).toEqual(["release", "create", "delta"]);
      expect(create).toEqual(
        expect.arrayContaining([
          "--prerelease",
          "--latest=false",
          "--target",
          SHA,
        ]),
      );
      expect(
        create
          .filter(
            (a, i) =>
              a.includes(SHA) && a !== SHA && create[i - 1] !== "--notes",
          )
          .map((a) => a.split("/").pop() ?? "")
          .sort(byCode),
      ).toEqual(build(SHA).sort(byCode));
      expect(r.writes[0]).toBe(create);
      expect(r.state.refs["tags/delta"]).toEqual(commit(SHA));
      expect(names(r.state, "delta")).toEqual(build(SHA).sort());
    });

    const DELTA_NOTES = `Built from the latest main. The delta tag moves with every publish, and assets are named by commit and run.\n\n${CUP_NOTICE}\n\nLegal notices: https://github.com/o/r/blob/${SHA}/LEGAL.md`;

    it("[RELEASE-003] delta release notes carry the CUP notice and a LEGAL.md link at the built commit", async () => {
      const r = await run({ compare: onMain });
      expect(r.ok).toBe(true);
      expect(r.state.releases.find((x) => x.tag_name === "delta")!.body).toBe(
        DELTA_NOTES,
      );
    });

    it("[RELEASE-003] a publish to an existing delta release rewrites its notes with the CUP notice and LEGAL.md link at the built commit", async () => {
      const r = await run(
        published({
          releases: [
            release(1, "delta", [...build(OLD, "4-1"), ...build(PREV, "5-1")], {
              prerelease: true,
              body: "stale",
            }),
          ],
        }),
      );
      expect(r.output).toBe("");
      expect(r.ok).toBe(true);
      expect(r.state.releases.find((x) => x.tag_name === "delta")!.body).toBe(
        DELTA_NOTES,
      );
    });

    it("[RELEASE-004] a later publish uploads, then moves the tag, then prunes", async () => {
      const r = await run(PUBLISHED);
      expect(r.ok).toBe(true);
      expect(r.tolerated).toEqual([]);
      const writes = joined(r.writes);
      expect(writes[0]).toMatch(/^release upload delta /);
      expect(writes[0]).not.toContain("--");
      expect(writes[1]).toMatch(/^release edit delta --notes /);
      expect(writes[2]).toMatch(
        /^api -X PATCH repos\/o\/r\/git\/refs\/tags\/delta/,
      );
      expect(writes.slice(3)).toHaveLength(3);
      for (const w of writes.slice(3))
        expect(w).toMatch(/^api -X DELETE repos\/o\/r\/releases\/assets\/\d+/);
      expect(r.state.refs["tags/delta"]).toEqual(commit(SHA));
      expect(names(r.state, "delta")).toEqual(
        [...build(PREV, "5-1"), ...build(SHA)].sort(),
      );
      expect(current(r.state, SHA)).toBe("7-1");
    });

    it.each(
      [
        "one build",
        "an incomplete newer build",
        "only incomplete builds",
        "runs a double can't tell apart",
        "attempts 9 and 10",
        "a newer build of another commit",
        "a newer build not fully uploaded",
        "malformed names",
      ].map((name) => BUILDS.find(([n]) => n === name)!),
    )(
      "[RELEASE-004] prunes all but the new build and the current one before it: %s",
      async (_name, assets, id) => {
        const listed = assets.map(([n, s]) => asset(n, s));
        const r = await run(
          published({
            releases: [
              release(1, "delta", [], { prerelease: true, assets: listed }),
            ],
          }),
        );
        expect(r.ok).toBe(true);
        expect(r.tolerated).toEqual([]);
        const isBuild = (n: string) => parseAssetName(n)?.sha !== undefined;
        const unrelated = assets.map(([n]) => n).filter((n) => !isBuild(n));
        expect(names(r.state, "delta")).toEqual(
          [
            ...(id === undefined ? [] : build(PREV, id)),
            ...unrelated,
            ...build(SHA),
          ].sort(),
        );
      },
    );

    it("[RELEASE-004] pruning spares an asset uploaded within the last 50 minutes", async () => {
      const at = (names: string[], minutes: number) =>
        names.map((n) => ({ ...asset(n), updated_at: ago(minutes) }));
      const assets = [
        ...at(build(OLD, "3-1"), 51),
        ...at(build(OLD, "4-1"), 49),
        ...at(build(PREV, "5-1"), 51),
      ];
      const r = await run(
        published({
          releases: [release(1, "delta", [], { prerelease: true, assets })],
        }),
      );
      expect(r.ok).toBe(true);
      expect(r.tolerated).toEqual([]);
      expect(names(r.state, "delta")).toEqual(
        [...build(OLD, "4-1"), ...build(PREV, "5-1"), ...build(SHA)].sort(),
      );
    });

    it.each<[string, string | null | undefined]>([
      ["missing", undefined],
      ["null", null],
      ["not a timestamp", "yesterday"],
      ["a timestamp with a fraction", "2026-01-01T00:00:00.123Z"],
    ])(
      "[RELEASE-004] an updated_at that is %s fails the prune before anything is deleted",
      async (_name, updated) => {
        const odd = build(OLD, "4-1").map((n) => {
          const { id, name } = asset(n);
          return updated === undefined
            ? { id, name }
            : { id, name, updated_at: updated };
        });
        const assets = [
          ...build(OLD, "3-1").map((n) => asset(n)),
          ...odd,
          ...build(PREV, "5-1").map((n) => asset(n)),
        ];
        const r = await run(
          published({
            releases: [release(1, "delta", [], { prerelease: true, assets })],
          }),
        );
        expect(r.ok).toBe(true);
        expect(r.tolerated).toEqual(["Prune old assets"]);
        jqRelayed(r.output);
        expect(joined(r.writes).filter((w) => w.includes("DELETE"))).toEqual(
          [],
        );
      },
    );

    it("[RELEASE-004] pruning deletes only delta asset names", async () => {
      const keep = [
        "notes.txt",
        "site.tar.gz",
        "site-4-1.tar.gz",
        `site-${OLD}.tar.gz`,
        `site-${OLD}-4-1.tar.gz.sig`,
        `x-site-${OLD}-4-1.tar.gz`,
        "site-abc-4-1.tar.gz",
        `other-${OLD}-4-1.json`,
        `version-${OLD}-4-1.tar.gz`,
      ];
      const r = await run(
        published({
          releases: [
            release(
              1,
              "delta",
              [...keep, ...build(OLD, "4-1"), ...build(PREV, "5-1")],
              { prerelease: true },
            ),
          ],
        }),
      );
      expect(r.ok).toBe(true);
      expect(names(r.state, "delta")).toEqual(
        [...keep, ...build(PREV, "5-1"), ...build(SHA)].sort(),
      );
    });

    it("[RELEASE-004] a failed prune doesn't fail the job, and the next publish prunes the leftovers", async () => {
      const r = await run(
        published({
          fail: [
            { match: "-X DELETE repos/o/r/releases/assets/", status: 500 },
          ],
        }),
      );
      expect(r.ok).toBe(true);
      expect(r.tolerated).toEqual(["Prune old assets"]);
      relayed(r.output, "Server Error");
      expect(r.state.refs["tags/delta"]).toEqual(commit(SHA));
      expect(names(r.state, "delta")).toEqual(
        [...build(OLD, "4-1"), ...build(PREV, "5-1"), ...build(SHA)].sort(),
      );

      const compare = {
        [`main...${SHA}`]: "behind",
        [`main...${OTHER}`]: "identical",
        [`${SHA}...${OTHER}`]: "ahead",
      };
      const next = await run(
        { ...r.state, fail: [], compare },
        { sha: OTHER, runId: "8" },
      );
      expect(next.ok).toBe(true);
      expect(next.tolerated).toEqual([]);
      expect(names(next.state, "delta")).toEqual(
        [...build(SHA), ...build(OTHER, "8-1")].sort(),
      );
    });

    const draft = release(2, "delta", [], { draft: true });
    it.each<[string, Partial<State>]>([
      [
        "a commit behind delta",
        {
          compare: {
            [`main...${PREV}`]: "identical",
            [`main...${SHA}`]: "behind",
            [`${PREV}...${SHA}`]: "behind",
          },
        },
      ],
      [
        "a discarded commit, ahead of delta",
        {
          compare: {
            ...onMain,
            [`main...${SHA}`]: "ahead",
            [`${PREV}...${SHA}`]: "ahead",
          },
        },
      ],
      [
        "a discarded commit, diverged from main",
        {
          compare: {
            ...onMain,
            [`main...${SHA}`]: "diverged",
            [`${PREV}...${SHA}`]: "ahead",
          },
        },
      ],
      ["an unrelated history", { compare: { [`main...${PREV}`]: "behind" } }],
      [
        "a discarded commit when there is no delta",
        {
          refs: {},
          releases: [draft],
          compare: { [`main...${SHA}`]: "ahead" },
        },
      ],
    ])(
      "[RELEASE-004] %s isn't published, writes nothing and succeeds",
      async (_name, over) => {
        const r = await run(
          published({ releases: [...published().releases!, draft], ...over }),
        );
        expect(r.ok).toBe(true);
        expect(r.output).toMatch(/^::notice::.*isn't published/m);
        expect(r.writes).toEqual([]);
      },
    );

    it.each<[string, Record<string, string>]>([
      [
        "identical to delta",
        {
          ...onMain,
          [`main...${PREV}`]: "identical",
          [`${PREV}...${SHA}`]: "identical",
        },
      ],
      [
        "diverged from delta",
        {
          ...onMain,
          [`main...${SHA}`]: "behind",
          [`${PREV}...${SHA}`]: "diverged",
        },
      ],
      [
        "behind a delta that main discarded (a reset fork)",
        {
          ...onMain,
          [`main...${PREV}`]: "ahead",
          [`${PREV}...${SHA}`]: "behind",
        },
      ],
      [
        "behind a delta that diverged from main",
        {
          ...onMain,
          [`main...${PREV}`]: "diverged",
          [`${PREV}...${SHA}`]: "behind",
        },
      ],
      [
        "on main when delta's commit is of another history",
        { [`main...${SHA}`]: "identical" },
      ],
    ])("[RELEASE-004] a commit %s is published", async (_name, compare) => {
      const r = await run(published({ compare }));
      expect(r.ok).toBe(true);
      expect(r.state.refs["tags/delta"]).toEqual(commit(SHA));
      expect(names(r.state, "delta")).toEqual(
        [...build(PREV, "5-1"), ...build(SHA)].sort(),
      );
    });

    it("[RELEASE-004] an annotated delta tag is compared by its commit", async () => {
      const annotated = {
        refs: { "tags/delta": { type: "tag", sha: TAG_OBJECT } },
        tags: { [TAG_OBJECT]: commit(PREV) },
      };
      const behind = await run(
        published({
          ...annotated,
          compare: { ...onMain, [`${PREV}...${SHA}`]: "behind" },
        }),
      );
      expect(behind.ok).toBe(true);
      expect(behind.writes).toEqual([]);
      const ahead = await run(published(annotated));
      expect(ahead.ok).toBe(true);
      expect(names(ahead.state, "delta")).toEqual(
        [...build(PREV, "5-1"), ...build(SHA)].sort(),
      );
    });

    it.each([
      ["whether the commit is on main", `compare/main\\.\\.\\.${SHA}`],
      ["the delta tag", "git/ref/tags/delta"],
      ["whether delta is on main", `compare/main\\.\\.\\.${PREV}`],
      ["the comparison with delta", `compare/${PREV}`],
      ["the release list", "releases\\?"],
      ["the asset list", "releases/1/assets\\?"],
      ["the delta tag's tag object", "git/tags/"],
    ])(
      "[RELEASE-004] an error other than 404 reading %s fails, relays it escaped and writes nothing",
      async (_name, match) => {
        const annotated = {
          refs: { "tags/delta": { type: "tag", sha: TAG_OBJECT } },
          tags: { [TAG_OBJECT]: commit(PREV) },
        };
        const r = await run(
          published({
            ...annotated,
            fail: [{ match, status: 500, message: HOSTILE }],
          }),
        );
        expect(r.ok).toBe(false);
        relayed(r.output, HOSTILE);
        expect(r.writes).toEqual([]);
      },
    );

    it.each<[string, Partial<State>, string, string]>([
      [
        "deleting a draft",
        {
          releases: [
            ...published().releases!,
            release(2, "delta", [], { draft: true }),
          ],
        },
        "-X DELETE repos/o/r/releases/2",
        "Upload the assets",
      ],
      [
        "creating the release",
        { releases: [] },
        "^release create",
        "Upload the assets",
      ],
      ["uploading the assets", {}, "^release upload", "Upload the assets"],
      ["moving the tag", {}, "-X PATCH", "Move the tag"],
      ["creating the tag", { refs: {} }, "-X POST", "Move the tag"],
    ])(
      "[RELEASE-009] a gh failure %s is relayed escaped",
      async (_name, over, match, step) => {
        const r = await run(
          published({
            ...over,
            fail: [{ match, status: 500, message: HOSTILE }],
          }),
        );
        expect(r.failed).toBe(step);
        relayed(r.output, HOSTILE);
      },
    );

    it.each<[string, Partial<State>]>([
      [
        "reading the release",
        {
          fail: [
            { match: "releases/tags/delta", status: 500, message: HOSTILE },
          ],
        },
      ],
      [
        "listing its assets",
        {
          answers: { "GET releases/tags/delta": { id: 5 } },
          fail: [{ match: "releases/5/assets", status: 500, message: HOSTILE }],
        },
      ],
      [
        "deleting an asset",
        {
          fail: [
            {
              match: "-X DELETE repos/o/r/releases/assets/",
              status: 500,
              message: HOSTILE,
            },
          ],
        },
      ],
    ])(
      "[RELEASE-009] a gh failure while pruning, %s, is relayed escaped and tolerated",
      async (_name, over) => {
        const r = await run(published(over));
        expect(r.ok).toBe(true);
        expect(r.tolerated).toEqual(["Prune old assets"]);
        relayed(r.output, HOSTILE);
      },
    );

    it("[RELEASE-009] a jq error over an asset name that isn't a string is relayed escaped", async () => {
      const r = await run(
        published({
          releases: [
            release(1, "delta", [], {
              prerelease: true,
              assets: [asset(HOSTILE_NAME)],
            }),
          ],
        }),
      );
      expect(r.failed).toBe("Find the current build");
      jqRelayed(r.output);
      expect(r.writes).toEqual([]);
    });

    it("[RELEASE-009] a jq error while pruning is relayed escaped and tolerated", async () => {
      const answers = {
        "GET releases/tags/delta": { id: 5 },
        "GET releases/5/assets": [[{ id: 9, name: HOSTILE_NAME }]],
      };
      const r = await run(published({ answers }));
      expect(r.tolerated).toEqual(["Prune old assets"]);
      jqRelayed(r.output);
    });

    const NO_ID = /^::error::the delta release has no id\n$/;
    it.each<[string, unknown, RegExp]>([
      ["a path", { id: "1/../2" }, NO_ID],
      ["a line break", { id: "::error::pwn\n7" }, NO_ID],
      // Our prefix is exact; the quoted remainder is jq's own report, whose wording varies by jq version.
      [
        "text instead of a release",
        "::error::pwn\n7",
        wording('::error::jq failed: "', '"'),
      ],
    ])(
      "[RELEASE-009] a delta release id from the prune's read that is %s is refused before it is used",
      async (_name, answer, expected) => {
        const r = await run(
          published({ answers: { "GET releases/tags/delta": answer } }),
        );
        expect(r.ok).toBe(true);
        expect(r.tolerated).toEqual(["Prune old assets"]);
        expect(r.output).toMatch(expected);
        if (expected !== NO_ID)
          expect(r.output).toContain('::error::jq failed: "jq: error');
        expect(
          joined(r.calls).filter((c) => c.includes("../") || c.includes("pwn")),
        ).toEqual([]);
      },
    );

    it.each(PLACE_IDS)(
      "[RELEASE-009] a delta release id from the prune's read that is %s, as gh prints it, is refused as delta.mjs refuses it",
      async (_name, text) => {
        const r = await run(
          published({
            answers: { "GET releases/tags/delta": { raw: `{"id":${text}}` } },
          }),
        );
        expect(r.ok).toBe(true);
        expect(r.tolerated).toEqual(["Prune old assets"]);
        expect(r.output).toContain("::error::the delta release has no id\n");
        expect(
          joined(r.calls).filter(
            (c) =>
              /releases\/[^/]*\/assets/.test(c) &&
              !c.includes("releases/1/assets"),
          ),
        ).toEqual([]);
      },
    );

    it.each([1, 5])(
      "[RELEASE-004] a delta tag nested %i annotated tags deep is peeled",
      async (levels) => {
        const { object, tags } = nestedTag(levels, commit(PREV));
        const r = await run(
          published({ refs: { "tags/delta": object }, tags }),
        );
        expect(r.ok).toBe(true);
        expect(
          joined(r.calls).filter((c) => c.includes("git/tags/")),
        ).toHaveLength(levels);
        expect(r.state.refs["tags/delta"]).toEqual(commit(SHA));
      },
    );

    it("[RELEASE-004] a delta tag nested 6 annotated tags deep fails with a fixed error after 5 reads", async () => {
      const { object, tags } = nestedTag(6, commit(PREV));
      const r = await run(published({ refs: { "tags/delta": object }, tags }));
      expect(r.ok).toBe(false);
      expect(r.output).toBe(
        "::error::the delta tag is an annotated tag nested more than 5 levels\n",
      );
      expect(
        joined(r.calls).filter((c) => c.includes("git/tags/")),
      ).toHaveLength(5);
      expect(r.writes).toEqual([]);
    });

    it.each([0, 2])(
      "[RELEASE-009] a delta tag whose object %i tags deep is a blob fails with a fixed error",
      async (levels) => {
        const { object, tags } = nestedTag(levels, BLOB);
        const r = await run(
          published({ refs: { "tags/delta": object }, tags }),
        );
        expect(r.ok).toBe(false);
        expect(r.output).toBe(
          "::error::the delta tag's object must be a commit or a tag\n",
        );
        expect(joined(r.calls).filter((c) => c.includes(OTHER))).toEqual([]);
        expect(r.writes).toEqual([]);
      },
    );

    it("[RELEASE-004] a missing tag object fails and writes nothing", async () => {
      const r = await run(
        published({ refs: { "tags/delta": { type: "tag", sha: TAG_OBJECT } } }),
      );
      expect(r.ok).toBe(false);
      expect(r.writes).toEqual([]);
    });

    it.each([0, 1, 2])(
      "[RELEASE-004] an upload that fails after %i files leaves the tag and the current build, and a re-run publishes",
      async (after) => {
        const r = await run(
          published({
            fail: [{ match: "^release upload", status: 500, after }],
          }),
        );
        expect(r.ok).toBe(false);
        expect(r.state.refs["tags/delta"]).toEqual(commit(PREV));
        expect(names(r.state, "delta")).toEqual(
          expect.arrayContaining([...build(OLD, "4-1"), ...build(PREV, "5-1")]),
        );
        expect(current(r.state, PREV)).toBe("5-1");
        expect(current(r.state, SHA)).toBeUndefined();

        // The failed attempt's own assets are minutes old, so the re-run spares them [RELEASE-004].
        const leftover = names(r.state, "delta").filter((n) =>
          n.includes(`${SHA}-7-1.`),
        );
        expect(leftover.length).toBe(after + 1);
        const again = await run({ ...r.state, fail: [] }, { attempt: "2" });
        expect(again.ok).toBe(true);
        expect(again.state.refs["tags/delta"]).toEqual(commit(SHA));
        expect(names(again.state, "delta")).toEqual(
          [...build(PREV, "5-1"), ...build(SHA, "7-2"), ...leftover].sort(),
        );
      },
    );

    it("[RELEASE-004] a first publish that fails part way leaves no release, and a re-run publishes", async () => {
      const r = await run({
        compare: onMain,
        fail: [{ match: "^release create", status: 500, after: 1 }],
      });
      expect(r.ok).toBe(false);
      expect(r.state.refs["tags/delta"]).toBeUndefined();
      const again = await run({ ...r.state, fail: [] }, { attempt: "2" });
      expect(again.ok).toBe(true);
      expect(again.state.releases).toHaveLength(1);
      expect(names(again.state, "delta")).toEqual(build(SHA, "7-2").sort());
    });

    it("[RELEASE-004] publishing the same commit again adds a build and keeps the one before", async () => {
      const first = await run(PUBLISHED);
      const compare = { ...onMain, [`${SHA}...${SHA}`]: "identical" };
      const again = await run({ ...first.state, compare }, { attempt: "2" });
      expect(again.ok).toBe(true);
      expect(again.state.refs["tags/delta"]).toEqual(commit(SHA));
      expect(names(again.state, "delta")).toEqual(
        [...build(SHA, "7-1"), ...build(SHA, "7-2")].sort(),
      );
      expect(current(again.state, SHA)).toBe("7-2");
    });

    it("[RELEASE-004] a run that stopped before moving the tag can be repeated", async () => {
      const stopped = await run(
        published({ fail: [{ match: "git/refs/tags/delta", status: 500 }] }),
      );
      expect(stopped.ok).toBe(false);
      expect(current(stopped.state, PREV)).toBe("5-1");
      const again = await run({ ...stopped.state, fail: [] }, { attempt: "2" });
      expect(again.ok).toBe(true);
      expect(again.state.refs["tags/delta"]).toEqual(commit(SHA));
      // The stopped attempt uploaded its build minutes ago, so the re-run spares it [RELEASE-004].
      expect(names(again.state, "delta")).toEqual(
        [
          ...build(PREV, "5-1"),
          ...build(SHA, "7-1"),
          ...build(SHA, "7-2"),
        ].sort(),
      );
    });

    it("[RELEASE-004] leftover delta drafts are deleted before the upload, and no other draft is", async () => {
      const filler = [release(11, "v0.1.0", []), release(12, "v0.2.0", [])];
      const other = release(3, "v9.9.9", [], { draft: true });
      const r = await run(
        published({
          releases: [
            ...filler,
            ...published().releases!,
            release(2, "delta", ["x"], { draft: true }),
            other,
          ],
        }),
      );
      expect(r.ok).toBe(true);
      expect(joined(r.writes)[0]).toBe(
        "api -X DELETE repos/o/r/releases/2 --silent",
      );
      expect(r.state.releases.map((x) => x.id)).toEqual([11, 12, 1, 3]);
    });

    it('[RELEASE-004] a published delta release with a draft of "false" is not deleted as a leftover draft', async () => {
      // Kills `select(.draft and .tag_name == "delta")` (it deletes the release) and `select((.draft | not) and ...)` (it
      // creates a second one) in the workflow's jq: "false" is truthy to both.
      const want = await run(PUBLISHED);
      const r = await run({
        ...PUBLISHED,
        releases: PUBLISHED.releases!.map((x) => ({ ...x, draft: "false" })),
      });
      expect(r.ok).toBe(true);
      expect(joined(r.writes)).toEqual(joined(want.writes));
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
    ])(
      "[RELEASE-004] a release without a tag gets the tag after the upload (%s)",
      async (_name, fail) => {
        const r = await run(published({ refs: {}, fail }));
        expect(r.ok).toBe(true);
        const writes = joined(r.writes);
        expect(writes[0]).toMatch(/^release upload delta/);
        expect(writes[1]).toMatch(/^release edit delta --notes /);
        expect(writes[2]).toMatch(
          /^api -X PATCH repos\/o\/r\/git\/refs\/tags\/delta /,
        );
        expect(writes[3]).toMatch(/^api -X POST repos\/o\/r\/git\/refs /);
        expect(r.state.refs["tags/delta"]).toEqual(commit(SHA));
        expect(names(r.state, "delta")).toEqual(build(SHA).sort());
      },
    );

    it.each([
      [500, "Server Error"],
      [403, "Resource not accessible by integration"],
      [422, "Object does not exist"],
    ])(
      "[RELEASE-004] any other failure to move the tag fails: %i %s",
      async (status, message) => {
        const r = await run(
          published({ fail: [{ match: "-X PATCH", status, message }] }),
        );
        expect(r.ok).toBe(false);
        expect(r.failed).toBe("Move the tag");
        relayed(r.output, message, status);
        expect(joined(r.writes).filter((w) => w.includes("POST"))).toEqual([]);
        expect(r.state.refs["tags/delta"]).toEqual(commit(PREV));
      },
    );
    describe.each(BAD_SHAS)(
      "a delta tag object with %s [RELEASE-009]",
      (_n, bad) => {
        it.each([
          ["a ref commit", { refs: { "tags/delta": commit(bad) } }],
          ["a ref tag", { refs: { "tags/delta": { type: "tag", sha: bad } } }],
          [
            "a peeled commit",
            {
              refs: { "tags/delta": { type: "tag", sha: TAG_OBJECT } },
              tags: { [TAG_OBJECT]: commit(bad) },
            },
          ],
          [
            "a peeled tag",
            {
              refs: { "tags/delta": { type: "tag", sha: TAG_OBJECT } },
              tags: { [TAG_OBJECT]: { type: "tag", sha: bad } },
            },
          ],
        ])(
          "[RELEASE-009] %s is refused before any call uses it",
          async (_m, state) => {
            refused(
              await run({ compare: onMain, ...state }),
              "the delta tag's object has no sha",
            );
          },
        );
      },
    );

    describe.each(PLACE_IDS)(
      "a release or asset id that is %s [RELEASE-009]",
      (_n, text) => {
        const current =
          '{"id":1,"tag_name":"delta","draft":false,"prerelease":true}';
        it("[RELEASE-009] the delta release id is refused", async () => {
          const listed = `[[{"id":${text},"tag_name":"delta","draft":false,"prerelease":true}]]`;
          const r = await run(
            published({ answers: { "GET releases": { raw: listed } } }),
          );
          refused(r, "the delta release has no id");
          expect(r.failed).toBe("Find the current build");
        });
        it("[RELEASE-009] a draft id is refused before anything is deleted", async () => {
          const listed = `[[${current},{"id":${text},"tag_name":"delta","draft":true}]]`;
          const r = await run(
            published({ answers: { "GET releases": { raw: listed } } }),
          );
          refused(r, "a draft release has no id");
        });
        it("[RELEASE-009] an asset id is refused in the prune, which deletes nothing", async () => {
          const old = `{"id":${text},"name":"${build(OLD, "4-1")[0]}","updated_at":"${UPLOADED}"}`;
          const kept = build(PREV, "5-1").map((n) => JSON.stringify(asset(n)));
          const r = await run(
            published({
              answers: {
                "GET releases/1/assets": {
                  raw: `[[${[old, ...kept].join(",")}]]`,
                },
              },
            }),
          );
          expect(r.tolerated).toEqual(["Prune old assets"]);
          expect(r.output).toBe("::error::an asset has no id\n");
          expect(
            joined(r.writes).filter(
              (w) => w.includes("DELETE") && w.includes("assets"),
            ),
          ).toEqual([]);
        });
      },
    );

    it.each(GOOD_IDS)(
      "[RELEASE-009] a delta release id that is %s is used in decimal, as delta.mjs reads it",
      async (_n, text, id) => {
        const listed = `[[{"id":${text},"tag_name":"delta","draft":false,"prerelease":true}]]`;
        const answers = {
          "GET releases": { raw: listed },
          "GET releases/tags/delta": { raw: `{"id":${text}}` },
        };
        const r = await run(
          published({
            releases: [
              release(
                Number(id),
                "delta",
                [...build(OLD, "4-1"), ...build(PREV, "5-1")],
                { prerelease: true },
              ),
            ],
            answers,
          }),
        );
        expect(r.ok).toBe(true);
        expect(r.tolerated).toEqual([]);
        expect(
          joined(r.calls).filter((c) => c.includes(`releases/${id}/assets`)),
        ).toHaveLength(2);
        expect(
          r.state.releases
            .find((x) => x.id === Number(id))!
            .assets.map((a) => a.name)
            .sort(),
        ).toEqual([...build(PREV, "5-1"), ...build(SHA)].sort());
      },
    );
  },
);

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
