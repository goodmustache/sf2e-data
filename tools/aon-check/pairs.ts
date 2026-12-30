// SPDX-License-Identifier: Apache-2.0
// The list of entries to check and the addresses it may name (AON-001, AON-002).
import { parse } from "yaml";
import { escapeForLog } from "../../scripts/cli.mjs";
import type { PageUrl, Pair } from "./types.ts";

export const AON_ORIGIN = "https://2e.aonsrd.com";

const KEY =
  /^(?:[a-z][a-z-]*\/){1,2}(?:0|[1-9]\d*)-[a-z0-9][a-z0-9-]*(?:\/[a-z][a-z-]*)?$/;

/** The rule that an address outside AoN breaks. */
function originFault(text: string): string {
  const start = `must start with ${AON_ORIGIN}/`;
  if (text === AON_ORIGIN) return "must name an entry, not an index page";
  if (text !== text.trim() || !URL.canParse(text)) return start;
  const url = new URL(text);
  if (url.username || url.password) return "must not have credentials";
  if (url.hostname !== new URL(AON_ORIGIN).hostname)
    return `must have the host of ${AON_ORIGIN}`;
  if (url.protocol !== "https:") return "must use https";
  // URL drops a default port, so the text is searched.
  if (/^[^/]*\/\/[^/]*:\d*(?:\/|$)/.test(text)) return "must not have a port";
  return start;
}

/** The rule that an address breaks, or undefined. The text is never normalised first. */
function addressFault(text: string): string | undefined {
  if (!text.startsWith(`${AON_ORIGIN}/`)) return originFault(text);
  const path = text.slice(AON_ORIGIN.length + 1);
  if (KEY.test(path)) return undefined;
  if (path.includes("?")) return "must not have a query";
  if (path.includes("#")) return "must not have a fragment";
  if (path.includes("%")) return "must not have encoded characters";
  if (path.includes("..")) return 'must not contain ".."';
  if (!/\d/.test(path)) return "must name an entry, not an index page";
  if (path.split("/").some((part) => /^\d+-?$/.test(part)))
    return "must have the slug after the id";
  return `must have the form ${AON_ORIGIN}/<section>/<id>-<name>`;
}

/** Throws, naming the rule broken. */
export function parsePageUrl(text: string): PageUrl {
  const fault = addressFault(text);
  if (fault) throw new Error(`address ${escapeForLog(text)} ${fault}`);
  return { href: text, key: text.slice(AON_ORIGIN.length + 1) };
}

const isText = (value: unknown): value is string =>
  typeof value === "string" && value !== "";

/** Reads one item; calls `fault` for everything wrong with it. */
function parseItem(
  item: unknown,
  fault: (message: string) => void,
): Pair | undefined {
  if (typeof item !== "object" || item === null || Array.isArray(item)) {
    fault("must be a mapping with id and urls");
    return undefined;
  }
  const { id, urls, as, ...rest } = item as Record<string, unknown>;
  for (const key of Object.keys(rest))
    fault(`has the unknown key ${escapeForLog(key)}`);
  if (!isText(id)) fault("must have an id, as text");
  if (as !== undefined && !isText(as)) fault("as must be text, not empty");
  const pages: PageUrl[] = [];
  if (!Array.isArray(urls) || urls.length === 0)
    fault("must have urls, a list with at least one address");
  else
    for (const url of urls as unknown[]) {
      if (!isText(url)) {
        fault("urls must hold addresses, as text");
        continue;
      }
      const wrong = addressFault(url);
      if (wrong) fault(`address ${escapeForLog(url)} ${wrong}`);
      else pages.push(parsePageUrl(url));
    }
  if (!isText(id)) return undefined;
  return { id, urls: pages, ...(isText(as) ? { as } : {}) };
}

/**
 * Throws, listing every bad item. An id that `known` refuses is a bad item.
 * Only a list that is not valid YAML gives an error with a `cause`: the
 * parser's error, which may quote the file. The other messages quote no more
 * than an id, a key or an address, escaped.
 */
export function parseList(
  yaml: string,
  known?: (id: string) => boolean,
): Pair[] {
  let list: unknown;
  try {
    list = parse(yaml);
  } catch (e) {
    throw new Error("the list is not valid YAML", { cause: e });
  }
  if (!Array.isArray(list)) throw new Error("the list must be a YAML list");
  if (list.length === 0) throw new Error("the list has no items");
  const faults: string[] = [];
  const pairs: Pair[] = [];
  const seen = new Set<string>();
  for (const [i, item] of (list as unknown[]).entries()) {
    const fault = (message: string) => {
      faults.push(`item ${i + 1} ${message}`);
    };
    const pair = parseItem(item, fault);
    if (!pair) continue;
    const quoted = `id ${escapeForLog(pair.id)}`;
    if (seen.has(pair.id)) fault(`${quoted} is repeated`);
    else if (known && !known(pair.id)) fault(`${quoted} is not in the corpus`);
    seen.add(pair.id);
    pairs.push(pair);
  }
  if (faults.length > 0)
    throw new Error(`the list is refused:\n${faults.join("\n")}`);
  return pairs;
}
