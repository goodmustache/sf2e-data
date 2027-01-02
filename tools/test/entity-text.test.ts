// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { GRADES, MATERIAL_GRADES } from "../entity-text.ts";

describe("the grades of a material", () => {
  it("[DATA-056] are apart from those of an item", () => {
    expect(MATERIAL_GRADES).toEqual(["low", "standard", "high"]);
    expect(GRADES.filter((grade) => MATERIAL_GRADES.includes(grade))).toEqual(
      [],
    );
  });
});
