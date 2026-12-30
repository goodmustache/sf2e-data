// SPDX-License-Identifier: Apache-2.0
// Turns a page into ordered segments (AON-004).
import type { CachedPage, PageModel } from "./types.ts";

export function parsePage(page: CachedPage): Promise<PageModel> {
  throw new Error("not implemented", { cause: [page] });
}
