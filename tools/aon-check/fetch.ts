// SPDX-License-Identifier: Apache-2.0
// The only module that reaches the network (AON-010), within the limits of AON-002.
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { errorForLog, escapeForLog } from "../../scripts/cli.mjs";
import { readPage, type Store, writePage } from "./cache.ts";
import { parsePageUrl } from "./pairs.ts";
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

const USER_AGENT = "sf2e-data-aon-check";
const REDIRECTS = [301, 302, 303, 307, 308];
const BLOCKED = [403, 429];
/** Sleeps that may end early before the clock is taken to stand still. */
const MAX_SLEEPS = 10;
const LATER = "requests.jsonl holds times later than the clock's";

/** A request, or with `status` its answer. */
interface LogEntry {
  at: number;
  key: string;
  status?: number;
}

const logPath = (store: Store) => join(store.root, "requests.jsonl");
const isMissing = (e: unknown) =>
  (e as NodeJS.ErrnoException).code === "ENOENT";

function parseEntry(line: string): LogEntry | undefined {
  try {
    const { at, key, status } = JSON.parse(line) as Partial<LogEntry>;
    return Number.isSafeInteger(at) &&
      typeof key === "string" &&
      (status === undefined || Number.isSafeInteger(status))
      ? ({ at, key, status } as LogEntry)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Throws unless every line is whole: a lost line could hide a request or a wait. */
function readLog(store: Store): LogEntry[] {
  let data: string;
  try {
    data = readFileSync(logPath(store), "utf8");
  } catch (e) {
    if (isMissing(e)) return [];
    throw new Error("the request log requests.jsonl is unreadable", {
      cause: e,
    });
  }
  if (data === "") return [];
  if (!data.endsWith("\n"))
    throw new Error(
      "the request log requests.jsonl is unreadable: its last line is cut short",
    );
  return data
    .slice(0, -1)
    .split("\n")
    .map((line, i) => {
      const entry = parseEntry(line);
      if (!entry)
        throw new Error(
          `the request log requests.jsonl is unreadable at line ${i + 1}`,
        );
      return entry;
    });
}

const appendLog = (store: Store, entry: LogEntry) => {
  appendFileSync(logPath(store), `${JSON.stringify(entry)}\n`);
};

/** Why `count` more requests may not be sent now, or undefined. */
function refusal(
  log: LogEntry[],
  now: number,
  count: number,
): string | undefined {
  if (log.some(({ at }) => at > now)) return LATER;
  for (const { at, status } of log) {
    if (status === undefined) continue;
    const wait = BLOCKED.includes(status)
      ? LIMITS.blockedWaitMs
      : status >= 500
        ? LIMITS.serverErrorWaitMs
        : 0;
    if (now - at < wait)
      return `AoN answered ${status}: no request before ${new Date(at + wait).toISOString()}`;
  }
  const sent = log.filter(
    ({ at, status }) => status === undefined && now - at < LIMITS.dayMs,
  ).length;
  if (sent + count > LIMITS.perDay)
    return `${count} pages to request after ${sent} in the last 24 hours: the limit is ${LIMITS.perDay}`;
  return undefined;
}

/** Creates `path` with this process's id; false when it exists. */
function createLock(path: string, pid: number): boolean {
  try {
    writeFileSync(path, `${pid}\n`, { flag: "wx" });
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw e;
  }
}

/** The id of the gone process that the lock names, or undefined without a lock. Throws on any other lock. */
function deadHolder(path: string, net: Net): number | undefined {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    if (isMissing(e)) return undefined;
    throw e;
  }
  if (!/^[1-9]\d*\n?$/.test(text))
    throw new Error(
      `the lock ${escapeForLog(path)} names no process: delete it if no other run is active`,
    );
  const pid = Number(text);
  if (net.alive(pid))
    throw new Error(
      `another run holds the lock ${escapeForLog(path)}: process ${pid}`,
    );
  return pid;
}

/**
 * Takes the lock, or throws. A second file lets only one run at a time replace a dead process's lock. The
 * lock is deleted only while it still names that process: any other one may be a run that just started.
 */
function takeLock(path: string, net: Net): void {
  if (createLock(path, net.pid)) return;
  const changed = `the lock ${escapeForLog(path)} just changed hands: run the command again`;
  const dead = deadHolder(path, net);
  if (dead === undefined) throw new Error(changed);
  const takeover = `${path}.takeover`;
  if (!createLock(takeover, net.pid))
    throw new Error(
      `another run is taking the lock over: delete ${escapeForLog(takeover)} if none is active`,
    );
  try {
    if (deadHolder(path, net) !== dead) throw new Error(changed);
    rmSync(path);
    if (!createLock(path, net.pid)) throw new Error(changed);
  } finally {
    rmSync(takeover, { force: true });
  }
}

function freeLock(path: string, net: Net): void {
  try {
    if (readFileSync(path, "utf8") !== `${net.pid}\n`) return;
  } catch (e) {
    if (isMissing(e)) return;
    throw e;
  }
  rmSync(path, { force: true });
}

/** Waits until `LIMITS.gapMs` have passed since the last line of the log. Throws when the clock goes back. */
async function pace(
  log: LogEntry[],
  net: Net,
  isFirst: boolean,
): Promise<void> {
  const last = log.reduce((max, { at }) => Math.max(max, at), -Infinity);
  // The previous answer has just arrived, so its whole gap is due even if the clock has jumped.
  if (!isFirst) await net.sleep(LIMITS.gapMs);
  for (let i = 0; i < MAX_SLEEPS; i++) {
    const now = net.now();
    if (now < last) throw new Error(LATER);
    const wait = last + LIMITS.gapMs - now;
    if (wait <= 0) return;
    await net.sleep(wait);
  }
  throw new Error("the clock stands still");
}

function drop(body: { cancel: () => Promise<void> } | null): void {
  body?.cancel().catch(() => undefined);
}

/** Reads the body, cutting it off above `LIMITS.maxBytes`. */
async function readBody(
  response: Response,
  timeout: Promise<never>,
): Promise<string> {
  const tooLong = `the page is over ${LIMITS.maxBytes} bytes`;
  if (Number(response.headers.get("Content-Length")) > LIMITS.maxBytes)
    throw new Error(tooLong);
  if (!response.body) throw new Error("the page is empty");
  const reader = response.body.getReader();
  try {
    const decoder = new TextDecoder();
    let text = "";
    let size = 0;
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), timeout]);
      if (done) break;
      size += value.byteLength;
      if (size > LIMITS.maxBytes) throw new Error(tooLong);
      text += decoder.decode(value, { stream: true });
    }
    if (size === 0) throw new Error("the page is empty");
    return text + decoder.decode();
  } catch (e) {
    drop(reader);
    throw e;
  }
}

