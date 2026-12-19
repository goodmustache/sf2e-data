// SPDX-License-Identifier: Apache-2.0
// The log helpers. This module imports nothing, so a host can load it without installing guard-git's dependencies.

/**
 * Quotes `text` as one JSON string, so a line break becomes `\n` and the value cannot start a workflow command or break a log
 * line. Every `#` is written as `\u0023` (still valid JSON), so the legacy `##[command]` syntax, which the runner finds anywhere
 * in a line, can't appear either. U+2028 and U+2029, which JSON.stringify leaves raw and some log viewers render as line breaks,
 * are written as `\u2028` and `\u2029`. DEL is written as `\u007f`, as jq's `@json` writes it, so the workflow's `escape` matches.
 */
export function escapeForLog(text) {
  return JSON.stringify(String(text))
    .split("#")
    .join("\\u0023")
    .split("\u2028")
    .join("\\u2028")
    .split("\u2029")
    .join("\\u2029")
    .split("\u007f")
    .join("\\u007f");
}

const NODE_ERROR_PROPERTIES = ["syscall", "cmd", "status", "signal", "code"];

/**
 * The message of a caught error for a log line. The scripts construct only plain `Error`s and escape the values in them,
 * so a plain `Error` stays as written. Anything else is quoted through escapeForLog: an error Node produced (a system error,
 * or one from a child process: it carries `syscall`, `cmd`, `status`, `signal` or `code`), a built-in error such as a
 * `SyntaxError` or `TypeError` (its message can copy the input), and a thrown value that is not an Error.
 */
export function errorForLog(e) {
  const built =
    e instanceof Error &&
    e.constructor === Error &&
    !NODE_ERROR_PROPERTIES.some((k) => Object.hasOwn(e, k));
  return built ? e.message : escapeForLog(String(e?.message ?? e));
}
