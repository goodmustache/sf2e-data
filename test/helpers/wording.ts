// SPDX-License-Identifier: Apache-2.0
import { escapeForLog, escapeRegExp } from "../../scripts/cli.mjs";

/** The body of a string as `escapeForLog` writes it: no bare quote, backslash or newline. */
const STRING_BODY = `(?:[^"\\\\\\n]|\\\\.)*`;
/** Anything up to the end of the line. */
const REST_OF_LINE = `[^\\n]*`;

/**
 * A whole-output pattern for a message whose middle is a tool's own wording: our `prefix` exactly, anything else
 * the tool said on that line, then our `suffix` exactly, then the end of the output. A tool (git, Bun) words its
 * errors differently from one version to the next, and CI's versions differ from a developer's. When `prefix` opens
 * a quoted string that `suffix` closes, the middle must be the body of a string as `escapeForLog` writes it, so a
 * quote or a backslash of the tool's own only matches escaped.
 */
export function wording(prefix: string, suffix = ""): RegExp {
  return prefix.endsWith('"') && suffix.endsWith('"')
    ? new RegExp(`^${escapeRegExp(prefix)}${STRING_BODY}${escapeRegExp(suffix)}\\n$`)
    : new RegExp(`^${escapeRegExp(prefix)}${REST_OF_LINE}${escapeRegExp(suffix)}\\n$`);
}

/** `text` as `escapeForLog` writes it inside its quotes, to put in the `prefix` or `suffix` of `wording`. */
export const quoted = (text: string): string => escapeForLog(text).slice(1, -1);
