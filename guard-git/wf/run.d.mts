// SPDX-License-Identifier: Apache-2.0
export interface Result {
  code: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
}
export interface RunOptions {
  cwd?: string;
  input?: string;
  env?: Record<string, string | undefined>;
  log?: string;
  timeout?: number;
}
export function childEnv(
  extra?: Record<string, string | undefined>,
): Record<string, string>;
export function run(
  cmd: string,
  args?: string[],
  options?: RunOptions,
): Promise<Result>;
export function checkShell(
  shell: "sh" | "bash",
  source: string,
): { code: number | null; stderr: string };
export function git(args: string[], options?: RunOptions): Promise<string>;
export function gh(args: string[], options?: RunOptions): Promise<string>;
export function tryGit(args: string[], options?: RunOptions): Promise<Result>;
export function withTestLock<T>(
  fn: () => T | Promise<T>,
  options?: { slots?: number; need?: number },
): Promise<T>;
export function scratchDir(prefix: string): { path: string; keep(): void };
export function failures(text: string): { lines: string[]; counts: string[] };
export function onlyNamed(
  listed: string,
  named: string[],
): { wanted: string[]; missing: string[]; exclude: string[] };
export function holdSignals(): {
  arrived(): string | undefined;
  release(): void;
};
