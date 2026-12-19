// SPDX-License-Identifier: Apache-2.0
// Tests for the log helpers (docs/spec.md GUARD-003).
import { describe, expect, it } from "vitest";
import { errorForLog, escapeForLog } from "../log.mjs";

describe("escapeForLog [GUARD-003]", () => {
  it("[GUARD-003] quotes the text as JSON", () => {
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
  ])("[GUARD-003] %j is one quoted line that round-trips", (text) => {
    const out = escapeForLog(text);
    expect(out).not.toMatch(/[\r\n\u2028\u2029]/);
    expect(out).not.toContain("##[");
    expect(out.startsWith('"')).toBe(true);
    expect(out.endsWith('"')).toBe(true);
    expect(JSON.parse(out)).toBe(text);
  });

  it("[GUARD-003] writes `#` as an escape, so `##[` never appears", () => {
    expect(escapeForLog("x##[error]y")).toBe('"x\\u0023\\u0023[error]y"');
  });

  it("[GUARD-003] writes U+2028 and U+2029 as escapes, still valid JSON", () => {
    expect(escapeForLog("a\u2028b")).toBe('"a\\u2028b"');
    expect(escapeForLog("a\u2029b")).toBe('"a\\u2029b"');
    expect(JSON.parse(escapeForLog("a\u2028\u2029#b"))).toBe("a\u2028\u2029#b");
  });

  it("[GUARD-003] writes a line break as an escape and leaves `%` alone", () => {
    expect(escapeForLog("a\nb")).toBe('"a\\nb"');
    expect(escapeForLog("a\rb")).toBe('"a\\rb"');
    expect(escapeForLog("100%")).toBe('"100%"');
  });

  it("[GUARD-003] writes DEL as an escape, as jq @json does", () => {
    expect(escapeForLog("a\u007fb")).toBe('"a\\u007fb"');
  });
});

describe("escapeForLog of a non-string [GUARD-003]", () => {
  it("[GUARD-003] quotes undefined, null and numbers instead of throwing", () => {
    expect(escapeForLog(undefined)).toBe('"undefined"');
    expect(escapeForLog(null)).toBe('"null"');
    expect(escapeForLog(5)).toBe('"5"');
  });
});

describe("errorForLog [GUARD-003]", () => {
  const msg =
    "Command failed: buf breaking --against .git#ref=main\n::error::x##[error]y";
  it.each([
    ["syscall", { syscall: "spawn" }],
    ["status", { status: 1 }],
    ["signal", { signal: "SIGTERM" }],
    ["cmd", { cmd: "buf breaking" }],
    ["code", { code: "ENOENT" }],
  ])("[GUARD-003] quotes an error carrying %s", (_name, props) => {
    const e = Object.assign(new Error(msg), props);
    const out = errorForLog(e);
    expect(out).toBe(escapeForLog(msg));
    expect(out).not.toMatch(/[\r\n]/);
    expect(out).not.toContain("##[");
  });

  it("[GUARD-003] quotes an error whose own property is undefined", () => {
    const e = Object.assign(new Error(msg), { code: undefined });
    expect(errorForLog(e)).toBe(escapeForLog(msg));
  });

  it("[GUARD-003] quotes an object that is not an Error, whatever it inherits", () => {
    const e = Object.assign(Object.create({ code: "ENOENT" }), {
      message: 'bad "x"',
    });
    expect(errorForLog(e)).toBe(escapeForLog('bad "x"'));
  });

  it.each([
    ["JSON.parse", () => JSON.parse('{"a":"::error::x\n##[error]y"')],
    ["BigInt", () => BigInt("1\n::error::x##[error]y")],
    ["a property read", () => (null as unknown as { a: string }).a],
  ])("[GUARD-003] quotes a built-in error from %s", (_name, f) => {
    let caught: unknown;
    try {
      f();
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(errorForLog(caught)).toBe(escapeForLog((caught as Error).message));
  });

  it("[GUARD-003] quotes an instance of an Error subclass", () => {
    class Custom extends Error {}
    expect(errorForLog(new Custom('bad "x"'))).toBe(escapeForLog('bad "x"'));
  });

  it("[GUARD-003] leaves a plain Error's already-escaped message as is", () => {
    expect(errorForLog(new Error('bad "x"'))).toBe('bad "x"');
  });

  it("[GUARD-003] quotes a thrown non-object", () => {
    expect(errorForLog("text\n::error::x")).toBe(
      escapeForLog("text\n::error::x"),
    );
    expect(errorForLog(undefined)).toBe(escapeForLog("undefined"));
  });
});
