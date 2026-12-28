// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/release.md: Bun is the runtime and package manager (RELEASE-007, RELEASE-010); and for
// docs/specs/data-pipeline.md: the git and Claude Code hooks run on Bun without tree config (DATA-037, DATA-038, DATA-039).
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  inspectPreload,
  PLANTED_OPTIONS,
  plantBunConfig,
  TSCONFIGS,
} from "./helpers/bun-stub.ts";
import { testEnv } from "./helpers/env.ts";
import { committedLock, committedPackageJson } from "./helpers/lock.ts";
import { removeTempDirs, tempDir } from "./helpers/workflow.ts";

// Tests here start processes, which can take seconds on a slow CI runner.
vi.setConfig({ testTimeout: 30_000 });

const root = join(import.meta.dirname, "..");
const read = (path: string): string => readFileSync(join(root, path), "utf8");
const pkg = JSON.parse(committedPackageJson(root)) as {
  packageManager: string;
  engines: Record<string, string>;
  scripts: Record<string, string>;
};

const BUN_SCRIPTS: Record<string, string> = {
  validate: "bun tools/validate.ts sources",
  "validate:fixtures": "bun tools/validate.ts fixtures/sources --fixtures",
  bundle: "bun tools/bundle.ts",
  attribution: "bun tools/attribution.ts",
  "attribution:check": "bun tools/attribution.ts --check",
  test: "bun --bun vitest run",
  "spec:check":
    "bun guard-git/spec-check.mjs --refs CLAUDE.md docs/versioning.md README.md ATTRIBUTION.md",
  guard: "bun scripts/repo-guard.mjs",
  "release:check": "bun scripts/release.mjs check",
};

describe("Bun as runtime and package manager", () => {
  it("[RELEASE-007] [RELEASE-010] bunfig.toml turns off .env loading and crash reports, links in isolation, runs tools on Bun and sets bun fmt's ignore patterns", () => {
    expect(read("bunfig.toml")).toBe(
      [
        "env = false",
        "telemetry = false",
        "",
        "[install]",
        'linker = "isolated"',
        "",
        "[run]",
        "bun = true",
        "",
        "[fmt]",
        "ignorePatterns = [",
        '  "guard-git/",',
        '  "LEGAL.md",',
        '  "ATTRIBUTION.md",',
        '  "/reserved-terms.yaml",',
        "]",
        "",
      ].join("\n"),
    );
  });

  it("[RELEASE-007] package.json names Bun 1.5.0 and no Node engine", () => {
    expect(pkg.packageManager).toBe("bun@1.5.0");
    expect(pkg.engines).toEqual({ bun: ">=1.5.0" });
  });

  it.each(Object.entries(BUN_SCRIPTS))(
    "[RELEASE-007] package script %s runs on Bun",
    (name, script) => {
      expect(pkg.scripts[name]).toBe(script);
    },
  );

  it("[DATA-034] checks runs every check but the tests together, and reports every failure", () => {
    expect(pkg.scripts["checks"]).toBe(
      "bun run --parallel --no-exit-on-error spec:check release:check lint typecheck validate validate:fixtures attribution:check",
    );
  });

  it("[RELEASE-007] no package script uses pnpm or node", () => {
    for (const [name, script] of Object.entries(pkg.scripts)) {
      expect(script, name).not.toContain("pnpm");
      expect(script, name).not.toMatch(/\bnode\b/);
    }
  });

  it("[RELEASE-007] every script's shebang is bun, except the guarded repo-guard.mjs", () => {
    const files = readdirSync(join(root, "scripts"))
      .filter((f) => f.endsWith(".mjs"))
      .map((f) => `scripts/${f}`);
    const checked = files.filter(
      (f) => f !== "scripts/repo-guard.mjs" && read(f).startsWith("#!"),
    );
    expect(checked.length).toBeGreaterThan(0);
    for (const f of checked)
      expect(read(f).split("\n")[0], f).toBe("#!/usr/bin/env bun");
  });

  it("[RELEASE-007] the tools have no shebang", () => {
    const files = readdirSync(join(root, "tools")).filter((f) =>
      f.endsWith(".ts"),
    );
    expect(files.length).toBeGreaterThan(0);
    for (const f of files)
      expect(read(`tools/${f}`).startsWith("#!"), f).toBe(false);
  });

  it("[RELEASE-007] the repository commits bun.lock and has no pnpm files", () => {
    expect(committedLock(root)).not.toBe("");
    expect(existsSync(join(root, "pnpm-lock.yaml"))).toBe(false);
    expect(existsSync(join(root, "pnpm-workspace.yaml"))).toBe(false);
  });
});

