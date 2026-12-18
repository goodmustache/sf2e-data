// SPDX-License-Identifier: Apache-2.0
import type { RunFn } from "./types.ts";

/** Runs `tesseract` on a PNG with a local tessdata folder; undefined when it fails or is missing [EXTRACT-031]. */
export async function ocrPage(
  png: string,
  tessdata: string,
  run: RunFn,
): Promise<string | undefined> {
  const res = await run("tesseract", [
    png,
    "stdout",
    "--tessdata-dir",
    tessdata,
    "-l",
    "eng",
  ]);
  return res.code === 0 ? res.stdout : undefined;
}
