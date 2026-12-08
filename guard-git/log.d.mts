// SPDX-License-Identifier: Apache-2.0
/** Quotes `text` as one JSON string with every `#` written as `\u0023` and U+2028 and U+2029 as `\u2028` and `\u2029` and DEL as `\u007f`, so a rejected value can't start a workflow command (`::` or `##[`) or break a log line. */
export function escapeForLog(text: unknown): string;

/** The message of a caught error for a log line: a plain `Error` without an own `syscall`, `cmd`, `status`, `signal` or `code` (one a script constructed) is returned as written; anything else is quoted through escapeForLog. */
export function errorForLog(e: unknown): string;
