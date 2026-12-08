// SPDX-License-Identifier: Apache-2.0
// Tests for the forbidden-path rule (docs/spec.md GUARD-002).
import { describe, expect, it } from "vitest";
import { forbidden } from "../forbidden.mjs";

describe("forbidden", () => {
  it.each(["X.PDF", "a/b.Pdf", "a.PDF", "Raw/y.json", "sub/RAW/y.json", "raw/x", "data/RAW/x"])("[GUARD-002] refuses %s, in any case", (path) => {
    expect(forbidden(path)).toBe(true);
  });

  it.each(["raw.json", "rawer/y.json", "x.pdfs", "pdf", "raw", "rawx/y"])("[GUARD-002] allows %s", (path) => {
    expect(forbidden(path)).toBe(false);
  });
});
