// SPDX-License-Identifier: Apache-2.0
// Temporary projects for the tests of spec-check.mjs and stop-spec-check.mjs, written so that no test source holds a
// `[ID]` that spec-check would count as a citation: every ID is spliced in.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { testEnv } from "./env.ts";
import { root } from "./repo.ts";
import { tempDir } from "./temp.ts";

/** A definition bullet for `id`, as a spec holds it. */
export const def = (id: string, text = "text"): string =>
  `- **[${id}]** ${text}\n`;

/** A test file that cites `ids`. */
export const cites = (...ids: string[]): string =>
  ids.map((id) => `it("[${id}] works");\n`).join("");

/** A Markdown link. */
export const link = (text: string, dest: string): string =>
  `[${text}](${dest})`;

/** A spec file with front matter whose status is `status` (none when null) and the body `body`. */
export const spec = (
  body: string,
  status: string | null = "implemented",
): string => (status === null ? body : `---\nstatus: ${status}\n---\n${body}`);

/** A new directory holding `files` (path to content). */
export function project(files: Record<string, string>): string {
  const dir = tempDir("spec-check-");
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

export interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
  lines: string[];
}

/** Runs spec-check.mjs with `args` in `cwd`. */
export function check(cwd: string, args: string[] = []): Run {
  const r = spawnSync(
    process.execPath,
    ["--no-env-file", join(root, "spec-check.mjs"), ...args],
    { cwd, env: testEnv(), encoding: "utf8", timeout: 20000 },
  );
  return {
    status: r.status,
    stdout: r.stdout,
    stderr: r.stderr,
    lines: r.stdout.split("\n").filter(Boolean),
  };
}
