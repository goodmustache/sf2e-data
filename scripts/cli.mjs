// SPDX-License-Identifier: Apache-2.0
// The option parser and the text helpers shared by the release scripts.
import { escapeForLog } from "../guard-git/log.mjs";

export { errorForLog, escapeForLog } from "../guard-git/log.mjs";

/** Escapes every regular expression syntax character in `text`, including the backslash, so it matches literally. */
export const escapeRegExp = (text) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Applies `text.replace(pattern, replacement)` until the text stops changing. Removing or unwrapping a
 * multi-character construct (an HTML tag, a Markdown link, a comment) once can join its neighbours into
 * a new construct, so such a replacement repeats. `pattern` must be global and `replacement` must not
 * grow the text, or this may not end.
 */
export function replaceUntilStable(text, pattern, replacement) {
  for (
    let previous = text, next = text.replace(pattern, replacement);
    ;
    previous = next, next = next.replace(pattern, replacement)
  ) {
    if (next === previous) return next;
  }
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
  if (
    typeof repo !== "string" ||
    !REPOSITORY.test(repo) ||
    repo.split("/").some((part) => part === "." || part === "..")
  )
    throw new Error(
      `repository must be owner/name, got ${escapeForLog(String(repo))}`,
    );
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
    if (!flag.startsWith("--"))
      throw new Error(`unexpected argument ${escapeForLog(flag)}`);
    if (!known.has(flag))
      throw new Error(`unknown option ${escapeForLog(flag)}`);
    if (flag in values) throw new Error(`${escapeForLog(flag)} given twice`);
    const value = args[i + 1];
    if (value === undefined)
      throw new Error(`missing value for ${escapeForLog(flag)}`);
    if (value.startsWith("--"))
      throw new Error(
        `missing value for ${escapeForLog(flag)}, got ${escapeForLog(value)}`,
      );
    values[flag] = value;
  }
  for (const flag of required)
    if (!(flag in values)) throw new Error(`missing ${flag}`);
  return values;
}