afterAll(removeTempDirs);

const PRE_TOOL_USE =
  'f=$(mktemp) || exit 2; env -u BUN_OPTIONS -u BUN_INSPECT -u BUN_INSPECT_PRELOAD -u BUN_INSPECT_CONNECT_TO bun --no-env-file --config="$f" --tsconfig-override="$f" "${CLAUDE_PROJECT_DIR}/guard-git/guard-git.mjs"; s=$?; rm -f "$f"; [ "$s" -eq 0 ] || exit 2';
const STOP_PREFIX =
  'f=$(mktemp) || exit 0; env -u BUN_OPTIONS -u BUN_INSPECT -u BUN_INSPECT_PRELOAD -u BUN_INSPECT_CONNECT_TO bun --no-env-file --config="$f" --tsconfig-override="$f" "${CLAUDE_PROJECT_DIR}/guard-git/stop-spec-check.mjs"';
const STOP_SUFFIX = '; s=$?; rm -f "$f"; exit $s';
const STOP = `${STOP_PREFIX} --refs CLAUDE.md docs/versioning.md README.md ATTRIBUTION.md${STOP_SUFFIX}`;

const settings = JSON.parse(read(".claude/settings.json")) as {
  permissions: { allow: string[] };
  hooks: {
    PreToolUse: { hooks: { command: string }[] }[];
    Stop: { hooks: { command: string }[] }[];
  };
};
const preToolUse = settings.hooks.PreToolUse[0]!.hooks[0]!.command;
const stop = settings.hooks.Stop[0]!.hooks[0]!.command;

/**
 * Plants with `plantBunConfig` what Bun would read from `dir`, with only `tsconfig` of the cwd configs (a tsconfig.json
 * shadows a jsconfig.json). Returns the env that adds BUN_OPTIONS and BUN_INSPECT_PRELOAD, and the preload's record.
 */
function plant(dir: string, tsconfig: (typeof TSCONFIGS)[number]) {
  plantBunConfig(dir, tsconfig);
  const preload = inspectPreload(tempDir("inspect-preload-"));
  return {
    env: { BUN_OPTIONS: PLANTED_OPTIONS, ...preload.env },
    ran: preload.ran,
  };
}

