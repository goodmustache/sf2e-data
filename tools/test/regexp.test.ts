// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/data-pipeline.md: tools/ builds regular expressions from text only through escapeRegExp.
import { describe, expect, it } from "vitest";
import { scan } from "../../test/helpers/regexp-scan.ts";

describe("regular expressions in tools/ [DATA-021]", () => {
  it("[DATA-021] none is built from unescaped text", () => {
    expect(scan(["tools"], [".ts"])).toEqual([]);
  });
});
