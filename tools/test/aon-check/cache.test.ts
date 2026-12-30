// SPDX-License-Identifier: Apache-2.0
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readPage, writePage } from "../../aon-check/cache.ts";
import { AON_ORIGIN, parsePageUrl } from "../../aon-check/pairs.ts";
import { tempTree } from "../helpers.ts";

const url = parsePageUrl(`${AON_ORIGIN}/classes/3-example/feats`);
const page = (html: string) => ({ url, fetchedOn: "2026-01-02", html });
const FILE = "classes__3-example__feats.json";

describe("page cache [AON-003]", () => {
  it("[AON-003] keeps a page with its address and date under pages/", () => {
    const store = { root: tempTree({}) };
    writePage(store, page("<main>Zoë</main>"));
    expect(readdirSync(join(store.root, "pages"))).toEqual([FILE]);
    expect(readPage(store, url)).toEqual(page("<main>Zoë</main>"));
  });

  it("[AON-003] has no page that was never written", () => {
    expect(readPage({ root: tempTree({}) }, url)).toBeUndefined();
  });

  it("[AON-003] replaces a page by a rename, never in place", () => {
    const store = { root: tempTree({}) };
    const file = join(store.root, "pages", FILE);
    writePage(store, page("old"));
    const before = statSync(file, { bigint: true }).ino;
    writePage(store, page("new"));
    expect(statSync(file, { bigint: true }).ino).not.toBe(before);
    expect(readPage(store, url)?.html).toBe("new");
  });

  it("[AON-003] ignores the temporary file of an interrupted write", () => {
    const store = { root: tempTree({}) };
    mkdirSync(join(store.root, "pages"));
    writeFileSync(join(store.root, "pages", `${FILE}.tmp-1-1`), '{"href":');
    expect(readPage(store, url)).toBeUndefined();
  });

  it.each([
    ["cut short", (s: string) => s.slice(0, -5)],
    ["of another address", (s: string) => s.replaceAll("3-example", "4-other")],
    ["without a date", (s: string) => s.replace("fetchedOn", "x")],
    ["without text", (s: string) => s.replace('"html"', '"x"')],
    ["that is null", () => "null"],
  ])("[AON-003] refuses a cached page %s, quoting none of it", (_w, change) => {
    const store = { root: tempTree({}) };
    const file = join(store.root, "pages", FILE);
    writePage(store, page("invented words"));
    writeFileSync(file, change(readFileSync(file, "utf8")));
    expect(() => readPage(store, url)).toThrow(/cached page .* unreadable/);
    expect(() => readPage(store, url)).not.toThrow(/invented/);
  });
});
