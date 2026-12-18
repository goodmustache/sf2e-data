// SPDX-License-Identifier: Apache-2.0
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadRoot } from "../load.ts";
import { relationErrors, sourceRelations } from "../relations.ts";
import { validateRoot } from "../validate.ts";
import { RELEASE_OF, type Relations, sourceTree, tempRoot } from "./helpers.ts";

const R = "SOURCE_KIND_RULEBOOK";
const E = "SOURCE_KIND_ERRATA";
const F = "SOURCE_KIND_FAQ";
const D = "2026-01-01";

const withTerms = (files: Record<string, string>): Record<string, string> => ({
  ...files,
  "../reserved-terms.yaml": "[]\n",
});
const errorsOf = (
  files: Record<string, string>,
): { path: string; message: string }[] => {
  const root = tempRoot(withTerms(files));
  return validateRoot(root).map((e) => ({
    path: e.path.slice(root.length + 1),
    message: e.message,
  }));
};

describe("sourceRelations [DATA-025]", () => {
  it("reads the four relation fields, defaulting the absent ones", () => {
    const root = tempRoot({
      ...sourceTree("core", R, [[D]], { core: true }),
      ...sourceTree("errata", E, [[D]], { amends: "core", requires: ["book"] }),
      ...sourceTree("book", R, [[D]]),
    });
    const byId = new Map(
      loadRoot(root).sources.map((s) => [s.folder, sourceRelations(s)]),
    );
    expect(byId.get("core")).toEqual({ core: true, requires: [], revises: [] });
    expect(byId.get("errata")).toEqual({
      core: false,
      requires: ["book"],
      amends: "core",
      revises: [],
    });
    expect(byId.get("book")).toEqual({
      core: false,
      requires: [],
      revises: [],
    });
  });
});

describe("relation checks [DATA-025]", () => {
  it("a catalog with one core source, an errata, a book and a remaster passes", () => {
    expect(
      errorsOf({
        ...sourceTree(
          "core",
          R,
          [[D], ["2027-01-01", [["errata", "2026-06-01"]]]],
          { core: true },
        ),
        ...sourceTree("errata", E, [["2026-06-01"]], { amends: "core" }),
        ...sourceTree("faq", F, [["2026-07-01"]], {
          amends: "core",
          requires: ["errata"],
        }),
        ...sourceTree("book", R, [[D]]),
        ...sourceTree("remaster", R, [["2030-01-01"]], { revises: ["book"] }),
      }),
    ).toEqual([]);
  });

  it("two core sources fail, on each core source", () => {
    expect(
      errorsOf({
        ...sourceTree("a", R, [[D]], { core: true }),
        ...sourceTree("b", R, [[D]], { core: true }),
      }),
    ).toEqual([
      { path: "a/source.yaml", message: "more than one core source: `a`, `b`" },
      { path: "b/source.yaml", message: "more than one core source: `a`, `b`" },
    ]);
  });

  it.each([
    ["requires", { requires: ["ghost"] }, R],
    ["amends", { amends: "ghost" }, E],
    ["revises", { revises: ["ghost"] }, R],
  ] as [string, Relations, string][])(
    "a dangling `%s` fails",
    (field, relations, kind) => {
      expect(
        errorsOf({
          ...sourceTree("core", R, [[D]], { core: true }),
          ...sourceTree("x", kind, [[D]], relations),
        }),
      ).toEqual([
        {
          path: "x/source.yaml",
          message: `\`${field}\` names unknown source \`ghost\``,
        },
      ]);
    },
  );

  it.each([
    ["requires", { requires: ["x"] }, R],
    ["amends", { amends: "x" }, F],
    ["revises", { revises: ["x"] }, R],
  ] as [string, Relations, string][])(
    "a source naming itself in `%s` fails",
    (field, relations, kind) => {
      expect(
        errorsOf({
          ...sourceTree("core", R, [[D]], { core: true }),
          ...sourceTree("x", kind, [[D]], relations),
        }),
      ).toEqual([
        {
          path: "x/source.yaml",
          message: `\`${field}\` names the source itself`,
        },
      ]);
    },
  );

  it("the core source declaring a relation fails", () => {
    expect(
      errorsOf({
        ...sourceTree("core", R, [[D]], {
          core: true,
          requires: ["book"],
          revises: ["book"],
        }),
        ...sourceTree("book", R, [["2027-01-01"]]),
      }),
    ).toEqual([
      {
        path: "core/source.yaml",
        message:
          "the core source declares `requires`; it must declare no relation",
      },
      {
        path: "core/source.yaml",
        message:
          "the core source declares `revises`; it must declare no relation",
      },
    ]);
  });

  it("a cycle across relations fails once, naming its sources", () => {
    expect(
      errorsOf({
        ...sourceTree("a", R, [[D]], { requires: ["b"] }),
        ...sourceTree("b", R, [[D]], { revises: ["c"] }),
        ...sourceTree("c", E, [[D]], { amends: "a" }),
        ...sourceTree("d", R, [[D]], { requires: ["a"] }),
      }),
    ).toEqual([
      {
        path: "a/source.yaml",
        message: "relation cycle among sources: `a`, `b`, `c`",
      },
      {
        path: "a/2026-01-01/release.yaml",
        message:
          "release order cycle among releases: a@2026-01-01, b@2026-01-01, c@2026-01-01",
      },
    ]);
  });

  it("an errata without `amends` fails, once, in the schema layers", () => {
    expect(errorsOf(sourceTree("e", E, [[D]]))).toEqual([
      {
        path: "e/source.yaml",
        message:
          "amends is set exactly when kind is SOURCE_KIND_ERRATA or SOURCE_KIND_FAQ [source.amends_iff_errata_or_faq]",
      },
    ]);
  });

  it("`supersedes` naming another source that isn't an errata or FAQ amending it fails", () => {
    expect(
      errorsOf({
        ...sourceTree("book", R, [
          [
            D,
            [
              ["other", D],
              ["errata", D],
              ["foreign", D],
            ],
          ],
        ]),
        ...sourceTree("other", R, [[D]]),
        ...sourceTree("errata", E, [[D]], { amends: "book" }),
        ...sourceTree("foreign", E, [[D]], { amends: "other" }),
      }),
    ).toEqual([
      {
        path: "book/2026-01-01/release.yaml",
        message:
          "supersedes `other@2026-01-01`, which is neither a release of `book` nor of an errata or FAQ amending it",
      },
      {
        path: "book/2026-01-01/release.yaml",
        message:
          "supersedes `foreign@2026-01-01`, which is neither a release of `book` nor of an errata or FAQ amending it",
      },
    ]);
  });

  it("relationErrors skips a source whose source.yaml failed, but still knows its id", () => {
    const root = tempRoot({
      ...sourceTree("a", R, [[D]], { requires: ["b"] }),
      "b/source.yaml": "title: [\n",
      "b/2026-01-01/release.yaml": RELEASE_OF("b", D),
    });
    const { sources } = loadRoot(root);
    expect(
      relationErrors(sources, new Set([join(root, "b/source.yaml")])),
    ).toEqual([]);
  });
});
