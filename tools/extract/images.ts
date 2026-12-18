// SPDX-License-Identifier: Apache-2.0
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { RunFn } from "./types.ts";

/** Renders one PDF page to a PNG at 150 dpi with `pdftoppm`; false when the program fails or is missing [EXTRACT-026]. */
export async function renderPage(
  pdfPath: string,
  pdfPage: number,
  outPng: string,
  run: RunFn,
): Promise<boolean> {
  try {
    mkdirSync(dirname(outPng), { recursive: true });
  } catch {
    return false;
  }
  const base = outPng.endsWith(".png") ? outPng.slice(0, -4) : outPng;
  const page = String(pdfPage);
  const res = await run("pdftoppm", [
    "-r",
    "150",
    "-png",
    "-f",
    page,
    "-l",
    page,
    "-singlefile",
    pdfPath,
    base,
  ]);
  return res.code === 0;
}
