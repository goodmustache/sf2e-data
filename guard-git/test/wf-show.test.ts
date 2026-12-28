// SPDX-License-Identifier: Apache-2.0
// `wf show` (GUARD-045): what it prints for requirements and rulings, and its exit status.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import { testEnv } from "./helpers/env.ts";
import { root } from "./helpers/repo.ts";
import { cites, def, project, spec } from "./helpers/spec-project.ts";
import { removeTempDirs, tempDir } from "./helpers/temp.ts";

vi.setConfig({ testTimeout: 30_000 });

afterAll(removeTempDirs);

interface Show {
  usage: string;
  run: (
    args: string[],
    io: {
      root: string;
      cwd: string;
      out: (text: string) => void;
      err: (text: string) => void;
    },
  ) => Promise<number>;
}

const load = async (): Promise<Show> =>
  (await import(pathToFileURL(join(root, "wf", "show.mjs")).href)) as Show;

async function show(dir: string, args: string[], cwd = dir) {
  const out: string[] = [];
  const err: string[] = [];
  const { run } = await load();
  const status = await run(args, {
    root: dir,
    cwd,
    out: (t) => out.push(t),
    err: (t) => err.push(t),
  });
  return { status, out: out.join("\n"), err: err.join("\n") };
}

const RULINGS = "docs/rulings.md";
const RULING = "### RULING-001\n\nTitle.\n\n- **Implemented in:** FIX-001.\n";
const files = {
  "docs/specs/a.md": spec(
    `# A\n\n${def("FIX-001", "one two")}  - sub three\n\n${def("FIX-002")}\n## Next\n`,
  ),
  [RULINGS]: `# Rulings\n\n${RULING}\n### RULING-002\n\nOther.\n`,
  "test/a.test.ts": `// head\n${cites("FIX-001")}// RULING-001\n${cites("FIX-002")}// RULING-0012\n`,
};
const first = `docs/specs/a.md:6: FIX-001, 7 words\n- **[FIX${"-001"}]** one two\n  - sub three`;

describe("wf show [GUARD-045]", () => {
  it("[GUARD-045] prints each requirement's file and line, word count and whole text, in the order asked", async () => {
    const r = await show(project(files), ["FIX-002", "FIX-001"]);
    expect(r).toEqual({
      status: 0,
      err: "",
      out: `docs/specs/a.md:9: FIX-002, 3 words\n${def("FIX-002")}\n${first}\n`,
    });
  });

  it("[GUARD-045] prints a ruling's section", async () => {
    const r = await show(project(files), ["RULING-001"]);
    expect(r.out).toBe(`${RULINGS}:3: RULING-001, 7 words\n${RULING}`);
    expect(r.status).toBe(0);
  });

  it("[GUARD-045] prints a ruling's code blocks with the rest of its section", async () => {
    const ruling = `${RULING}\n\`\`\`sh\n# a comment\n\`\`\`\n`;
    const r = await show(project({ ...files, [RULINGS]: ruling }), [
      "RULING-001",
    ]);
    expect(r.out).toBe(`${RULINGS}:1: RULING-001, 12 words\n${ruling}`);
  });

  it("[GUARD-045] adds the test lines that cite each ID with --tests", async () => {
    const r = await show(project(files), ["--tests", "FIX-001", "RULING-001"]);
    expect(r.out).toBe(
      `${first}\ntests:\n  test/a.test.ts:2\n\n${RULINGS}:3: RULING-001, 7 words\n${RULING}tests:\n  test/a.test.ts:3\n`,
    );
  });

  it("[GUARD-045] names an unknown ID, prints the others and exits 1", async () => {
    const r = await show(project(files), ["FIX-404", "FIX-001", "RULING-009"]);
    expect(r.out).toBe(`${first}\n`);
    expect(r.err).toBe(
      'wf show: unknown ID "FIX-404"\nwf show: unknown ID "RULING-009"',
    );
    expect(r.status).toBe(1);
  });

  it("[GUARD-045] shows the root's definition of an ID a --sibling also defines", async () => {
    const other = project({ "docs/specs/z.md": def("FIX-001", "theirs") });
    const r = await show(project(files), [
      "FIX-001",
      "--sibling",
      `other=${other}`,
    ]);
    expect(r.out).toBe(`${first}\n`);
  });

  it("[GUARD-045] reads docs/spec.md without docs/specs, and the guard spec and its tests", async () => {
    const dir = project({
      "docs/spec.md": def("FIX-001"),
      "guard-git/docs/spec.md": def("GIT-001"),
      "guard-git/test/g.test.ts": cites("GIT-001"),
    });
    const r = await show(dir, ["--tests", "FIX-001", "GIT-001"]);
    expect(r.status).toBe(0);
    expect(r.out).toContain("docs/spec.md:1: FIX-001, 3 words\n");
    expect(r.out).toContain("guard-git/docs/spec.md:1: GIT-001, 3 words\n");
    expect(r.out).toContain("  guard-git/test/g.test.ts:1");
  });

  it("[GUARD-045] reads a --sibling, resolved against the top level, and telescope's rulings", async () => {
    const telescope = project(files);
    const here = project({ "docs/specs/b.md": def("OTHER-001") });
    const cwd = join(here, "docs");
    const sibling = `telescope=${join("..", telescope.split("/").at(-1) ?? "")}`;
    const r = await show(
      here,
      ["--sibling", sibling, "--tests", "FIX-001", "RULING-001"],
      cwd,
    );
    expect(r.err).toBe("");
    expect(r.out).toMatch(/^\.\.\/[^\n]*\/docs\/specs\/a\.md:6: FIX-001, /);
    expect(r.out).toMatch(/\n\.\.\/[^\n]*\/docs\/rulings\.md:3: RULING-001, /);
    expect(r.out).toMatch(/\n {2}\.\.\/[^\n]*\/test\/a\.test\.ts:2\n/);
  });

  it.each([
    ["no ID", []],
    ["an unknown option", ["--all", "FIX-001"]],
    ["a --sibling without a directory", ["FIX-001", "--sibling", "telescope"]],
    ["a --sibling without a value", ["FIX-001", "--sibling"]],
  ])("[GUARD-045] prints its usage and exits 2 for %s", async (_, args) => {
    const r = await show(project(files), args);
    expect(r.status).toBe(2);
    expect(r.out).toBe("");
    expect(r.err).toContain((await load()).usage);
  });

  it("[GUARD-045] imports spec-check.mjs without running it", () => {
    const file = pathToFileURL(join(root, "spec-check.mjs")).href;
    const r = spawnSync(
      process.execPath,
      ["--no-env-file", "-e", `await import(${JSON.stringify(file)});`],
      {
        cwd: tempDir("wf-show-"),
        env: testEnv(),
        encoding: "utf8",
        timeout: 20000,
      },
    );
    expect([r.status, r.stdout, r.stderr]).toEqual([0, "", ""]);
  });
});
