// SPDX-License-Identifier: Apache-2.0
// Environments for the child processes of tests, built from scratch by variable name (RELEASE-010).

/** The Bun that runs the tests; `bun` from `PATH` when a test file runs under node (`bunx vitest`), where `process.execPath` is node and rejects Bun's flags. */
export const BUN =
  process.versions.bun === undefined ? "bun" : process.execPath;

/** `PATH`, `DO_NOT_TRACK` when set (so Bun uploads no crash reports), and no user git configuration: no signing, hooks or templates. Add what a test needs through `extra`. */
export function testEnv(
  extra: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {
    PATH: process.env["PATH"],
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  if (process.env["DO_NOT_TRACK"] !== undefined)
    env["DO_NOT_TRACK"] = process.env["DO_NOT_TRACK"];
  return { ...env, ...extra };
}

/**
 * Every name a network child may get under RELEASE-006, each with its own value, and an unrelated `SECRET`, to give a
 * script whose network children must get only the ones their tool reads. The values reach no network: the children
 * are stubs or local.
 */
export const NETWORK_TEST_ENV = {
  HTTP_PROXY: "http://127.0.0.1:9/upper-http",
  HTTPS_PROXY: "http://127.0.0.1:9/upper-https",
  NO_PROXY: "upper.example.invalid",
  http_proxy: "http://127.0.0.1:9/lower-http",
  https_proxy: "http://127.0.0.1:9/lower-https",
  no_proxy: "lower.example.invalid",
  ALL_PROXY: "http://127.0.0.1:9/upper-all",
  all_proxy: "http://127.0.0.1:9/lower-all",
  SSL_CERT_FILE: "/nonexistent/cert.pem",
  SSL_CERT_DIR: "/nonexistent/certs",
  GIT_SSL_CAINFO: "/nonexistent/git-ca.pem",
  GIT_SSL_CAPATH: "/nonexistent/git-certs",
  GH_HOST: "github.com",
  GH_ENTERPRISE_TOKEN: "enterprise-token",
  NODE_EXTRA_CA_CERTS: "/nonexistent/ca.pem",
  SECRET: "s",
};

const PROXY = [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
];

/** The names of `NETWORK_TEST_ENV` that `tool`'s child gets besides its own, as RELEASE-006 lists them. */
export function networkNames(tool: "gh" | "git" | "bun"): string[] {
  const own = {
    gh: ["SSL_CERT_FILE", "SSL_CERT_DIR", "GH_HOST", "GH_ENTERPRISE_TOKEN"],
    git: ["ALL_PROXY", "all_proxy", "GIT_SSL_CAINFO", "GIT_SSL_CAPATH"],
    bun: ["SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS"],
  };
  return [...PROXY, ...own[tool]];
}
