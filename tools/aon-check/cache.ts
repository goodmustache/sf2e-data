// SPDX-License-Identifier: Apache-2.0
// Pages kept on disk (AON-003).
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { writeAtomic } from "../extract/manifest.ts";
import type { CachedPage, PageUrl } from "./types.ts";

export interface Store {
  /** `raw/aon`, already through `guardOut`. */
  root: string;
}

const nameOf = ({ key }: PageUrl) => `${key.replaceAll("/", "__")}.json`;

function parsePage(data: string, url: PageUrl): CachedPage | undefined {
  try {
    const { href, fetchedOn, html } = JSON.parse(data) as Record<
      string,
      unknown
    >;
    return href === url.href &&
      typeof fetchedOn === "string" &&
      typeof html === "string"
      ? { url, fetchedOn, html }
      : undefined;
  } catch {
    return undefined;
  }
}

/** Returns undefined for a page that isn't cached; throws, quoting no page text, for a damaged one. */
export function readPage(store: Store, url: PageUrl): CachedPage | undefined {
  const name = nameOf(url);
  let data: string;
  try {
    data = readFileSync(join(store.root, "pages", name), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`the cached page pages/${name} is unreadable`, {
      cause: e,
    });
  }
  const page = parsePage(data, url);
  if (!page)
    throw new Error(
      `the cached page pages/${name} is unreadable: read it again with --refresh`,
    );
  return page;
}

/** Writes a temporary file, then renames it. */
export function writePage(store: Store, page: CachedPage): void {
  const dir = join(store.root, "pages");
  mkdirSync(dir, { recursive: true });
  const { url, fetchedOn, html } = page;
  writeAtomic(
    join(dir, nameOf(url)),
    `${JSON.stringify({ href: url.href, fetchedOn, html })}\n`,
  );
}
