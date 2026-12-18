// A `git` to put first on PATH that records each call's argv and env names, then runs the real git (RELEASE-006).
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { testEnv } from "./env.ts";

export interface GitCall {
  argv: string[];
  /** The env names git got, sorted, without the one macOS adds to every process. */
  env: string[];
  /** The values git got for the env names that start with `GIT_`. */
  values: Record<string, string>;
}

const realGit = spawnSync("sh", ["-c", "command -v git"], {
  encoding: "utf8",
  env: testEnv(),
}).stdout.trim();

/** Writes the wrapper into a new directory (added to `dirs` for cleanup). `path` is that directory, then this process's PATH. */
export function gitWrapper(dirs: string[]): {
  bin: string;
  path: string;
  calls: () => GitCall[];
} {
  if (realGit === "") throw new Error("no git on PATH");
  const bin = mkdtempSync(join(tmpdir(), "git-wrapper-"));
  dirs.push(bin);
  const log = join(bin, "git.log");
  writeFileSync(log, "");
  writeFileSync(
    join(bin, "git"),
    `#!${process.execPath} --no-env-file
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const argv = process.argv.slice(2);
const env = Object.keys(process.env).filter((k) => k !== "__CF_USER_TEXT_ENCODING").sort();
const values = Object.fromEntries(env.filter((k) => k.startsWith("GIT_")).map((k) => [k, process.env[k]]));
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv, env, values }) + "\\n");
const r = spawnSync(${JSON.stringify(realGit)}, argv, { stdio: "inherit" });
process.exit(r.status === null ? 1 : r.status);
`,
  );
  chmodSync(join(bin, "git"), 0o755);
  const calls = () =>
    readFileSync(log, "utf8")
      .split("\n")
      .filter((l) => l !== "")
      .map((l) => JSON.parse(l) as GitCall);
  return { bin, path: `${bin}${delimiter}${process.env["PATH"] ?? ""}`, calls };
}
