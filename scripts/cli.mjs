// SPDX-License-Identifier: Apache-2.0
// The option parser and the text helpers shared by the release scripts.

/** Escapes every regular expression syntax character in `text`, including the backslash, so it matches literally. */
export const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Applies `text.replace(pattern, replacement)` until the text stops changing. Removing or unwrapping a
 * multi-character construct (an HTML tag, a Markdown link, a comment) once can join its neighbours into
 * a new construct, so such a replacement repeats. `pattern` must be global and `replacement` must not
 * grow the text, or this may not end.
 */
export function replaceUntilStable(text, pattern, replacement) {
  for (let previous = text, next = text.replace(pattern, replacement); ; previous = next, next = next.replace(pattern, replacement)) {
    if (next === previous) return next;
  }
}

/**
 * Quotes `text` as one JSON string, so a line break becomes `\n` and the value cannot start a workflow command or break a log
 * line. Every `#` is written as `\u0023` (still valid JSON), so the legacy `##[command]` syntax, which the runner finds anywhere
 * in a line, can't appear either. U+2028 and U+2029, which JSON.stringify leaves raw and some log viewers render as line breaks,
 * are written as `\u2028` and `\u2029`. DEL is written as `\u007f`, as jq's `@json` writes it, so the workflow's `escape` matches.
 */
export function escapeForLog(text) {
  return JSON.stringify(String(text)).split("#").join("\\u0023").split("\u2028").join("\\u2028").split("\u2029").join("\\u2029").split("\u007f").join("\\u007f");
}

const NODE_ERROR_PROPERTIES = ["syscall", "cmd", "status", "signal", "code"];

/**
 * The message of a caught error for a log line. The scripts construct only plain `Error`s and escape the values in them,
 * so a plain `Error` stays as written. Anything else is quoted through escapeForLog: an error Node produced (a system error,
 * or one from a child process: it carries `syscall`, `cmd`, `status`, `signal` or `code`), a built-in error such as a
 * `SyntaxError` or `TypeError` (its message can copy the input), and a thrown value that is not an Error.
 */
export function errorForLog(e) {
  const built = e instanceof Error && e.constructor === Error && !NODE_ERROR_PROPERTIES.some((k) => Object.hasOwn(e, k));
  return built ? e.message : escapeForLog(String(e?.message ?? e));
}

/** Parses JSON text; a syntax error is rethrown with its message quoted through escapeForLog. `what` names the text. */
export function parseJson(text, what) {
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error(`${what} is not valid JSON: ${escapeForLog(e.message)}`);
  }
}

const REPOSITORY = /^[\w.-]+\/[\w.-]+$/;

/** Returns `repo` if it is `owner/name`; throws, quoting the value through escapeForLog, otherwise. */
export function checkRepository(repo) {
  if (typeof repo !== "string" || !REPOSITORY.test(repo) || repo.split("/").some((part) => part === "." || part === "..")) throw new Error(`repository must be owner/name, got ${escapeForLog(String(repo))}`);
  return repo;
}

/**
 * Parses `--flag value` pairs. Returns the values by flag. Throws on an unknown flag, a positional
 * argument, a repeated flag, a missing value, a value that is another flag, or a missing required flag.
 */
export function parseOptions(args, { required = [], optional = [] }) {
  const known = new Set([...required, ...optional]);
  const values = {};
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    if (!flag.startsWith("--")) throw new Error(`unexpected argument ${escapeForLog(flag)}`);
    if (!known.has(flag)) throw new Error(`unknown option ${escapeForLog(flag)}`);
    if (flag in values) throw new Error(`${escapeForLog(flag)} given twice`);
    const value = args[i + 1];
    if (value === undefined) throw new Error(`missing value for ${escapeForLog(flag)}`);
    if (value.startsWith("--")) throw new Error(`missing value for ${escapeForLog(flag)}, got ${escapeForLog(value)}`);
    values[flag] = value;
  }
  for (const flag of required) if (!(flag in values)) throw new Error(`missing ${flag}`);
  return values;
}
