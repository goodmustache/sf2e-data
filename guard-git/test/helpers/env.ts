// SPDX-License-Identifier: Apache-2.0
// Environments for the child processes of tests, built from scratch by variable name (GUARD-001).

/** `PATH`, and no user git configuration: no signing, hooks or templates. Add what a test needs through `extra`; an `undefined` value removes the variable. */
export function testEnv(
  extra: Record<string, string | undefined> = {},
): Record<string, string> {
  const doNotTrack = process.env["DO_NOT_TRACK"];
  const env: Record<string, string | undefined> = {
    PATH: process.env["PATH"],
    ...(doNotTrack === undefined ? {} : { DO_NOT_TRACK: doNotTrack }),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    ...extra,
  };
  return Object.fromEntries(
    Object.entries(env).filter(
      (e): e is [string, string] => e[1] !== undefined,
    ),
  );
}