function redirectReason(response: Response, { href }: PageUrl): string {
  const location = response.headers.get("Location");
  if (location === null)
    return `redirected (${response.status}) without an address`;
  const target = URL.canParse(location, href)
    ? new URL(location, href).href
    : location;
  return `redirected (${response.status}) to ${escapeForLog(target)}`;
}

/** Sends one logged request. Returns a failure of this page only; throws on one that ends the batch. */
async function requestPage(
  store: Store,
  url: PageUrl,
  net: Net,
  sentAt: number,
): Promise<PageResult> {
  const signal = AbortSignal.timeout(LIMITS.timeoutMs);
  const timeout = new Promise<never>((_, reject) => {
    signal.addEventListener("abort", () => {
      reject(new Error("timed out"));
    });
  });
  timeout.catch(() => undefined);
  let response: Response | undefined;
  try {
    response = await Promise.race([
      net.request(url.href, {
        // A fresh connection each time: the runtime sends a request again, unlogged, when a reused one closes.
        keepalive: false,
        headers: { "User-Agent": USER_AGENT, Connection: "close" },
        redirect: "manual",
        credentials: "omit",
        signal,
      }),
      timeout,
    ]);
    const { status, headers } = response;
    // Never earlier than the request, so a clock that went back can't shorten a wait.
    appendLog(store, {
      at: Math.max(net.now(), sentAt),
      key: url.key,
      status,
    });
    if (status === 404 || REDIRECTS.includes(status)) {
      drop(response.body);
      const reason =
        status === 404 ? "not found (404)" : redirectReason(response, url);
      return { url, reason };
    }
    if (status !== 200) throw new Error(`AoN answered ${status}`);
    const type = headers.get("Content-Type") ?? "";
    if (type.split(";")[0]!.trim().toLowerCase() !== "text/html")
      throw new Error(`the answer is not HTML: ${escapeForLog(type)}`);
    const html = await readBody(response, timeout);
    const fetchedOn = new Date(net.now()).toISOString().slice(0, 10);
    const page = { url, fetchedOn, html };
    writePage(store, page);
    return { page };
  } catch (e) {
    if (response && !response.body?.locked) drop(response.body);
    if (signal.aborted)
      throw new Error(
        `no whole answer within ${LIMITS.timeoutMs / 1000} seconds`,
        { cause: e },
      );
    throw e;
  }
}

