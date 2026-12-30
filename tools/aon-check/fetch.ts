// SPDX-License-Identifier: Apache-2.0
// The only module that reaches the network (AON-010), within the limits of AON-002.
import type { Store } from "./cache.ts";
import type { PageResult, PageUrl } from "./types.ts";

export interface Net {
  request: typeof fetch;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  pid: number;
  alive: (pid: number) => boolean;
}

/** Changed only with the maintainer's approval (AON-002). */
export const LIMITS = {
  gapMs: 5_000,
  perRun: 25,
  perDay: 100,
  dayMs: 86_400_000,
  timeoutMs: 20_000,
  maxBytes: 5_000_000,
  serverErrorWaitMs: 3_600_000,
  blockedWaitMs: 86_400_000,
} as const;

export type Mode = "cache" | "refresh" | "offline";

/** The result of each address by its `key`; `stopped` says why the batch ended early. */
export function fetchPages(
  store: Store,
  urls: PageUrl[],
  mode: Mode,
  net: Net,
): Promise<{ pages: Map<string, PageResult>; stopped?: string }> {
  throw new Error("not implemented", { cause: [store, urls, mode, net] });
}
