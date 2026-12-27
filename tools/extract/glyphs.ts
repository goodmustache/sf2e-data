// SPDX-License-Identifier: Apache-2.0
import type { Glyph } from "./types.ts";

export const GLYPHS: readonly Glyph[] = [
  "one-action",
  "two-actions",
  "three-actions",
  "reaction",
  "free-action",
];

/** Whether `value` is the name of an action glyph. */
export function isGlyph(value: string): value is Glyph {
  return (GLYPHS as readonly string[]).includes(value);
}

/** The `[glyph]` tokens in `text`, in order [EXTRACT-009]. */
export function glyphTokens(text: string): Glyph[] {
  const out: Glyph[] = [];
  for (const m of text.matchAll(/\[([a-z-]+)\]/g)) {
    const name = m[1];
    if (name !== undefined && isGlyph(name)) out.push(name);
  }
  return out;
}