describe("hooks on Bun without tree config", () => {
  it("[DATA-037] settings run each Claude Code hook on Bun without BUN_OPTIONS, BUN_INSPECT*, .env or the tree's bunfig.toml and tsconfig", () => {
    expect(preToolUse).toBe(PRE_TOOL_USE);
    expect(stop).toBe(STOP);
  });

  it("[DATA-037] the guard-git hook command exits 2 when bun can't be started", () => {
    const dir = tempDir("toolchain-nobun-");
    const result = spawnSync("sh", ["-c", preToolUse], {
      cwd: dir,
      env: testEnv({ PATH: "/usr/bin:/bin", CLAUDE_PROJECT_DIR: root }),
      input: JSON.stringify({ tool_input: { command: "ls" } }),
      encoding: "utf8",
    });
    expect(existsSync("/usr/bin/bun") || existsSync("/bin/bun")).toBe(false);
    expect(result.status).toBe(2);
  });

  it.each(TSCONFIGS)(
    "[DATA-037] the guard-git hook command blocks with planted config, BUN_INSPECT_PRELOAD and a %s paths mapping",
    (tsconfig) => {
      const dir = tempDir("toolchain-guard-");
      expect(
        spawnSync("git", ["init", "-q"], { cwd: dir, env: testEnv() }).status,
      ).toBe(0);
      expect(
        spawnSync("git", ["config", "core.hooksPath", "guard-git/githooks"], {
          cwd: dir,
          env: testEnv(),
        }).status,
      ).toBe(0);
      mkdirSync(join(dir, "scripts"));
      mkdirSync(join(dir, "guard-git/githooks"), { recursive: true });
      const files = [
        "guard-git/guard-git.mjs",
        "guard-git/forbidden.mjs",
        "guard-git/log.mjs",
        "scripts/repo-guard.mjs",
        "scripts/cli.mjs",
        ...readdirSync(join(root, "guard-git/githooks")).map(
          (f) => `guard-git/githooks/${f}`,
        ),
      ];
      for (const f of files) {
        copyFileSync(join(root, f), join(dir, f));
        chmodSync(join(dir, f), statSync(join(root, f)).mode);
      }
      const planted = plant(dir, tsconfig);
      const result = spawnSync("sh", ["-c", preToolUse], {
        cwd: dir,
        env: testEnv({
          HOME: process.env["HOME"],
          CLAUDE_PROJECT_DIR: dir,
          ...planted.env,
        }),
        input: JSON.stringify({
          tool_input: { command: "git commit --no-verify -m x" },
        }),
        encoding: "utf8",
      });
      expect(result.status).toBe(2);
      expect(
        result.stderr.startsWith("Blocked by guard-git/guard-git.mjs:"),
      ).toBe(true);
      expect(existsSync(join(dir, "planted"))).toBe(false);
      expect(planted.ran()).toEqual([]);
    },
  );

  it("[DATA-037] the Stop command runs guard-git's hook with the options of spec:check", () => {
    const options = pkg.scripts["spec:check"]!.slice(
      "bun guard-git/spec-check.mjs".length,
    );
    expect(stop).toBe(`${STOP_PREFIX}${options}${STOP_SUFFIX}`);
  });

  it("[DATA-037] the spec tooling is guard-git's, linked in and not copied", () => {
    const listed = spawnSync("git", ["ls-files"], {
      cwd: root,
      env: testEnv(),
      encoding: "utf8",
    });
    expect(listed.status).toBe(0);
    const tracked = listed.stdout.split("\n");
    const tooling = tracked.filter(
      (f) =>
        /(^|\/)(spec-check|stop-spec-check)\.mjs$/.test(f) &&
        !f.startsWith("guard-git/"),
    );
    expect(tooling).toEqual([]);
    const agents = readdirSync(join(root, "guard-git/agents"));
    expect(agents).toContain("spec-auditor.md");
    const links = {
      ".claude/skills/spec-gap-audit": "../../guard-git/skills/spec-gap-audit",
      ...Object.fromEntries(
        agents.map((a) => [
          `.claude/agents/${a}`,
          `../../guard-git/agents/${a}`,
        ]),
      ),
    };
    for (const [link, target] of Object.entries(links)) {
      expect(lstatSync(join(root, link)).isSymbolicLink(), link).toBe(true);
      expect(
        spawnSync("git", ["ls-files", "-s", "--", link], {
          cwd: root,
          env: testEnv(),
          encoding: "utf8",
        }).stdout,
        link,
      ).toMatch(/^120000 /);
      expect(readlinkSync(join(root, link)), link).toBe(target);
      expect(existsSync(join(root, link)), link).toBe(true);
    }
  });

  it("[DATA-038] the allowlist names each Bun command it allows", () => {
    const allow = settings.permissions.allow;
    expect(allow.filter((e) => e.startsWith("Bash(bun"))).toEqual([
      "Bash(bun install)",
      "Bash(bun install --frozen-lockfile)",
      "Bash(bun run validate)",
      "Bash(bun run validate:fixtures)",
      "Bash(bun run bundle)",
      "Bash(bun run attribution)",
      "Bash(bun run attribution:check)",
      "Bash(bun run lint)",
      "Bash(bun run format)",
      "Bash(bun run typecheck)",
      "Bash(bun run test)",
      "Bash(bun run spec:check)",
      "Bash(bun run guard)",
      "Bash(bun run release:check)",
      "Bash(bun run checks)",
      "Bash(bun guard-git/spec-check.mjs)",
      "Bash(bun guard-git/spec-check.mjs *)",
      "Bash(bun scripts/repo-guard.mjs)",
    ]);
    for (const e of allow) expect(e).not.toMatch(/\b(pnpm|node|bunx)\b/);
  });
});

