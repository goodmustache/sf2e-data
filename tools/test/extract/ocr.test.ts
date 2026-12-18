// SPDX-License-Identifier: Apache-2.0
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { renderPage } from "../../extract/images.ts";
import { ocrPage } from "../../extract/ocr.ts";
import { ocrPages } from "../../extract/profiles/scenario.ts";
import type { BookEntry, RawDoc, RawPage, RunFn } from "../../extract/types.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

type Call = { cmd: string; argv: string[] };
function stub(
  result: (
    cmd: string,
    argv: string[],
  ) => { code: number; stdout: string; stderr: string },
): { run: RunFn; calls: Call[] } {
  const calls: Call[] = [];
  const run: RunFn = (cmd, argv) => {
    calls.push({ cmd, argv });
    return Promise.resolve(result(cmd, argv));
  };
  return { run, calls };
}
const ok = { code: 0, stdout: "", stderr: "" };

function page(n: number, items: RawPage["items"] = []): RawPage {
  return { pdfPage: n, width: 612, height: 792, items };
}
const entry: BookEntry = {
  sha256: "x",
  id: "sc",
  title: "Sc",
  kind: "scenario",
  profile: "scenario",
};

describe("renderPage", () => {
  it("[EXTRACT-026] renderPage passes the PDF path as one argv element", async () => {
    const { run, calls } = stub(() => ok);
    const pdf = "/tmp/a b/#1-01_ X's.pdf";
    const good = await renderPage(pdf, 7, "/tmp/img dir/p7.png", run);
    expect(good).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.cmd).toBe("pdftoppm");
    expect(calls[0]?.argv).toEqual([
      "-r",
      "150",
      "-png",
      "-f",
      "7",
      "-l",
      "7",
      "-singlefile",
      pdf,
      "/tmp/img dir/p7",
    ]);
  });
  it("[EXTRACT-026] renderPage creates the output folder first", async () => {
    const root = mkdtempSync(join(tmpdir(), "sf2e-extract-"));
    dirs.push(root);
    const out = join(root, "new", "img", "p1.png");
    const { run } = stub(() =>
      existsSync(join(root, "new", "img"))
        ? ok
        : { code: 9, stdout: "", stderr: "no dir" },
    );
    expect(await renderPage("/x.pdf", 1, out, run)).toBe(true);
  });
  it("[EXTRACT-026] renderPage returns false when the folder cannot be created", async () => {
    const root = mkdtempSync(join(tmpdir(), "sf2e-extract-"));
    dirs.push(root);
    writeFileSync(join(root, "file"), "x");
    const { run, calls } = stub(() => ok);
    expect(
      await renderPage("/x.pdf", 1, join(root, "file", "img", "p1.png"), run),
    ).toBe(false);
    expect(calls).toHaveLength(0);
  });
  it("[EXTRACT-026] renderPage returns false on a non-zero code", async () => {
    const { run } = stub(() => ({
      code: 127,
      stdout: "",
      stderr: "not found",
    }));
    expect(await renderPage("/x.pdf", 1, "/tmp/p1.png", run)).toBe(false);
  });
});

describe("ocrPage", () => {
  it("[EXTRACT-031] ocr argv uses --tessdata-dir and never a URL", async () => {
    const { run, calls } = stub(() => ({
      code: 0,
      stdout: "hello",
      stderr: "",
    }));
    expect(await ocrPage("/tmp/p1.png", "/opt/tess data", run)).toBe("hello");
    expect(calls[0]?.cmd).toBe("tesseract");
    expect(calls[0]?.argv).toEqual([
      "/tmp/p1.png",
      "stdout",
      "--tessdata-dir",
      "/opt/tess data",
      "-l",
      "eng",
    ]);
    expect(calls[0]?.argv.join(" ")).not.toMatch(/https?:/);
  });
  it("[EXTRACT-026] ocrPage is undefined on failure", async () => {
    const { run } = stub(() => ({ code: 1, stdout: "", stderr: "boom" }));
    expect(await ocrPage("/tmp/p1.png", "/t", run)).toBeUndefined();
  });
});

