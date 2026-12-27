// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { runSweep } from "../../reserved-sweep/sweep.ts";
import { writeCorpus } from "./fixture.ts";

// Tests here start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

const HEADER = "# legal  \n#\n";
function setup(
  list: string,
  blocks: Record<string, object[]> = defaultBlocks(),
): { corpus: string; list: string } {
  const dir = mkdtempSync(join(tmpdir(), "sweep-"));
  writeCorpus(join(dir, "corpus"), blocks);
  writeFileSync(join(dir, "l.yaml"), list);
  return { corpus: join(dir, "corpus"), list: join(dir, "l.yaml") };
}
function defaultBlocks(): Record<string, object[]> {
  return {
    bk: [
      { entry: "e1", kind: "heading", text: "WANDERER FEAT 1", page: "5" },
      {
        entry: "e1",
        kind: "rules",
        text: "You are trained in Qorvel. SECRETPROSE",
        page: "5",
      },
    ],
  };
}
const entry = (t: string, v: boolean): string =>
  `- { term: "${t}", allowAsName: ${v} }\n`;

describe("runSweep", () => {
  it("[DATA-032] report lines carry ids only, never corpus text", () => {
    const f = setup(HEADER + entry("Qorvel", false));
    const r = runSweep({ ...f, check: true });
    expect(r.lines).toEqual(["~ Qorvel false->true bk p5 bk:1"]);
    expect(r.lines.join("\n")).not.toContain("SECRETPROSE");
  });
  it("[DATA-032] --check on a list in sweep form exits 0 and leaves the file alone", () => {
    const f = setup(HEADER + entry("Qorvel", true));
    const before = statSync(f.list).mtimeMs;
    expect(runSweep({ ...f, check: true })).toEqual({ code: 0, lines: [] });
    expect(readFileSync(f.list, "utf8")).toBe(HEADER + entry("Qorvel", true));
    expect(statSync(f.list).mtimeMs).toBe(before);
  });
  it("[DATA-032] --check exits 1 when a value would flip, and writes nothing", () => {
    const f = setup(HEADER + entry("Qorvel", false));
    expect(runSweep({ ...f, check: true }).code).toBe(1);
    expect(readFileSync(f.list, "utf8")).toBe(HEADER + entry("Qorvel", false));
  });
  it("[DATA-032] --check exits 1 on a pending Lore lookup", () => {
    const blocks = {
      bk: [
        {
          entry: "e1",
          kind: "heading",
          text: "ZANDRITH SCOUT ITEM 1",
          page: "5",
        },
        {
          entry: "e1",
          kind: "rules",
          text: "You are trained in Zandrith Lore.",
          page: "5",
        },
      ],
    };
    const f = setup(
      HEADER + `- { term: "Zandrith", allowAsName: false, pinned: "x" }\n`,
      blocks,
    );
    const r = runSweep({ ...f, check: true });
    expect(r.code).toBe(1);
    expect(r.lines.some((l) => l.startsWith("? Zandrith"))).toBe(true);
  });
  it("[DATA-032] an order-only difference counts as a change", () => {
    const f = setup(HEADER + entry("Zandrith", true) + entry("Qorvel", true), {
      bk: [
        { entry: "e1", kind: "heading", text: "WANDERER FEAT 1", page: "5" },
        {
          entry: "e1",
          kind: "rules",
          text: "You are trained in Qorvel and Zandrith.",
          page: "5",
        },
      ],
    });
    expect(runSweep({ ...f, check: true })).toEqual({ code: 1, lines: [] });
  });
  it("[DATA-032] write mode rewrites the list and then --check exits 0", () => {
    const f = setup(HEADER + entry("Qorvel", false));
    expect(runSweep({ ...f, check: false }).code).toBe(0);
    expect(readFileSync(f.list, "utf8")).toBe(HEADER + entry("Qorvel", true));
    expect(runSweep({ ...f, check: true }).code).toBe(0);
  });
  it("[DATA-032] a missing manifest is exit 2 with one error line", () => {
    const f = setup(HEADER + entry("Qorvel", true));
    const r = runSweep({
      corpus: join(f.corpus, "nope"),
      list: f.list,
      check: true,
    });
    expect(r.code).toBe(2);
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatch(/^error: /);
  });
  it("[DATA-032] a blocks.jsonl line that is not an object is exit 2 with one error line", () => {
    const f = setup(HEADER + entry("Qorvel", true));
    writeFileSync(join(f.corpus, "bk", "blocks.jsonl"), "null\n");
    const r = runSweep({ ...f, check: true });
    expect(r.code).toBe(2);
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatch(/^error: /);
  });
  it("[DATA-032] a manifest source without an id is exit 2", () => {
    const f = setup(HEADER + entry("Qorvel", true));
    writeFileSync(
      join(f.corpus, "manifest.json"),
      JSON.stringify({ sources: [{}] }),
    );
    expect(runSweep({ ...f, check: true }).code).toBe(2);
  });
  it("[DATA-032] a malformed list is exit 2", () => {
    const f = setup("not: a list\n");
    const r = runSweep({ ...f, check: true });
    expect(r.code).toBe(2);
    expect(r.lines[0]).toMatch(/^error: /);
  });
  it.each([
    ["term", `- { term: "Qorv\u00e9l", allowAsName: true, pinned: "x" }\n`],
    [
      "pinned reason",
      `- { term: "Qorvel", allowAsName: true, pinned: "\u00e9" }\n`,
    ],
  ])(
    "[DATA-032] a %s that is not printable ASCII is exit 2 and leaves the file alone",
    (what, line) => {
      const f = setup(HEADER + line);
      const r = runSweep({ ...f, check: false });
      expect(r.code).toBe(2);
      expect(r.lines).toHaveLength(1);
      expect(r.lines[0]?.startsWith(`error: ${what} `)).toBe(true);
      expect(readFileSync(f.list, "utf8")).toBe(HEADER + line);
    },
  );
  it("[DATA-032] an unknown CLI argument exits 2", () => {
    const r = spawnSync("bun", ["tools/reserved-sweep/sweep.ts", "--bogus"], {
      encoding: "utf8",
      env: {
        PATH: process.env["PATH"] ?? "",
        HOME: process.env["HOME"] ?? "",
        LANG: "C",
      },
    });
    expect(r.status).toBe(2);
  });
  it("[DATA-032] a default corpus that cannot be found is exit 2", () => {
    const cwd = mkdtempSync(join(tmpdir(), "sweep-nogit-"));
    const script = join(
      import.meta.dirname,
      "..",
      "..",
      "reserved-sweep",
      "sweep.ts",
    );
    const r = spawnSync("bun", [script, "--check"], {
      cwd,
      encoding: "utf8",
      env: {
        PATH: process.env["PATH"] ?? "",
        HOME: process.env["HOME"] ?? "",
        LANG: "C",
        GIT_CEILING_DIRECTORIES: tmpdir(),
      },
    });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/^error: /);
  });
});
