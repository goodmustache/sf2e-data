// SPDX-License-Identifier: Apache-2.0
// Tests for docs/specs/release.md (RELEASE-006): the names network-env.mjs reads and gives each tool.
import { afterEach, describe, expect, it, vi } from "vitest";
import { NETWORK_NAMES, processNetworkEnv } from "../scripts/network-env.mjs";
import { NETWORK_TEST_ENV, networkNames } from "./helpers/env.ts";

describe("network-env", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("[RELEASE-014] processNetworkEnv reads exactly the names of NETWORK_NAMES, each under its own name", () => {
    const names = new Set(Object.values(NETWORK_NAMES).flat());
    for (const name of names) vi.stubEnv(name, `value of ${name}`);
    const got = processNetworkEnv();
    expect(new Set(Object.keys(got))).toEqual(names);
    for (const [name, value] of Object.entries(got))
      expect(value).toBe(`value of ${name}`);
  });

  it("[RELEASE-014] processNetworkEnv leaves out the names that are unset", () => {
    for (const name of new Set(Object.values(NETWORK_NAMES).flat()))
      vi.stubEnv(name, undefined);
    vi.stubEnv("HTTPS_PROXY", "http://127.0.0.1:9");
    expect(processNetworkEnv()).toEqual({ HTTPS_PROXY: "http://127.0.0.1:9" });
  });

  it("[RELEASE-014] each tool gets the names the spec lists for it, and the forwarding tests set them all", () => {
    for (const tool of ["gh", "git", "bun"] as const)
      expect(new Set(NETWORK_NAMES[tool])).toEqual(new Set(networkNames(tool)));
    expect(new Set(Object.keys(NETWORK_TEST_ENV))).toEqual(
      new Set([...Object.values(NETWORK_NAMES).flat(), "SECRET"]),
    );
  });
});
