// SPDX-License-Identifier: Apache-2.0
/**
 * Parses `--flag value` pairs. Returns the values by flag. Throws on an unknown flag, a positional
 * argument, a repeated flag, a missing value, a value that is another flag, or a missing required flag.
 */
export function parseOptions(args: string[], spec: { required?: string[]; optional?: string[] }): Record<string, string>;

/** Escapes every regular expression syntax character in `text`, including the backslash, so it matches literally. */
export function escapeRegExp(text: string): string;

/**
 * Applies `text.replace(pattern, replacement)` until the text stops changing, so removing or unwrapping a
 * multi-character construct can't join its neighbours into a new one. `pattern` must be global and
 * `replacement` must not grow the text.
 */
export function replaceUntilStable(text: string, pattern: RegExp, replacement: string | ((match: string, ...rest: unknown[]) => string)): string;

/** Parses JSON text; a syntax error is rethrown with its message quoted through escapeForLog. `what` names the text. */
export function parseJson(text: string, what: string): unknown;

/** Returns `repo` if it is `owner/name`; throws, quoting the value through escapeForLog, otherwise. */
export function checkRepository(repo: string): string;

/** Quotes `text` as one JSON string with every `#` written as `\u0023` and U+2028 and U+2029 as `\u2028` and `\u2029` and DEL as `\u007f`, so a rejected value can't start a workflow command (`::` or `##[`) or break a log line. */
export function escapeForLog(text: unknown): string;

/** The message of a caught error for a log line: a plain `Error` without an own `syscall`, `cmd`, `status`, `signal` or `code` (one a script constructed) is returned as written; anything else is quoted through escapeForLog. */
export function errorForLog(e: unknown): string;
