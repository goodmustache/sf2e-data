// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import {
  bookFor,
  bookSettingsHash,
  entriesHash,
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
    expect(books).toHaveLength(18);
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

  it("[EXTRACT-006] a profile has no setting for the font of a box's title", () => {
    const dir = mkdtempSync(join(tmpdir(), "sf2e-extract-"));
    tmps.push(dir);
    const file = join(dir, "books.yaml");
    writeFileSync(
      file,
      readFileSync(YAML_PATH, "utf8").replace(
        "\n  tagged:\n",
        "\n  tagged:\n    sidebarTitleFont: FixtureSidebar\n",
      ),
    );
    expect(() => loadConfig(file)).toThrow(
      /profiles\.tagged\.sidebarTitleFont: expected a known key/,
    );
  });
});

describe("books.yaml notReserved", () => {
  it("[EXTRACT-020] GM Core releases its planar rules inside the reserved chapter", () => {
    const book = loadConfig().books.find((b) => b.id === "gm-core");
    expect(book?.notReserved).toEqual([
      ["The Pact Worlds", "The Planes", "Planar Traits"],
      [
        "The Pact Worlds",
        "The Planes",
        "Planar Stat Blocks",
        "Inner Sphere Planes",
        "Plane of Air Plane",
        "Enhanced and Impeded Magic",
      ],
    ]);
  });

  it("[EXTRACT-006] a notReserved path that is not a list of names is reported with its path", () => {
    const dir = mkdtempSync(join(tmpdir(), "sf2e-extract-"));
    tmps.push(dir);
    const file = join(dir, "books.yaml");
    writeFileSync(
      file,
      readFileSync(YAML_PATH, "utf8").replace(
        "id: player-core\n",
        "id: player-core\n    notReserved: [Chapter]\n",
      ),
    );
    expect(() => loadConfig(file)).toThrow(/\.notReserved\[0\]: expected/);
  });
});

