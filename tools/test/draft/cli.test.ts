// SPDX-License-Identifier: Apache-2.0
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { main, TYPES } from "../../draft/cli.ts";
import type { RunFn } from "../../extract/types.ts";
import { tempTree } from "../helpers.ts";
import { printed, rules, traits } from "./helpers-draft.ts";

// Tests here start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

const feat = (name: string, page: string, text = "It glows.") =>
  printed(
    ["Feats", name],
    { entryType: "FEAT", level: "1", page },
    traits("GENERAL"),
    ...rules(text),
  );
const spell = printed(
  ["Spells", "Glow"],
  { entryType: "SPELL", level: "1", actions: ["two-actions"], page: "8" },
  ...rules("Traditions arcane", "It glows."),
);

/** Git that ignores every path. */
const ignoring: RunFn = async () => ({ code: 0, stdout: "", stderr: "" });

async function draft(blocks: unknown[], ...argv: string[]) {
  const cwd = realpathSync(
    tempTree({
      "corpus/test-book/blocks.jsonl": blocks
        .map((b) => `${JSON.stringify(b)}\n`)
        .join(""),
    }),
  );
  const lines: string[] = [];
  const code = await main(
    argv.map((a) => a.replace("CWD", cwd)),
    {
      out: (s) => lines.push(s),
      corpus: join(cwd, "corpus"),
      cwd,
      run: ignoring,
    },
  );
  return { code, lines, cwd };
}

/** A folder with `files` and a book of one feat, and what a run in it needs. */
function treeOf(files: Record<string, string>) {
  const cwd = realpathSync(
    tempTree({
      ...files,
      "corpus/test-book/blocks.jsonl": feat("Glow", "4")
        .map((b) => `${JSON.stringify(b)}\n`)
        .join(""),
    }),
  );
  const lines: string[] = [];
  const io = {
    out: (line: string) => lines.push(line),
    corpus: join(cwd, "corpus"),
    cwd,
    run: ignoring,
  };
  return { cwd, lines, io };
}