/** A temp project with a copy of `guard-git/` (without node_modules), the empty `--refs` files of `spec:check`, and one requirement that a test cites unless `cited` is false. */
function specProject(cited: boolean): string {
  const dir = tempDir("toolchain-spec-");
  cpSync(join(root, "guard-git"), join(dir, "guard-git"), {
    recursive: true,
    filter: (src) => !src.split("/").includes("node_modules"),
  });
  mkdirSync(join(dir, "docs/specs"), { recursive: true });
  mkdirSync(join(dir, "test"));
  for (const f of [
    "CLAUDE.md",
    "docs/versioning.md",
    "README.md",
    "ATTRIBUTION.md",
  ])
    writeFileSync(join(dir, f), "");
  writeFileSync(
    join(dir, "docs/specs/x.md"),
    `---\nstatus: implemented\nowner: o\n---\n# X\n\nx.\n\n## Requirements\n\n- **[${"X"}-001]** It works.\n`,
  );
  writeFileSync(
    join(dir, "test/x.test.ts"),
    `it("${cited ? `[${"X"}-001] ` : ""}works", () => {});\n`,
  );
  return dir;
}

describe("spec tooling in a host project", () => {
  const run = (command: string, dir: string, input = "") =>
    spawnSync("sh", ["-c", command], {
      cwd: dir,
      env: testEnv({ HOME: process.env["HOME"], CLAUDE_PROJECT_DIR: dir }),
      input,
      encoding: "utf8",
    });

  it("[DATA-037] the Stop command reports a failing spec check as one systemMessage and exits 0", () => {
    const result = run(stop, specProject(false), "{}");
    expect(result.status).toBe(0);
    const out = JSON.parse(result.stdout) as Record<string, unknown>;
    expect(out["systemMessage"]).toEqual(expect.stringContaining(`${"X"}-001`));
    expect(result.stdout.trim().split("\n")).toHaveLength(1);
  });

  it("[DATA-037] the Stop command is silent and exits 0 when the spec check passes", () => {
    const result = run(stop, specProject(true), "{}");
    expect({ status: result.status, stdout: result.stdout }).toEqual({
      status: 0,
      stdout: "",
    });
  });

  it("[DATA-039] spec:check skips guard-git/ by default: a test there citing an unknown ID is ignored", () => {
    const dir = specProject(true);
    const command = pkg.scripts["spec:check"]!;
    expect(run(command, dir).status).toBe(0);
    mkdirSync(join(dir, "guard-git/planted"));
    writeFileSync(
      join(dir, "guard-git/planted/p.test.ts"),
      `it("[${"ZZZ"}-999] planted", () => {});\n`,
    );
    const unskipped = run(`${command} --skip none`, dir);
    expect(unskipped.status).not.toBe(0);
    expect(unskipped.stdout).toContain(`${"ZZZ"}-999`);
    expect(run(command, dir).status).toBe(0);
  });
});

type Manifest = Record<string, unknown>;
const DEPENDENCY_SECTIONS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
  "overrides",
  "resolutions",
  "catalog",
  "catalogs",
];

