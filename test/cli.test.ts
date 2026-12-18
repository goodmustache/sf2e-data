// SPDX-License-Identifier: Apache-2.0
// Tests for the option parser shared by the release scripts (docs/specs/release.md).
import { describe, expect, it } from "vitest";
import {
  checkRepository,
  errorForLog,
  escapeForLog,
  escapeRegExp,
  parseJson,
  parseOptions,
  replaceUntilStable,
} from "../scripts/cli.mjs";

const spec = { required: ["--event", "--head"], optional: ["--before"] };

describe("parseOptions [RELEASE-002]", () => {
  it("returns required and optional values by flag", () => {
    expect(parseOptions(["--event", "push", "--head", "abc"], spec)).toEqual({
      "--event": "push",
      "--head": "abc",
    });
    expect(
      parseOptions(["--before", "x", "--head", "h", "--event", "e"], spec),
    ).toEqual({
      "--event": "e",
      "--head": "h",
      "--before": "x",
    });
  });

  it("takes a value that contains a dash but is not a flag", () => {
    expect(
      parseOptions(["--event", "a-b", "--head", "-1"], spec)["--head"],
    ).toBe("-1");
  });

  it.each([
    ["a missing required flag", ["--event", "push"], "missing --head"],
    [
      "a flag without a value at the end",
      ["--event", "push", "--head"],
      'missing value for "--head"',
    ],
    [
      "a flag followed by another flag",
      ["--event", "--head", "h"],
      'missing value for "--event", got "--head"',
    ],
    [
      "an unknown flag",
      ["--event", "e", "--head", "h", "--bogus", "x"],
      'unknown option "--bogus"',
    ],
    [
      "a positional argument",
      ["--event", "e", "--head", "h", "extra"],
      'unexpected argument "extra"',
    ],
    [
      "a repeated flag",
      ["--event", "e", "--event", "f", "--head", "h"],
      '"--event" given twice',
    ],
  ])("rejects %s", (_n, args, message) => {
    expect(() => parseOptions(args, spec)).toThrow(new Error(message));
  });
});

