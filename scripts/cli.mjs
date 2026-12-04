// SPDX-License-Identifier: Apache-2.0
// The option parser shared by the release scripts' command lines.

/** Escapes every regular expression metacharacter in `text`, including the backslash, so it matches literally. */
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
 * Parses `--flag value` pairs. Returns the values by flag. Throws on an unknown flag, a positional
 * argument, a repeated flag, a missing value, a value that is another flag, or a missing required flag.
 */
export function parseOptions(args, { required = [], optional = [] }) {
  const known = new Set([...required, ...optional]);
  const values = {};
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    if (!flag.startsWith("--")) throw new Error(`unexpected argument "${flag}"`);
    if (!known.has(flag)) throw new Error(`unknown option ${flag}`);
    if (flag in values) throw new Error(`${flag} given twice`);
    const value = args[i + 1];
    if (value === undefined) throw new Error(`missing value for ${flag}`);
    if (value.startsWith("--")) throw new Error(`missing value for ${flag}, got ${value}`);
    values[flag] = value;
  }
  for (const flag of required) if (!(flag in values)) throw new Error(`missing ${flag}`);
  return values;
}
