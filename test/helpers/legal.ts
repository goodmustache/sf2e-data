import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The Community Use Policy paragraph under `## Paizo Community Use Policy` in `<root>/LEGAL.md`. */
export function cupParagraph(root: string): string {
  const section = readFileSync(join(root, "LEGAL.md"), "utf8")
    .split(/^## Paizo Community Use Policy$/m)[1]!
    .split(/^## /m)[0]!;
  const paragraphs = section
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p.startsWith("sf2e-data uses trademarks"));
  if (paragraphs.length !== 1)
    throw new Error(
      `expected one CUP paragraph in LEGAL.md, found ${paragraphs.length}`,
    );
  return paragraphs[0]!;
}
