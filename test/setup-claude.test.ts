// SPDX-License-Identifier: Apache-2.0
// scripts/setup-claude.sh: core.hooksPath and the Claude Code plugins (DATA-022).
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { inspectPreload } from "./helpers/bun-stub.ts";
import { testEnv } from "./helpers/env.ts";
import { removeTempDirs, root as REPO, tempDir } from "./helpers/workflow.ts";

afterAll(removeTempDirs);

/**
 * A stub `claude` that prints `list.json` for `plugin list --json` and exits with `list-rc`,
 * and logs each `plugin install` and exits with `install-rc`.
 */
const CLAUDE_STUB = `#!/usr/bin/env bash
d=$(dirname "$0")
if [ "$1 $2 $3" = "plugin list --json" ]; then cat "$d/list.json"; exit "$(cat "$d/list-rc")"; fi
if [ "$1 $2" = "plugin install" ]; then shift 2; echo "$*" >> "$d/installs.log"; exit "$(cat "$d/install-rc")"; fi
exit 2
`;

/** The `git` and `bash` that `which` finds, linked into `bin` so that `PATH` needs no directory that also holds a real `node` or `typescript-language-server`. */
function linkTool(bin: string, name: string) {
  const found = execFileSync("which", [name], { encoding: "utf8", env: testEnv() }).trim();
  symlinkSync(found, join(bin, name));
}

/** `text` as one literal word for /bin/sh. */
function sq(text: string) {
  return `'${text.replaceAll("'", "'\\''")}'`;
}

/** A stub `bun` that logs `add -g` and `pm bin -g`, and hands everything else to the real Bun. */
function bunStub(bin: string, globalDir: string, globalBin: string | undefined) {
  const [qBin, qDir, qBinOut] = [sq(bin), sq(globalDir), sq(globalBin ?? bin)];
  const stub = `#!/bin/sh
if [ "$1 $2" = "add -g" ]; then
  echo "$*" >> ${qBin}/bun.log
  mkdir -p ${qDir}/node_modules/typescript-language-server/lib
  printf 'stub cli\n' > ${qDir}/node_modules/typescript-language-server/lib/cli.mjs
  ${globalBin === undefined ? `ln -sf ${qDir}/node_modules/typescript-language-server/lib/cli.mjs ${qBin}/typescript-language-server` : ":"}
  exit 0
fi
if [ "$1 $2 $3" = "pm bin -g" ]; then echo ${qBinOut}; exit 0; fi
exec "${process.execPath}" --no-env-file "$@"
`;
  writeFileSync(join(bin, "bun"), stub);
  chmodSync(join(bin, "bun"), 0o755);
}

/** Runs a copy of setup-claude.sh in a new git repository; `installed` is what `claude plugin list --json` prints (a string as is). */
function setup(installed: unknown, installRc = 0, listRc = 0, withServer = true, globalBin?: string, globalName = "global", shell = "bash") {
  const repo = tempDir("setup-claude-");
  mkdirSync(join(repo, "scripts"));
  copyFileSync(join(REPO, "scripts/setup-claude.sh"), join(repo, "scripts/setup-claude.sh"));
  execFileSync("git", ["init", "-q"], { cwd: repo, env: testEnv() });
  const bin = tempDir("setup-claude-bin-");
  writeFileSync(join(bin, "claude"), CLAUDE_STUB);
  chmodSync(join(bin, "claude"), 0o755);
  if (withServer) {
    writeFileSync(join(bin, "typescript-language-server"), "#!/bin/sh\n");
    chmodSync(join(bin, "typescript-language-server"), 0o755);
  }
  const globalDir = join(tempDir("setup-claude-global-"), globalName);
  linkTool(bin, "git");
  linkTool(bin, "bash");
  bunStub(bin, globalDir, globalBin);
  writeFileSync(join(bin, "node"), "#!/bin/sh\necho node must not run >&2\nexit 97\n");
  chmodSync(join(bin, "node"), 0o755);
  writeFileSync(join(bin, "list.json"), typeof installed === "string" ? installed : JSON.stringify(installed));
  writeFileSync(join(bin, "list-rc"), String(listRc));
  writeFileSync(join(bin, "install-rc"), String(installRc));
  writeFileSync(join(bin, "installs.log"), "");
  const res = spawnSync(shell, [join(repo, "scripts/setup-claude.sh")], {
    cwd: repo,
    encoding: "utf8",
    env: testEnv({ PATH: `${bin}:/usr/bin:/bin` }),
  });
  const installs = readFileSync(join(bin, "installs.log"), "utf8").split("\n").filter(Boolean);
  const hooksPath = spawnSync("git", ["config", "--get", "core.hooksPath"], { cwd: repo, encoding: "utf8", env: testEnv() }).stdout;
  return { res, installs, hooksPath, bin, globalDir };
}