/** Requests `needed` in order, under the lock. Throws only when nothing was sent. */
async function requestAll(
  store: Store,
  needed: PageUrl[],
  pages: Map<string, PageResult>,
  net: Net,
): Promise<string | undefined> {
  if (needed.length > LIMITS.perRun)
    throw new Error(
      `${needed.length} pages to request: the limit is ${LIMITS.perRun} in a run`,
    );
  const check = (log: LogEntry[], count: number) => {
    const reason = refusal(log, net.now(), count);
    if (reason) throw new Error(reason);
  };
  let sent = 0;
  for (const [i, url] of needed.entries()) {
    try {
      const log = readLog(store);
      check(log, needed.length - i);
      await pace(log, net, sent === 0);
      check(log, needed.length - i);
      const at = net.now();
      appendLog(store, { at, key: url.key });
      sent++;
      pages.set(url.key, await requestPage(store, url, net, at));
    } catch (e) {
      if (sent === 0) throw e;
      return `${url.key}: ${errorForLog(e)}`;
    }
  }
  return undefined;
}

/**
 * The result of each address by its `key`; `stopped` names the page that ended the batch early, and why.
 *
 * Only a page's own failure (a 404 or a redirect) is in `pages` with a `reason`. A page without a result is
 * left out: the one that stopped the batch, those after it, and an uncached one with mode `offline`. With
 * `refresh`, every page counts towards the limits, cached or not. Throws when the run is refused before its
 * first request. The limit for a run is that of one call.
 */
export async function fetchPages(
  store: Store,
  urls: PageUrl[],
  mode: Mode,
  net: Net,
): Promise<{ pages: Map<string, PageResult>; stopped?: string }> {
  const wanted = new Map<string, PageUrl>();
  for (const url of urls) {
    if (parsePageUrl(url.href).key !== url.key)
      throw new Error(
        `address ${escapeForLog(url.href)} has the key ${escapeForLog(url.key)}`,
      );
    wanted.set(url.key, url);
  }
  const pages = new Map<string, PageResult>();
  /** Adds the cached pages; returns the others. */
  const readCached = () =>
    [...wanted.values()].filter((url) => {
      if (mode === "refresh") return true;
      const page = readPage(store, url);
      if (page) pages.set(url.key, { page });
      return !page;
    });
  if (readCached().length === 0 || mode === "offline") return { pages };

  mkdirSync(store.root, { recursive: true });
  const lock = join(store.root, "lock");
  takeLock(lock, net);
  try {
    // Another run may have added pages before the lock was free.
    const stopped = await requestAll(store, readCached(), pages, net);
    return stopped === undefined ? { pages } : { pages, stopped };
  } finally {
    freeLock(lock, net);
  }
}
