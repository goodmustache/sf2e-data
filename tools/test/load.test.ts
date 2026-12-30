// SPDX-License-Identifier: Apache-2.0
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadRoot } from "../load.ts";
import { FIXTURE_ROOT } from "../bundle.ts";
import { validateLoaded } from "../validate.ts";
import { ENTITY, RELEASE, tempRoot, validTree } from "./helpers.ts";

const TEN = (alias: string): string => `[${Array(10).fill(alias).join(", ")}]`;

/** A YAML mapping with more nested aliases than the parser resolves. */
const ALIAS_BOMB = `a: &a x
b: &b ${TEN("*a")}
c: &c ${TEN("*b")}
d: &d ${TEN("*c")}
e: ${TEN("*d")}
`;

describe("loader", () => {
  it("[DATA-001] reads sources, releases, entities and overrides from the layout", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-06-01/release.yaml": RELEASE("2026-06-01"),
        "demo/2026-06-01/overrides/feat.example.yaml":
          "targetId: feat.example\nop: OVERRIDE_OP_REMOVE\nreason: errata\n",
      }),
    );
    const { sources, issues } = loadRoot(root);
    expect(issues).toEqual([]);
    expect(sources.map((s) => s.data.id)).toEqual(["demo"]);
    const [first, second] = sources[0]!.releases;
    expect(first!.folder).toBe("2026-01-01");
    expect(first!.entities.map((e) => [e.typeDir, e.data.id])).toEqual([
      ["feat", "feat.example"],
      ["trait", "trait.general"],
    ]);
    expect(first!.entities[0]!.path).toBe(
      join(root, "demo/2026-01-01/entities/feat/feat.example.yaml"),
    );
    expect(second!.overrides.map((o) => o.data.targetId)).toEqual([
      "feat.example",
    ]);
  });

  it("[DATA-001] loads the committed fixture source cleanly", () => {
    const { sources, issues } = loadRoot(FIXTURE_ROOT);
    expect(issues).toEqual([]);
    expect(sources.map((s) => s.folder)).toEqual([
      "fixture-book",
      "fixture-core",
      "fixture-errata",
      "fixture-remaster",
    ]);
    expect(sources.map((s) => s.releases.map((r) => r.folder))).toEqual([
      ["2026-03-01"],
      ["2026-01-01", "2026-06-01", "2027-01-01"],
      ["2026-09-01"],
      ["2028-01-01"],
    ]);
  });

  it("[DATA-018] an unquoted releaseDate in release.yaml is an issue", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-01-01/release.yaml":
          "sourceId: demo\nreleaseDate: 2026-01-01\nlabel: x\n",
      }),
    );
    const { issues } = loadRoot(root);
    expect(issues).toEqual([
      {
        path: join(root, "demo/2026-01-01/release.yaml"),
        message: "date `releaseDate` must be quoted",
      },
    ]);
  });

  it("[DATA-018] unquoted dates are found in retrievedOn, provenance.releaseDate, supersedes[].releaseDate and inside an override entity", () => {
    const override = `targetId: feat.example
op: OVERRIDE_OP_REPLACE
reason: errata
entity:
${ENTITY("feat.example", { date: "2026-06-01" })
  .replace('releaseDate: "2026-06-01"', "releaseDate: 2026-06-01")
  .replace(/^/gm, "  ")
  .trimEnd()}
`;
    const root = tempRoot(
      validTree({
        "demo/2026-06-01/release.yaml": `sourceId: demo
releaseDate: "2026-06-01"
retrievedOn: 2026-06-01
supersedes:
  - sourceId: demo
    releaseDate: 2026-01-01
`,
        "demo/2026-06-01/entities/trait/trait.other.yaml": ENTITY(
          "trait.other",
          { date: "2026-06-01" },
        ).replace('releaseDate: "2026-06-01"', "releaseDate: 2026-06-01"),
        "demo/2026-06-01/overrides/feat.example.yaml": override,
      }),
    );
    const messages = loadRoot(root)
      .issues.map((i) => i.message)
      .sort();
    expect(messages).toEqual([
      "date `entity.provenance.releaseDate` must be quoted",
      "date `provenance.releaseDate` must be quoted",
      "date `retrievedOn` must be quoted",
      "date `supersedes[0].releaseDate` must be quoted",
    ]);
  });

  it("[DATA-018] single- and double-quoted dates are accepted", () => {
    const root = tempRoot(
      validTree({
        "demo/2026-01-01/release.yaml":
          "sourceId: demo\nreleaseDate: '2026-01-01'\nretrievedOn: \"2026-01-01\"\nlabel: x\n",
      }),
    );
    expect(loadRoot(root).issues).toEqual([]);
  });
  it.each([
    [
      "broken",
      "releaseDate: [\n",
      "YAML parse error: Flow sequence in block collection must be sufficiently indented and end with a ] at line 2, column 1:",
    ],
    ["missing", undefined, "missing release.yaml"],
  ] as const)(
    "[DATA-001] a %s release.yaml keeps the release's files loaded under a placeholder",
    (_name, content, message) => {
      const tree: Record<string, string> = validTree();
      if (content === undefined) delete tree["demo/2026-01-01/release.yaml"];
      else tree["demo/2026-01-01/release.yaml"] = content;
      const root = tempRoot(tree);
      const { sources, issues } = loadRoot(root);
      expect(issues).toEqual([
        { path: join(root, "demo/2026-01-01/release.yaml"), message },
      ]);
      const release = sources[0]!.releases[0]!;
      expect(release.placeholder).toBe(true);
      expect(release.data).toEqual({});
      expect(release.path).toBe(join(root, "demo/2026-01-01/release.yaml"));
      expect(release.folder).toBe("2026-01-01");
      expect(release.entities.map((e) => e.data.id)).toEqual([
        "feat.example",
        "trait.general",
      ]);
    },
  );

  it.each([
    [
      "broken",
      "title: [\n",
      "YAML parse error: Flow sequence in block collection must be sufficiently indented and end with a ] at line 2, column 1:",
    ],
    ["missing", undefined, "missing source.yaml"],
  ] as const)(
    "[DATA-001] a %s source.yaml keeps the source's releases loaded under a placeholder",
    (_name, content, message) => {
      const tree: Record<string, string> = validTree();
      if (content === undefined) delete tree["demo/source.yaml"];
      else tree["demo/source.yaml"] = content;
      const root = tempRoot(tree);
      const { sources, issues } = loadRoot(root);
      expect(issues).toEqual([
        { path: join(root, "demo/source.yaml"), message },
      ]);
      expect(sources.map((s) => [s.folder, s.placeholder, s.data])).toEqual([
        ["demo", true, {}],
      ]);
      expect(
        sources[0]!.releases.map((r) => [
          r.folder,
          r.placeholder ?? false,
          r.entities.length,
        ]),
      ).toEqual([["2026-01-01", false, 2]]);
    },
  );

  it("[DATA-001] stray files and folders are reported, dotfiles are ignored", () => {
    const root = tempRoot(
      validTree({
        "demo/notes.txt": "x",
        "demo/.DS_Store": "x",
        "demo/2026-01-01/feat.z.yaml": "x: 1\n",
        "demo/2026-01-01/override/feat.w.yaml": "x: 1\n",
        "demo/2026-01-01/entities/feat.stray.yaml": "x: 1\n",
        "demo/2026-01-01/entities/feat/feat.x.yml": "x: 1\n",
        "demo/2026-01-01/entities/feat/nested/feat.y.yaml": "x: 1\n",
        "demo/2026-01-01/entities/feat/.hidden.yaml": "x: 1\n",
        "demo/2026-01-01/overrides/notes.md": "x",
      }),
    );
    const { issues } = loadRoot(root);
    const at = (p: string): string => join(root, p);
    expect(issues.map((i) => i.path).sort()).toEqual(
      [
        "demo/notes.txt",
        "demo/2026-01-01/feat.z.yaml",
        "demo/2026-01-01/override",
        "demo/2026-01-01/entities/feat.stray.yaml",
        "demo/2026-01-01/entities/feat/feat.x.yml",
        "demo/2026-01-01/entities/feat/nested",
        "demo/2026-01-01/overrides/notes.md",
      ]
        .map(at)
        .sort(),
    );
    expect(
      issues.find((i) => i.path === at("demo/2026-01-01/override"))!.message,
    ).toBe(
      "unexpected entry in a release folder (expected `release.yaml`, `entities/` and `overrides/`)",
    );
  });

  it("[DATA-001] a stray file fails validation and skips its release from the cross-file checks", () => {
    const root = tempRoot(
      validTree({ "demo/2026-01-01/entities/feat/feat.x.yml": "id: feat.x\n" }),
    );
    const { issues } = loadRoot(root);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toBe(
      "unexpected entry in `feat/` (expected only `<id>.yaml` files)",
    );
  });

  it.each([
    ["an unresolved alias", "title: *Zorblax\n"],
    ["too many aliases", ALIAS_BOMB],
  ])(
    "[DATA-001] a file with %s is reported by path and the others still load",
    (_what, contents) => {
      const file = "demo/2026-01-01/entities/feat/feat.example.yaml";
      const root = tempRoot(validTree({ [file]: contents }));
      const { sources, issues } = loadRoot(root);
      expect(issues).toEqual([
        {
          path: join(root, file),
          message: expect.stringMatching(/^YAML parse error: .*alias/i),
        },
      ]);
      expect(sources[0]!.releases[0]!.entities.map((e) => e.fileId)).toEqual([
        "trait.general",
      ]);
      expect(validateLoaded(loadRoot(root)).map((e) => e.path)).toContain(
        join(root, file),
      );
    },
  );

  it("[DATA-001] a stray file at the data root is reported; README.md and dotfiles are allowed", () => {
    const root = tempRoot(
      validTree({ "notes.txt": "x", "README.md": "# data", ".DS_Store": "x" }),
    );
    const { issues } = loadRoot(root);
    expect(issues).toEqual([
      {
        path: join(root, "notes.txt"),
        message:
          "unexpected entry in the data root (expected source folders and `README.md`)",
      },
    ]);
  });
});
