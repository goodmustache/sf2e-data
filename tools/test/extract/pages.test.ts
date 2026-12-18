// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it } from "vitest";
import { dropGeometry } from "../../extract/geometry.ts";
import { pageMap, printedToPdf } from "../../extract/pages.ts";
import { readPdf } from "../../extract/pdf/reader.ts";
import type {
  BookEntry,
  ProfileSettings,
  RawDoc,
} from "../../extract/types.ts";
import { cleanupFixtures, taggedBook, writeFixture } from "../pdf-fixture.ts";

afterEach(cleanupFixtures);

const entry = (kind: BookEntry["kind"]): BookEntry => ({
  sha256: "x",
  id: "b",
  title: "B",
  kind,
  profile: "tagged",
});
const doc = (pageLabels?: (string | null)[], pdfPages = 3): RawDoc => ({
  file: "f",
  sha256: "x",
  pdfPages,
  pageLabels,
  outline: [],
  pages: [],
});

describe("page map", () => {
  it("[EXTRACT-015] labels win and mismatching footers are listed", () => {
    const m = pageMap(doc([null, "1", "2"]), entry("core"), [
      undefined,
      "1",
      "7",
    ]);
    expect(m).toEqual({
      printed: [null, "1", "2"],
      source: "labels",
      mismatches: [3],
    });
  });
  it("[EXTRACT-015] footer used when no labels", () => {
    const m = pageMap(doc(undefined), entry("core"), ["i", undefined, "3"]);
    expect(m).toEqual({
      printed: ["i", "1", "3"],
      source: "footer",
      mismatches: [1, 3],
    });
    expect(
      pageMap(doc([null, null, null]), entry("core"), [
        undefined,
        undefined,
        undefined,
      ]).source,
    ).toBe("none");
  });
  it("[EXTRACT-015] per-kind offsets fill pages with neither label nor footer", () => {
    expect(
      pageMap(doc(undefined), entry("core"), [undefined, undefined, undefined])
        .printed,
    ).toEqual([null, "1", "2"]);
    expect(
      pageMap(doc(undefined), entry("scenario"), [
        undefined,
        undefined,
        undefined,
      ]).printed,
    ).toEqual(["1", "2", "3"]);
    expect(
      pageMap(doc(undefined), entry("supplement"), [undefined, "5", undefined])
        .printed,
    ).toEqual([null, "5", "2"]);
    expect(
      pageMap(doc([null, "1", null]), entry("core"), [
        undefined,
        undefined,
        "9",
      ]).printed,
    ).toEqual([null, "1", "9"]);
    expect(
      pageMap(doc([null, "1", null]), entry("core"), [
        undefined,
        undefined,
        undefined,
      ]).printed,
    ).toEqual([null, "1", null]);
  });
  it("[EXTRACT-015] footer pages off the kind offset are mismatches", () => {
    expect(
      pageMap(doc(undefined), entry("scenario"), ["1", "2", "4"]).mismatches,
    ).toEqual([3]);
    expect(
      pageMap(doc(undefined), entry("core"), [undefined, "1", "2"]).mismatches,
    ).toEqual([]);
  });
  it("[EXTRACT-015] web kinds have no printed pages", () => {
    for (const k of ["errata", "faq", "blog"] as const) {
      expect(pageMap(doc(["1", "2", "3"]), entry(k), ["1", "2", "3"])).toEqual({
        printed: [null, null, null],
        source: "none",
        mismatches: [],
      });
    }
  });
  it("[EXTRACT-015] printedToPdf maps repeated labels to every PDF page", () => {
    expect(
      printedToPdf(
        { printed: ["a", "b", "a"], source: "labels", mismatches: [] },
        "a",
      ),
    ).toEqual([1, 3]);
    expect(
      printedToPdf({ printed: ["a"], source: "labels", mismatches: [] }, "z"),
    ).toEqual([]);
  });
  it('[EXTRACT-015] fixture: printedToPdf maps "1" to 2, footer 4 read on p5, labels win', async () => {
    const raw = await readPdf(writeFixture(taggedBook()));
    const settings: ProfileSettings = {
      bands: {
        sideTabX: 0.89,
        headerY: 0.95785,
        chapterTabY: 0.94508,
        footerY: 0.05109,
      },
      footerFont: "Courier",
      glyphMap: {},
    };
    const footers = raw.pages.map(
      (p) => dropGeometry(p, settings, { map: false }).footer,
    );
    expect(footers.slice(1, 5)).toEqual(["1", "2", "3", "4"]);
    const m = pageMap(raw, entry("core"), footers);
    expect(m.source).toBe("labels");
    expect(m.printed.slice(0, 5)).toEqual([null, "1", "2", "3", "4"]);
    expect(m.mismatches).toEqual([]);
    expect(printedToPdf(m, "1")).toEqual([2]);
  });
});
