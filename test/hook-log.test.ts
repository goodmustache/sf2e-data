// SPDX-License-Identifier: Apache-2.0
// guard-git.mjs as an entry point: it loads ./log.mjs and ./forbidden.mjs in its top-level try, so a missing or broken one is
// printed as one escaped line and blocks git, and every value it reports is printed through escapeForLog (GUARD-009).
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { errorForLog, escapeForLog } from "../log.mjs";
import { testEnv } from "./helpers/env.ts";
import { listedFiles, root } from "./helpers/repo.ts";
import { lex } from "./helpers/source.ts";
import { removeTempDirs, tempDir } from "./helpers/temp.ts";

const HOSTILE = "h\n::error::x##[error]y";

afterAll(removeTempDirs);

/** No line of `text` can start a workflow command, and the legacy `##[` syntax appears nowhere. */
function expectNoCommand(text: string): void {
  for (const line of text.split("\n"))
    expect(line.startsWith("::"), line).toBe(false);
  expect(text).not.toContain("##[");
}

/** Where the `{` that most closely encloses `index` in `masked` is, or -1 at module level. */
function enclosingBrace(masked: string, index: number): number {
  let depth = 0;
  for (let i = index - 1; i >= 0; i--) {
    if (masked[i] === "}") depth++;
    else if (masked[i] === "{" && depth-- === 0) return i;
  }
  return -1;
}

/** True if `index` is at module level or directly in an `if (import.meta.main) { … }` block. */
function topLevel(masked: string, index: number): boolean {
  const open = enclosingBrace(masked, index);
  return (
    open === -1 ||
    /\bif\s*\(\s*import\.meta\.main\s*\)\s*$/.test(masked.slice(0, open))
  );
}

