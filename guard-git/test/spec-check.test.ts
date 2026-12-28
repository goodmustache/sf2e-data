// SPDX-License-Identifier: Apache-2.0
// spec-check.mjs: the rules (GUARD-011), options and output (GUARD-012), references (GUARD-013) and size budget (GUARD-014).
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { escapeForLog as q } from "../log.mjs";
import { testEnv } from "./helpers/env.ts";
import {
  check,
  cites,
  def,
  link,
  project,
  spec,
} from "./helpers/spec-project.ts";
import { root } from "./helpers/repo.ts";
import { removeTempDirs, tempDir } from "./helpers/temp.ts";

vi.setConfig({ testTimeout: 30_000 });

afterAll(removeTempDirs);

const A = "docs/specs/a.md";
const T = "test/a.test.ts";

describe("the rules [GUARD-011]", () => {
  it("[GUARD-011] accepts definitions that tests cite and prints the counts", () => {
    const r = check(
      project({
        [A]: spec(def("FIX-001") + def("CHAR-BUILD-012")),
        [T]: cites("FIX-001", "CHAR-BUILD-012"),
      }),
    );
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(
      "spec-check: 2 requirement(s), 2 referenced by tests\n",
    );
  });

  it("[GUARD-011] takes an ID to end where no ASCII letter or digit follows, so ISO-8601 is none", () => {
    const dir = project({
      [A]: spec(
        def("FIX-001", "see ISO-8601 and FIX-0011 and FIX-001x") +
          def("FIX-001x"),
      ),
      [T]: cites("FIX-001"),
    });
    const r = check(dir);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(
      "spec-check: 1 requirement(s), 1 referenced by tests\n",
    );
  });

  it("[GUARD-011] fails on an ID defined on two lines, in one file or two", () => {
    const one = check(
      project({
        [A]: spec(def("FIX-001") + def("FIX-001")),
        [T]: cites("FIX-001"),
      }),
    );
    expect(one.status).toBe(1);
    expect(one.lines).toContain(
      `  ERROR ${q("FIX-001")} is defined twice (${q(A)}, ${q(A)})`,
    );
    const two = check(
      project({
        [A]: spec(def("FIX-001")),
        "docs/specs/b.md": spec(def("FIX-001")),
        [T]: cites("FIX-001"),
      }),
    );
    expect(two.status).toBe(1);
    expect(two.lines).toContain(
      `  ERROR ${q("FIX-001")} is defined twice (${q(A)}, ${q("docs/specs/b.md")})`,
    );
  });

  it("[GUARD-011] fails on a cited ID no spec defines, naming the citing files", () => {
    const r = check(
      project({
        [A]: spec(def("FIX-001")),
        [T]: cites("FIX-001", "FIX-002"),
        "test/b.test.ts": cites("FIX-002"),
      }),
    );
    expect(r.status).toBe(1);
    expect(r.lines).toEqual([
      "spec-check: 1 requirement(s), 2 referenced by tests",
      `  ERROR ${q("FIX-002")} is referenced by ${q(T)}, ${q("test/b.test.ts")} but not defined in any spec`,
    ]);
  });

  it("[GUARD-011] fails on an untested ID of an implemented spec", () => {
    const r = check(
      project({
        [A]: spec(def("FIX-001") + def("FIX-002")),
        [T]: cites("FIX-001"),
      }),
    );
    expect(r.status).toBe(1);
    expect(r.lines).toContain(`  ERROR ${q("FIX-002")} (${q(A)}) has no test`);
  });

  it.each([
    ["a draft status", "draft"],
    ["another status", "proposed"],
    ["no status", null],
  ])(
    "[GUARD-011] only warns on an untested ID of a spec with %s",
    (_name, status) => {
      const r = check(project({ [A]: spec(def("FIX-001"), status), [T]: "" }));
      expect(r.status).toBe(0);
      expect(r.lines).toEqual([
        "spec-check: 1 requirement(s), 0 referenced by tests",
        `  warn  ${q("FIX-001")} (${q(A)}) has no test`,
      ]);
    },
  );

  it("[GUARD-011] reads the status from the front matter only", () => {
    const body = check(
      project({
        [A]: `---\nowner: x\n---\nstatus: implemented\n${def("FIX-001")}`,
        [T]: "",
      }),
    );
    expect(body.status).toBe(0);
    const late = check(
      project({
        [A]: `${def("FIX-001")}---\nstatus: implemented\n---\n`,
        [T]: "",
      }),
    );
    expect(late.status).toBe(0);
    const closed = check(
      project({
        [A]: `---\nstatus: draft\n---\nstatus: implemented\n${def("FIX-001")}`,
        [T]: "",
      }),
    );
    expect(closed.status).toBe(0);
  });

  it("[GUARD-011] counts a definition only outside a code fence, and with the bullet marker `-` or `*`", () => {
    const fenced = check(
      project({
        [A]: spec(
          "```\n" + def("FIX-001") + "```\n~~~\n" + def("FIX-002") + "~~~\n",
        ),
        [T]: "",
      }),
    );
    expect(fenced.lines).toEqual([
      "spec-check: 0 requirement(s), 0 referenced by tests",
    ]);
    const star = check(
      project({
        [A]: spec(def("FIX-001").replace("- ", "  * ")),
        [T]: cites("FIX-001"),
      }),
    );
    expect(star.lines).toEqual([
      "spec-check: 1 requirement(s), 1 referenced by tests",
    ]);
    const prose = check(
      project({
        [A]: spec(`A sentence with **${"[" + "FIX-001"}]** in it.\n`),
        [T]: "",
      }),
    );
    expect(prose.lines[0]).toBe(
      "spec-check: 0 requirement(s), 0 referenced by tests",
    );
  });

  it("[GUARD-011] defines nothing from a README.md under a --specs directory, and everything from a --specs file", () => {
    const dir = project({
      "docs/specs/README.md": spec(def("FIX-001")),
      [A]: spec(def("FIX-002")),
      [T]: cites("FIX-002"),
    });
    expect(check(dir).lines[0]).toBe(
      "spec-check: 1 requirement(s), 1 referenced by tests",
    );
    const file = project({
      "README.md": spec(def("FIX-001")),
      [T]: cites("FIX-001"),
    });
    expect(check(file, ["--specs", "README.md"]).lines).toEqual([
      "spec-check: 1 requirement(s), 1 referenced by tests",
    ]);
  });

  it.each([
    ["a.test.ts", true],
    ["a.spec.mjs", true],
    ["a.test.cjs", true],
    ["a.test.jsx", true],
    ["test_a.py", true],
    ["a_test.py", true],
    ["a_test.go", true],
    ["a.ts", false],
    ["test_a.go", false],
    ["a.test.md", false],
    ["a_test.rs", false],
  ])("[GUARD-011] reads %s as a test file: %s", (name, isTest) => {
    const r = check(
      project({ [A]: spec(def("FIX-001")), [`pkg/${name}`]: cites("FIX-001") }),
    );
    expect(r.status).toBe(isTest ? 0 : 1);
  });

  it.each([
    "node_modules",
    ".git",
    "dist",
    "build",
    ".svelte-kit",
    "gen",
    ".venv",
    "raw",
    ".cache",
    "coverage",
    "guard-git",
  ])("[GUARD-011] no walk enters %s", (dir) => {
    const r = check(
      project({
        [A]: spec(def("FIX-001")),
        [T]: cites("FIX-001"),
        [`${dir}/x.test.ts`]: cites("FIX-009"),
        [`${dir}/docs/specs/x.md`]: spec(def("FIX-001")),
      }),
    );
    expect(r.status, r.stdout).toBe(0);
  });

  it("[GUARD-011] skips the --skip directory instead of guard-git, and `none` skips no extra directory", () => {
    const files = {
      [A]: spec(def("FIX-001")),
      [T]: cites("FIX-001"),
      "other/x.test.ts": cites("FIX-009"),
      "guard-git/x.test.ts": cites("FIX-010"),
    };
    const dir = project(files);
    expect(check(dir, ["--skip", "other"]).lines).toEqual([
      `spec-check: 1 requirement(s), 2 referenced by tests`,
      `  ERROR ${q("FIX-010")} is referenced by ${q("guard-git/x.test.ts")} but not defined in any spec`,
    ]);
    expect(check(dir, ["--skip", "none"]).lines).toContain(
      `  ERROR ${q("FIX-009")} is referenced by ${q("other/x.test.ts")} but not defined in any spec`,
    );
    expect(check(dir, ["--skip", "none"]).lines).toContain(
      `  ERROR ${q("FIX-010")} is referenced by ${q("guard-git/x.test.ts")} but not defined in any spec`,
    );
  });

  it("[GUARD-011] does not follow symbolic links", () => {
    const outside = project({ "x.test.ts": cites("FIX-009") });
    const dir = project({ [A]: spec(def("FIX-001")), [T]: cites("FIX-001") });
    symlinkSync(outside, join(dir, "linked"));
    symlinkSync(join(outside, "x.test.ts"), join(dir, "linked.test.ts"));
    expect(check(dir).status).toBe(0);
  });

  it("[GUARD-011] lets the --guard-spec file satisfy bare references only, never citations or definitions", () => {
    const guard = spec(def("GUARDED-001") + def("GUARDED-001"));
    const refd = project({
      [A]: spec(def("FIX-001", "see GUARDED-001")),
      [T]: cites("FIX-001"),
      "g/spec.md": guard,
    });
    expect(check(refd, ["--guard-spec", "g/spec.md"]).lines).toEqual([
      "spec-check: 1 requirement(s), 1 referenced by tests",
    ]);
    const cited = project({
      [A]: spec(def("FIX-001")),
      [T]: cites("FIX-001", "GUARDED-001"),
      "g/spec.md": guard,
    });
    expect(check(cited, ["--guard-spec", "g/spec.md"]).lines).toContain(
      `  ERROR ${q("GUARDED-001")} is referenced by ${q(T)} but not defined in any spec`,
    );
    const untested = project({
      [A]: spec(def("FIX-001")),
      [T]: cites("FIX-001"),
      "g/spec.md": guard,
    });
    expect(check(untested, ["--guard-spec", "g/spec.md"]).lines).toEqual([
      "spec-check: 1 requirement(s), 1 referenced by tests",
    ]);
  });
});

