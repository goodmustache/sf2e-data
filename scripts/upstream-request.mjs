// SPDX-License-Identifier: Apache-2.0
// Parses the schema request: the `package.json` pin and the SF2E_SCHEMA_REPO and
// SF2E_SCHEMA_VERSION variables (docs/specs/release.md).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkRepository, escapeForLog } from "./cli.mjs";

const JSON_SPACE = new Set([" ", "\t", "\n", "\r"]);

/**
 * Parses JSON like `JSON.parse`, but rejects an object key repeated at any depth (which
 * `JSON.parse` resolves to the last value and Bun's lockfile reader to the first). With
 * `trailingCommas`, a comma before `}` or `]` is allowed, as in `bun.lock`.
 */
export function parseJsonText(text, what, { trailingCommas = false } = {}) {
  let out = "";
  const open = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let end = i + 1;
      while (end < text.length && text[end] !== '"')
        end += text[end] === "\\" ? 2 : 1;
      const literal = text.slice(i, end + 1);
      out += literal;
      i = end;
      const keys = open.at(-1);
      if (!keys) continue;
      let next = end + 1;
      while (JSON_SPACE.has(text[next])) next++;
      if (text[next] !== ":") continue;
      let key;
      try {
        key = JSON.parse(literal);
      } catch {
        continue;
      }
      if (keys.has(key))
        throw new Error(
          `${what} is not valid JSON: duplicate key ${escapeForLog(key)}`,
        );
      keys.add(key);
      continue;
    }
    if (c === "{") open.push(new Set());
    else if (c === "[") open.push(null);
    else if (c === "}" || c === "]") open.pop();
    else if (c === "," && trailingCommas) {
      let next = i + 1;
      while (JSON_SPACE.has(text[next])) next++;
      if (text[next] === "}" || text[next] === "]") continue;
    }
    out += c;
  }
  try {
    return JSON.parse(out);
  } catch (e) {
    throw new Error(
      `${what} is not valid JSON: ${escapeForLog(e instanceof Error ? e.message : String(e))}`,
      { cause: e },
    );
  }
}

const PIN =
  /^github:([^/#\s]+\/[^/#\s]+)#(v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/;
const TAG = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const SCHEMA = "@goodmustache/sf2e-schema";

/** True for `owner/name` where each part is `[A-Za-z0-9_.-]+` and neither is `.` or `..`. */
export function validRepo(text) {
  try {
    checkRepository(text);
    return true;
  } catch {
    return false;
  }
}

/** Parses `github:<owner>/<name>#vX.Y.Z`. */
export function parsePin(spec) {
  const match = PIN.exec(spec);
  if (!match || !validRepo(match[1])) {
    throw new Error(
      `the ${SCHEMA} pin must be github:<owner>/<name>#vX.Y.Z, got ${escapeForLog(spec)}`,
    );
  }
  return { repo: match[1], tag: match[2] };
}

/** Reads the schema pin from `package.json` dependencies. */
export function readPin(root = ".") {
  const spec = parseJsonText(
    readFileSync(join(root, "package.json"), "utf8"),
    "package.json",
  )?.dependencies?.[SCHEMA];
  if (typeof spec !== "string")
    throw new Error(`package.json has no ${SCHEMA} dependency`);
  return parsePin(spec);
}

function variable(env, name) {
  const value = env[name];
  return value === undefined || value === "" ? undefined : value;
}

/**
 * Resolves the schema request. Delta has no tag and ignores SF2E_SCHEMA_VERSION. Throws on a
 * value that is not valid, naming it escaped.
 */
export function schemaRequest({ channel, env, pin }) {
  const repoVar = variable(env, "SF2E_SCHEMA_REPO");
  const tagVar =
    channel === "semver" ? variable(env, "SF2E_SCHEMA_VERSION") : undefined;
  if (repoVar !== undefined && !validRepo(repoVar)) {
    throw new Error(
      `SF2E_SCHEMA_REPO must be owner/name, got ${escapeForLog(repoVar)}`,
    );
  }
  if (tagVar !== undefined && !TAG.test(tagVar)) {
    throw new Error(
      `SF2E_SCHEMA_VERSION must be vX.Y.Z, got ${escapeForLog(tagVar)}`,
    );
  }
  const repo = repoVar ?? pin.repo;
  const repoDiffers = repo.toLowerCase() !== pin.repo.toLowerCase();
  if (channel === "delta") return { repo, overridden: repoDiffers };
  const tag = tagVar ?? pin.tag;
  return { repo, tag, overridden: repoDiffers || tag !== pin.tag };
}
