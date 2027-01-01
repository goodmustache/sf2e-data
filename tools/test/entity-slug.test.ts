// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { entitySlug } from "../entity-slug.ts";

describe("entitySlug", () => {
  it.each([
    ["Lamplighter's Grip", "lamplighters-grip"],
    ["Lamplighter’s Grip", "lamplighters-grip"],
    ["Don't You Dim on Me", "dont-you-dim-on-me"],
    ["Light ’Em", "light-em"],
    ["‘Tis Lit", "tis-lit"],
    ["Lamp (Oil), Étude 2", "lamp-oil-etude-2"],
  ])("[DATA-045] makes the slug of %s", (name, slug) => {
    expect(entitySlug(name)).toBe(slug);
  });
});