describe("options and output [GUARD-012]", () => {
  const base = { [A]: spec(def("FIX-001")), [T]: cites("FIX-001") };

  it("[GUARD-012] defaults --specs to docs/specs", () => {
    expect(check(project(base)).status).toBe(0);
    const other = project({
      "docs/other/a.md": spec(def("FIX-001")),
      [T]: cites("FIX-001"),
    });
    expect(check(other).lines).toEqual([
      "spec-check: 0 requirement(s), 1 referenced by tests",
      `  ERROR ${q("docs/specs")} does not exist`,
      `  ERROR ${q("FIX-001")} is referenced by ${q(T)} but not defined in any spec`,
    ]);
    expect(check(other, ["--specs", "docs/other"]).status).toBe(0);
  });

  it("[GUARD-012] reference-checks every .md under --specs, README.md included", () => {
    const dir = project({
      ...base,
      "docs/specs/README.md": "Mentions FIX-404.\n",
    });
    expect(check(dir).lines).toContain(
      `  ERROR ${q("docs/specs/README.md")}:1: ${q("FIX-404")} is not defined here or in ${q("guard-git/docs/spec.md")}`,
    );
  });

  it("[GUARD-012] --refs takes every argument up to the next option, files and directories, and defines nothing", () => {
    const dir = project({
      ...base,
      "CLAUDE.md": "See FIX-404.\n",
      "docs/versioning.md": "See FIX-405.\n",
      "docs/m/a.md": "See FIX-406.\n",
      "docs/m/b.txt": "FIX-407\n",
      "docs/m/c.md": def("FIX-408"),
    });
    const r = check(dir, [
      "--refs",
      "CLAUDE.md",
      "docs/versioning.md",
      "docs/m",
      "--quiet",
    ]);
    expect(r.status).toBe(1);
    expect(r.lines).toEqual([
      `  ERROR ${q("CLAUDE.md")}:1: ${q("FIX-404")} is not defined here or in ${q("guard-git/docs/spec.md")}`,
      `  ERROR ${q("docs/versioning.md")}:1: ${q("FIX-405")} is not defined here or in ${q("guard-git/docs/spec.md")}`,
      `  ERROR ${q("docs/m/a.md")}:1: ${q("FIX-406")} is not defined here or in ${q("guard-git/docs/spec.md")}`,
      `  ERROR ${q("docs/m/c.md")}:1: ${q("FIX-408")} is not defined here or in ${q("guard-git/docs/spec.md")}`,
    ]);
  });

  it("[GUARD-012] an ERROR names a --specs or --refs path that does not exist", () => {
    const dir = project(base);
    expect(check(dir, ["--specs", "nope"]).lines).toContain(
      `  ERROR ${q("nope")} does not exist`,
    );
    expect(check(dir, ["--specs", "nope"]).status).toBe(1);
    expect(
      check(dir, ["--refs", "a.md", "docs/gone"]).lines.filter((l) =>
        l.includes("does not exist"),
      ),
    ).toEqual([
      `  ERROR ${q("a.md")} does not exist`,
      `  ERROR ${q("docs/gone")} does not exist`,
    ]);
  });

  it("[GUARD-012] reads the --guard-spec file for bare references, and a missing one defines nothing", () => {
    const dir = project({
      ...base,
      "docs/specs/b.md": spec("Mentions GUARDED-001.\n"),
      "elsewhere/spec.md": def("GUARDED-001"),
    });
    expect(check(dir, ["--guard-spec", "elsewhere/spec.md"]).status).toBe(0);
    const missing = check(dir, ["--guard-spec", "elsewhere/none.md"]);
    expect(missing.status).toBe(1);
    expect(missing.lines).toContain(
      `  ERROR ${q("docs/specs/b.md")}:4: ${q("GUARDED-001")} is not defined here or in ${q("elsewhere/none.md")}`,
    );
    const byDefault = project({
      ...base,
      "docs/specs/b.md": spec("Mentions GUARDED-001.\n"),
      "guard-git/docs/spec.md": def("GUARDED-001"),
    });
    expect(check(byDefault).status).toBe(0);
  });

  it("[GUARD-012] prints the counts and the warnings unless --quiet, then the ERRORs", () => {
    const dir = project({
      [A]: spec(def("FIX-001") + def("FIX-002"), "draft"),
      [T]: cites("FIX-001", "FIX-003"),
      "docs/specs/b.md": "Mentions FIX-404.\n",
    });
    const full = check(dir);
    expect(full.status).toBe(1);
    expect(full.lines).toEqual([
      "spec-check: 2 requirement(s), 2 referenced by tests",
      `  warn  ${q("FIX-002")} (${q(A)}) has no test`,
      `  ERROR ${q("FIX-003")} is referenced by ${q(T)} but not defined in any spec`,
      `  ERROR ${q("docs/specs/b.md")}:1: ${q("FIX-404")} is not defined here or in ${q("guard-git/docs/spec.md")}`,
    ]);
    expect(check(dir, ["--quiet"]).lines).toEqual(
      full.lines.filter((l) => l.startsWith("  ERROR")),
    );
    expect(check(project(base), ["--quiet"]).stdout).toBe("");
  });

  it.each([
    ["an unknown option", ["--nope"]],
    ["a positional argument", ["docs"]],
    ["an option without its value", ["--specs"]],
    ["an option followed by another option", ["--skip", "--quiet"]],
    ["--refs without a path", ["--refs", "--quiet"]],
    ["--refs repeated", ["--refs", "a.md", "--refs", "b.md"]],
    ["--specs repeated", ["--specs", "docs", "--specs", "docs"]],
    ["--quiet repeated", ["--quiet", "--quiet"]],
    ["--sibling without =", ["--sibling", "repo"]],
    ["--sibling without a repo", ["--sibling", "=dir"]],
    ["--sibling without a dir", ["--sibling", "repo="]],
  ])("[GUARD-012] exits 2 with one line on stderr for %s", (_name, args) => {
    const r = check(project(base), args);
    expect(r.status).toBe(2);
    expect(r.stdout).toBe("");
    expect(r.stderr).toMatch(/^spec-check: [^\n]+\n$/);
  });

  it("[GUARD-012] quotes the offending option in a usage error", () => {
    const r = check(project(base), ["--x\n::error::y##z"]);
    expect(r.stderr).toBe(
      `spec-check: unknown option ${q("--x\n::error::y##z")}\n`,
    );
  });

  it("[GUARD-012] allows --sibling more than once", () => {
    expect(
      check(project(base), ["--sibling", "a=x", "--sibling", "b=y"]).status,
    ).toBe(0);
  });

  it("[GUARD-012] prints every ID, path, destination, URL and repo name escaped", () => {
    const name = "a\n::error::b##c .md";
    const dir = project({
      ...base,
      [`docs/specs/${name}`]: spec(
        `FIX-404 ${link("t", "go\u2028ne::x.md")} ${link("t", "https://github.com/goodmustache/re\u2028po::/blob/main/x.md")}\n`,
      ),
    });
    const r = check(dir);
    const text = r.stdout;
    expect(text).toContain(q(`docs/specs/${name}`));
    expect(text).toContain(q("go\u2028ne::x.md"));
    expect(text).toContain(q("re\u2028po::"));
    for (const line of r.stdout.split("\n"))
      expect(line.startsWith("::"), line).toBe(false);
    expect(text).not.toContain("#");
    expect(text).not.toContain(" ");
  });

  it("[GUARD-012] sets process.exitCode and does not call process.exit", () => {
    expect(readFileSync(join(root, "spec-check.mjs"), "utf8")).not.toMatch(
      /process\.exit\(/,
    );
  });

  it.each([
    ["missing", undefined],
    ["broken", "export const escapeForLog = ;\n"],
  ])(
    "[GUARD-012] fails with exit 1 and one escaped line when ./log.mjs is %s",
    (_name, log) => {
      const bin = tempDir("spec-check-bin-");
      copyFileSync(join(root, "spec-check.mjs"), join(bin, "spec-check.mjs"));
      if (log !== undefined) writeFileSync(join(bin, "log.mjs"), log);
      const r = spawnSync(
        process.execPath,
        ["--no-env-file", join(bin, "spec-check.mjs")],
        {
          cwd: project(base),
          env: testEnv(),
          encoding: "utf8",
          timeout: 20000,
        },
      );
      expect(r.status).toBe(1);
      expect(r.stdout).toBe("");
      expect(r.stderr).toMatch(/^spec-check: "[^\n]*"\n$/);
    },
  );
});

describe("references [GUARD-013]", () => {
  const base = {
    [A]: spec(def("FIX-001") + def("FIX-002")),
    [T]: cites("FIX-001", "FIX-002"),
  };
  const doc = (file: string, text: string) => ({ ...base, [file]: text });
  const errors = (dir: string, args: string[] = []) =>
    check(dir, ["--quiet", ...args]).lines;
  const GUARD = q("guard-git/docs/spec.md");

  it("[GUARD-013] fails on a bare ID defined neither locally nor in the --guard-spec file, naming the line", () => {
    const dir = project(
      doc("docs/specs/b.md", "one\ntwo FIX-001 and FIX-404\n"),
    );
    expect(errors(dir)).toEqual([
      `  ERROR ${q("docs/specs/b.md")}:2: ${q("FIX-404")} is not defined here or in ${GUARD}`,
    ]);
  });

  it.each([
    ["a code span", "`FIX-404`"],
    ["a code span of two backticks", "``a ` FIX-404``"],
    ["a code fence", "```\nFIX-404\n```"],
    ["a tilde fence", "~~~\nFIX-404\n~~~"],
    [
      "a longer fence that holds a shorter one",
      "````\n```\nFIX-404\n```\n````",
    ],
    ["strikethrough", "~~FIX-404~~"],
    ["a link text", link("FIX-404", "b.md")],
    ["a link destination", "[x](FIX-404.md)"],
  ])("[GUARD-013] ignores a bare ID in %s", (_name, text) => {
    const dir = project(doc("docs/specs/b.md", `${text}\n`));
    expect(errors(dir).filter((l) => l.includes("not defined here"))).toEqual(
      [],
    );
  });

  it("[GUARD-013] checks an ID after a closed fence, and after unmatched backticks and tildes", () => {
    const dir = project(
      doc(
        "docs/specs/b.md",
        "```\nx\n```\nFIX-404\n`open FIX-405\n~~open FIX-406\n",
      ),
    );
    expect(errors(dir).map((l) => l.slice(0, l.indexOf(" is not")))).toEqual([
      `  ERROR ${q("docs/specs/b.md")}:4: ${q("FIX-404")}`,
      `  ERROR ${q("docs/specs/b.md")}:5: ${q("FIX-405")}`,
      `  ERROR ${q("docs/specs/b.md")}:6: ${q("FIX-406")}`,
    ]);
  });

  it("[GUARD-013] resolves a bare ID against the --guard-spec file", () => {
    const dir = project(doc("docs/specs/b.md", "GUARDED-001\n"));
    expect(errors(dir, ["--guard-spec", "g.md"])).toHaveLength(1);
    writeFileSync(join(dir, "g.md"), def("GUARDED-001"));
    expect(errors(dir, ["--guard-spec", "g.md"])).toEqual([]);
  });

  it("[GUARD-013] does not check citations in code comments", () => {
    const dir = project({ ...base, "src/a.ts": "// see FIX-404\n" });
    expect(errors(dir)).toEqual([]);
  });

  it("[GUARD-013] fails on a link to a relative .md file that does not exist", () => {
    const dir = project(
      doc(
        "docs/specs/b.md",
        `x ${link("t", "missing.md")} ${link("t", "../up.md#h")} ${link("t", "a.md")}\n`,
      ),
    );
    expect(errors(dir)).toEqual([
      `  ERROR ${q("docs/specs/b.md")}:1: link to ${q("missing.md")}: no such file`,
      `  ERROR ${q("docs/specs/b.md")}:1: link to ${q("../up.md#h")}: no such file`,
    ]);
  });

  it("[GUARD-013] resolves a link that starts with / against the root", () => {
    const dir = project(
      doc(
        "docs/specs/b.md",
        `${link("t", "/docs/specs/a.md")} ${link("t", "/missing.md")}\n`,
      ),
    );
    expect(errors(dir)).toEqual([
      `  ERROR ${q("docs/specs/b.md")}:1: link to ${q("/missing.md")}: no such file`,
    ]);
  });

  it("[GUARD-013] checks only .md links, and not URLs of other schemes or hosts", () => {
    const dir = project(
      doc(
        "docs/specs/b.md",
        [
          link("t", "x.ts"),
          link("t", "missing.txt"),
          link("t", "https://example.com/x.md"),
          link("t", "mailto:a@b.md"),
          link("t", "//cdn.example/x.md"),
          link("t", "https://github.com/goodmustache/r/tree/main/x.md"),
          link("t", "https://github.com/goodmustache/r/blob/main/x.ts"),
          link("t", ""),
        ].join(" ") + "\n",
      ),
    );
    expect(errors(dir)).toEqual([]);
  });

  it("[GUARD-013] reads a link with a title, an angle-bracket destination and a percent-encoded path", () => {
    const dir = project({
      ...base,
      "docs/specs/sp ace.md": "# H\n",
      "docs/specs/b.md": `${link("t", 'a.md "title"')} ${link("t", "<sp ace.md>")} ${link("t", "sp%20ace.md#h")} ${link("t", "gone.md 'title'")}\n`,
    });
    expect(errors(dir)).toEqual([
      `  ERROR ${q("docs/specs/b.md")}:1: link to ${q("gone.md")}: no such file`,
    ]);
  });

  it("[GUARD-013] fails on a link whose anchor is no heading slug of its file", () => {
    const dir = project({
      ...base,
      "docs/specs/t.md":
        "# Top: `code` & it's\n## Same\n## Same\n### Same\n```\n# Fenced\n```\n####### seven\n",
      "docs/specs/b.md":
        [
          link("t", "t.md#top-code--its"),
          link("t", "t.md#same"),
          link("t", "t.md#same-1"),
          link("t", "t.md#same-2"),
          link("t", "t.md#fenced"),
          link("t", "t.md#seven"),
          link("t", "t.md#"),
          link("t", "t.md#Top-code--its"),
        ].join("\n") + "\n",
    });
    expect(errors(dir)).toEqual([
      `  ERROR ${q("docs/specs/b.md")}:5: link to ${q("t.md#fenced")}: no heading #${q("fenced")}`,
      `  ERROR ${q("docs/specs/b.md")}:6: link to ${q("t.md#seven")}: no heading #${q("seven")}`,
      `  ERROR ${q("docs/specs/b.md")}:8: link to ${q("t.md#Top-code--its")}: no heading #${q("Top-code--its")}`,
    ]);
  });

  it("[GUARD-013] leaves a heading's closing marks out of its anchor", () => {
    const dir = project({
      ...base,
      "docs/specs/t.md":
        "## One ##\n## Two #\n## Three ##  \n## Four\t##\t\n## Five ## six\n",
      // Only a heading whose whole text is the ID defines it for link text.
      "docs/u.md": "### FIX-009\t##\n",
      "docs/specs/b.md":
        [
          ...["one", "two", "three", "four", "five--six"].map((a) =>
            link("t", `t.md#${a}`),
          ),
          link("FIX-009", "../u.md#fix-009"),
        ].join("\n") + "\n",
    });
    expect(errors(dir)).toEqual([]);
  });

  it("[GUARD-013] keeps a # that no space or tab precedes in a heading's text", () => {
    // Link text that names an ID is defined by a heading only when the whole text is that ID.
    const dest = "t.md#fix-009";
    const dir = project({
      ...base,
      "docs/specs/t.md": "### FIX-009#\n",
      "docs/specs/u.md": "### FIX-009 \\#\n",
      "docs/specs/b.md": `${link("FIX-009", dest)}\n${link("FIX-009", "u.md#fix-009-")}\n`,
    });
    expect(errors(dir)).toContain(
      `  ERROR ${q("docs/specs/b.md")}:1: link text names ${q("FIX-009")}, which ${q(dest)} does not define`,
    );
    expect(errors(dir)).toContain(
      `  ERROR ${q("docs/specs/b.md")}:2: link text names ${q("FIX-009")}, which ${q("u.md#fix-009-")} does not define`,
    );
  });

  it("[GUARD-013] gives a heading of closing marks only no anchor", () => {
    const dir = project(
      doc("docs/specs/b.md", `## ##\n## ##\n${link("t", "#-1")}\n`),
    );
    expect(errors(dir)).toEqual([
      `  ERROR ${q("docs/specs/b.md")}:3: link to ${q("#-1")}: no heading #${q("-1")}`,
    ]);
  });

  it("[GUARD-013] reads a heading of 200,000 spaces and marks in linear time", () => {
    // A quadratic pattern takes many times the test timeout at this size.
    const gap = " ".repeat(200_000);
    const marks = "#".repeat(200_000);
    const dir = project(
      doc(
        "docs/specs/b.md",
        `## a${gap}b\n## c${gap}${marks}d\n## e ${marks}${gap}\n${link("t", "#e")}\n`,
      ),
    );
    expect(errors(dir)).toEqual([]);
  });

  it("[GUARD-013] checks a link that is only an anchor against its own file", () => {
    const dir = project(
      doc(
        "docs/specs/b.md",
        `# Own heading\n${link("t", "#own-heading")} ${link("t", "#other")}\n`,
      ),
    );
    expect(errors(dir)).toEqual([
      `  ERROR ${q("docs/specs/b.md")}:2: link to ${q("#other")}: no heading #${q("other")}`,
    ]);
  });

  it("[GUARD-013] fails on link text that names an ID the target does not define", () => {
    const dir = project(
      doc(
        "docs/specs/b.md",
        `${link("FIX-001", "a.md")} ${link("FIX-001 and FIX-009", "a.md")} ${link("`FIX-009`", "a.md")}\n`,
      ),
    );
    expect(errors(dir)).toEqual([
      `  ERROR ${q("docs/specs/b.md")}:1: link text names ${q("FIX-009")}, which ${q("a.md")} does not define`,
    ]);
  });

  it("[GUARD-013] checks a link text against definitions in any file name, README.md included", () => {
    const dir = project(
      doc("docs/specs/b.md", `${link("FIX-001", "README.md")}\n`),
    );
    writeFileSync(join(dir, "docs/specs/README.md"), def("FIX-001"));
    expect(errors(dir)).toEqual([]);
  });

  describe("a heading that is a whole ID", () => {
    const ruled = link("RULING-021", "rulings.md#ruling-021");
    const headed = (rulings: string, text = ruled) =>
      project({
        ...base,
        "docs/index.md": `${text}\n`,
        "docs/rulings.md": rulings,
      });
    const run = (dir: string) => errors(dir, ["--refs", "docs/index.md"]);
    const undefinedIn = (dest: string) =>
      `  ERROR ${q("docs/index.md")}:1: link text names ${q("RULING-021")}, which ${q(dest)} does not define`;

    it("[GUARD-013] defines the ID for link text", () => {
      expect(run(headed("### RULING-021\n"))).toEqual([]);
    });

    it("[GUARD-013] defines the ID of a heading with closing marks", () => {
      expect(run(headed("### RULING-021 ###\n"))).toEqual([]);
    });

    it("[GUARD-013] defines no other ID", () => {
      const dest = "rulings.md#ruling-022";
      const dir = headed("### RULING-022\n", link("RULING-021", dest));
      expect(run(dir)).toEqual([undefinedIn(dest)]);
    });

    it("[GUARD-013] is not a heading with text before the ID", () => {
      const dest = "rulings.md#notes-on-ruling-021";
      const dir = headed("### Notes on RULING-021\n", link("RULING-021", dest));
      expect(run(dir)).toEqual([undefinedIn(dest)]);
    });

    it("[GUARD-013] is not a heading with text after the ID", () => {
      const dest = "rulings.md#ruling-021-title";
      const dir = headed("### RULING-021 Title\n", link("RULING-021", dest));
      expect(run(dir)).toEqual([undefinedIn(dest)]);
    });

    it("[GUARD-013] is not a heading inside a code fence", () => {
      // The unfenced heading gives the anchor and is not a whole ID.
      const dir = headed("### Ruling 021\n```\n### RULING-021\n```\n");
      expect(run(dir)).toEqual([undefinedIn("rulings.md#ruling-021")]);
    });

    it("[GUARD-013] defines nothing for a bare ID or the IDs that need a test", () => {
      const dir = project(doc("docs/specs/rulings.md", "### RULING-021\n"));
      const { lines } = check(dir);
      expect(lines).toContain(
        "spec-check: 2 requirement(s), 2 referenced by tests",
      );
      expect(lines.filter((l) => l.includes("has no test"))).toEqual([]);
      expect(errors(dir)).toEqual([
        `  ERROR ${q("docs/specs/rulings.md")}:1: ${q("RULING-021")} is not defined here or in ${q("guard-git/docs/spec.md")}`,
      ]);
    });
  });

  describe("cross-repo URLs", () => {
    const url = (path: string) =>
      `https://github.com/goodmustache/other/blob/main/${path}`;
    const files = {
      ...base,
      "sib/docs/spec.md": "# Heading\n" + def("OTHER-001"),
    };

    it("[GUARD-013] resolves one against the --sibling directory", () => {
      const dir = project({
        ...files,
        "docs/specs/b.md": `${link("OTHER-001", url("docs/spec.md#heading"))}\n`,
      });
      expect(errors(dir, ["--sibling", "other=sib"])).toEqual([]);
    });

    it("[GUARD-013] fails on a missing file, heading or ID in the sibling", () => {
      const dir = project({
        ...files,
        "docs/specs/b.md": `${link("t", url("gone.md"))}\n${link("t", url("docs/spec.md#nope"))}\n${link("OTHER-009", url("docs/spec.md"))}\n`,
      });
      expect(errors(dir, ["--sibling", "other=sib"])).toEqual([
        `  ERROR ${q("docs/specs/b.md")}:1: link to ${q(url("gone.md"))}: no such file`,
        `  ERROR ${q("docs/specs/b.md")}:2: link to ${q(url("docs/spec.md#nope"))}: no heading #${q("nope")}`,
        `  ERROR ${q("docs/specs/b.md")}:3: link text names ${q("OTHER-009")}, which ${q(url("docs/spec.md"))} does not define`,
      ]);
    });

    it("[GUARD-013] only warns, and counts nothing as an ERROR, when no --sibling names the repo", () => {
      const dir = project({
        ...files,
        "docs/specs/b.md": `${link("t", url("docs/spec.md"))}\n`,
      });
      const r = check(dir, ["--sibling", "unrelated=sib"]);
      expect(r.status).toBe(0);
      expect(r.lines).toContain(
        `  warn  ${q("docs/specs/b.md")}:1: ${q(url("docs/spec.md"))} is unverified: no --sibling for ${q("other")}`,
      );
    });
  });
});

describe("the size budget [GUARD-014]", () => {
  const words = (n: number) => "w ".repeat(n).trim();
  /** A definition that the marker makes `total` words long. */
  const sized = (id: string, total: number) =>
    `- **[${id}]** ${words(total - 2)}\n`;
  const over = (id: string, n: number) =>
    `  ERROR ${q(id)} (${q(A)}) has ${n} words, over the 800-word budget`;

  it("[GUARD-014] fails above 800 words, counting the marker", () => {
    const r = check(
      project({
        [A]: spec(sized("FIX-001", 801) + sized("FIX-002", 800)),
        [T]: cites("FIX-001", "FIX-002"),
      }),
    );
    expect(r.status).toBe(1);
    expect(r.lines).toEqual([
      "spec-check: 2 requirement(s), 2 referenced by tests",
      over("FIX-001", 801),
    ]);
  });

  it("[GUARD-014] ends a requirement at the next definition line, the next heading outside a fence, or the file's end", () => {
    const long = `${sized("FIX-001", 502).trimEnd()}\n  continued ${words(297)}\n`;
    const dir = project({
      [A]: spec(`${long}${sized("FIX-002", 100)}\n# Heading\n${words(900)}\n`),
      "docs/specs/b.md": spec(
        `${sized("FIX-003", 790)}\`\`\`\n# not a heading\n${words(5)}\n\`\`\`\n${words(10)}\n`,
      ),
      "docs/specs/c.md": spec(`${sized("FIX-004", 5)}${words(900)}\n`),
      [T]: cites("FIX-001", "FIX-002", "FIX-003", "FIX-004"),
    });
    const r = check(dir);
    expect(r.status).toBe(1);
    expect(r.lines).toEqual([
      "spec-check: 4 requirement(s), 4 referenced by tests",
      `  ERROR ${q("FIX-003")} (${q("docs/specs/b.md")}) has 811 words, over the 800-word budget`,
      `  ERROR ${q("FIX-004")} (${q("docs/specs/c.md")}) has 905 words, over the 800-word budget`,
    ]);
  });
});

describe("test headers [GUARD-011]", () => {
  const stale = (file: string, id: string) =>
    `  ERROR ${q(file)}: the header names ${q(id)}, which no test in it cites`;
  const run = (file: string, text: string, ids = ["FIX-001", "FIX-002"]) =>
    check(
      project({
        [A]: spec(ids.map((id) => def(id)).join("")),
        "test/all.test.ts": cites(...ids),
        [file]: text,
      }),
      ["--quiet"],
    );

  it.each([
    ["a bare ID", "// covers FIX-001\n"],
    ["a bracketed ID", "// covers " + "[FIX" + "-001]\n"],
    ["an ID in a block comment", "/**\n * covers FIX-001\n */\n"],
    [
      "an ID in a later comment",
      "#!/usr/bin/env bun\n// a\n\n/* b */\n// FIX-001\n",
    ],
  ])(
    "[GUARD-011] fails on a header that names %s no test cites",
    (_, header) => {
      const r = run(T, `${header}import x from "x";\n${cites("FIX-002")}`);
      expect(r.lines).toEqual([stale(T, "FIX-001")]);
      expect(r.status).toBe(1);
    },
  );

  it("[GUARD-011] reads the hash comments of a Python test", () => {
    const file = "test/test_a.py";
    const r = run(file, `# FIX-001\nimport x\n# ${cites("FIX-002")}`);
    expect(r.lines).toEqual([stale(file, "FIX-001")]);
  });

  it.each([
    ["is cited by a later test", `// FIX-001\n${cites("FIX-001")}`],
    [
      "comes after the first statement",
      "const a = 1; // FIX-001\n// FIX-001\n",
    ],
    ["is in a range with 'to'", '// FIX-001 to FIX-002\nimport x from "x";\n'],
    ["is in a range with two dots", '// FIX-001..002\nimport x from "x";\n'],
    [
      "is in a range over two lines",
      '// FIX-001 to\n// FIX-002\nimport x from "x";\n',
    ],
    ["is a ruling", '// RULING-001\nimport x from "x";\n'],
  ])("[GUARD-011] accepts a header ID that %s", (_, text) => {
    expect(run(T, text).lines).toEqual([]);
  });

  it.each([
    ["no requirement's", "// Checks the SHA-256 digest of each file.\n"],
    ["the guard spec's", "// The host side of GUARD-004.\n"],
    ["a sibling's", "// The sibling rule MODEL-012 is checked there.\n"],
  ])("[GUARD-011] ignores a header ID that is %s", (_, header) => {
    const dir = project({
      [A]: spec(def("FIX-001")),
      "guard-git/docs/spec.md": def("GUARD-004"),
      "sib/docs/specs/m.md": def("MODEL-012"),
      [T]: `${header}${cites("FIX-001")}`,
    });
    expect(check(dir, ["--quiet", "--sibling", "other=sib"]).lines).toEqual([]);
  });

  it("[GUARD-011] fails on an undefined ID whose prefix a definition here uses", () => {
    const r = run(T, `// Covers FIX-404.\n${cites("FIX-001")}`);
    expect(r.lines).toEqual([stale(T, "FIX-404")]);
  });

  it("[GUARD-011] does not count the header's own citation as a test's", () => {
    const r = run(T, `// ${cites("FIX-001")}`);
    expect(r.lines).toEqual([stale(T, "FIX-001")]);
  });
});

describe("ruling back-links [GUARD-013]", () => {
  const RULINGS = "docs/rulings.md";
  const entry = (ruling: string, implemented: string) =>
    `### ${ruling}\n\nTitle.\n\n- **Implemented in:** ${implemented}\n- **Revisit when:** never; FIX-009.\n\n`;
  const log = (implemented: string) =>
    `# Rulings\n\n${entry("RULING-001", implemented)}`;
  const missing = (id: string, ruling = "RULING-001", file = A) =>
    `  ERROR ${q(id)} (${q(file)}) cites ${q(ruling)}, whose "Implemented in" does not name it`;
  const run = (
    body: string,
    implemented: string,
    ids = ["FIX-001"],
    args: string[] = [],
  ) =>
    check(
      project({
        [A]: spec(body),
        [RULINGS]: log(implemented),
        [T]: cites(...ids),
      }),
      ["--quiet", ...args],
    );
  const toLog = link("RULING-001", "../rulings.md#ruling-001");

  it.each([
    ["a code span", "Choice (`RULING-001`)."],
    ["a link", `See ${toLog}.`],
    ["a sub-bullet", "text\n  - **Sub.** `RULING-001`"],
  ])(
    "[GUARD-013] fails on a ruling cited in %s that does not name the requirement",
    (_, text) => {
      const r = run(def("FIX-001", text), "FIX-002; other.");
      expect(r.lines).toEqual([missing("FIX-001")]);
      expect(r.status).toBe(1);
    },
  );

  it.each([
    ["alone", "FIX-001."],
    [
      "among other words and repositories",
      "FIX-002; other-repo FIX-001 (the FIX check).",
    ],
    ["inside a range with 'to'", "FIX-000 to FIX-003."],
    ["inside a range with two dots", "FIX-000..003."],
    ["on a continuation line", "FIX-002,\n  and FIX-001."],
  ])("[GUARD-013] accepts a requirement named %s", (_, implemented) => {
    expect(run(def("FIX-001", "`RULING-001`"), implemented).lines).toEqual([]);
  });

  it.each([
    ["a longer number", "FIX-001", "FIX-0011"],
    ["another area with the same number", "FIX-001", "PRE-FIX-001"],
  ])("[GUARD-013] does not take %s", (_, id, implemented) => {
    const r = run(def(id, "`RULING-001`"), implemented, [id]);
    expect(r.lines).toEqual([missing(id)]);
  });

  it.each([
    ["a child for its parent", "FIX-001", "FIX-002"],
    ["a parent for its child", "FIX-002", "FIX-001"],
  ])("[GUARD-013] does not take %s", (_, citing, named) => {
    const body = (id: string, text: string) =>
      def(id, id === citing ? `${text} \`RULING-001\`` : text);
    const r = run(
      body("FIX-001", "Split into FIX-002.") + body("FIX-002", "One rule."),
      `${named}.`,
      ["FIX-001", "FIX-002"],
    );
    expect(r.lines).toEqual([missing(citing)]);
  });

  it.each([
    ["a comment in a shell block", "```sh\n# a comment\n```"],
    ["a heading in a tilde block", "~~~\n## Next\n### RULING-002\n~~~"],
  ])("[GUARD-013] does not end an entry at %s", (_, block) => {
    const r = run(
      def("FIX-001", "`RULING-001`"),
      `FIX-002.\n\n${block}\n\n- **Implemented in:** FIX-001.`,
    );
    expect(r.lines).toEqual([]);
  });

  it('[GUARD-013] reads no "Implemented in" line from a code fence', () => {
    const r = run(
      def("FIX-001", "`RULING-001`"),
      "FIX-002.\n\n```\n- **Implemented in:** FIX-001.\n```",
    );
    expect(r.lines).toEqual([missing("FIX-001")]);
  });

  it.each([
    ["a longer code span", "`### RULING-001: Title`"],
    ["a longer number", "`RULING-0012`"],
    ["a code fence", "\n```\nRULING-001\n```"],
    ["strikethrough", "~~`RULING-001`~~"],
    ["the next section", "\n## Next\n\n`RULING-001`"],
  ])("[GUARD-013] reads no citation from %s", (_, text) => {
    expect(run(def("FIX-001", text), "FIX-002.").lines).toEqual([]);
  });

  it("[GUARD-013] fails on a cited ruling that the log has no entry for", () => {
    const r = run(def("FIX-001", "`RULING-002`"), "FIX-001.");
    expect(r.lines).toEqual([
      `  ERROR ${q("FIX-001")} (${q(A)}) cites ${q("RULING-002")}, which ${q(RULINGS)} has no entry for`,
    ]);
  });

  it("[GUARD-013] ends an entry at the next heading of level 1 to 3", () => {
    const r = check(
      project({
        [A]: spec(def("FIX-001", "`RULING-001`")),
        [RULINGS]:
          log("FIX-002.") + "## Other\n\n- **Implemented in:** FIX-001.\n",
        [T]: cites("FIX-001"),
      }),
      ["--quiet"],
    );
    expect(r.lines).toEqual([missing("FIX-001")]);
  });

  it("[GUARD-013] reads the telescope sibling's log when the project has none, and nothing without it", () => {
    const telescope = project({ [RULINGS]: log("FIX-002.") });
    const dir = project({
      [A]: spec(def("FIX-001", "`RULING-001`")),
      [T]: cites("FIX-001"),
    });
    expect(check(dir, ["--quiet"]).lines).toEqual([]);
    expect(
      check(dir, ["--quiet", "--sibling", `telescope=${telescope}`]).lines,
    ).toEqual([missing("FIX-001")]);
  });
});