describe("setup-claude.sh", () => {
  it("[DATA-022] leaves an existing wrapper alone when Bun's global bin is not on PATH", () => {
    const globalBin = tempDir("setup-claude-globalbin-");
    const wrapper = join(globalBin, "typescript-language-server");
    const text = `#!/bin/sh\nexec bun "/somewhere/cli.mjs" "$@"\n`;
    writeFileSync(wrapper, text);
    chmodSync(wrapper, 0o755);
    const { res } = setup([], 0, 0, false, globalBin);
    expect(res.status, res.stderr).toBe(0);
    expect(readFileSync(wrapper, "utf8")).toBe(text);
  });

  it("[DATA-022] installs typescript-language-server with Bun and runs it on Bun", () => {
    const { res, bin, globalDir } = setup([], 0, 0, false);
    expect(res.status, res.stderr).toBe(0);
    expect(readFileSync(join(bin, "bun.log"), "utf8")).toBe("add -g typescript-language-server typescript@6\n");
    const cli = join(globalDir, "node_modules/typescript-language-server/lib/cli.mjs");
    expect(readFileSync(cli, "utf8")).toBe("stub cli\n");
    const wrapper = join(bin, "typescript-language-server");
    const stat = lstatSync(wrapper);
    expect(stat.isSymbolicLink()).toBe(false);
    expect(stat.isFile()).toBe(true);
    expect(stat.mode & 0o777).toBe(0o755);
    expect(readFileSync(wrapper, "utf8")).toBe(
      `#!/bin/sh\nexec env -u BUN_OPTIONS -u BUN_INSPECT -u BUN_INSPECT_PRELOAD -u BUN_INSPECT_CONNECT_TO bun --no-env-file --config=/dev/null --tsconfig-override=/dev/null '${realpathSync(cli)}' "$@"\n`,
    );
  });

  it.each(["bash", "/bin/bash"].flatMap((shell) => [
    ["a space, a $ and a variable name", "a b$HOME`x\"y", shell],
    ["a single quote", "it's", shell],
    ["a command substitution", "$(touch pwned)", shell],
  ]))("[DATA-022] the typescript-language-server wrapper keeps an entry path with %s literal under %s", (_case, name, shell) => {
    const { res, bin, globalDir } = setup([], 0, 0, false, undefined, name, shell);
    expect(res.status, res.stderr).toBe(0);
    const cli = join(globalDir, "node_modules/typescript-language-server/lib/cli.mjs");
    writeFileSync(cli, 'console.log("server");\n');
    const wrapper = join(bin, "typescript-language-server");
    expect(readFileSync(wrapper, "utf8")).toContain(` bun --no-env-file --config=/dev/null --tsconfig-override=/dev/null ${sq(realpathSync(cli))} "$@"\n`);
    const bunBin = tempDir("setup-claude-realbun-");
    symlinkSync(process.execPath, join(bunBin, "bun"));
    const project = tempDir("setup-claude-project-");
    const run = spawnSync(wrapper, ["--stdio"], { cwd: project, encoding: "utf8", env: testEnv({ PATH: `${bunBin}:/usr/bin:/bin` }) });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toBe("server\n");
    expect(existsSync(join(project, "pwned"))).toBe(false);
  });

  it.each(["bash", "/bin/bash"])("[DATA-022] refuses an entry path that contains a newline under %s, leaving the link in place", (shell) => {
    const { res, bin } = setup([], 0, 0, false, undefined, "a\nb\x1b[31m\rc", shell);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain("/a?b?[31m?c/node_modules/");
    expect(res.stderr.split("").every((c) => c === "\n" || (c >= " " && c !== "\x7f"))).toBe(true);
    expect(lstatSync(join(bin, "typescript-language-server")).isSymbolicLink()).toBe(true);
  });

  it.each([
    ["a bunfig.toml preload", { "bunfig.toml": 'preload = ["./pre.js"]\n' }, {}],
    ["a .env file", { ".env": "PLANTED=env\n" }, {}],
    ["a tsconfig.json whose paths replace the entry", { "tsconfig.json": '{"compilerOptions":{"paths":{"*":["./p.js"]}}}\n' }, {}],
    ["a jsconfig.json whose paths replace the entry", { "jsconfig.json": '{"compilerOptions":{"paths":{"*":["./p.js"]}}}\n' }, {}],
    ["BUN_OPTIONS with a preload", {}, { BUN_OPTIONS: "--preload ./pre.js" }],
    ["BUN_INSPECT_PRELOAD", {}, "inspect"],
  ] as const)("[DATA-022] the typescript-language-server wrapper ignores %s in the project it runs in", (_case, files, extra) => {
    const { res, bin, globalDir } = setup([], 0, 0, false);
    expect(res.status, res.stderr).toBe(0);
    writeFileSync(join(globalDir, "node_modules/typescript-language-server/lib/cli.mjs"), 'console.log(`server ${process.env.PLANTED ?? "-"}`);\n');
    const project = tempDir("setup-claude-project-");
    writeFileSync(join(project, "pre.js"), 'console.log("preload");\n');
    writeFileSync(join(project, "p.js"), 'console.log("hijack");\n');
    for (const [name, text] of Object.entries(files)) writeFileSync(join(project, name), text);
    const bunBin = tempDir("setup-claude-realbun-");
    symlinkSync(process.execPath, join(bunBin, "bun"));
    const inspect = inspectPreload(tempDir("setup-claude-inspect-"));
    const vars = extra === "inspect" ? inspect.env : extra;
    const run = spawnSync(join(bin, "typescript-language-server"), ["--stdio"], {
      cwd: project,
      encoding: "utf8",
      env: testEnv({ PATH: `${bunBin}:/usr/bin:/bin`, ...vars }),
    });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toBe("server -\n");
    expect(inspect.ran()).toEqual([]);
  });

  it("[DATA-022] warns, naming the directory, when Bun's global bin is not on PATH, and still succeeds", () => {
    const globalBin = tempDir("setup-claude-globalbin-");
    const { res } = setup([], 0, 0, false, globalBin);
    expect(res.status, res.stderr).toBe(0);
    expect(res.stderr).toContain(`Warning: ${globalBin} is not on your PATH`);
    expect(res.stderr).toContain("Add it to PATH");
  });

  it("[DATA-022] does not warn when Bun's global bin is on PATH", () => {
    const { res } = setup([], 0, 0, false);
    expect(res.status, res.stderr).toBe(0);
    expect(res.stderr).not.toContain("Warning");
  });

  it("[DATA-022] skips a plugin installed for the user from another marketplace and installs the rest", () => {
    const { res, installs, hooksPath } = setup([{ id: "superpowers@anthropic-plugin-directory", scope: "user" }]);
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain("superpowers is already installed for your user (superpowers@anthropic-plugin-directory); skipping.");
    expect(installs).toEqual(["typescript-lsp@claude-plugins-official --scope project"]);
    expect(hooksPath).toBe("guard-git/githooks\n");
  });

  it("[DATA-022] installs both plugins when neither is installed for the user", () => {
    const { res, installs, hooksPath } = setup([
      { id: "superpowers@claude-plugins-official", scope: "project" },
      { id: "superpowers-extra@claude-plugins-official", scope: "user" },
    ]);
    expect(res.status, res.stderr).toBe(0);
    expect(installs).toEqual([
      "superpowers@claude-plugins-official --scope project",
      "typescript-lsp@claude-plugins-official --scope project",
    ]);
    expect(hooksPath).toBe("guard-git/githooks\n");
  });

  it.each([
    ["fails", "", 1],
    ["prints text that isn't JSON", "Installed plugins:", 0],
    ["prints JSON that isn't a list", "{}", 0],
  ])("[DATA-022] installs both plugins when the plugin list %s", (_case, output, listRc) => {
    const { res, installs } = setup(output, 0, listRc);
    expect(res.status, res.stderr).toBe(0);
    expect(installs).toEqual([
      "superpowers@claude-plugins-official --scope project",
      "typescript-lsp@claude-plugins-official --scope project",
    ]);
  });

  it("[DATA-022] stops when an install fails, after setting core.hooksPath", () => {
    const { res, installs, hooksPath } = setup([], 1);
    expect(res.status).not.toBe(0);
    expect(installs).toEqual(["superpowers@claude-plugins-official --scope project"]);
    expect(hooksPath).toBe("guard-git/githooks\n");
  });
});
