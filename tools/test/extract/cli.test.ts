// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { testEnv } from "../../../test/helpers/env.ts";
import { WARNING, main } from "../../extract/cli.ts";
import { loadConfig } from "../../extract/config.ts";
import { build, realDeps } from "../../extract/runner.ts";
import { run } from "../../extract/spawn.ts";
import type {
  Block,
  BooksConfig,
  ErrataLink,
  ProfileSettings,
} from "../../extract/types.ts";
import { cleanupFixtures, taggedBook, writeFixture } from "../pdf-fixture.ts";

const settings: ProfileSettings = {
  bands: { sideTabX: 0.9, headerY: 0.96, chapterTabY: 0.95, footerY: 0.05 },
  footerFont: "Courier",
  styledHeadingFonts: ["FixtureHeading"],
  glyphMap: {
    "U+E100": "one-action",
    "U+E101": "two-actions",
    "U+E102": "three-actions",
    "U+E103": "reaction",
    "U+E104": "free-action",
  },
};

const ERRATA_ID = "fixture-errata/entry#errata-item-1";
let root = "";
let corpus = "";
let glowEntry = "";

function readBlocks(): Block[] {
  return readFileSync(join(corpus, "fixture-manual", "blocks.jsonl"), "utf8")
    .split("\n")
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l) as Block);
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "sf2e-extract-"));
  const repo = join(root, "repo");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q", repo], { env: testEnv() });
  writeFileSync(join(repo, ".gitignore"), "raw/\n");
  corpus = join(repo, "raw", "corpus");
  const pdf = writeFixture(taggedBook(), "fixture-manual.pdf");
  const sha256 = createHash("sha256").update(readFileSync(pdf)).digest("hex");
  const base = loadConfig();
  const config: BooksConfig = {
    ...base,
    profiles: { ...base.profiles, tagged: settings },
    books: [
      {
        sha256,
        id: "fixture-manual",
        title: "Fixture Manual",
        kind: "core",
        profile: "tagged",
      },
    ],
  };
  const deps = realDeps();
  const { exitCode } = await build({
    pdfs: dirname(pdf),
    out: corpus,
    force: true,
    tessdata: "/nonexistent",
    config,
    run,
    log: () => undefined,
    deps: {
      ...deps,
      // The fixture classifies nothing as reserved: give two Glowmoth blocks and the sidebar the non-orc classes.
      extract: async (ctx) => {
        const result = await deps.extract(ctx);
        const mine = result.blocks.filter(
          (b) => b.headings.at(-1) === "Glowmoth Swarm",
        );
        (["reserved", "mixed"] as const).forEach((cls, i) => {
          const b = mine[i + 1];
          if (b !== undefined) b.class = cls;
        });
        const sidebar = result.blocks.find((b) => b.kind === "sidebar");
        if (sidebar !== undefined) sidebar.class = "unknown";
        return result;
      },
      linkErrata: (out) => {
        const entry = readFileSync(
          join(out, "fixture-manual", "blocks.jsonl"),
          "utf8",
        )
          .split("\n")
          .filter((l) => l !== "")
          .map((l) => JSON.parse(l) as Block)
          .find(
            (b) =>
              b.kind === "heading" && b.headings.at(-1) === "Glowmoth Swarm",
          );
        const link: ErrataLink = {
          errata: ERRATA_ID,
          target: entry?.entry ?? "missing",
          primary: true,
          fuzzy: false,
        };
        writeFileSync(join(out, "errata.jsonl"), `${JSON.stringify(link)}\n`);
        return Promise.resolve({ unlinked: [] });
      },
    },
  });
  expect(exitCode).toBe(0);
  const blocks = readBlocks();
  glowEntry =
    blocks.find(
      (b) => b.kind === "heading" && b.headings.at(-1) === "Glowmoth Swarm",
    )?.entry ?? "";
}, 60_000);

afterAll(() => {
  cleanupFixtures();
  rmSync(root, { recursive: true, force: true });
});

async function cli(
  ...argv: string[]
): Promise<{ code: number; lines: string[] }> {
  const lines: string[] = [];
  const code = await main(argv, { out: (s) => lines.push(s), corpus });
  return { code, lines };
}

