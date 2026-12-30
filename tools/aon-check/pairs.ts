// SPDX-License-Identifier: Apache-2.0
// The list of entries to check and the addresses it may name (AON-001, AON-002).
import type { PageUrl, Pair } from "./types.ts";

export const AON_ORIGIN = "https://2e.aonsrd.com";

/** Throws, naming the rule broken. */
export function parsePageUrl(text: string): PageUrl {
  throw new Error("not implemented", { cause: [text] });
}

/** Throws, listing every bad item. */
export function parseList(yaml: string): Pair[] {
  throw new Error("not implemented", { cause: [yaml] });
}
