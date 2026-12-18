// SPDX-License-Identifier: Apache-2.0
// The variables a child process that reaches the network gets when set, so it works behind a proxy and with a CA its
// runner trusts (RELEASE-006). Children are given an environment built by name; this file names these ones once, per
// tool, because each tool reads its own: gh and Bun read SSL_CERT_FILE and SSL_CERT_DIR, git also reads curl's
// ALL_PROXY and all_proxy and takes its CA from GIT_SSL_CAINFO and GIT_SSL_CAPATH, and gh on a GitHub Enterprise Server
// host (GH_HOST) takes its token from GH_ENTERPRISE_TOKEN.

const PROXY = [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
];

/** The names each tool gets, when set. */
export const NETWORK_NAMES = {
  gh: [
    ...PROXY,
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "GH_HOST",
    "GH_ENTERPRISE_TOKEN",
  ],
  git: [...PROXY, "ALL_PROXY", "all_proxy", "GIT_SSL_CAINFO", "GIT_SSL_CAPATH"],
  bun: [...PROXY, "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS"],
};

/** The values `names` have in `env`, leaving out the ones that are unset. */
function pick(env, names) {
  const out = {};
  for (const name of names) if (env[name] !== undefined) out[name] = env[name];
  return out;
}

/** The variables of `env` that `gh` gets. */
export function ghEnv(env) {
  return pick(env, NETWORK_NAMES.gh);
}

/** The variables of `env` that a networked `git` gets. */
export function gitEnv(env) {
  return pick(env, NETWORK_NAMES.git);
}

/** The variables of `env` that `bun install` gets. */
export function bunEnv(env) {
  return pick(env, NETWORK_NAMES.bun);
}

/**
 * This process's values of every name in `NETWORK_NAMES`, for a script's `main` to pass on. The reads are spelled out
 * so the environment scan sees each name; a test checks this list against `NETWORK_NAMES`.
 */
export function processNetworkEnv() {
  return pick(
    {
      HTTP_PROXY: process.env.HTTP_PROXY,
      HTTPS_PROXY: process.env.HTTPS_PROXY,
      NO_PROXY: process.env.NO_PROXY,
      http_proxy: process.env.http_proxy,
      https_proxy: process.env.https_proxy,
      no_proxy: process.env.no_proxy,
      ALL_PROXY: process.env.ALL_PROXY,
      all_proxy: process.env.all_proxy,
      SSL_CERT_FILE: process.env.SSL_CERT_FILE,
      SSL_CERT_DIR: process.env.SSL_CERT_DIR,
      GIT_SSL_CAINFO: process.env.GIT_SSL_CAINFO,
      GIT_SSL_CAPATH: process.env.GIT_SSL_CAPATH,
      GH_HOST: process.env.GH_HOST,
      GH_ENTERPRISE_TOKEN: process.env.GH_ENTERPRISE_TOKEN,
      NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS,
    },
    [...new Set(Object.values(NETWORK_NAMES).flat())],
  );
}