describe("books.yaml entries", () => {
  const bookId = "pathfinder-player-core";
  /** books.yaml with the first listed entry of the excerpt book changed. */
  const changed = (
    change: (
      first: Record<string, unknown>,
      book: Record<string, unknown>,
      books: Record<string, unknown>[],
    ) => void,
  ): (() => BooksConfig) => {
    const dir = mkdtempSync(join(tmpdir(), "sf2e-extract-"));
    tmps.push(dir);
    const doc = parse(readFileSync(YAML_PATH, "utf8")) as {
      books: Record<string, Record<string, unknown>>;
    };
    const books = Object.values(doc.books);
    const book = books.find((b) => b["id"] === bookId);
    if (book === undefined) throw new Error("no excerpt book");
    const entries = book["entries"] as Record<string, unknown>[];
    change(entries[0] ?? {}, book, books);
    const file = join(dir, "books.yaml");
    writeFileSync(file, stringify(doc));
    return () => loadConfig(file);
  };

  it("[EXTRACT-045] the Pathfinder Player Core lists its entries, each named by a registered book", () => {
    const { books } = loadConfig();
    const book = books.find((b) => b.id === bookId);
    expect(book?.title).toBe("Pathfinder Player Core");
    expect(book?.profile).toBe("excerpt");
    expect(
      book?.entries?.map((e) => `${e.heading} ${e.type} ${e.level}`).sort(),
    ).toEqual([
      "Blessed Boundary SPELL 6",
      "Divine Decree SPELL 7",
      "Forager FEAT 1",
      "Ghostly Weapon SPELL 3",
      "Goblin Pox SPELL 1",
      "Tangling Creepers SPELL 6",
      "Unfathomable Song SPELL 9",
      "Wrathful Storm SPELL 9",
    ]);
    expect(books.filter((b) => b.entries !== undefined)).toEqual([book]);
  });

  it("[EXTRACT-045] an unchanged copy of the file loads", () => {
    expect(changed(() => undefined)().books).toEqual(loadConfig().books);
  });

  it.each<[string, Record<string, unknown>, RegExp]>([
    ["an unknown key", { note: "x" }, /entries\[0\]\.note: .*known key/],
    ["no heading", { heading: undefined }, /entries\[0\]\.heading/],
    ["an unknown type", { type: "SONG" }, /entries\[0\]\.type/],
    ["a level that is not text", { level: 1 }, /entries\[0\]\.level/],
    ["no pages", { pdfPages: [] }, /entries\[0\]\.pdfPages/],
    ["pages with a gap", { pdfPages: [4, 6] }, /entries\[0\]\.pdfPages/],
    ["pages out of order", { pdfPages: [5, 4] }, /entries\[0\]\.pdfPages/],
    ["page 0", { pdfPages: [0] }, /entries\[0\]\.pdfPages/],
    ["half a page", { pdfPages: [1.5] }, /entries\[0\]\.pdfPages/],
    ["no level above it", { under: [] }, /entries\[0\]\.under/],
    ["no block count", { blocks: undefined }, /entries\[0\]\.blocks:/],
    ["no blocks", { blocks: 0 }, /entries\[0\]\.blocks:/],
    ["half a block", { blocks: 1.5 }, /entries\[0\]\.blocks:/],
    ["no hash", { blocksSha: undefined }, /entries\[0\]\.blocksSha:/],
    ["a short hash", { blocksSha: "ab12" }, /entries\[0\]\.blocksSha:/],
    ["no naming book", { namedIn: [] }, /entries\[0\]\.namedIn/],
    [
      "a naming book that is not registered",
      { namedIn: [{ book: "lost-tome", page: "1" }] },
      /entries\[0\]\.namedIn\[0\]\.book/,
    ],
    [
      "the book itself as naming book",
      { namedIn: [{ book: bookId, page: "1" }] },
      /entries\[0\]\.namedIn\[0\]\.book/,
    ],
    [
      "an errata document that is not registered",
      { namedIn: [{ book: "player-core", page: "1", errata: "lost-tome" }] },
      /entries\[0\]\.namedIn\[0\]\.errata/,
    ],
  ])("[EXTRACT-045] an entry with %s is rejected", (_, over, message) => {
    expect(
      changed((first) => {
        Object.assign(first, over);
        for (const k of Object.keys(first))
          if (first[k] === undefined) delete first[k];
      }),
    ).toThrow(message);
  });

  it("[EXTRACT-045] a repeated heading is rejected", () => {
    expect(
      changed((first, book) => {
        (book["entries"] as unknown[]).push({
          ...first,
          heading: (first["heading"] as string).toLowerCase(),
        });
      }),
    ).toThrow(/entries\[8\]\.heading: .*repeats/);
  });

  it("[EXTRACT-045] entries go with the excerpt profile and with no other", () => {
    expect(
      changed((_, book) => {
        delete book["entries"];
      }),
    ).toThrow(/\.entries/);
    expect(
      changed((_, book) => {
        book["profile"] = "tagged";
      }),
    ).toThrow(/\.entries/);
  });

  const names = {
    kind: "language",
    page: "7",
    names: ["Oldtongue", "Reedspeak"],
    namedIn: [{ book: "player-core", page: "51" }],
  };
  const withNames = (value: unknown): (() => BooksConfig) =>
    changed((_, book) => {
      book["names"] = value;
    });

  it("[EXTRACT-045] an excerpt book lists names read by hand", () => {
    const list = [
      names,
      {
        ...names,
        page: "8",
        names: ["Hillcant"],
        namedIn: [
          { book: "galaxy-guide", page: "3", errata: "player-core-errata" },
        ],
      },
    ];
    const { books } = withNames(list)();
    expect(books.find((b) => b.id === bookId)?.names).toEqual(list);
  });

  it("[EXTRACT-045] the Pathfinder Player Core lists the nine regional languages of p. 34", () => {
    const { books } = loadConfig();
    const book = books.find((b) => b.id === bookId);
    expect(book?.names?.map((n) => [n.kind, n.page, n.namedIn])).toEqual([
      ["language", "34", [{ book: "player-core", page: "51" }]],
    ]);
    expect(new Set(book?.names?.[0]?.names).size).toBe(9);
    expect(books.filter((b) => b.names !== undefined)).toEqual([book]);
  });

  it.each([
    ["an unknown key", { note: "x" }, /names\[0\]\.note: .*known key/],
    ["no kind", { kind: undefined }, /names\[0\]\.kind/],
    ["another kind", { kind: "deity" }, /names\[0\]\.kind/],
    ["no page", { page: undefined }, /names\[0\]\.page/],
    ["no names", { names: undefined }, /names\[0\]\.names/],
    [
      "an empty list of names",
      { names: [] },
      /names\[0\]\.names: .*at least one name/,
    ],
    ["a name that is not text", { names: [7] }, /names\[0\]\.names\[0\]/],
    ["no naming list", { namedIn: undefined }, /names\[0\]\.namedIn/],
    [
      "no naming book",
      { namedIn: [] },
      /names\[0\]\.namedIn: .*at least one book/,
    ],
    [
      "an unknown key in namedIn",
      { namedIn: [{ book: "player-core", page: "1", note: "x" }] },
      /names\[0\]\.namedIn\[0\]\.note/,
    ],
    [
      "a naming book that isn't registered",
      { namedIn: [{ book: "no-such-book", page: "1" }] },
      /names\[0\]\.namedIn\[0\]\.book/,
    ],
    [
      "an excerpt book as the naming book",
      { namedIn: [{ book: bookId, page: "1" }] },
      /names\[0\]\.namedIn\[0\]\.book/,
    ],
    [
      "errata that aren't registered",
      { namedIn: [{ book: "player-core", page: "1", errata: "no-such" }] },
      /names\[0\]\.namedIn\[0\]\.errata/,
    ],
  ])(
    "[EXTRACT-045] an item of names with %s is rejected",
    (_, over, message) => {
      const item = Object.fromEntries(
        Object.entries({ ...names, ...over }).filter(
          ([, v]) => v !== undefined,
        ),
      );
      expect(withNames([item])).toThrow(message);
    },
  );

  it("[EXTRACT-045] an empty list of names and names on a book of another profile are rejected", () => {
    expect(withNames([])).toThrow(/\.names: .*at least one item/);
    expect(
      changed((_, _book, books) => {
        const other = books.find((b) => b["id"] === "player-core");
        if (other === undefined) throw new Error("player-core missing");
        other["names"] = [names];
      }),
    ).toThrow(/\.names: .*unless the profile is excerpt/);
  });

  it("[EXTRACT-045] names change neither the hash of the entries nor the settings hash", () => {
    const hashes = (config: BooksConfig): string[] => {
      const book = config.books.find((b) => b.id === bookId);
      if (book?.entries === undefined) throw new Error("no excerpt book");
      return [entriesHash(book.entries), bookSettingsHash(config, book)];
    };
    const without = hashes(
      changed((_, book) => {
        delete book["names"];
      })(),
    );
    expect(hashes(withNames([names])())).toEqual(without);
    expect(hashes(loadConfig())).toEqual(without);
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
  it("[EXTRACT-006] settingsFor deep-merges bands", () => {
    const config: BooksConfig = structuredClone(base);
    const profile = config.profiles.tagged;
    const entry = {
      sha256: "a".repeat(64),
      id: "x",
      title: "X",
      kind: "core" as const,
      profile: "tagged" as const,
      settings: {
        bands: { footerY: 0.1 } as ProfileSettings["bands"],
      },
    };
    const s = settingsFor(config, entry);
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
