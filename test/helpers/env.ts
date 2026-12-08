// SPDX-License-Identifier: Apache-2.0
// Environments for the child processes of tests, built from scratch by variable name (RELEASE-010).

/** `PATH`, `DO_NOT_TRACK` when set (so Bun uploads no crash reports), and no user git configuration: no signing, hooks or templates. Add what a test needs through `extra`. */
export function testEnv(extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { PATH: process.env["PATH"], GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  if (process.env["DO_NOT_TRACK"] !== undefined) env["DO_NOT_TRACK"] = process.env["DO_NOT_TRACK"];
  return { ...env, ...extra };
}
