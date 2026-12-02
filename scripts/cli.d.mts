// SPDX-License-Identifier: Apache-2.0
/**
 * Parses `--flag value` pairs. Returns the values by flag. Throws on an unknown flag, a positional
 * argument, a repeated flag, a missing value, a value that is another flag, or a missing required flag.
 */
export function parseOptions(args: string[], spec: { required?: string[]; optional?: string[] }): Record<string, string>;
