// SPDX-License-Identifier: Apache-2.0
// Tests for the schema request parsing in docs/specs/release.md (RELEASE-011) and the pin (DATA-017).
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { committedPackageJson } from "./helpers/lock.ts";
import { root } from "./helpers/workflow.ts";
import { escapeForLog } from "../scripts/cli.mjs";
import {
  parseJsonText,
  parsePin,
  readPin,
  schemaRequest,
  validRepo,
} from "../scripts/upstream-request.mjs";
import { wording } from "./helpers/wording.ts";

// A module this file imports can start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

const pin = { repo: "goodmustache/sf2e-schema", tag: "v0.2.0" };

describe("schemaRequest", () => {
  it.each([
    ["unset", {}],
    ["empty", { SF2E_SCHEMA_REPO: "", SF2E_SCHEMA_VERSION: "" }],
  ])("[RELEASE-011] %s variables give the pin", (_name, env) => {
    const request = schemaRequest({ channel: "semver", env, pin });
    expect(request.repo).toBe(pin.repo);
    expect(request.overridden).toBe(false);
    expect(request.tag).toBe(pin.tag);
  });

  it.each([
    ["unset", {}],
    ["empty", { SF2E_SCHEMA_REPO: "", SF2E_SCHEMA_VERSION: "" }],
  ])(
    "[RELEASE-011] %s variables give the delta channel the pin's repository and no tag",
    (_name, env) => {
      const request = schemaRequest({ channel: "delta", env, pin });
      expect(request.repo).toBe(pin.repo);
      expect(request.overridden).toBe(false);
      expect(request.tag).toBeUndefined();
    },
  );

  it("[RELEASE-011] a fork's repository and a version override the pin", () => {
    const request = schemaRequest({
      channel: "semver",
      env: {
        SF2E_SCHEMA_REPO: "acme/sf2e-schema",
        SF2E_SCHEMA_VERSION: "v0.1.0",
      },
      pin,
    });
    expect(request).toEqual({
      repo: "acme/sf2e-schema",
      tag: "v0.1.0",
      overridden: true,
    });
  });

  it("[RELEASE-011] a version alone overrides the pin", () => {
    const request = schemaRequest({
      channel: "semver",
      env: { SF2E_SCHEMA_VERSION: "v0.1.0" },
      pin,
    });
    expect(request).toEqual({
      repo: pin.repo,
      tag: "v0.1.0",
      overridden: true,
    });
  });

  it("[RELEASE-011] a repository alone overrides the pin and keeps its tag", () => {
    const request = schemaRequest({
      channel: "semver",
      env: { SF2E_SCHEMA_REPO: "acme/sf2e-schema" },
      pin,
    });
    expect(request).toEqual({
      repo: "acme/sf2e-schema",
      tag: pin.tag,
      overridden: true,
    });
  });

  it("[RELEASE-011] delta ignores SF2E_SCHEMA_VERSION and has no tag", () => {
    const request = schemaRequest({
      channel: "delta",
      env: {
        SF2E_SCHEMA_VERSION: "v0.1.0",
        SF2E_SCHEMA_REPO: "acme/sf2e-schema",
      },
      pin,
    });
    expect(request).toEqual({ repo: "acme/sf2e-schema", overridden: true });
    expect(
      schemaRequest({
        channel: "delta",
        env: { SF2E_SCHEMA_VERSION: "bogus" },
        pin,
      }),
    ).toEqual({
      repo: pin.repo,
      overridden: false,
    });
  });

  it("[RELEASE-011] the repository compares case-insensitively with the pin", () => {
    const request = schemaRequest({
      channel: "semver",
      env: {
        SF2E_SCHEMA_REPO: "GOODMUSTACHE/sf2e-schema",
        SF2E_SCHEMA_VERSION: pin.tag,
      },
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
  ])("[RELEASE-011] rejects %s=%j, escaped and on one line", (name, value) => {
    let message = "";
    try {
      schemaRequest({ channel: "semver", env: { [name]: value }, pin });
    } catch (error) {
      message = (error as Error).message;
    }
    const rule = name === "SF2E_SCHEMA_REPO" ? "owner/name" : "vX.Y.Z";
    expect(message).toBe(`${name} must be ${rule}, got ${escapeForLog(value)}`);
    expect(message).not.toMatch(/[\r\n]/);
  });

  it("[RELEASE-011] delta rejects a bad repository but not a bad version", () => {
    expect(() =>
      schemaRequest({
        channel: "delta",
        env: { SF2E_SCHEMA_REPO: "../x" },
        pin,
      }),
    ).toThrow(new Error('SF2E_SCHEMA_REPO must be owner/name, got "../x"'));
    expect(() =>
      schemaRequest({
        channel: "delta",
        env: { SF2E_SCHEMA_VERSION: "bogus" },
        pin,
      }),
    ).not.toThrow();
  });
});

describe("validRepo", () => {
  it("[RELEASE-011] accepts owner/name and rejects dot segments", () => {
    expect(validRepo("goodmustache/sf2e-schema")).toBe(true);
    expect(validRepo("a_b.c/d-e.f")).toBe(true);
    expect(validRepo("acme/..")).toBe(false);
    expect(validRepo("./x")).toBe(false);
    expect(validRepo("a/b\n")).toBe(false);
  });
});

describe("parsePin", () => {
  it("[RELEASE-011] reads github:<owner>/<name>#vX.Y.Z", () => {
    expect(parsePin("github:goodmustache/sf2e-schema#v0.2.0")).toEqual(pin);
  });

  it.each([
    "github:a/b",
    "github:a/b#main",
    "^0.2.0",
    "github:a/b#v0.2",
    "github:../b#v0.2.0",
  ])("[RELEASE-011] rejects %s", (spec) => {
    expect(() => parsePin(spec)).toThrow(
      new Error(
        `the @goodmustache/sf2e-schema pin must be github:<owner>/<name>#vX.Y.Z, got ${escapeForLog(spec)}`,
      ),
    );
  });
});

describe("readPin", () => {
  it("[DATA-017] the repository's committed pin is an exact vX.Y.Z tag", () => {
    const dir = mkdtempSync(join(tmpdir(), "sf2e-data-pin-"));
    writeFileSync(join(dir, "package.json"), committedPackageJson(root));
    const read = readPin(dir);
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
    expect(() => readPin(rootWith(text))).toThrow(
      new Error(`package.json is not valid JSON: ${escapeForLog(parseError)}`),
    );
  });

  it.each(["null", "[]", '"x"', '{"dependencies":null}'])(
    "[DATA-017] a package.json of %s has no pin",
    (text) => {
      expect(() => readPin(rootWith(text))).toThrow(
        new Error("package.json has no @goodmustache/sf2e-schema dependency"),
      );
    },
  );
});

describe("parseJsonText", () => {
  it.each([
    ['{"a":1,"b":[true,null,"x"],"c":{"d":-1.5e3,"e":"\\u0041\\n"}}'],
    ['[{"a":1},{"a":2}]'],
    ['{"a":{"k":1},"b":{"k":2}}'],
    ['"just a string"'],
    [' \n{ "s" : "a,}]\\"" } \t'],
  ])("[RELEASE-011] reads %j as JSON.parse does", (text) => {
    expect(parseJsonText(text, "x")).toEqual(JSON.parse(text));
  });

  it("[RELEASE-011] allows trailing commas only when asked, outside strings", () => {
    expect(
      parseJsonText('{"a":[1,2,],"b":"x,}",}', "x", { trailingCommas: true }),
    ).toEqual({ a: [1, 2], b: "x,}" });
    // The text after the prefix is the JSON parser's own.
    expect(() => parseJsonText('{"a":1,}', "x")).toThrow(
      wording('x is not valid JSON: "', '"', { line: false }),
    );
  });

  it.each([
    ["at the top level", '{"packages":{},"packages":{}}', "packages"],
    [
      "in a nested object",
      '{"workspaces":{"":{"dependencies":{"s":"1","s":"2"}}}}',
      "s",
    ],
    ["inside an array", '[{"a":1,"b":2,"a":3}]', "a"],
    ["written with an escape", '{"a":1,"\\u0061":2}', "a"],
    ["after a trailing comma", '{"a":[1,],"a":2,}', "a"],
  ])("[RELEASE-011] rejects a key repeated %s", (_name, text, key) => {
    expect(() =>
      parseJsonText(text, "bun.lock", { trailingCommas: true }),
    ).toThrow(
      new Error(
        `bun.lock is not valid JSON: duplicate key ${escapeForLog(key)}`,
      ),
    );
  });

  it("[RELEASE-011] quotes a syntax error", () => {
    let parseError = "";
    try {
      JSON.parse("{");
    } catch (e) {
      parseError = (e as Error).message;
    }
    expect(() =>
      parseJsonText("{", "bun.lock", { trailingCommas: true }),
    ).toThrow(
      new Error(`bun.lock is not valid JSON: ${escapeForLog(parseError)}`),
    );
  });
});

describe("readPin of a package.json with a repeated key", () => {
  it("[RELEASE-011] refuses a duplicate dependencies", () => {
    const dir = mkdtempSync(join(tmpdir(), "sf2e-data-pin-"));
    writeFileSync(
      join(dir, "package.json"),
      '{"dependencies":{"@goodmustache/sf2e-schema":"github:evil/x#v0.2.0"},"dependencies":{"@goodmustache/sf2e-schema":"github:goodmustache/sf2e-schema#v0.2.0"}}',
    );
    expect(() => readPin(dir)).toThrow(
      new Error('package.json is not valid JSON: duplicate key "dependencies"'),
    );
  });
});
