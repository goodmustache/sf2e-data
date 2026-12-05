// SPDX-License-Identifier: Apache-2.0
// Parses the schema request: the `package.json` pin and the SF2E_SCHEMA_REPO and
// SF2E_SCHEMA_VERSION variables (docs/specs/release.md).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkRepository, escapeForLog, parseJson } from "./cli.mjs";

const PIN = /^github:([^/#\s]+\/[^/#\s]+)#(v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/;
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
    throw new Error(`the ${SCHEMA} pin must be github:<owner>/<name>#vX.Y.Z, got ${escapeForLog(spec)}`);
  }
  return { repo: match[1], tag: match[2] };
}

/** Reads the schema pin from `package.json` dependencies. */
export function readPin(root = ".") {
  const spec = parseJson(readFileSync(join(root, "package.json"), "utf8"), "package.json")?.dependencies?.[SCHEMA];
  if (typeof spec !== "string") throw new Error(`package.json has no ${SCHEMA} dependency`);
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
  const tagVar = channel === "semver" ? variable(env, "SF2E_SCHEMA_VERSION") : undefined;
  if (repoVar !== undefined && !validRepo(repoVar)) {
    throw new Error(`SF2E_SCHEMA_REPO must be owner/name, got ${escapeForLog(repoVar)}`);
  }
  if (tagVar !== undefined && !TAG.test(tagVar)) {
    throw new Error(`SF2E_SCHEMA_VERSION must be vX.Y.Z, got ${escapeForLog(tagVar)}`);
  }
  const repo = repoVar ?? pin.repo;
  const repoDiffers = repo.toLowerCase() !== pin.repo.toLowerCase();
  if (channel === "delta") return { repo, overridden: repoDiffers };
  const tag = tagVar ?? pin.tag;
  return { repo, tag, overridden: repoDiffers || tag !== pin.tag };
}
