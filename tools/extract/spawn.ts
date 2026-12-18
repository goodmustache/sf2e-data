// SPDX-License-Identifier: Apache-2.0
import { spawn } from "node:child_process";
import type { RunFn } from "./types.ts";

/** The only environment a child process gets, read by name. */
export function childEnv(): Record<string, string> {
  const env: Record<string, string> = { LANG: "C" };
  const path = process.env["PATH"];
  const home = process.env["HOME"];
  if (path !== undefined) env["PATH"] = path;
  if (home !== undefined) env["HOME"] = home;
  return env;
}

/** Runs a program without a shell; a missing program resolves code 127. */
export const run: RunFn = (cmd, argv) =>
  new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let done = false;
    const finish = (code: number, err?: string): void => {
      if (done) return;
      done = true;
      resolve({ code, stdout, stderr: err ?? stderr });
    };
    const child = spawn(cmd, argv, {
      shell: false,
      env: childEnv(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.setEncoding("utf8").on("data", (d: string) => (stdout += d));
    child.stderr.setEncoding("utf8").on("data", (d: string) => (stderr += d));
    child.on("error", (e: NodeJS.ErrnoException) =>
      finish(
        e.code === "ENOENT" ? 127 : 1,
        e.code === "ENOENT" ? "not found" : e.message,
      ),
    );
    child.on("close", (code) => finish(code ?? 1));
  });