describe("ocrPages", () => {
  function ctx(run: RunFn): {
    pdfPath: string;
    imgDir: string;
    tessdata: string;
    run: RunFn;
  } {
    const imgDir = mkdtempSync(join(tmpdir(), "sf2e-extract-"));
    dirs.push(imgDir);
    return { pdfPath: "/tmp/a b/#1-01_ X's.pdf", imgDir, tessdata: "/t", run };
  }
  const doc: RawDoc = {
    file: "x.pdf",
    sha256: "x",
    pdfPages: 3,
    outline: [],
    pages: [
      page(1, [
        {
          str: "Text",
          x: 1,
          y: 1,
          w: 5,
          h: 5,
          font: "Body",
          size: 10,
          hasEOL: false,
        },
      ]),
      page(2),
      page(3, [
        {
          str: "Text",
          x: 1,
          y: 1,
          w: 5,
          h: 5,
          font: "Body",
          size: 10,
          hasEOL: false,
        },
      ]),
    ],
  };
  it("[EXTRACT-031] OCR text units carry ocr true", async () => {
    const { run, calls } = stub((cmd) =>
      cmd === "tesseract"
        ? {
            code: 0,
            stdout: "First para\nwrapped line\n\nSecond para\n",
            stderr: "",
          }
        : ok,
    );
    const units = await ocrPages(doc, entry, ctx(run));
    expect(units.map((u) => [u.pdfPage, u.text, u.ocr])).toEqual([
      [2, "First para wrapped line", true],
      [2, "Second para", true],
    ]);
    expect(calls.map((c) => c.cmd)).toEqual(["pdftoppm", "tesseract"]);
    expect(calls[0]?.argv).toContain("/tmp/a b/#1-01_ X's.pdf");
  });
  it("[EXTRACT-031] empty OCR output is flagged ocr-empty", async () => {
    const { run } = stub(() => ok);
    const units = await ocrPages(doc, entry, ctx(run));
    expect(units).toHaveLength(1);
    expect(units[0]).toMatchObject({
      pdfPage: 2,
      text: "",
      needsReview: ["ocr-empty"],
    });
  });
  it("[EXTRACT-031] pages listed in ocrPages are OCR'd even with text", async () => {
    const { run, calls } = stub((cmd) =>
      cmd === "tesseract" ? { code: 0, stdout: "Only", stderr: "" } : ok,
    );
    const units = await ocrPages(doc, { ...entry, ocrPages: [3] }, ctx(run));
    expect(units.map((u) => u.pdfPage)).toEqual([2, 3]);
    expect(calls.filter((c) => c.cmd === "tesseract")).toHaveLength(2);
  });
  it("[EXTRACT-026] missing tesseract flags ocr-unavailable and continues", async () => {
    const { run } = stub((cmd) =>
      cmd === "tesseract" ? { code: 127, stdout: "", stderr: "not found" } : ok,
    );
    const units = await ocrPages(doc, entry, ctx(run));
    expect(units).toHaveLength(1);
    expect(units[0]).toMatchObject({
      pdfPage: 2,
      text: "",
      needsReview: ["ocr-unavailable"],
    });
    expect(units[0]?.ocr).toBeUndefined();
  });
  it("[EXTRACT-026] missing pdftoppm flags ocr-unavailable without running tesseract", async () => {
    const { run, calls } = stub(() => ({
      code: 127,
      stdout: "",
      stderr: "not found",
    }));
    const units = await ocrPages(doc, entry, ctx(run));
    expect(units[0]).toMatchObject({
      text: "",
      needsReview: ["ocr-unavailable"],
    });
    expect(calls.map((c) => c.cmd)).toEqual(["pdftoppm"]);
  });
});
