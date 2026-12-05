// SPDX-License-Identifier: Apache-2.0
// Tests for the schema request parsing in docs/specs/release.md (RELEASE-006) and the pin (DATA-017).
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { escapeForLog } from "../scripts/cli.mjs";
import {
  parsePin,
  readPin,
  schemaRequest,
  validRepo,
} from "../scripts/upstream-request.mjs";

const pin = { repo: "goodmustache/sf2e-schema", tag: "v0.2.0" };

describe("schemaRequest", () => {
  it.each([
    ["unset", {}],
    ["empty", { SF2E_SCHEMA_REPO: "", SF2E_SCHEMA_VERSION: "" }],
  ])("[RELEASE-006] %s variables give the pin", (_name, env) => {
    for (const channel of ["delta", "semver"] as const) {
      const request = schemaRequest({ channel, env, pin });
      expect(request.repo).toBe(pin.repo);
      expect(request.overridden).toBe(false);
      expect(request.tag).toBe(channel === "semver" ? pin.tag : undefined);
    }
  });

  it("[RELEASE-006] a fork's repository and a version override the pin", () => {
    const request = schemaRequest({
      channel: "semver",
      env: { SF2E_SCHEMA_REPO: "acme/sf2e-schema", SF2E_SCHEMA_VERSION: "v0.1.0" },
      pin,
    });
    expect(request).toEqual({ repo: "acme/sf2e-schema", tag: "v0.1.0", overridden: true });
  });

  it("[RELEASE-006] a version alone overrides the pin", () => {
    const request = schemaRequest({ channel: "semver", env: { SF2E_SCHEMA_VERSION: "v0.1.0" }, pin });
    expect(request).toEqual({ repo: pin.repo, tag: "v0.1.0", overridden: true });
  });

  it("[RELEASE-006] a repository alone overrides the pin and keeps its tag", () => {
    const request = schemaRequest({ channel: "semver", env: { SF2E_SCHEMA_REPO: "acme/sf2e-schema" }, pin });
    expect(request).toEqual({ repo: "acme/sf2e-schema", tag: pin.tag, overridden: true });
  });

  it("[RELEASE-006] delta ignores SF2E_SCHEMA_VERSION and has no tag", () => {
    const request = schemaRequest({
      channel: "delta",
      env: { SF2E_SCHEMA_VERSION: "v0.1.0", SF2E_SCHEMA_REPO: "acme/sf2e-schema" },
      pin,
    });
    expect(request).toEqual({ repo: "acme/sf2e-schema", overridden: true });
    expect(schemaRequest({ channel: "delta", env: { SF2E_SCHEMA_VERSION: "bogus" }, pin })).toEqual({
      repo: pin.repo,
      overridden: false,
    });
  });

  it("[RELEASE-006] the repository compares case-insensitively with the pin", () => {
    const request = schemaRequest({
      channel: "semver",
      env: { SF2E_SCHEMA_REPO: "GOODMUSTACHE/sf2e-schema", SF2E_SCHEMA_VERSION: pin.tag },
      pin,
    });
    expect(request.overridden).toBe(false);
  });

  it.each([
    ["SF2E_SCHEMA_REPO", "a/b/c"],
    ["SF2E_SCHEMA_REPO", "acme"],
    ["SF2E_SCHEMA_REPO", "../x"],
    ["SF2E_SCHEMA_REPO", "acme/.."],
    ["SF2E_SCHEMA_REPO", "acme/."],
    ["SF2E_SCHEMA_REPO", "a b/c"],
    ["SF2E_SCHEMA_REPO", "acme/x\n::error::"],
    ["SF2E_SCHEMA_REPO", "acme/x%0A"],
    ["SF2E_SCHEMA_VERSION", "0.1.0"],
    ["SF2E_SCHEMA_VERSION", "v01.0.0"],
    ["SF2E_SCHEMA_VERSION", "v0.1.0-rc.1"],
    ["SF2E_SCHEMA_VERSION", "v0.1.0\n::error::"],
  ])("[RELEASE-006] rejects %s=%j, escaped and on one line", (name, value) => {
    let message = "";
    try {
      schemaRequest({ channel: "semver", env: { [name]: value }, pin });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain(escapeForLog(value));
    expect(message).not.toMatch(/[\r\n]/);
  });

  it("[RELEASE-006] delta rejects a bad repository but not a bad version", () => {
    expect(() => schemaRequest({ channel: "delta", env: { SF2E_SCHEMA_REPO: "../x" }, pin })).toThrow();
    expect(() => schemaRequest({ channel: "delta", env: { SF2E_SCHEMA_VERSION: "bogus" }, pin })).not.toThrow();
  });
});

describe("validRepo", () => {
  it("[RELEASE-006] accepts owner/name and rejects dot segments", () => {
    expect(validRepo("goodmustache/sf2e-schema")).toBe(true);
    expect(validRepo("a_b.c/d-e.f")).toBe(true);
    expect(validRepo("acme/..")).toBe(false);
    expect(validRepo("./x")).toBe(false);
    expect(validRepo("a/b\n")).toBe(false);
  });
});

describe("parsePin", () => {
  it("[RELEASE-006] reads github:<owner>/<name>#vX.Y.Z", () => {
    expect(parsePin("github:goodmustache/sf2e-schema#v0.2.0")).toEqual(pin);
  });

  it.each(["github:a/b", "github:a/b#main", "^0.2.0", "github:a/b#v0.2", "github:../b#v0.2.0"])(
    "[RELEASE-006] rejects %s",
    (spec) => {
      expect(() => parsePin(spec)).toThrow();
    },
  );
});

describe("readPin", () => {
  it("[DATA-017] the repository's pin is an exact vX.Y.Z tag", () => {
    const read = readPin(fileURLToPath(new URL("..", import.meta.url)));
    expect(read.tag).toMatch(/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
    expect(validRepo(read.repo)).toBe(true);
  });
});

describe("readPin of a malformed package.json", () => {
  const rootWith = (text: string): string => {
    const dir = mkdtempSync(join(tmpdir(), "sf2e-data-pin-"));
    writeFileSync(join(dir, "package.json"), text);
    return dir;
  };

  it("[RELEASE-009] quotes the parse error of a package.json that isn't JSON", () => {
    const text = '{"a\n::error::x';
    let parseError = "";
    try {
      JSON.parse(text);
    } catch (e) {
      parseError = (e as Error).message;
    }
    expect(() => readPin(rootWith(text))).toThrow(new Error(`package.json is not valid JSON: ${escapeForLog(parseError)}`));
  });

  it.each(["null", "[]", '"x"', '{"dependencies":null}'])("[DATA-017] a package.json of %s has no pin", (text) => {
    expect(() => readPin(rootWith(text))).toThrow(new Error("package.json has no @goodmustache/sf2e-schema dependency"));
  });
});
