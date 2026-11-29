// SPDX-License-Identifier: Apache-2.0
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadRoot } from "../load.ts";
import { FIXTURE_ROOT } from "../bundle.ts";
import { ENTITY, RELEASE, tempRoot, validTree } from "./helpers.ts";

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
    expect(first!.entities[0]!.path).toBe(join(root, "demo/2026-01-01/entities/feat/feat.example.yaml"));
    expect(second!.overrides.map((o) => o.data.targetId)).toEqual(["feat.example"]);
  });

  it("[DATA-001] loads the committed fixture source cleanly", () => {
    const { sources, issues } = loadRoot(FIXTURE_ROOT);
    expect(issues).toEqual([]);
    expect(sources.map((s) => s.folder)).toEqual(["fixture-core"]);
    expect(sources[0]!.releases.map((r) => r.folder)).toEqual(["2026-01-01", "2026-06-01"]);
  });

  it("[DATA-018] an unquoted releaseDate in release.yaml is an issue", () => {
    const root = tempRoot(validTree({ "demo/2026-01-01/release.yaml": "sourceId: demo\nreleaseDate: 2026-01-01\nlabel: x\n" }));
    const { issues } = loadRoot(root);
    expect(issues).toEqual([{ path: join(root, "demo/2026-01-01/release.yaml"), message: "date `releaseDate` must be quoted" }]);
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
        "demo/2026-06-01/entities/trait/trait.other.yaml": ENTITY("trait.other", { date: "2026-06-01" }).replace(
          'releaseDate: "2026-06-01"',
          "releaseDate: 2026-06-01",
        ),
        "demo/2026-06-01/overrides/feat.example.yaml": override,
      }),
    );
    const messages = loadRoot(root).issues.map((i) => i.message).sort();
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
        "demo/2026-01-01/release.yaml": "sourceId: demo\nreleaseDate: '2026-01-01'\nretrievedOn: \"2026-01-01\"\nlabel: x\n",
      }),
    );
    expect(loadRoot(root).issues).toEqual([]);
  });
  it("[DATA-001] a broken or missing release.yaml keeps the release's files loaded under a placeholder", () => {
    for (const [name, files] of [
      ["broken", { "demo/2026-01-01/release.yaml": "releaseDate: [\n" }],
      ["missing", { "demo/2026-01-01/release.yaml": undefined }],
    ] as const) {
      const tree: Record<string, string> = validTree();
      if (files["demo/2026-01-01/release.yaml"] === undefined) delete tree["demo/2026-01-01/release.yaml"];
      else tree["demo/2026-01-01/release.yaml"] = files["demo/2026-01-01/release.yaml"];
      const root = tempRoot(tree);
      const { sources, issues } = loadRoot(root);
      expect(issues.map((i) => i.path), name).toEqual([join(root, "demo/2026-01-01/release.yaml")]);
      const release = sources[0]!.releases[0]!;
      expect(release.placeholder, name).toBe(true);
      expect(release.data, name).toEqual({});
      expect(release.path, name).toBe(join(root, "demo/2026-01-01/release.yaml"));
      expect(release.folder, name).toBe("2026-01-01");
      expect(release.entities.map((e) => e.data.id), name).toEqual(["feat.example", "trait.general"]);
    }
  });

  it("[DATA-001] a broken or missing source.yaml keeps the source's releases loaded under a placeholder", () => {
    for (const name of ["broken", "missing"]) {
      const tree: Record<string, string> = validTree();
      if (name === "missing") delete tree["demo/source.yaml"];
      else tree["demo/source.yaml"] = "title: [\n";
      const root = tempRoot(tree);
      const { sources, issues } = loadRoot(root);
      expect(issues.map((i) => i.path), name).toEqual([join(root, "demo/source.yaml")]);
      expect(sources.map((s) => [s.folder, s.placeholder, s.data]), name).toEqual([["demo", true, {}]]);
      expect(sources[0]!.releases.map((r) => [r.folder, r.placeholder ?? false, r.entities.length]), name).toEqual([["2026-01-01", false, 2]]);
    }
  });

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
      ].map(at).sort(),
    );
    expect(issues.find((i) => i.path === at("demo/2026-01-01/override"))!.message).toMatch(/^unexpected entry in a release folder/);
  });

  it("[DATA-001] a stray file fails validation and skips its release from the cross-file checks", () => {
    const root = tempRoot(validTree({ "demo/2026-01-01/entities/feat/feat.x.yml": "id: feat.x\n" }));
    const { issues } = loadRoot(root);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toMatch(/^unexpected entry/);
  });

  it("[DATA-001] a stray file at the data root is reported; README.md and dotfiles are allowed", () => {
    const root = tempRoot(validTree({ "notes.txt": "x", "README.md": "# data", ".DS_Store": "x" }));
    const { issues } = loadRoot(root);
    expect(issues).toEqual([{ path: join(root, "notes.txt"), message: "unexpected entry in the data root (expected source folders and `README.md`)" }]);
  });
});