/** True if the code has a top-level `catch` (see topLevel) whose block prints the caught error through errorForLog. */
function catchesAndPrints(source: string): boolean {
  const { masked } = lex(source);
  for (const m of masked.matchAll(/\bcatch\s*\(\s*([\w$]+)\s*\)\s*\{/g)) {
    if (!topLevel(masked, m.index)) continue;
    let depth = 0;
    let end = m.index + m[0].length - 1;
    for (; end < masked.length; end++) {
      if (masked[end] === "{") depth++;
      else if (masked[end] === "}" && --depth === 0) break;
    }
    const block = masked.slice(m.index + m[0].length, end);
    if (block.includes(`errorForLog(${m[1]!})`)) return true;
  }
  return false;
}

/** The executable scripts: the `.mjs` files at this repository's top that start with a shebang. */
function scannedEntryPoints(): string[] {
  return listedFiles(root).filter(
    (f) =>
      /^[^/]+\.mjs$/.test(f) &&
      readFileSync(join(root, f), "utf8").startsWith("#!"),
  );
}

describe("entry points [GUARD-009]", () => {
  const entryPoints = scannedEntryPoints();

  it("[GUARD-009] the entry points are every executable script", () => {
    expect(entryPoints).toEqual([
      "guard-git.mjs",
      "spec-check.mjs",
      "stop-spec-check.mjs",
    ]);
  });

  it("[GUARD-009] each catches any error from its main work and prints it through errorForLog", () => {
    expect(
      entryPoints.filter(
        (f) => !catchesAndPrints(readFileSync(join(root, f), "utf8")),
      ),
    ).toEqual([]);
  });

  it.each([
    ["no catch", "main();"],
    [
      "a catch that prints the raw message",
      "try { main(); } catch (e) { console.error(e.message); }",
    ],
    [
      "a catch that prints another value",
      "try { main(); } catch (e) { console.error(errorForLog(x)); }",
    ],
    ["a catch in a comment", "main(); // catch (e) { errorForLog(e) }"],
  ])("[GUARD-009] the check flags %s", (_case, source) => {
    expect(catchesAndPrints(source)).toBe(false);
  });

  it("[GUARD-009] the check allows a catch that prints through errorForLog", () => {
    expect(
      catchesAndPrints(
        "try { main(); } catch (e) { console.error(`x: ${errorForLog(e)}`); process.exit(1); }",
      ),
    ).toBe(true);
  });
});

describe("entry points that can't load ./log.mjs or ./forbidden.mjs [GUARD-009]", () => {
  const ENTRY_POINTS = [
    "guard-git.mjs",
    "spec-check.mjs",
    "stop-spec-check.mjs",
  ];
  /** The modules guard-git.mjs loads from its own directory. */
  const MODULES = ["log.mjs", "forbidden.mjs"];
  /** The name of the copy's directory: it ends up in a missing module's message. */
  const NAME = `${HOSTILE}\u2028\u2029\u007f`;
  const BROKEN = "export const escapeForLog = ;\n";

  /** A copy of the entry points and their modules, with `module` missing or holding a syntax error. */
  function copy(module: string, state: "missing" | "broken"): string {
    const dir = join(tempDir("entry-load-"), NAME);
    mkdirSync(dir, { recursive: true });
    for (const f of [...ENTRY_POINTS, ...MODULES])
      copyFileSync(join(root, f), join(dir, f));
    if (state === "broken") writeFileSync(join(dir, module), BROKEN);
    else rmSync(join(dir, module));
    return dir;
  }

  /** The message of the error importing `file` throws. */
  function importError(file: string): string {
    const r = spawnSync(
      process.execPath,
      [
        "--no-env-file",
        "-e",
        "try { await import(process.argv[1]); } catch (e) { process.stdout.write(e.message); }",
        pathToFileURL(file).href,
      ],
      { env: testEnv(), encoding: "utf8", timeout: 20000 },
    );
    return r.stdout;
  }

  /** Runs entry point `f` of the copy `dir`, in `dir`. */
  function run(dir: string, f: string, input = "{}") {
    return spawnSync(process.execPath, ["--no-env-file", join(dir, f)], {
      cwd: dir,
      env: testEnv({ CLAUDE_PROJECT_DIR: dir }),
      input,
      encoding: "utf8",
      timeout: 20000,
    });
  }

  const GIT = JSON.stringify({ tool_input: { command: "git commit -n -m x" } });

  /** Each entry point, the input it reads, the status it fails with, the prefix of its error line and the modules it loads. */
  const LOADS: [string, string, number, string, string[]][] = [
    [
      "guard-git.mjs",
      GIT,
      2,
      "Blocked by guard-git/guard-git.mjs: guard-git failed, so this git command is blocked: ",
      ["log.mjs", "forbidden.mjs"],
    ],
    ["spec-check.mjs", "{}", 1, "spec-check: ", ["log.mjs"]],
    ["stop-spec-check.mjs", "{}", 1, "stop-spec-check: ", ["log.mjs"]],
  ];

  it("[GUARD-009] the copied and load-tested entry points are exactly the executable scripts", () => {
    const scanned = scannedEntryPoints();
    expect(ENTRY_POINTS).toEqual(scanned);
    expect(LOADS.map(([f]) => f)).toEqual(scanned);
  });

  describe.each(
    MODULES.flatMap((m) =>
      (["missing", "broken"] as const).map((s) => [m, s] as const),
    ),
  )("with %s %s", (module, state) => {
    it.each(LOADS.filter(([, , , , loaded]) => loaded.includes(module)))(
      "[GUARD-009] %s prints the error as one escaped line and fails",
      (f, input, status, prefix) => {
        const dir = copy(module, state);
        const r = run(dir, f, input);
        const out = r.stdout + r.stderr;
        expect(r.status, out).toBe(status);
        expect(r.stdout).toBe("");
        expect(r.stderr.startsWith(prefix), out).toBe(true);
        expect(r.stderr.endsWith("\n"), out).toBe(true);
        const quoted = r.stderr.slice(prefix.length, -1);
        expect(quoted).not.toContain("\n");
        const message = JSON.parse(quoted) as string;
        // The entry point's own escape agrees with escapeForLog.
        expect(quoted).toBe(escapeForLog(message));
        if (state === "missing")
          expect(message).toBe(
            "Cannot find module './" +
              module +
              "' imported from " +
              join(realpathSync(dir), f),
          );
        else expect(message).toBe(importError(join(dir, module)));
        expectNoCommand(out);
      },
    );

    it("[GUARD-009] guard-git lets a command without git run", () => {
      const r = run(
        copy(module, state),
        "guard-git.mjs",
        JSON.stringify({ tool_input: { command: "ls" } }),
      );
      expect(r.status, r.stderr).toBe(0);
      expect(r.stderr).toBe("");
    });
  });

  /** The specifiers of the static `import` and `export … from` statements in `source`. */
  function staticImports(source: string): string[] {
    const { stripped } = lex(source);
    return [
      ...stripped.matchAll(
        /^\s*(?:import(?!\s*[(.])|export\b[^;]*?\bfrom)[^;"']*?["']([^"']+)["']/gm,
      ),
    ].map((m) => m[1]!);
  }

  /** The positions of the dynamic `import(` calls in `source` that are not inside a top-level `try` block. */
  function importsOutsideTry(source: string): number[] {
    const { masked } = lex(source);
    const tries = [...masked.matchAll(/\btry\s*\{/g)]
      .filter((m) => topLevel(masked, m.index))
      .map((m) => {
        const open = m.index + m[0].length - 1;
        let depth = 0;
        let end = open;
        for (; end < masked.length; end++) {
          if (masked[end] === "{") depth++;
          else if (masked[end] === "}" && --depth === 0) break;
        }
        return [open, end] as const;
      });
    return [...masked.matchAll(/\bimport\s*\(/g)]
      .map((m) => m.index)
      .filter((i) => !tries.some(([open, end]) => open < i && i < end));
  }

  it("[GUARD-009] each imports only node: modules statically, and loads the rest in a top-level try", () => {
    const problems = ENTRY_POINTS.flatMap((f) => {
      const source = readFileSync(join(root, f), "utf8");
      return [
        ...staticImports(source)
          .filter((s) => !s.startsWith("node:"))
          .map((s) => `${f} imports ${s} statically`),
        ...importsOutsideTry(source).map(
          (i) => `${f} imports a module outside a top-level try at ${i}`,
        ),
      ];
    });
    expect(problems).toEqual([]);
    expect(
      ENTRY_POINTS.every((f) =>
        readFileSync(join(root, f), "utf8").includes("import("),
      ),
    ).toBe(true);
  });

  it.each([
    ['import { a } from "./cli.mjs";\n', ["./cli.mjs"]],
    ['import {\n  a,\n  b,\n} from "../x.mjs";\n', ["../x.mjs"]],
    ['import "./side.mjs";\n', ["./side.mjs"]],
    ['export { a } from "./y.mjs";\n', ["./y.mjs"]],
    [
      'import { a } from "node:fs";\nconst m = await import("./z.mjs");\n',
      ["node:fs"],
    ],
    ['// import { a } from "./c.mjs";\n', []],
  ])("[GUARD-009] the static-import scan reads %j", (source, expected) => {
    expect(staticImports(source)).toEqual(expected);
  });

  it.each([
    ['const m = await import("./a.mjs");\n', 1],
    [
      'function f() { try { return import("./a.mjs"); } catch (e) { g(e); } }\n',
      1,
    ],
    ['try { await import("./a.mjs"); } catch (e) { g(e); }\n', 0],
    [
      'if (import.meta.main) { try { await import("./a.mjs"); } catch (e) { g(e); } }\n',
      0,
    ],
    ['// import("./a.mjs")\n', 0],
  ])("[GUARD-009] the dynamic-import scan reads %j", (source, outside) => {
    expect(importsOutsideTry(source)).toHaveLength(outside);
  });

  it.each([
    [
      "a catch inside a function",
      "function f() { try { g(); } catch (e) { console.error(errorForLog(e)); } }\nf();",
    ],
    [
      "a catch inside another block",
      "if (x) { try { g(); } catch (e) { console.error(errorForLog(e)); } }",
    ],
  ])("[GUARD-009] the entry-point check flags %s", (_case, source) => {
    expect(catchesAndPrints(source)).toBe(false);
  });

  it.each([
    [
      "a module-level catch",
      "try { main(); } catch (e) { console.error(errorForLog(e)); }",
    ],
    [
      "a catch in the import.meta.main block",
      "if (import.meta.main) {\n  try { main(); } catch (e) { console.error(errorForLog(e)); }\n}",
    ],
  ])("[GUARD-009] the entry-point check allows %s", (_case, source) => {
    expect(catchesAndPrints(source)).toBe(true);
  });
});

describe("guard-git.mjs log escaping [GUARD-009]", () => {
  const BLOCKED = "Blocked by guard-git/guard-git.mjs: ";
  const HOOKS =
    "the git hooks in guard-git/githooks/ that refuse PDFs and raw/ output";
  const GUARDED = "guard-git, scripts/repo-guard.mjs, scripts/cli.mjs";

  /** What git writes to stderr for `args` in `dir`, trimmed. */
  function gitStderr(dir: string, ...args: string[]): string {
    return spawnSync("git", args, {
      cwd: dir,
      env: testEnv(),
      encoding: "utf8",
    }).stderr.trim();
  }

  function hook(command: string, project?: string) {
    return spawnSync(
      process.execPath,
      ["--no-env-file", join(root, "guard-git.mjs")],
      {
        cwd: root,
        env: testEnv(
          project === undefined ? {} : { CLAUDE_PROJECT_DIR: project },
        ),
        input: JSON.stringify({ tool_input: { command } }),
        encoding: "utf8",
        timeout: 20000,
      },
    );
  }

  it("[GUARD-009] prints a rejected path escaped", () => {
    const path = `a${HOSTILE}\u2028\u007f.pdf`;
    const r = hook(`git add '${path}'`);
    expect(r.status).toBe(2);
    expect(r.stderr).toBe(
      `${BLOCKED}source PDFs / raw extraction output must never be committed: ${escapeForLog(path)}\n`,
    );
    expectNoCommand(r.stdout + r.stderr);
  });

  it("[GUARD-009] prints a core.hooksPath value escaped", () => {
    const dir = tempDir("log-hook-");
    spawnSync("git", ["init", "-q"], { cwd: dir, env: testEnv() });
    spawnSync("git", ["config", "core.hooksPath", HOSTILE], {
      cwd: dir,
      env: testEnv(),
    });
    const r = hook("git commit -m x", dir);
    expect(r.status).toBe(2);
    expect(r.stderr).toBe(
      `${BLOCKED}core.hooksPath is ${escapeForLog(HOSTILE)}, not "guard-git/githooks", so the git hooks in guard-git/githooks/ that refuse PDFs and raw/ output would not run. Run scripts/setup-claude.sh first.\n`,
    );
    expectNoCommand(r.stdout + r.stderr);
  });

  it("[GUARD-009] prints what git writes to stderr escaped", () => {
    const dir = tempDir("log-hook-");
    spawnSync("git", ["init", "-q"], { cwd: dir, env: testEnv() });
    writeFileSync(join(dir, ".git", "config"), `[core\n${HOSTILE}`);
    const r = hook("git commit -m x", dir);
    expect(r.status).toBe(2);
    expect(r.stdout).toBe("");
    expect(r.stderr).toBe(
      `${BLOCKED}could not read core.hooksPath (git exited 128: ${escapeForLog(gitStderr(dir, "config", "--get", "core.hooksPath"))}), so ${HOOKS} would not run. Run scripts/setup-claude.sh first.\n`,
    );
    expectNoCommand(r.stdout + r.stderr);
  });

  it("[GUARD-009] prints what git writes to stderr when it can't read core.hooksPath escaped", () => {
    const dir = join(tempDir("log-hook-"), "h#x");
    mkdirSync(dir);
    writeFileSync(join(dir, ".git"), "gitdir: /nonexistent/h#x\n");
    const r = hook("git commit -m x", dir);
    expect(r.status).toBe(2);
    const git = gitStderr(dir, "config", "--get", "core.hooksPath");
    expect(git).toContain("#");
    expect(r.stdout).toBe("");
    expect(r.stderr).toBe(
      `${BLOCKED}could not read core.hooksPath (git exited 128: ${escapeForLog(git)}), so ${HOOKS} would not run. Run scripts/setup-claude.sh first.\n`,
    );
  });

  it("[GUARD-009] prints what git writes to stderr when it can't compare the guarded files escaped", () => {
    const dir = tempDir("log-hook-");
    spawnSync("git", ["init", "-q"], { cwd: dir, env: testEnv() });
    spawnSync("git", ["config", "core.hooksPath", "guard-git/githooks"], {
      cwd: dir,
      env: testEnv(),
    });
    spawnSync("git", ["config", "status.showUntrackedFiles", "x#y"], {
      cwd: dir,
      env: testEnv(),
    });
    const r = hook("git commit -m x", dir);
    expect(r.status).toBe(2);
    const git = gitStderr(
      dir,
      "-c",
      "core.fsmonitor=false",
      "status",
      "--porcelain",
      "--ignored",
      "--untracked-files=all",
      "--",
      "guard-git",
      "scripts/repo-guard.mjs",
      "scripts/cli.mjs",
    );
    expect(git).toContain("x#y");
    expect(r.stdout).toBe("");
    expect(r.stderr).toBe(
      `${BLOCKED}could not compare ${GUARDED} with HEAD (git exited 128: ${escapeForLog(git)}), so ${HOOKS} may not run as committed.\n`,
    );
  });

  it("[GUARD-009] prints an error that is not a plain Error once", () => {
    const missing = join(tempDir("log-hook-"), "missing");
    const r = hook("git commit -m x", missing);
    expect(r.status).toBe(2);
    const { error } = spawnSync("git", ["config", "--get", "core.hooksPath"], {
      cwd: missing,
      env: testEnv(),
    });
    // A missing git binary reports a different message from a missing directory.
    const noBinary = spawnSync("git", ["config", "--get", "core.hooksPath"], {
      cwd: root,
      env: { ...testEnv(), PATH: join(tempDir("log-hook-"), "bin") },
    }).error;
    expect(noBinary?.message).toBeDefined();
    expect(error?.message).not.toBe(noBinary?.message);
    expect(r.stderr).toBe(
      `${BLOCKED}could not read core.hooksPath (${errorForLog(error)}), so ${HOOKS} would not run. Run scripts/setup-claude.sh first.\n`,
    );
  });
});
