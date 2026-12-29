// SPDX-License-Identifier: Apache-2.0
import type { Lexed } from "./source.d.mts";

type Kind = "const" | "let" | "var" | "parameter" | "import" | "declaration";

/** A declaration of a name: its kind, the range it is visible in, and, for `const name = …` (or `let`, `var`), its initializer. */
export interface Binding {
  kind: Kind;
  scope: [number, number];
  init?: string;
}

export function arrowEnd(lexed: Lexed, from: number): number;
export function closing(masked: string, open: number): number;
export function expressionEnd(masked: string, start: number): number;
export function functionHead(
  masked: string,
  close: number,
): { type: [number, number]; body: number } | undefined;
export function initializerStart(
  masked: string,
  from: number,
): number | undefined;
export function resolve(
  lexed: Lexed,
  name: string,
  at: number,
): Binding | undefined;
/** For a statement that can be a body, as after `if (…)`: not a function, class, type or import declaration. */
export function statementEnd(lexed: Lexed, from: number): number;