describe("replaceUntilStable [RELEASE-009]", () => {
  it("[RELEASE-009] repeats until a removal can't join its neighbours into a new construct", () => {
    expect(replaceUntilStable("<<b>b>", /<\/?[a-z][^<>]*>/g, "")).toBe("");
    expect(replaceUntilStable("a<<i><b>b>c", /<\/?[a-z][^<>]*>/g, "")).toBe(
      "ac",
    );
    expect(replaceUntilStable("<<<b>b>b>", /<\/?[a-z][^<>]*>/g, "")).toBe("");
    expect(replaceUntilStable("//**/* b */x", /\/\*[\s\S]*?\*\//g, "")).toBe(
      "x",
    );
  });

  it("[RELEASE-009] returns an already-stable input unchanged", () => {
    expect(replaceUntilStable("plain text", /<[^>]*>/g, "")).toBe("plain text");
    expect(replaceUntilStable("", /<[^>]*>/g, "")).toBe("");
  });
});

describe("escapeRegExp [RELEASE-009]", () => {
  it.each("\\.*+?^${}()|[]".split(""))(
    "[RELEASE-009] escapes the syntax character %s",
    (c) => {
      expect(escapeRegExp(c)).toBe(`\\${c}`);
    },
  );

  it("[RELEASE-009] escapes the backslash within text and leaves other text alone", () => {
    expect(escapeRegExp("a\\.b")).toBe("a\\\\\\.b");
    expect(escapeRegExp("plain-text 1")).toBe("plain-text 1");
  });

  it.each(["\\.*+?^${}()|[]/-", "a\\.b", "\\", "(a|b)+"])(
    "[RELEASE-009] a regex built from escaped text matches exactly that text: %j",
    (text) => {
      const exact = new RegExp(`^${escapeRegExp(text)}$`);
      expect(exact.test(text)).toBe(true);
      expect(exact.test(`${text}x`)).toBe(false);
    },
  );
});

describe("escapeForLog [RELEASE-009]", () => {
  it("[RELEASE-009] quotes the text as JSON", () => {
    expect(escapeForLog("abc")).toBe('"abc"');
    expect(escapeForLog('a"b')).toBe('"a\\"b"');
    expect(escapeForLog("a:b")).toBe('"a:b"');
  });

  it.each([
    "a\nb",
    "a\rb",
    "100%",
    "::error::x",
    "##[error]x",
    "a##[warning]b",
    "\n::error::x",
    "\r\n::set-output name=a::b",
    "%0A",
    "a b",
    "\u2028x",
  ])("[RELEASE-009] %j is one quoted line that round-trips", (text) => {
    const out = escapeForLog(text);
    expect(out).not.toMatch(/[\r\n\u2028\u2029]/);
    expect(out).not.toContain("##[");
    expect(out.startsWith('"')).toBe(true);
    expect(out.endsWith('"')).toBe(true);
    expect(JSON.parse(out)).toBe(text);
  });

  it("[RELEASE-009] writes `#` as an escape, so `##[` never appears", () => {
    expect(escapeForLog("x##[error]y")).toBe('"x\\u0023\\u0023[error]y"');
  });

  it("[RELEASE-009] writes U+2028 and U+2029 as escapes, still valid JSON", () => {
    expect(escapeForLog("a\u2028b")).toBe('"a\\u2028b"');
    expect(escapeForLog("a\u2029b")).toBe('"a\\u2029b"');
    expect(JSON.parse(escapeForLog("a\u2028\u2029#b"))).toBe("a\u2028\u2029#b");
  });

  it("[RELEASE-009] writes a line break as an escape and leaves `%` alone", () => {
    expect(escapeForLog("a\nb")).toBe('"a\\nb"');
    expect(escapeForLog("a\rb")).toBe('"a\\rb"');
    expect(escapeForLog("100%")).toBe('"100%"');
  });

  it("[RELEASE-009] writes DEL as an escape, as jq @json does", () => {
    expect(escapeForLog("a\u007fb")).toBe('"a\\u007fb"');
  });
});

describe("escapeForLog of a non-string [RELEASE-009]", () => {
  it("[RELEASE-009] quotes undefined, null and numbers instead of throwing", () => {
    expect(escapeForLog(undefined)).toBe('"undefined"');
    expect(escapeForLog(null)).toBe('"null"');
    expect(escapeForLog(5)).toBe('"5"');
  });
});

describe("errorForLog [RELEASE-009]", () => {
  const msg =
    "Command failed: buf breaking --against .git#ref=main\n::error::x##[error]y";
  it.each([
    ["syscall", { syscall: "spawn" }],
    ["status", { status: 1 }],
    ["signal", { signal: "SIGTERM" }],
    ["cmd", { cmd: "buf breaking" }],
    ["code", { code: "ENOENT" }],
  ])("[RELEASE-009] quotes an error carrying %s", (_name, props) => {
    const e = Object.assign(new Error(msg), props);
    const out = errorForLog(e);
    expect(out).toBe(escapeForLog(msg));
    expect(out).not.toMatch(/[\r\n]/);
    expect(out).not.toContain("##[");
  });

  it("[RELEASE-009] quotes an error whose own property is undefined", () => {
    const e = Object.assign(new Error(msg), { code: undefined });
    expect(errorForLog(e)).toBe(escapeForLog(msg));
  });

  it("[RELEASE-009] quotes an object that is not an Error, whatever it inherits", () => {
    const e = Object.assign(Object.create({ code: "ENOENT" }), {
      message: 'bad "x"',
    });
    expect(errorForLog(e)).toBe(escapeForLog('bad "x"'));
  });

  it.each([
    ["JSON.parse", () => JSON.parse('{"a":"::error::x\n##[error]y"')],
    ["BigInt", () => BigInt("1\n::error::x##[error]y")],
    ["a property read", () => (null as unknown as { a: string }).a],
  ])("[RELEASE-009] quotes a built-in error from %s", (_name, f) => {
    let caught: unknown;
    try {
      f();
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(errorForLog(caught)).toBe(escapeForLog((caught as Error).message));
  });

  it("[RELEASE-009] quotes an instance of an Error subclass", () => {
    class Custom extends Error {}
    expect(errorForLog(new Custom('bad "x"'))).toBe(escapeForLog('bad "x"'));
  });

  it("[RELEASE-009] leaves a plain Error's already-escaped message as is", () => {
    expect(errorForLog(new Error('bad "x"'))).toBe('bad "x"');
  });

  it("[RELEASE-009] quotes a thrown non-object", () => {
    expect(errorForLog("text\n::error::x")).toBe(
      escapeForLog("text\n::error::x"),
    );
    expect(errorForLog(undefined)).toBe(escapeForLog("undefined"));
  });
});

describe("parseJson [RELEASE-009]", () => {
  it("[RELEASE-009] quotes the parser message, which copies the raw input", () => {
    const text = "abc\n::error::x##[e]";
    let message = "";
    try {
      JSON.parse(text);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).not.toBe("");
    expect(() => parseJson(text, "t")).toThrow(
      new Error(`t is not valid JSON: ${escapeForLog(message)}`),
    );
    try {
      parseJson(text, "t");
    } catch (e) {
      const m = (e as Error).message;
      expect(m).not.toMatch(/[\r\n]/);
      expect(m).not.toContain("##[");
    }
  });
});

describe("checkRepository [RELEASE-009]", () => {
  it("[RELEASE-009] accepts owner/name", () => {
    expect(checkRepository("goodmustache/sf2e-schema")).toBe(
      "goodmustache/sf2e-schema",
    );
    expect(checkRepository("a.b/.c")).toBe("a.b/.c");
  });

  it.each(["../..", "./x", "x/..", "./.", "../x", "x/."])(
    "[RELEASE-009] rejects %s, quoted",
    (repo) => {
      expect(() => checkRepository(repo)).toThrow(
        new Error(`repository must be owner/name, got ${escapeForLog(repo)}`),
      );
    },
  );
});
