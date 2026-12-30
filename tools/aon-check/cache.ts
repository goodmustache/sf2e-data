// SPDX-License-Identifier: Apache-2.0
// Pages kept on disk (AON-003).
import type { CachedPage, PageUrl } from "./types.ts";

export interface Store {
  /** `raw/aon`, already through `guardOut`. */
  root: string;
}

export function readPage(store: Store, url: PageUrl): CachedPage | undefined {
  throw new Error("not implemented", { cause: [store, url] });
}

/** Writes a temporary file, then renames it. */
export function writePage(store: Store, page: CachedPage): void {
  throw new Error("not implemented", { cause: [store, page] });
}