const FORBIDDEN_KEY = /(^|[/>])(typescript|oxlint-tsgolint)(@.*)?$/;
const FORBIDDEN_ALIAS = /^npm:(typescript|oxlint-tsgolint)(@|$)/;
const namesForbidden = (key: string): boolean => FORBIDDEN_KEY.test(key);
const aliasForbidden = (value: string): boolean => FORBIDDEN_ALIAS.test(value);

const walk = (path: string, node: unknown, out: string[]): void => {
  if (typeof node === "string") {
    if (aliasForbidden(node)) out.push(`${path}: ${node}`);
    return;
  }
  if (node === null || typeof node !== "object") return;
  for (const [key, value] of Object.entries(node)) {
    if (namesForbidden(key)) out.push(`${path}.${key}`);
    walk(`${path}.${key}`, value, out);
  }
};

const forbiddenEntries = (manifest: Manifest): string[] => {
  const out: string[] = [];
  const roots: [string, Manifest][] = [["", manifest]];
  const workspaces = manifest["workspaces"];
  if (
    workspaces !== null &&
    typeof workspaces === "object" &&
    !Array.isArray(workspaces)
  )
    roots.push(["workspaces", workspaces as Manifest]);
  for (const [prefix, root] of roots) {
    for (const section of DEPENDENCY_SECTIONS) {
      if (section in root)
        walk(
          prefix === "" ? section : `${prefix}.${section}`,
          root[section],
          out,
        );
    }
  }
  return out;
};

describe("No TypeScript or tsgolint dependency", () => {
  const manifests = (): string[] => {
    const r = spawnSync("git", ["ls-files", "-z", "--", "*package.json"], {
      cwd: root,
      encoding: "utf8",
      env: testEnv(),
    });
    expect(r.status, r.stderr).toBe(0);
    return r.stdout
      .split("\0")
      .filter((f) => f !== "" && !f.startsWith("guard-git/"));
  };
  it("[DATA-023] no tracked package.json outside guard-git names typescript or oxlint-tsgolint in any dependency section, override, resolution or catalog", () => {
    const files = manifests();
    expect(files).toContain("package.json");
    const offenders: string[] = [];
    for (const file of files) {
      const manifest = JSON.parse(
        readFileSync(join(root, file), "utf8"),
      ) as Manifest;
      for (const hit of forbiddenEntries(manifest))
        offenders.push(`${file} ${hit}`);
    }
    expect(offenders).toEqual([]);
  });

  it("[DATA-023] the manifest predicate rejects every forbidden form", () => {
    const forms: Manifest[] = [
      { dependencies: { typescript: "^6.0.0" } },
      { devDependencies: { typescript: "*" } },
      { peerDependencies: { typescript: ">=6" } },
      { optionalDependencies: { "oxlint-tsgolint": "1.0.0" } },
      { devDependencies: { ts7: "npm:typescript@7.0.2" } },
      { overrides: { typescript: "7.0.2" } },
      { overrides: { foo: { typescript: "7.0.2" } } },
      { resolutions: { "foo/typescript": "7.0.2" } },
      { catalog: { typescript: "7.0.2" } },
      { catalogs: { tools: { "oxlint-tsgolint": "1.0.0" } } },
      { workspaces: { catalog: { typescript: "7.0.2" } } },
      { workspaces: { catalogs: { tools: { ts: "npm:typescript@7.0.2" } } } },
      { overrides: { typescript: { ".": "7.0.2" } } },
      { devDependencies: { foo: "npm:typescript" } },
      { devDependencies: { foo: "npm:oxlint-tsgolint" } },
      { overrides: { "foo>typescript": "7.0.2" } },
    ];
    for (const form of forms)
      expect(forbiddenEntries(form), JSON.stringify(form)).not.toEqual([]);
    expect(
      forbiddenEntries({
        devDependencies: { oxlint: "1.0.0", tsrs: "7.1.0-rc.5" },
        workspaces: ["a"],
      }),
    ).toEqual([]);
  });
});
