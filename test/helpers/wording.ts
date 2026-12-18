// SPDX-License-Identifier: Apache-2.0
import { escapeForLog, escapeRegExp } from "../../scripts/cli.mjs";

/** The body of a string as `escapeForLog` writes it: no bare quote, backslash or newline. */
const STRING_BODY = `(?:[^"\\\\\\n]|\\\\.)*`;
/** Anything up to the end of the line. */
const REST_OF_LINE = `[^\\n]*`;

/**
 * A whole-output pattern for a message whose middle is a tool's own wording: our `prefix`, anything else the tool
 * said on that line, then our `suffix`, then the end of the output. A tool (git, Bun) words its errors differently
 * from one version to the next, and CI's versions differ from a developer's. When `prefix` opens a quoted string
 * that `suffix` closes, the middle must be the body of a string as `escapeForLog` writes it, so a quote or a
 * backslash of the tool's own only matches escaped. The output ends with a newline, as a script's stderr does; with
 * `line: false` it ends without one, as a thrown error's message does.
 */
export function wording(
  prefix: string,
  suffix = "",
  { line = true }: { line?: boolean } = {},
): RegExp {
  if (prefix.endsWith('"') && suffix.endsWith('"')) {
    return line
      ? new RegExp(
          `^${escapeRegExp(prefix)}${STRING_BODY}${escapeRegExp(suffix)}\\n$`,
        )
      : new RegExp(
          `^${escapeRegExp(prefix)}${STRING_BODY}${escapeRegExp(suffix)}$`,
        );
  }
  return line
    ? new RegExp(
        `^${escapeRegExp(prefix)}${REST_OF_LINE}${escapeRegExp(suffix)}\\n$`,
      )
    : new RegExp(
        `^${escapeRegExp(prefix)}${REST_OF_LINE}${escapeRegExp(suffix)}$`,
      );
}

/** `text` as `escapeForLog` writes it inside its quotes, to put in the `prefix` or `suffix` of `wording`. */
export const quoted = (text: string): string => escapeForLog(text).slice(1, -1);
