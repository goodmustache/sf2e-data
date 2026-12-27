// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  bookFor,
  bookSettingsHash,
  loadConfig,
  settingsFor,
} from "../../extract/config.ts";
import type { BooksConfig, ProfileSettings } from "../../extract/types.ts";

const YAML_PATH = join(
  import.meta.dirname,
  "..",
  "..",
  "extract",
  "books.yaml",
);
const CUP =
  "# Names in this file belong to Paizo Inc. and are used as descriptive references under the Paizo Community Use Policy. They are not covered by the Apache-2.0 grant of tools/LICENSE.";
const SHEET_SIZE = { pages: 20, width: 603, height: 783 };

const tmps: string[] = [];
afterEach(() => {
  for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("books.yaml", () => {
  it("[EXTRACT-006] books.yaml starts with the CUP header comment", () => {
    expect(readFileSync(YAML_PATH, "utf8").split("\n")[0]).toBe(CUP);
  });

  it("[EXTRACT-006] every entry has a 64-hex sha256, unique id and sha", () => {
    const { books, entryTypes } = loadConfig();
    expect(books).toHaveLength(17);
    expect(books.every((b) => /^[0-9a-f]{64}$/.test(b.sha256))).toBe(true);
    expect(new Set(books.map((b) => b.id)).size).toBe(books.length);
    expect(new Set(books.map((b) => b.sha256)).size).toBe(books.length);
    expect(entryTypes).toHaveLength(20);
  });

  it("[EXTRACT-006] an unknown profile is rejected with its path", () => {
    const dir = mkdtempSync(join(tmpdir(), "sf2e-extract-"));
    tmps.push(dir);
    const text = readFileSync(YAML_PATH, "utf8").replace(
      "profile: scenario",
      "profile: bogus",
    );
    const file = join(dir, "books.yaml");
    writeFileSync(file, text);
    expect(() => loadConfig(file)).toThrow(
      /books\.3c7e96b409d8[0-9a-f]{52}\.profile/,
    );
  });
});

describe("books.yaml keys", () => {
  it("[EXTRACT-006] an unknown key in a book entry is reported with its path", () => {
    const dir = mkdtempSync(join(tmpdir(), "sf2e-extract-"));
    tmps.push(dir);
    const file = join(dir, "books.yaml");
    writeFileSync(
      file,
      readFileSync(YAML_PATH, "utf8").replace(
        "id: player-core\n",
        "id: player-core\n    colour: red\n",
      ),
    );
    expect(() => loadConfig(file)).toThrow(/\.colour: expected a known key/);
  });
});

describe("books.yaml skipDirs", () => {
  it("[EXTRACT-006] skipDirs lists folders relative to --pdfs; the Supplement folder is skipped", () => {
    expect(loadConfig().skipDirs).toEqual(["Supplement"]);
  });

  it("[EXTRACT-006] a skipDirs entry that leaves --pdfs or is absolute is rejected", () => {
    for (const bad of ["../Elsewhere", "/abs", "a/../../b", ""]) {
      const dir = mkdtempSync(join(tmpdir(), "sf2e-extract-"));
      tmps.push(dir);
      const file = join(dir, "books.yaml");
      writeFileSync(
        file,
        readFileSync(YAML_PATH, "utf8").replace(
          /^skipDirs:.*$/m,
          `skipDirs: [${JSON.stringify(bad)}]`,
        ),
      );
      expect(() => loadConfig(file)).toThrow(/skipDirs\[0\]/);
    }
  });
});

describe("bookFor", () => {
  it("[EXTRACT-005] a file name with no Latin letters gets a book-<sha> id", () => {
    const sha = "ab".repeat(32);
    for (const f of ["スターファインダー.pdf", "Кодекс.pdf", "###.pdf"])
      expect(bookFor(loadConfig(), sha, f, SHEET_SIZE).id).toBe(
        "book-abababababab",
      );
  });

  const config = loadConfig();

  it("[EXTRACT-005] an unregistered Society file gets a slug id, kind scenario and profile scenario", () => {
    const e = bookFor(
      config,
      "0".repeat(64),
      "Starfinder Society/Starfinder Society Scenario #1-09_ X's Café.pdf",
      SHEET_SIZE,
    );
    expect(e).toMatchObject({
      id: "starfinder-society-scenario-1-09-x-s-cafe",
      kind: "scenario",
      profile: "scenario",
      unregistered: true,
    });
  });

  it("[EXTRACT-005] a 4-page file under Starfinder Society/ is a scenario, not a sheet", () => {
    const e = bookFor(
      config,
      "6".repeat(64),
      "Starfinder Society/Starfinder Society Quest #1.pdf",
      { pages: 4, width: 612, height: 792 },
    );
    expect(e).toMatchObject({ kind: "scenario", profile: "scenario" });
  });

  it("[EXTRACT-005] a scenario-named file is a scenario when --pdfs is the Society folder itself", () => {
    const e = bookFor(
      config,
      "7".repeat(64),
      "Starfinder Society Scenario #1-09_ New.pdf",
      { pages: 4, width: 612, height: 792 },
      "/lib/Starfinder PDFs/Starfinder Society/Starfinder Society Scenario #1-09_ New.pdf",
    );
    expect(e).toMatchObject({ kind: "scenario", profile: "scenario" });
    expect(
      bookFor(
        config,
        "8".repeat(64),
        "Starfinder Society Scenario #1-10.pdf",
        SHEET_SIZE,
      ),
    ).toMatchObject({ kind: "scenario", profile: "scenario" });
  });

  it("[EXTRACT-005] a file whose real absolute path has a Starfinder Society segment is a scenario", () => {
    const e = bookFor(
      config,
      "9".repeat(64),
      "Odd Name.pdf",
      SHEET_SIZE,
      "/lib/Starfinder Society/Odd Name.pdf",
    );
    expect(e).toMatchObject({ kind: "scenario", profile: "scenario" });
    expect(
      bookFor(
        config,
        "a".repeat(64),
        "Odd Name.pdf",
        SHEET_SIZE,
        "/lib/Starfinder Society Extras/Odd Name.pdf",
      ),
    ).toMatchObject({ kind: "core", profile: "tagged" });
  });

  it("[EXTRACT-005] an unregistered 1-page or oversized PDF gets profile sheet", () => {
    expect(
      bookFor(config, "1".repeat(64), "Supplement/Some Sheet.pdf", {
        pages: 1,
        width: 612,
        height: 792,
      }),
    ).toMatchObject({ kind: "supplement", profile: "sheet" });
    expect(
      bookFor(config, "2".repeat(64), "Big Map.pdf", {
        pages: 9,
        width: 2232,
        height: 1487,
      }).profile,
    ).toBe("sheet");
  });

  it('[EXTRACT-005] an unregistered 2-page "… - Errata (2027-01-01).pdf" gets kind errata and profile web, not sheet', () => {
    const e = bookFor(
      config,
      "3".repeat(64),
      "Starfinder Gizmo - Errata (2027-01-01).pdf",
      { pages: 2, width: 612, height: 792 },
    );
    expect(e).toMatchObject({
      kind: "errata",
      profile: "web",
      id: "starfinder-gizmo-errata-2027-01-01",
    });
    expect(e.errataFor).toContain("player-core");
    expect(e.errataFor).not.toContain("sfs-1-01");
  });

  it('[EXTRACT-005] "… Errata - Paizo Blog (…).pdf" gets kind blog', () => {
    const e = bookFor(
      config,
      "4".repeat(64),
      "Starfinder Spring Errata - Paizo Blog (2027-04-01).pdf",
      { pages: 2, width: 612, height: 792 },
    );
    expect(e).toMatchObject({ kind: "blog", profile: "web" });
  });

  it("[EXTRACT-005] a ' - PZO…' suffix is not part of the id and a registered sha wins", () => {
    expect(
      bookFor(config, "5".repeat(64), "Starfinder Foo Core - PZO99999E.pdf", {
        pages: 100,
        width: 603,
        height: 783,
      }),
    ).toMatchObject({
      id: "starfinder-foo-core",
      kind: "core",
      profile: "tagged",
    });
    const reg = config.books[0];
    expect(bookFor(config, reg?.sha256 ?? "", "whatever.pdf", SHEET_SIZE)).toBe(
      reg,
    );
  });
});

describe("settings", () => {
  const base = loadConfig();

  it("[EXTRACT-006] [EXTRACT-007] books.yaml registers prose fonts for Tech Core only", () => {
    const config = loadConfig(YAML_PATH);
    const fonts = Object.fromEntries(
      config.books
        .filter((b) => settingsFor(config, b).proseFonts !== undefined)
        .map((b) => [b.id, settingsFor(config, b).proseFonts]),
    );
    expect(fonts).toEqual({
      "tech-core": ["GoodOT"],
    });
  });
  it("[EXTRACT-006] settingsFor deep-merges bands and glyphMap", () => {
    const config: BooksConfig = structuredClone(base);
    const profile = config.profiles.tagged;
    const entry = {
      sha256: "a".repeat(64),
      id: "x",
      title: "X",
      kind: "core" as const,
      profile: "tagged" as const,
      settings: {
        glyphMap: { "U+E101": "two-actions" },
        bands: { footerY: 0.1 } as ProfileSettings["bands"],
      },
    };
    const s = settingsFor(config, entry);
    expect(s.glyphMap).toEqual({
      ...profile.glyphMap,
      "U+E101": "two-actions",
    });
    expect(s.bands).toEqual({ ...profile.bands, footerY: 0.1 });
  });

  it("[EXTRACT-004] the settings hash changes when the book's profile bands change and not when another profile's do", () => {
    const entry = base.books.find((b) => b.id === "player-core");
    if (entry === undefined) throw new Error("player-core missing");
    const h0 = bookSettingsHash(base, entry);
    const other = structuredClone(base);
    other.profiles.web.bands.footerY = 0.5;
    expect(bookSettingsHash(other, entry)).toBe(h0);
    const own = structuredClone(base);
    own.profiles.tagged.bands.footerY = 0.5;
    expect(bookSettingsHash(own, entry)).not.toBe(h0);
    const types = structuredClone(base);
    types.entryTypes.push("NEW");
    expect(bookSettingsHash(types, entry)).not.toBe(h0);
  });
});

describe("outline corrections", () => {
  const load = (outline: string): BooksConfig => {
    const dir = mkdtempSync(join(tmpdir(), "sf2e-extract-"));
    tmps.push(dir);
    const file = join(dir, "books.yaml");
    const text = readFileSync(YAML_PATH, "utf8");
    const at = "    id: player-core\n";
    expect(text.split(at)).toHaveLength(2);
    writeFileSync(
      file,
      text.replace(at, () => `${at}    outline: ${outline}\n`),
    );
    return loadConfig(file);
  };
  const player = (config: BooksConfig) => {
    const entry = config.books.find((b) => b.id === "player-core");
    if (entry === undefined) throw new Error("player-core missing");
    return entry;
  };

  it("[EXTRACT-006] a book's outline corrections are read", () => {
    const config = load(
      "[{ title: Lamp, pdfPage: 3, as: Lantern }, { title: Wick, pdfPage: 4, under: { title: Lamp, pdfPage: 3 } }]",
    );
    expect(player(config).outline).toEqual([
      { title: "Lamp", pdfPage: 3, as: "Lantern" },
      { title: "Wick", pdfPage: 4, under: { title: "Lamp", pdfPage: 3 } },
    ]);
  });
  it.each([
    ["{ title: Lamp }", /outline: expected a list/],
    ["[{ pdfPage: 3, as: X }]", /outline\[0\]\.title: /],
    ["[{ title: Lamp, as: X }]", /outline\[0\]\.pdfPage: /],
    ["[{ title: Lamp, pdfPage: 3, as: 7 }]", /outline\[0\]\.as: /],
    ["[{ title: Lamp, pdfPage: 3 }]", /outline\[0\]: expected .*as.*under/],
    ["[{ title: Lamp, pdfPage: 3, to: X }]", /outline\[0\]\.to: /],
    [
      "[{ title: Lamp, pdfPage: 3, under: { title: Wick } }]",
      /outline\[0\]\.under\.pdfPage: /,
    ],
    [
      "[{ title: Lamp, pdfPage: 3, under: { title: Wick, pdfPage: 4, as: X } }]",
      /outline\[0\]\.under\.as: /,
    ],
  ])(
    "[EXTRACT-006] the bad outline entry %s is reported by its path",
    (yaml, error) => {
      expect(() => load(yaml)).toThrow(error);
    },
  );
  it("[EXTRACT-004] the settings hash changes with an outline correction", () => {
    const hash = (outline: string): string => {
      const config = load(outline);
      return bookSettingsHash(config, player(config));
    };
    const one = hash("[{ title: Lamp, pdfPage: 3, as: Lantern }]");
    const base = loadConfig();
    expect(one).not.toBe(bookSettingsHash(base, player(base)));
    expect(hash("[{ title: Lamp, pdfPage: 3, as: Torch }]")).not.toBe(one);
  });
});
