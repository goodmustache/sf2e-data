// SPDX-License-Identifier: Apache-2.0
// The forms that compare as equal (AON-006), and headings and traits (AON-007).
import type { Heading, Mark } from "./types.ts";

/** The rules for prose. */
export function normalizeText(text: string): string {
  throw new Error("not implemented", { cause: [text] });
}

/** The rules for prose, and lower case: for headings, field labels and traits. */
export function normalizeLabel(text: string): string {
  throw new Error("not implemented", { cause: [text] });
}

export function sameHeading(
  book: Heading,
  aon: Heading,
): { equal: boolean; note?: string } {
  throw new Error("not implemented", { cause: [book, aon] });
}

export function sameTraits(
  book: string[],
  aon: string[],
): { equal: boolean; mark?: Mark } {
  throw new Error("not implemented", { cause: [book, aon] });
}

/** Splits at commas outside brackets. */
export function splitTraits(text: string): string[] {
  throw new Error("not implemented", { cause: [text] });
}
