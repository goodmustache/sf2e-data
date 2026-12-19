// SPDX-License-Identifier: Apache-2.0
// Fake binaries written in JavaScript that a planted bunfig.toml, .env, tsconfig.json, BUN_OPTIONS or BUN_INSPECT
// variable can't reach (GUARD-001), and the plants that tests set up around them.
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The `BUN_OPTIONS` value whose preload is the plant's `p.js`, from the directory `plantBunConfig` filled. */
export const PLANTED_OPTIONS = "--preload ./p.js";

/** Variables that make Bun run code or change its options before the command: every untrusted-tree Bun run unsets them. */
export const BUN_RUNTIME_VARIABLES = [
  "BUN_OPTIONS",
  "BUN_INSPECT",
  "BUN_INSPECT_PRELOAD",
  "BUN_INSPECT_CONNECT_TO",
] as const;

const HIJACK = `${JSON.stringify({ compilerOptions: { paths: { "*": ["./p.js"] } } })}\n`;

/** The working-directory config files a planted-config test varies: Bun reads tsconfig.json, or jsconfig.json when there is none. */
export const TSCONFIGS = ["tsconfig.json", "jsconfig.json"] as const;

/**
 * Plants in `dir` what a Bun started there could pick up: a `bunfig.toml` preloading `p.js`, a `p.js` that writes
 * `dir/planted`, a `.env` setting `PLANTED=yes`, and `tsconfig` (with a `jsconfig.json` it shadows for `tsconfig.json`)
 * whose `paths` map every import, the entry script included, to `p.js`. Bun reads those two from its working directory
 * only (a tsconfig beside an imported file does nothing), so a plant matters to a command run with `dir` as its cwd.
 */
export function plantBunConfig(
  dir: string,
  tsconfig: (typeof TSCONFIGS)[number],
): void {
  writeFileSync(join(dir, "bunfig.toml"), 'preload = ["./p.js"]\n');
  writeFileSync(
    join(dir, "p.js"),
    `require("node:fs").writeFileSync(${JSON.stringify(join(dir, "planted"))}, "yes");\n`,
  );
  writeFileSync(join(dir, ".env"), "PLANTED=yes\n");
  writeFileSync(join(dir, tsconfig), HIJACK);
  if (tsconfig === "tsconfig.json")
    writeFileSync(join(dir, "jsconfig.json"), HIJACK);
}

/**
 * Writes `dir/preload.mjs`, which Bun runs ahead of the entry script when `BUN_INSPECT_PRELOAD` names it, even with
 * `--no-env-file`, `--config` and `--tsconfig-override`. It appends the entry script's path to `dir/marker`, then exits 0
 * unless `exit` is false. `env` sets the variable; `ran()` lists the entry scripts it ran ahead of.
 */
export function inspectPreload(
  dir: string,
  exit = true,
): { env: { BUN_INSPECT_PRELOAD: string }; ran: () => string[] } {
  const file = join(dir, "preload.mjs");
  const marker = join(dir, "marker");
  writeFileSync(
    file,
    `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(marker)}, \`\${process.argv[1]}\\n\`);\n${exit ? "process.exit(0);\n" : ""}`,
  );
  return {
    env: { BUN_INSPECT_PRELOAD: file },
    ran: () =>
      existsSync(marker)
        ? readFileSync(marker, "utf8")
            .split("\n")
            .filter((l) => l !== "")
        : [],
  };
}

/** A path written into the shell shim between double quotes, where it must stay literal. */
function shellPath(path: string): string {
  if (/["$`\\\n]/.test(path))
    throw new Error(
      `a stub path must not need shell quoting: ${JSON.stringify(path)}`,
    );
  return path;
}

/** The POSIX shell of the shims: dash adds only `PWD` to an environment, where macOS's `/bin/sh` (bash) adds `PWD`, `SHLVL` and `_` too. */
const SHELL = "/bin/dash";

/**
 * Writes `source` to `dir/<name>.js` and a `SHELL` shim `dir/<name>` that runs it on this Bun without
 * `BUN_RUNTIME_VARIABLES`, `.env` files, or any `bunfig.toml` or tsconfig but the empty `dir/empty.toml`. Each of
 * those variables the caller set reaches the code as `STUB_<name>`, such as `STUB_BUN_OPTIONS`.
 */
export function writeBunStub(dir: string, name: string, source: string): void {
  if (!existsSync(SHELL)) throw new Error(`the stubs need ${SHELL}`);
  writeFileSync(join(dir, `${name}.js`), source);
  writeFileSync(join(dir, "empty.toml"), "");
  const empty = shellPath(join(dir, "empty.toml"));
  const save = BUN_RUNTIME_VARIABLES.map(
    (v) =>
      `if [ "\${${v}+set}" = set ]; then STUB_${v}=$${v}; export STUB_${v}; fi\n`,
  ).join("");
  const unset = BUN_RUNTIME_VARIABLES.map((v) => `-u ${v}`).join(" ");
  const shim = `#!${SHELL}
${save}exec env ${unset} "${shellPath(process.execPath)}" --no-env-file --config="${empty}" --tsconfig-override="${empty}" "${shellPath(join(dir, `${name}.js`))}" "$@"
`;
  writeFileSync(join(dir, name), shim);
  chmodSync(join(dir, name), 0o755);
}
