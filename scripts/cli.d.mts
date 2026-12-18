// SPDX-License-Identifier: Apache-2.0
/**
 * Parses `--flag value` pairs. Returns the values by flag. Throws on an unknown flag, a positional
 * argument, a repeated flag, a missing value, a value that is another flag, or a missing required flag.
 */
export function parseOptions(
  args: string[],
  spec: { required?: string[]; optional?: string[] },
): Record<string, string>;

/** Escapes every regular expression syntax character in `text`, including the backslash, so it matches literally. */
export function escapeRegExp(text: string): string;

/**
 * Applies `text.replace(pattern, replacement)` until the text stops changing, so removing or unwrapping a
 * multi-character construct can't join its neighbours into a new one. `pattern` must be global and
 * `replacement` must not grow the text.
 */
export function replaceUntilStable(
  text: string,
  pattern: RegExp,
  replacement: string | ((match: string, ...rest: unknown[]) => string),
): string;

/** Parses JSON text; a syntax error is rethrown with its message quoted through escapeForLog. `what` names the text. */
export function parseJson(text: string, what: string): unknown;

/** Returns `repo` if it is `owner/name`; throws, quoting the value through escapeForLog, otherwise. */
export function checkRepository(repo: string): string;

export { errorForLog, escapeForLog } from "../guard-git/log.d.mts";