describe("corpus CLI", () => {
  it("[EXTRACT-024] find prints the Rules line, page, file:line and class", async () => {
    const { code, lines } = await cli("find", "Glowmoth Swarm");
    expect(code).toBe(0);
    expect(lines[0]).toBe(
      "Rules: Fixture Manual › Hazard Appendix › List of Hazards › Glowmoth Swarm",
    );
    expect(lines[1]).toMatch(
      /^p2 \(pdf 3\) fixture-manual\/\S+\.md:\d+ class=mixed$/,
    );
    expect(lines.join("\n")).toContain(`errata: ${ERRATA_ID} [primary]`);
    expect(glowEntry).not.toBe("");
  });
  it("[EXTRACT-024] reserved/mixed/unknown text is preceded by the warning line", async () => {
    // Every class in the fixture corpus is read back from blocks.jsonl: each non-orc block's text follows a warning line.
    const blocks = readBlocks().filter((b) => b.entry === glowEntry);
    const { lines } = await cli("find", "Glowmoth Swarm");
    expect(blocks.filter((b) => b.class !== "orc").map((b) => b.class)).toEqual(
      ["reserved", "mixed"],
    );
    expect(blocks.some((b) => b.class === "orc")).toBe(true);
    for (const b of blocks) {
      const text =
        b.cells === undefined
          ? (b.text ?? "")
          : b.cells.map((r) => r.join(" | ")).join("\n");
      if (text === "") continue;
      const i = lines.findIndex(
        (l, n) => l.startsWith(text.split("\n")[0] ?? "") && n > 1,
      );
      expect(i).toBeGreaterThan(1);
      if (b.class === "orc") expect(lines[i - 1]).not.toBe(WARNING);
      else expect(lines[i - 1]).toBe(WARNING);
    }
  });
  it("[EXTRACT-024] an unknown block shown by id is preceded by the warning line", async () => {
    const sidebar = readBlocks().find((b) => b.kind === "sidebar");
    expect(sidebar?.class).toBe("unknown");
    const { lines } = await cli("show", sidebar?.id ?? "");
    const i = lines.indexOf(WARNING);
    expect(i).toBeGreaterThan(-1);
    expect(lines[i + 1]).toBe(sidebar?.text?.split("\n")[0]);
  });
  it("[EXTRACT-024] show looks an id up with one query", async () => {
    const block = readBlocks().find((b) => b.kind === "sidebar");
    const prepare = vi.spyOn(DatabaseSync.prototype, "prepare");
    try {
      await cli("show", block?.id ?? "");
      const lookups = prepare.mock.calls
        .map((c) => c[0])
        .filter((q) => !q.includes("errata"));
      expect(lookups).toHaveLength(1);
      prepare.mockClear();
      const entry = await cli("show", glowEntry);
      expect(entry.code).toBe(0);
      expect(
        prepare.mock.calls
          .map((c) => c[0])
          .filter((q) =>
            /FROM (entries|blocks)\b[^]*\bWHERE\b[^]*\bid = /.test(q),
          ),
      ).toHaveLength(1);
    } finally {
      prepare.mockRestore();
    }
  });
  it("[EXTRACT-024] grep finds a phrase split across PDF lines", async () => {
    const { code, lines } = await cli("grep", "lamp glows");
    expect(code).toBe(0);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^fixture-manual\/.* p\d+ class=\w+$/);
    expect(lines.join("\n").toLowerCase()).toContain("lamp glows");
  });
  it("[EXTRACT-024] cite prints one Rules line and the page", async () => {
    const { code, lines } = await cli("cite", glowEntry);
    expect(code).toBe(0);
    expect(lines).toEqual([
      "Rules: Fixture Manual › Hazard Appendix › List of Hazards › Glowmoth Swarm",
      "p2",
    ]);
  });
  it("[EXTRACT-024] page lists blocks by printed page", async () => {
    const { code, lines } = await cli("page", "fixture-manual", "2");
    expect(code).toBe(0);
    expect(lines.filter((l) => l.includes(" p2 class="))).not.toHaveLength(0);
    expect((await cli("page", "Fixture Manual", "2")).lines).toEqual(lines);
  });
  it("[EXTRACT-024] errata shows links both ways", async () => {
    const forward = await cli("errata", glowEntry);
    const backward = await cli("errata", ERRATA_ID);
    expect(forward.lines).toEqual([`${ERRATA_ID} -> ${glowEntry} [primary]`]);
    expect(backward.lines).toEqual(forward.lines);
  });
  it("[EXTRACT-024] show of a block prints the errata links of its entry", async () => {
    const block = readBlocks().find(
      (b) => b.entry === glowEntry && b.kind !== "heading",
    );
    const shown = await cli("show", block?.id ?? "");
    expect(shown.lines.at(-1)).toBe(`errata: ${ERRATA_ID} [primary]`);
  });
  it("[EXTRACT-024] a bad --limit exits 1 with a message", async () => {
    const { code, lines } = await cli("grep", "lamp", "--limit", "zero");
    expect(code).toBe(1);
    expect(lines).toEqual(["--limit needs a positive integer"]);
  });
  it("[EXTRACT-024] --json parses", async () => {
    const found = JSON.parse(
      (await cli("find", "Glowmoth Swarm", "--json")).lines.join("\n"),
    ) as {
      id: string;
      class: string;
      blocks: { class: string }[];
      errata: unknown[];
    }[];
    expect(found[0]?.id).toBe(glowEntry);
    expect(found[0]?.errata).toHaveLength(1);
    expect(found[0]).toMatchObject({ class: "mixed" });
    const hits = JSON.parse(
      (await cli("grep", "lamp glows", "--json", "--limit", "1")).lines.join(
        "\n",
      ),
    ) as { id: string; class: string }[];
    expect(hits).toHaveLength(1);
  });
  it("[EXTRACT-024] missing corpus exits 1 with the hint", async () => {
    const lines: string[] = [];
    const code = await main(["find", "x"], {
      out: (s) => lines.push(s),
      corpus: join(root, "nowhere"),
    });
    expect(code).toBe(1);
    expect(lines).toEqual(["corpus not built: run bun run extract"]);
  });
  it("[EXTRACT-027] check-citations prints each problem and exits 1, or exits 0 when every path exists", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sf2e-extract-"));
    try {
      const good = join(dir, "good.md");
      writeFileSync(
        good,
        "Rules: Fixture Manual › Hazard Appendix › List of Hazards › Glowmoth Swarm\n",
      );
      expect(await cli("check-citations", good)).toEqual({
        code: 0,
        lines: ["1 citations ok"],
      });
      const bad = join(dir, "bad.md");
      writeFileSync(
        bad,
        "Rules: Fixture Manual › Hazard Appendix › Glowmoth Swarm\n",
      );
      const { code, lines } = await cli("check-citations", bad);
      expect(code).toBe(1);
      expect(lines).toEqual([
        `${bad}:1 no-path Fixture Manual › Hazard Appendix › Glowmoth Swarm → Fixture Manual › Hazard Appendix › List of Hazards › Glowmoth Swarm`,
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("[EXTRACT-024] an unknown subcommand prints usage and exits 1", async () => {
    const { code, lines } = await cli("frobnicate");
    expect(code).toBe(1);
    expect(lines[0]).toMatch(/^usage: corpus/);
  });
});
