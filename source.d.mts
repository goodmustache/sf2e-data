// SPDX-License-Identifier: Apache-2.0
/** The source twice, each the length of the source with its line structure kept. */
export interface Lexed {
  /** Comments blanked; literals as written. */
  stripped: string;
  /** Comments blanked, and the contents of strings, template text and regex literals too (the delimiters stay). Code inside `${…}` stays. */
  masked: string;
}

/** One argument of a call: its text in `stripped` (trimmed), its text in `masked` (trimmed) and where it starts in both. */
export interface Arg {
  text: string;
  masked: string;
  start: number;
}

export function lex(source: string): Lexed;
export function callArgs(lexed: Lexed, open: number): Arg[];
export function splitTop(text: string): Array<[number, number]>;
