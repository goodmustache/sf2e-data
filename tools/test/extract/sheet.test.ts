// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { iconRunFlag, sheetUnits } from "../../extract/profiles/sheet.ts";
import type {
  BookEntry,
  OutlineNode,
  ProfileSettings,
  RawDoc,
  RawPage,
  RunFn,
  TextItem,
  Unit,
} from "../../extract/types.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const settings: ProfileSettings = {
  bands: { sideTabX: 1, headerY: 1, chapterTabY: 1, footerY: 0 },
  glyphMap: {},
};

function mk(run?: RunFn): {
  pdfPath: string;
  imgDir: string;
  tessdata: string;
  run: RunFn;
  settings: ProfileSettings;
  calls: string[][];
} {
  const imgDir = mkdtempSync(join(tmpdir(), "sf2e-extract-"));
  dirs.push(imgDir);
  const calls: string[][] = [];
  const r: RunFn =
    run ??
    ((cmd, argv) => {
      calls.push([cmd, ...argv]);
      return Promise.resolve({ code: 0, stdout: "", stderr: "" });
    });
  return {
    pdfPath: "/tmp/a b/Map #1.pdf",
    imgDir,
    tessdata: "/t",
    run: r,
    settings,
    calls,
  };
}
function item(str: string, x: number, y: number, w = 30): TextItem {
  return { str, x, y, w, h: 10, font: "Body", size: 10, hasEOL: false };
}
function page(
  n: number,
  items: TextItem[],
  width = 612,
  height = 792,
): RawPage {
  return { pdfPage: n, width, height, items };
}
function doc(pages: RawPage[], outline: OutlineNode[] = []): RawDoc {
  return { file: "x.pdf", sha256: "x", pdfPages: pages.length, outline, pages };
}
const entry = (
  profile: BookEntry["profile"],
  o: Partial<BookEntry> = {},
): BookEntry => ({
  sha256: "x",
  id: "b",
  title: "B",
  kind: "supplement",
  profile,
  ...o,
});

describe("sheetUnits", () => {
  it("[EXTRACT-019] doubled labels collapse", async () => {
    const d = doc([
      page(1, [
        item("LampLamp", 10, 10),
        item("Door", 50, 50),
        item("Door", 50, 50),
        item("Door", 200, 50),
        item("Door Door", 5, 5),
      ]),
    ]);
    const c = mk();
    const { units, images } = await sheetUnits(d, entry("map"), c);
    expect(units.map((u) => u.text)).toEqual([
      "Door",
      "Door",
      "Lamp",
      "Door Door",
    ]);
    expect(units.every((u) => u.role === "MapLabel" && u.pdfPage === 1)).toBe(
      true,
    );
    expect(images).toHaveLength(1);
    expect(images[0]?.startsWith(c.imgDir)).toBe(true);
    expect(c.calls).toHaveLength(1);
    expect(c.calls[0]?.[0]).toBe("pdftoppm");
  });
  it("[EXTRACT-019] short numeric doubles stay, letter doubles collapse", async () => {
    const d = doc([
      page(1, [
        item("11", 1, 1),
        item("1010", 100, 100),
        item("22", 200, 200),
        item("ABAB", 300, 300),
        item("LampLamp", 400, 400),
      ]),
    ]);
    const { units } = await sheetUnits(d, entry("map"), mk());
    expect(units.map((u) => u.text)).toEqual([
      "Lamp",
      "AB",
      "22",
      "1010",
      "11",
    ]);
  });
  it("[EXTRACT-019] runs on one line join into one label, far runs stay apart", async () => {
    const d = doc([
      page(1, [
        item("Bay", 45, 101, 20),
        item("Cargo", 10, 100, 30),
        item("Vent", 300, 100, 25),
        item("Below", 10, 60, 30),
      ]),
    ]);
    const { units } = await sheetUnits(d, entry("map"), mk());
    expect(units.map((u) => u.text)).toEqual(["Cargo Bay", "Vent", "Below"]);
  });
  it("[EXTRACT-009] touching items concatenate and overprinted copies drop", async () => {
    const d = doc([
      page(1, [
        item("Car", 10, 100, 15),
        item("go", 25, 100, 12),
        item("Door", 100.4, 50),
        item("Door", 100.7, 50),
      ]),
    ]);
    const { units } = await sheetUnits(d, entry("map"), mk());
    expect(units.map((u) => u.text)).toEqual(["Cargo", "Door"]);
  });
  it("[EXTRACT-019] map page chosen by outline Map: mark and by size", async () => {
    const small = (n: number): RawPage => page(n, [item(`t${n}`, 1, 1)]);
    const d = doc(
      [
        small(1),
        small(2),
        small(3),
        page(4, [item("Big", 1, 1)], 1224, 1584),
        small(5),
      ],
      [
        {
          title: "Chapter 1: A",
          pdfPage: 1,
          children: [
            { title: "Map: Hall", pdfPage: 2, children: [] },
            { title: "Chart: Fuel", pdfPage: 3, children: [] },
          ],
        },
      ],
    );
    const c = mk();
    const { units } = await sheetUnits(d, entry("tagged"), c);
    expect(units.map((u) => u.pdfPage)).toEqual([2, 3, 4]);
  });
  it("[EXTRACT-019] books.yaml page lists choose pages", async () => {
    const d = doc([
      page(1, [item("a", 1, 1)]),
      page(2, [item("b", 1, 1)]),
      page(3, [item("c", 1, 1)]),
    ]);
    const { units } = await sheetUnits(
      d,
      entry("tagged", { mapPages: [1], sheetPages: [3] }),
      mk(),
    );
    expect(units.map((u) => u.pdfPage)).toEqual([1, 3]);
  });
  it("[EXTRACT-026] missing pdftoppm flags image-unavailable and keeps labels", async () => {
    const d = doc([page(1, [item("Door", 1, 1)])]);
    const c = mk(() =>
      Promise.resolve({ code: 127, stdout: "", stderr: "not found" }),
    );
    const { units, images } = await sheetUnits(d, entry("sheet"), c);
    expect(images).toEqual([]);
    expect(units.map((u) => u.text)).toEqual(["Door"]);
    expect(units[0]?.needsReview).toEqual(["image-unavailable"]);
  });
});

const u = (text: string): Unit => ({
  pdfPage: 1,
  role: "P",
  structPath: [],
  text,
  font: "Body",
  size: 10,
  bbox: [0, 0, 1, 1],
});
describe("iconRunFlag", () => {
  it("[EXTRACT-009] two icons in a row flagged", () => {
    const out = iconRunFlag([
      u("Strike [one-action][two-actions] twice"),
      u("Strike [one-action] then [reaction]"),
      { ...u("Stride [one-action] [one-action]"), needsReview: ["x"] },
      u("Odd [x][one-action][two-actions]"),
    ]);
    expect(out[0]?.needsReview).toEqual(["icon-run"]);
    expect(out[1]?.needsReview).toBeUndefined();
    expect(out[2]?.needsReview).toEqual(["x", "icon-run"]);
    expect(out[3]?.needsReview).toEqual(["icon-run"]);
  });
});
