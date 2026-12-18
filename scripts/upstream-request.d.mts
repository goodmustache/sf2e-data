// SPDX-License-Identifier: Apache-2.0
export interface SchemaPin {
  repo: string;
  tag: string;
}

/** Parses `github:<owner>/<name>#vX.Y.Z`; throws on anything else. */
export function parsePin(spec: string): SchemaPin;

/** Reads the `@goodmustache/sf2e-schema` pin from `<root>/package.json`. */
export function readPin(root?: string): SchemaPin;

/** True for `owner/name` where each part is `[A-Za-z0-9_.-]+` and neither is `.` or `..`. */
export function validRepo(text: string): boolean;

/**
 * Resolves the schema request from the variables and the pin. Delta has no tag and ignores
 * `SF2E_SCHEMA_VERSION`. `overridden` is true when the repository (compared case-insensitively) or
 * the tag differs from the pin's. Throws on an invalid value, naming it escaped.
 */
export function schemaRequest(i: {
  channel: "delta" | "semver";
  env: Record<string, string | undefined>;
  pin: SchemaPin;
}): { repo: string; tag?: string; overridden: boolean };

/**
 * Parses JSON like `JSON.parse`, but throws `<what> is not valid JSON: duplicate key <escaped key>` for an
 * object key repeated at any depth, and `<what> is not valid JSON: <escaped message>` on a syntax error.
 * With `trailingCommas`, a comma before `}` or `]` is allowed.
 */
export function parseJsonText(
  text: string,
  what: string,
  options?: { trailingCommas?: boolean },
): unknown;
