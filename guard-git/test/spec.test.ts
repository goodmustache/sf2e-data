// SPDX-License-Identifier: Apache-2.0
// The spec traceability check (docs/spec.md GUARD-010): every ID the spec defines is cited by a test, every ID a test cites
// is defined, and no ID is defined twice.
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ID = "GUARD-\\d{3}";
const DEFINITION = new RegExp(`^\\s*[-*]\\s+\\*\\*\\[(${ID})\\]\\*\\*`, "gm");
const CITATION = new RegExp(`\\[(${ID})\\]`, "g");

/** The problems with a spec's definitions and the tests' citations; empty when they agree. */
function check(spec: string, tests: string[]): string[] {
  const defined = [...spec.matchAll(DEFINITION)].map((m) => m[1] as string);
  const cited = new Set(tests.flatMap((t) => [...t.matchAll(CITATION)].map((m) => m[1] as string)));
  const problems: string[] = [];
  for (const id of new Set(defined)) {
    if (defined.indexOf(id) !== defined.lastIndexOf(id)) problems.push(`${id} is defined twice`);
    if (!cited.has(id)) problems.push(`${id} is defined but no test cites it`);
  }
  for (const id of cited) if (!defined.includes(id)) problems.push(`${id} is cited but not defined`);
  return problems;
}

const bullet = (n: string) => `- **[GUARD-${n}]** text\n`;
const cite = (n: string) => `it("[GUARD-${n}] x")`;

describe("spec traceability check", () => {
  it("[GUARD-010] passes when every defined ID is cited and every cited ID is defined", () => {
    expect(check(bullet("001") + bullet("002"), [cite("001"), cite("002")])).toEqual([]);
  });

  it("[GUARD-010] fails for an ID cited but not defined", () => {
    expect(check(bullet("001"), [cite("001"), cite("002")])).toEqual(["GUARD-002 is cited but not defined"]);
  });

  it("[GUARD-010] fails for an ID defined twice", () => {
    expect(check(bullet("001") + bullet("001"), [cite("001")])).toEqual(["GUARD-001 is defined twice"]);
  });

  it("[GUARD-010] fails for an ID defined but cited by no test", () => {
    expect(check(bullet("001") + bullet("002"), [cite("001")])).toEqual(["GUARD-002 is defined but no test cites it"]);
  });

  it("[GUARD-010] holds for docs/spec.md and the tests under test/", () => {
    const root = resolve(import.meta.dirname, "..");
    const tests = readdirSync(join(root, "test"), { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".test.ts"))
      .map((f) => readFileSync(join(root, "test", f), "utf8"));
    expect(check(readFileSync(join(root, "docs", "spec.md"), "utf8"), tests)).toEqual([]);
  });
});

describe("spec text", () => {
  it("[GUARD-010] holds no U+2028, U+2029 or DEL character, which would be invisible or break a line", () => {
    const spec = readFileSync(join(resolve(import.meta.dirname, ".."), "docs", "spec.md"), "utf8");
    expect(spec).not.toMatch(/[\u2028\u2029\u007f]/);
  });
});