describe("draft", () => {
  it("[DATA-045] [DATA-048] [DATA-052] [DATA-056] has a draft for each type", () => {
    expect(TYPES.map(({ name }) => name)).toEqual(
      expect.arrayContaining([
        "feat",
        "spell",
        "trait",
        "condition",
        "class-feature",
        "item",
        "ancestry",
        "heritage",
        "background",
        "deity",
        "philosophy",
        "skill",
        "ritual",
        "action",
        "material",
      ]),
    );
  });

  it("[DATA-045] writes a record for each entry of the type to raw/draft", async () => {
    const { code, lines, cwd } = await draft(
      [...feat("Glow", "4"), ...spell, ...feat("Oil", "5")],
      "test-book",
      "feat",
    );
    const folder = join(cwd, "raw", "draft", "test-book", "feat");
    expect(lines).toEqual([`2 feat records in ${folder}`]);
    expect(code).toBe(0);
    expect(readdirSync(folder).sort()).toEqual([
      "feat.glow.yaml",
      "feat.oil.yaml",
    ]);
    expect(readFileSync(join(folder, "feat.oil.yaml"), "utf8")).toMatch(
      /^id: feat\.oil\nname: Oil\n[^]*\n {2}sourceId: test-book\n/,
    );
  });

  it("[DATA-045] writes below the folder that --out names", async () => {
    const { code, cwd } = await draft(
      feat("Glow", "4"),
      "test-book",
      "feat",
      "--out",
      "CWD/raw/mine",
    );
    expect(code).toBe(0);
    expect(
      existsSync(join(cwd, "raw/mine/test-book/feat/feat.glow.yaml")),
    ).toBe(true);
    expect(existsSync(join(cwd, "raw/draft"))).toBe(false);
  });

  it("[DATA-045] replaces the drafts of an earlier run", async () => {
    const cwd = realpathSync(tempTree({}));
    const run = async (text: string, ...argv: string[]) => {
      const corpus = tempTree({
        "test-book/blocks.jsonl": feat("Glow", "4", text)
          .map((b) => `${JSON.stringify(b)}\n`)
          .join(""),
      });
      const io = { out: () => undefined, corpus, cwd, run: ignoring };
      expect(await main(["test-book", ...argv], io)).toBe(0);
    };
    for (const text of ["It glows.", "It burns."]) {
      await run(text, "feat");
      await run(text, "--ids");
    }
    expect(
      readFileSync(
        join(cwd, "raw/draft/test-book/feat/feat.glow.yaml"),
        "utf8",
      ),
    ).toContain("It burns.");
  });

  it("[DATA-045] removes the drafts of earlier runs of the type and no other file", async () => {
    const kept = {
      "raw/draft/test-book/feat/notes.yaml": "",
      "raw/draft/test-book/feat/feat.old.yaml.orig": "",
      "raw/draft/test-book/feat/spell.old.yaml": "",
      "raw/draft/test-book/feat/feat.old.yaml/kept": "",
      "raw/draft/test-book/spell/spell.old.yaml": "",
      "raw/draft/other-book/feat/feat.old.yaml": "",
      "raw/draft/feat.old.yaml": "",
    };
    const cwd = realpathSync(
      tempTree({
        ...kept,
        "raw/draft/test-book/feat/feat.gone.yaml": "",
        "raw/draft/test-book/feat/feat.oil-2.yaml": "",
        "corpus/test-book/blocks.jsonl": [
          ...feat("Glow", "4"),
          ...feat("Oil", "5", "Wattage 40"),
        ]
          .map((b) => `${JSON.stringify(b)}\n`)
          .join(""),
      }),
    );
    const io = {
      out: () => undefined,
      corpus: join(cwd, "corpus"),
      cwd,
      run: ignoring,
    };
    expect(await main(["test-book", "feat"], io)).toBe(1);
    for (const file of Object.keys(kept))
      expect(existsSync(join(cwd, file)), file).toBe(true);
    expect(readdirSync(join(cwd, "raw/draft/test-book/feat")).sort()).toEqual([
      "feat.glow.yaml",
      "feat.old.yaml",
      "feat.old.yaml.orig",
      "notes.yaml",
      "spell.old.yaml",
    ]);
  });

  it.each([
    ["the type's folder", "raw/draft/test-book/feat", "feat"],
    ["the book's folder", "raw/draft/test-book", "feat"],
    ["the book's folder for the ids", "raw/draft/test-book", "--ids"],
  ])("[DATA-045] refuses %s when it is a link", async (_, link, what) => {
    const { cwd, lines, io } = treeOf({
      "sources/feat.old.yaml": "",
      "sources/feat/feat.old.yaml": "",
    });
    mkdirSync(join(cwd, link, ".."), { recursive: true });
    symlinkSync(join(cwd, "sources"), join(cwd, link));
    expect(await main(["test-book", what], io)).toBe(1);
    expect(lines).toEqual([`${join(cwd, link)} links to another folder`]);
    expect(
      readdirSync(join(cwd, "sources"), {
        encoding: "utf8",
        recursive: true,
      }).sort(),
    ).toEqual(["feat", "feat.old.yaml", "feat/feat.old.yaml"]);
  });

  it("[DATA-045] replaces a link in the place of ids.tsv, not the file it leads to", async () => {
    const { cwd, io } = treeOf({
      "sources/source.yaml": "id: old\n",
      "raw/draft/test-book/notes": "",
    });
    const file = join(cwd, "raw/draft/test-book/ids.tsv");
    symlinkSync(join(cwd, "sources/source.yaml"), file);
    expect(await main(["test-book", "--ids"], io)).toBe(0);
    expect(readFileSync(join(cwd, "sources/source.yaml"), "utf8")).toBe(
      "id: old\n",
    );
    expect(readFileSync(file, "utf8")).toMatch(/^id\tname\t/);
  });

  it.each(["other/sources/raw", "other/Sources/set/raw/draft"])(
    "[DATA-045] refuses the folder %s inside a data root",
    async (folder) => {
      const { cwd, lines, io } = treeOf({ "other/reserved-terms.yaml": "" });
      const out = join(cwd, folder);
      expect(await main(["test-book", "feat", "--out", out], io)).toBe(1);
      expect(lines).toEqual([
        `refusing --out ${out}: ${out} is inside a data root`,
      ]);
      expect(existsSync(out)).toBe(false);
    },
  );

  it.each([
    ["sources without terms", { "other/notes": "" }, "other/sources/raw"],
    ["terms beside raw/", { "other/reserved-terms.yaml": "" }, "other/raw"],
  ])("[DATA-045] writes to a folder with %s", async (_, files, folder) => {
    const { cwd, io } = treeOf(files);
    const out = join(cwd, folder);
    expect(await main(["test-book", "feat", "--out", out], io)).toBe(0);
    expect(readdirSync(join(out, "test-book/feat"))).toEqual([
      "feat.glow.yaml",
    ]);
  });

  it("[DATA-045] refuses an output folder outside raw/", async () => {
    const { code, lines, cwd } = await draft(
      feat("Glow", "4"),
      "test-book",
      "feat",
      "--out",
      "CWD/sources",
    );
    expect(code).toBe(1);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^refusing --out .* has no raw\/ segment$/);
    expect(existsSync(join(cwd, "sources"))).toBe(false);
  });

  it("[DATA-045] writes the other records when one fails, with no text of the book", async () => {
    const { code, lines, cwd } = await draft(
      [...feat("Glow", "4"), ...feat("Oil", "5", "Wattage 40")],
      "test-book",
      "feat",
    );
    const folder = join(cwd, "raw", "draft", "test-book", "feat");
    expect(code).toBe(1);
    expect(lines).toEqual([
      "b/feats/oil@p5: unknown label in b/feats/oil@p5#rules-2",
      `1 feat records in ${folder}, 1 failed`,
    ]);
    expect(readdirSync(folder)).toEqual(["feat.glow.yaml"]);
  });

  it("[DATA-045] lists the ids of every type in ids.tsv", async () => {
    const { code, lines, cwd } = await draft(
      [...feat("Glow", "4"), ...spell],
      "test-book",
      "--ids",
    );
    const file = join(cwd, "raw", "draft", "test-book", "ids.tsv");
    expect(lines).toEqual([`2 ids in ${file}`]);
    expect(code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(
      "id\tname\ttype\tpage\nfeat.glow\tGlow\tfeat\t4\nspell.glow\tGlow\tspell\t8\n",
    );
  });

  it("[DATA-045] leaves an id of two entries out of ids.tsv and fails", async () => {
    const { code, lines, cwd } = await draft(
      [...feat("Glow", "4"), ...feat("Glow", "6"), ...spell],
      "test-book",
      "--ids",
    );
    const file = join(cwd, "raw", "draft", "test-book", "ids.tsv");
    expect(code).toBe(1);
    expect(lines).toEqual([
      "feat.glow: two entries have this id, on pages 4 and 6",
      `1 ids in ${file}, 1 failed`,
    ]);
    expect(readFileSync(file, "utf8")).not.toContain("feat.glow");
  });

  it.each([
    [[]],
    [["test-book"]],
    [["test-book", "lamp"]],
    [["test-book", "feat", "spell"]],
    [["test-book", "feat", "--ids"]],
    [["test-book", "feat", "--out"]],
    [["test-book", "feat", "--force"]],
    [["../test-book", "feat"]],
  ])("[DATA-045] shows its usage for %j", async (argv) => {
    const { code, lines } = await draft([], ...argv);
    expect(code).toBe(2);
    expect(lines[0]).toMatch(/^usage: bun run draft <book> <type>/);
    expect(lines[0]).toMatch(
      /replaces the type's earlier drafts, so copy a draft out before you edit it\./,
    );
  });

  it("[DATA-045] fails on a book that isn't in the corpus", async () => {
    const { code, lines } = await draft([], "other-book", "feat");
    expect(code).toBe(1);
    expect(lines[0]).toMatch(/^other-book isn't in the corpus/);
  });
});
