// SPDX-License-Identifier: Apache-2.0
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import {
  type AddressInfo,
  createServer,
  type Server,
  type Socket,
} from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { lex } from "../../../guard-git/source.mjs";
import { type Store, readPage, writePage } from "../../aon-check/cache.ts";
import { fetchPages, LIMITS, type Net } from "../../aon-check/fetch.ts";
import { AON_ORIGIN, parsePageUrl } from "../../aon-check/pairs.ts";
import type { PageUrl } from "../../aon-check/types.ts";
import { tempTree } from "../helpers.ts";

const START = Date.parse("2026-01-10T12:00:00Z");
const PID = 4242;

const url = (n: number): PageUrl =>
  parsePageUrl(`${AON_ORIGIN}/feats/${n}-example`);
const urls = (count: number, from = 1): PageUrl[] =>
  Array.from({ length: count }, (_, i) => url(from + i));
const html = (text = "<main>x</main>", init: ResponseInit = {}): Response =>
  new Response(text, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
    ...init,
  });

interface Sent {
  href: string;
  init: RequestInit;
  at: number;
}
type Answer = (sent: Sent) => Response | Promise<Response>;

/** A network that answers from `answer`, with a clock that only `sleep` and the test move. */
class FakeNet implements Net {
  time = START;
  pid = PID;
  sent: Sent[] = [];
  slept: number[] = [];
  living = new Set<number>([PID]);
  answer: Answer;
  constructor(answer: Answer = () => html()) {
    this.answer = answer;
  }
  now = () => this.time;
  sleep = (ms: number) => {
    this.slept.push(ms);
    this.time += ms;
    return Promise.resolve();
  };
  alive = (pid: number) => this.living.has(pid);
  request = (async (input: string, init: RequestInit = {}) => {
    const sent = { href: input, init, at: this.time };
    this.sent.push(sent);
    return this.answer(sent);
  }) as unknown as typeof fetch;
}

const newStore = (files: Record<string, string> = {}): Store => ({
  root: tempTree(files),
});
const logFile = (store: Store) => join(store.root, "requests.jsonl");
const lockFile = (store: Store) => join(store.root, "lock");
const readLog = (store: Store): Record<string, unknown>[] =>
  readFileSync(logFile(store), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
const lines = (...entries: object[]) =>
  entries.map((e) => `${JSON.stringify(e)}\n`).join("");
/** `count` requests sent at `at`. */
const sentAt = (at: number, count: number) =>
  lines(...urls(count, 1000).map(({ key }) => ({ at, key })));

/** The reason a page has no result, or undefined when it was read. */
function reasonOf(
  pages: Awaited<ReturnType<typeof fetchPages>>["pages"],
  { key }: PageUrl,
): string | undefined {
  const result = pages.get(key);
  if (!result) throw new Error(`no result for ${key}`);
  return "reason" in result ? result.reason : undefined;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("pace and limits [AON-002]", () => {
  it("[AON-002] keeps the limits the spec names", () => {
    expect(LIMITS).toEqual({
      gapMs: 5_000,
      perRun: 25,
      perDay: 100,
      dayMs: 24 * 60 * 60 * 1000,
      timeoutMs: 20_000,
      maxBytes: 5_000_000,
      serverErrorWaitMs: 60 * 60 * 1000,
      blockedWaitMs: 24 * 60 * 60 * 1000,
    });
  });

  it("[AON-002] sends requests one at a time, at least 5 seconds apart, also across two runs", async () => {
    const store = newStore();
    const net = new FakeNet();
    let open = 0;
    let most = 0;
    net.answer = async () => {
      most = Math.max(most, ++open);
      await Promise.resolve();
      open--;
      return html();
    };
    await fetchPages(store, urls(3), "cache", net);
    net.time += 1000;
    await fetchPages(store, urls(2, 10), "cache", net);
    expect(most).toBe(1);
    expect(net.sent).toHaveLength(5);
    for (let i = 1; i < 5; i++)
      expect(net.sent[i]!.at - net.sent[i - 1]!.at).toBeGreaterThanOrEqual(
        LIMITS.gapMs,
      );
  });

  it("[AON-002] waits the whole gap when the clock jumps ahead between two requests", async () => {
    const net = new FakeNet(() => {
      net.time += 3_600_000;
      return html();
    });
    await fetchPages(newStore(), urls(2), "cache", net);
    expect(net.slept).toEqual([LIMITS.gapMs]);
  });

  it("[AON-002] waits the whole gap when the clock jumps ahead while a body is read", async () => {
    const net = new FakeNet(() => {
      const body = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            net.time += 3_600_000;
            controller.enqueue(new Uint8Array([97]));
            controller.close();
          },
        },
        { highWaterMark: 0 },
      );
      return new Response(body, { headers: { "Content-Type": "text/html" } });
    });
    await fetchPages(newStore(), urls(2), "cache", net);
    expect(net.sent).toHaveLength(2);
    expect(net.slept).toEqual([LIMITS.gapMs]);
  });

  it("[AON-002] stops when the clock goes back during a wait", async () => {
    const net = new FakeNet();
    net.sleep = (ms) => {
      net.slept.push(ms);
      net.time += net.slept.length === 1 ? -3_600_000 : ms;
      return Promise.resolve();
    };
    const { stopped } = await fetchPages(newStore(), urls(2), "cache", net);
    expect(stopped).toMatch(/later than the clock/);
    expect(net.slept).toEqual([LIMITS.gapMs]);
    expect(net.sent).toHaveLength(1);
  });

  it("[AON-002] sleeps again when a sleep ends early", async () => {
    const net = new FakeNet();
    net.sleep = (ms) => {
      net.time += Math.max(1, ms - 1);
      return Promise.resolve();
    };
    await fetchPages(newStore(), urls(2), "cache", net);
    expect(net.sent[1]!.at - net.sent[0]!.at).toBeGreaterThanOrEqual(
      LIMITS.gapMs,
    );
  });

  it("[AON-002] stops when the clock stands still", async () => {
    const net = new FakeNet();
    net.sleep = () => Promise.resolve();
    const { stopped } = await fetchPages(newStore(), urls(2), "cache", net);
    expect(stopped).toMatch(/clock/);
    expect(net.sent).toHaveLength(1);
  });

  it("[AON-002] refuses the 26th page of a run before any request", async () => {
    const net = new FakeNet();
    await expect(
      fetchPages(newStore(), urls(26), "cache", net),
    ).rejects.toThrow(/26 pages.*25/);
    expect(net.sent).toEqual([]);
    await fetchPages(newStore(), urls(25), "cache", net);
    expect(net.sent).toHaveLength(25);
  });

  it("[AON-002] refuses the 101st page in 24 hours before any request", async () => {
    const store = newStore({
      "requests.jsonl": sentAt(START - LIMITS.dayMs + 60_000, 98),
    });
    const net = new FakeNet();
    await expect(fetchPages(store, urls(3), "cache", net)).rejects.toThrow(
      /24 hours/,
    );
    expect(net.sent).toEqual([]);
    expect(readLog(store)).toHaveLength(98);
    await fetchPages(store, urls(2), "cache", net);
    expect(net.sent).toHaveLength(2);
  });

  it("[AON-002] refuses over the 24-hour limit without a wait first", async () => {
    const store = newStore({ "requests.jsonl": sentAt(START, 100) });
    const net = new FakeNet();
    await expect(fetchPages(store, urls(1), "cache", net)).rejects.toThrow(
      /24 hours/,
    );
    expect(net.slept).toEqual([]);
  });

  it("[AON-002] stops counting a request after 24 hours", async () => {
    const store = newStore({
      "requests.jsonl": sentAt(START - LIMITS.dayMs, 100),
    });
    const net = new FakeNet();
    await fetchPages(store, urls(1), "cache", net);
    expect(net.sent).toHaveLength(1);
  });

  it("[AON-002] counts a request once, not its answer too", async () => {
    const at = START - 60_000;
    const { key } = url(1);
    const store = newStore({
      "requests.jsonl":
        sentAt(at, 60) +
        lines(...Array.from({ length: 60 }, () => ({ at, key, status: 200 }))),
    });
    const net = new FakeNet();
    await fetchPages(store, urls(1), "cache", net);
    expect(net.sent).toHaveLength(1);
  });

  it("[AON-002] doesn't count pages read from the cache", async () => {
    const store = newStore({ "requests.jsonl": sentAt(START - 60_000, 75) });
    for (const u of urls(30))
      writePage(store, { url: u, fetchedOn: "2026-01-01", html: "kept" });
    const net = new FakeNet();
    const { pages } = await fetchPages(store, urls(55), "cache", net);
    expect(net.sent).toHaveLength(25);
    expect(pages.size).toBe(55);
    expect(pages.get(url(1).key)).toMatchObject({ page: { html: "kept" } });
  });

  it("[AON-002] counts every page of a refresh, cached or not, before any request", async () => {
    const store = newStore();
    for (const u of urls(26))
      writePage(store, { url: u, fetchedOn: "2026-01-01", html: "kept" });
    const net = new FakeNet();
    await expect(fetchPages(store, urls(26), "refresh", net)).rejects.toThrow(
      /26 pages.*25/,
    );
    writeFileSync(logFile(store), sentAt(START - 60_000, 99));
    await expect(fetchPages(store, urls(2), "refresh", net)).rejects.toThrow(
      /24 hours/,
    );
    expect(net.sent).toEqual([]);
  });

  it("[AON-002] requests and counts a page that several items name once", async () => {
    const store = newStore();
    const net = new FakeNet();
    const same = [...urls(25), ...urls(25)];
    const { pages } = await fetchPages(store, same, "cache", net);
    expect(net.sent).toHaveLength(25);
    expect(pages.size).toBe(25);
    await fetchPages(store, [url(1), url(1)], "refresh", net);
    expect(net.sent).toHaveLength(26);
  });

  it("[AON-002] refuses an address outside AoN before any request", async () => {
    const net = new FakeNet();
    const bad = { href: "https://example.com/feats/1-example", key: "x" };
    await expect(
      fetchPages(newStore(), [url(1), bad], "cache", net),
    ).rejects.toThrow(/host/);
    const mixed = { href: url(2).href, key: url(3).key };
    await expect(fetchPages(newStore(), [mixed], "cache", net)).rejects.toThrow(
      /key/,
    );
    expect(net.sent).toEqual([]);
  });
});

describe("answers [AON-002]", () => {
  it("[AON-002] identifies itself, follows no redirect and sends no cookie", async () => {
    const net = new FakeNet(() =>
      html("<main>x</main>", {
        headers: { "Content-Type": "text/html", "Set-Cookie": "a=b" },
      }),
    );
    await fetchPages(newStore(), urls(2), "cache", net);
    expect(net.sent.map((s) => s.href)).toEqual(urls(2).map((u) => u.href));
    for (const { init } of net.sent) {
      expect([...new Headers(init.headers)]).toEqual([
        ["connection", "close"],
        ["user-agent", "sf2e-data-aon-check"],
      ]);
      expect(init).toMatchObject({
        redirect: "manual",
        credentials: "omit",
        keepalive: false,
      });
      expect(init.method ?? "GET").toBe("GET");
    }
  });

  it("[AON-003] keeps what it read, with the date", async () => {
    const store = newStore();
    const net = new FakeNet(() => html("<main>Zoë</main>"));
    const { pages, stopped } = await fetchPages(store, urls(1), "cache", net);
    const page = {
      url: url(1),
      fetchedOn: "2026-01-10",
      html: "<main>Zoë</main>",
    };
    expect(stopped).toBeUndefined();
    expect(pages.get(url(1).key)).toEqual({ page });
    expect(readPage(store, url(1))).toEqual(page);
  });

  it("[AON-002] fails only the page that redirects, and reports the new address escaped", async () => {
    const net = new FakeNet(({ href }) =>
      href === url(1).href
        ? html("", { status: 301, headers: { Location: "/feats/1-new#name" } })
        : html(),
    );
    const { pages, stopped } = await fetchPages(
      newStore(),
      urls(2),
      "cache",
      net,
    );
    expect(stopped).toBeUndefined();
    expect(reasonOf(pages, url(1))).toContain(
      `${AON_ORIGIN}/feats/1-new\\u0023name`,
    );
    expect(reasonOf(pages, url(2))).toBeUndefined();
    expect(net.sent).toHaveLength(2);
  });

  it("[AON-002] fails only the page that is a 404", async () => {
    const store = newStore();
    const net = new FakeNet(({ href }) =>
      href === url(1).href ? html("", { status: 404 }) : html(),
    );
    const { pages, stopped } = await fetchPages(store, urls(2), "cache", net);
    expect(stopped).toBeUndefined();
    expect(reasonOf(pages, url(1))).toMatch(/404/);
    expect(reasonOf(pages, url(2))).toBeUndefined();
    expect(readPage(store, url(1))).toBeUndefined();
  });

  it.each([
    [403, LIMITS.blockedWaitMs],
    [429, LIMITS.blockedWaitMs],
    [500, LIMITS.serverErrorWaitMs],
    [503, LIMITS.serverErrorWaitMs],
  ])(
    "[AON-002] a %i stops the batch, keeps the pages read and refuses requests for %i ms",
    async (status, wait) => {
      const store = newStore();
      const net = new FakeNet(({ href }) =>
        href === url(2).href ? html("", { status }) : html(),
      );
      const { pages, stopped } = await fetchPages(store, urls(3), "cache", net);
      const answered = net.time;
      expect(stopped).toMatch(String(status));
      expect(net.sent).toHaveLength(2);
      expect(reasonOf(pages, url(1))).toBeUndefined();
      expect(pages.has(url(2).key)).toBe(false);
      expect(pages.has(url(3).key)).toBe(false);

      net.answer = () => html();
      net.time = answered + wait - 1;
      await expect(fetchPages(store, urls(3), "cache", net)).rejects.toThrow(
        String(status),
      );
      expect(net.sent).toHaveLength(2);
      const cached = await fetchPages(store, urls(1), "cache", net);
      expect(reasonOf(cached.pages, url(1))).toBeUndefined();

      net.time = answered + wait;
      await fetchPages(store, urls(3), "cache", net);
      expect(net.sent).toHaveLength(4);
    },
  );

  it.each<[string, Answer]>([
    ["another error status", () => html("", { status: 410 })],
    ["a success without a page", () => new Response(null, { status: 204 })],
    ["a 3xx that is no redirect", () => new Response(null, { status: 304 })],
    [
      "another content type",
      () =>
        html("{}", {
          headers: { "Content-Type": "application/json; x=text/html" },
        }),
    ],
    ["no content type", () => new Response(new Uint8Array([60]))],
    ["an empty page", () => html("")],
    ["a failed connection", () => Promise.reject(new TypeError("a\nb"))],
    [
      "a declared length over the limit",
      () =>
        html("x", {
          headers: {
            "Content-Type": "text/html",
            "Content-Length": String(LIMITS.maxBytes + 1),
          },
        }),
    ],
  ])("[AON-002] %s stops the batch without a retry", async (_what, answer) => {
    const store = newStore();
    const net = new FakeNet(answer);
    const { pages, stopped } = await fetchPages(store, urls(2), "cache", net);
    expect(stopped).toContain("feats/1-example");
    expect(stopped).not.toContain("\n");
    expect(net.sent).toHaveLength(1);
    expect(pages.has(url(1).key)).toBe(false);
    expect(pages.has(url(2).key)).toBe(false);
    expect(readPage(store, url(1))).toBeUndefined();
    expect(existsSync(lockFile(store))).toBe(false);
  });

  it("[AON-002] cuts a body over 5 MB off while reading it", async () => {
    let pulled = 0;
    let cancelled = false;
    const chunk = new Uint8Array(1_000_000).fill(97);
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (++pulled > 50) controller.close();
        else controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    });
    const store = newStore();
    const net = new FakeNet(
      () => new Response(body, { headers: { "Content-Type": "text/html" } }),
    );
    const { stopped } = await fetchPages(store, urls(1), "cache", net);
    expect(stopped).toMatch(/5000000 bytes/);
    expect(pulled).toBeLessThan(10);
    expect(cancelled).toBe(true);
    expect(readPage(store, url(1))).toBeUndefined();
  });

  it.each([
    ["without a length", {}],
    ["with its length", { "Content-Length": String(LIMITS.maxBytes) }],
  ])("[AON-002] accepts a body of exactly 5 MB %s", async (_what, length) => {
    const net = new FakeNet(() =>
      html("a".repeat(LIMITS.maxBytes), {
        headers: { "Content-Type": "text/html", ...length },
      }),
    );
    const { stopped } = await fetchPages(newStore(), urls(1), "cache", net);
    expect(stopped).toBeUndefined();
  });

  it("[AON-003] keeps a character whose bytes arrive in two parts", async () => {
    const bytes = new TextEncoder().encode("a\u2014b");
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 2));
        controller.enqueue(bytes.slice(2));
        controller.close();
      },
    });
    const store = newStore();
    const net = new FakeNet(
      () => new Response(body, { headers: { "Content-Type": "text/html" } }),
    );
    await fetchPages(store, urls(1), "cache", net);
    expect(readPage(store, url(1))?.html).toBe("a\u2014b");
  });

  it.each<[string, () => Response | Promise<Response>]>([
    ["the answer", () => new Promise<Response>(() => {})],
    [
      "the body",
      () =>
        new Response(new ReadableStream({}), {
          headers: { "Content-Type": "text/html" },
        }),
    ],
  ])("[AON-002] a timeout during %s stops the batch", async (_what, answer) => {
    const timer = new AbortController();
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(timer.signal);
    const net = new FakeNet(() => {
      setImmediate(() => timer.abort());
      return answer();
    });
    const { stopped } = await fetchPages(newStore(), urls(2), "cache", net);
    expect(timeout).toHaveBeenCalledWith(LIMITS.timeoutMs);
    expect(stopped).toMatch(/20 seconds/);
    expect(net.sent).toHaveLength(1);
    expect(net.sent[0]!.init.signal).toBe(timer.signal);
  });
});

// Uses the real `fetch` on real connections to 127.0.0.1: the runtime sends a GET again by itself when a
// reused connection closes, which a fake `Net` can't see. Nothing leaves the machine.
describe("connections [AON-002]", () => {
  const HEAD = "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n";
  const PAGE = `${HEAD}Content-Length: 3\r\n\r\nabc`;
  let server: Server | undefined;

  afterEach(() => {
    server?.close();
    vi.unstubAllEnvs();
  });

  /** Runs three pages against a server that answers page `bad` with `close`, and the others in full. */
  async function run(bad: number, close: (socket: Socket) => void) {
    // A proxy set in the environment would take the requests off the machine.
    vi.stubEnv("NO_PROXY", "127.0.0.1");
    vi.stubEnv("no_proxy", "127.0.0.1");
    const seen: string[] = [];
    let connections = 0;
    const listening = createServer((socket) => {
      connections++;
      let head = "";
      socket.on("error", () => undefined);
      socket.on("data", (data) => {
        head += data.toString("latin1");
        if (!head.includes("\r\n\r\n")) return;
        const key = head.split(" ")[1]!.slice(1);
        head = "";
        seen.push(key);
        if (key === url(bad).key) close(socket);
        else socket.write(PAGE);
      });
    });
    server = listening;
    await new Promise<void>((resolve) => {
      listening.listen(0, "127.0.0.1", resolve);
    });
    const { port } = listening.address() as AddressInfo;
    const store = newStore();
    const net = new FakeNet(({ href, init }) =>
      fetch(href.replace(AON_ORIGIN, `http://127.0.0.1:${port}`), init),
    );
    const { stopped } = await fetchPages(store, urls(3), "cache", net);
    const logged = readLog(store)
      .filter((entry) => !("status" in entry))
      .map((entry) => entry["key"]);
    return { stopped, seen, logged, connections };
  }

  it.each<[string, (socket: Socket) => void]>([
    ["before an answer", (s) => s.end()],
    ["by a reset before an answer", (s) => s.resetAndDestroy()],
    ["in the status line", (s) => s.end("HTTP/1.")],
    ["during the headers", (s) => s.end(HEAD)],
    ["before the body", (s) => s.end(PAGE.slice(0, -3))],
    ["during the body", (s) => s.end(PAGE.slice(0, -1))],
    [
      "during a chunked body",
      (s) => s.end(`${HEAD}Transfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n`),
    ],
  ])(
    "[AON-002] sends each logged request once when the connection closes %s",
    async (_when, close) => {
      for (const bad of [1, 2]) {
        const { stopped, seen, logged, connections } = await run(bad, close);
        const keys = urls(bad).map(({ key }) => key);
        expect(seen).toEqual(keys);
        expect(logged).toEqual(keys);
        expect(connections).toBe(bad);
        expect(stopped).toContain(url(bad).key);
        server?.close();
      }
    },
  );

  it("[AON-002] sends each logged request once when the connection closes after a whole answer", async () => {
    const { stopped, seen, logged, connections } = await run(2, (s) =>
      s.end(PAGE),
    );
    const keys = urls(3).map(({ key }) => key);
    expect(stopped).toBeUndefined();
    expect(seen).toEqual(keys);
    expect(logged).toEqual(keys);
    expect(connections).toBe(3);
  });
});

describe("modes [AON-003]", () => {
  it("[AON-003] offline makes no request, lock or log", async () => {
    const store = newStore();
    writePage(store, { url: url(1), fetchedOn: "2026-01-01", html: "kept" });
    const net = new FakeNet();
    const { pages, stopped } = await fetchPages(store, urls(2), "offline", net);
    expect(net.sent).toEqual([]);
    expect(stopped).toBeUndefined();
    expect(reasonOf(pages, url(1))).toBeUndefined();
    expect(pages.has(url(2).key)).toBe(false);
    expect(readdirSync(store.root)).toEqual(["pages"]);
  });

  it("[AON-003] refresh replaces a cached page", async () => {
    const store = newStore();
    writePage(store, { url: url(1), fetchedOn: "2026-01-01", html: "old" });
    const net = new FakeNet(() => html("new"));
    await fetchPages(store, urls(1), "refresh", net);
    expect(readPage(store, url(1))).toMatchObject({
      html: "new",
      fetchedOn: "2026-01-10",
    });
  });

  it("[AON-003] refresh reports a page that failed, not the cached one", async () => {
    const store = newStore();
    writePage(store, { url: url(1), fetchedOn: "2026-01-01", html: "old" });
    const net = new FakeNet(() => html("", { status: 404 }));
    const { pages } = await fetchPages(store, urls(1), "refresh", net);
    expect(reasonOf(pages, url(1))).toMatch(/404/);
    expect(readPage(store, url(1))?.html).toBe("old");
  });
});

describe("request log [AON-002]", () => {
  it("[AON-002] logs each request before it is sent, and its answer after", async () => {
    const store = newStore();
    const seen: unknown[] = [];
    const net = new FakeNet(({ href }) => {
      seen.push(readLog(store).at(-1));
      return html("", { status: href === url(1).href ? 404 : 302 });
    });
    await fetchPages(store, urls(2), "cache", net);
    const [a, b] = [START, START + LIMITS.gapMs];
    const [one, two] = [url(1).key, url(2).key];
    expect(seen).toEqual([
      { at: a, key: one },
      { at: b, key: two },
    ]);
    expect(readLog(store)).toEqual([
      { at: a, key: one },
      { at: a, key: one, status: 404 },
      { at: b, key: two },
      { at: b, key: two, status: 302 },
    ]);
  });

  it("[AON-002] logs the answer before it reads the body", async () => {
    const store = newStore();
    let status: unknown;
    const body = () =>
      new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            status = readLog(store).at(-1)!["status"];
            controller.enqueue(new Uint8Array([97]));
            controller.close();
          },
        },
        { highWaterMark: 0 },
      );
    const net = new FakeNet(
      () => new Response(body(), { headers: { "Content-Type": "text/html" } }),
    );
    await fetchPages(store, urls(1), "cache", net);
    expect(status).toBe(200);
  });

  const entry = { at: START - 60_000, key: "feats/1-example" };
  it.each([
    ["broken JSON", "{oops\n"],
    ["a broken line before good ones", `{oops\n${lines(entry)}`],
    ["an empty line", `\n${lines(entry)}`],
    ["a last line cut short", `${lines(entry)}{"at":17`],
    ["a last line without its line break", lines(entry).trimEnd()],
    ["a null line", "null\n"],
    ["a time that isn't a number", lines({ ...entry, at: "2026-01-01" })],
    ["no key", lines({ at: entry.at })],
    ["a status that isn't a number", lines({ ...entry, status: "429" })],
  ])("[AON-002] refuses a log with %s", async (_what, log) => {
    const store = newStore({ "requests.jsonl": log });
    const net = new FakeNet();
    await expect(fetchPages(store, urls(1), "cache", net)).rejects.toThrow(
      /requests\.jsonl.*unreadable/,
    );
    expect(net.sent).toEqual([]);
    expect(readFileSync(logFile(store), "utf8")).toBe(log);
    expect(existsSync(lockFile(store))).toBe(false);
  });

  it("[AON-002] reads an empty log as one without requests", async () => {
    const store = newStore({ "requests.jsonl": "" });
    const net = new FakeNet();
    await fetchPages(store, urls(1), "cache", net);
    expect(net.sent).toHaveLength(1);
  });

  it("[AON-002] refuses a log that can't be opened", async () => {
    const store = newStore();
    mkdirSync(logFile(store));
    const net = new FakeNet();
    await expect(fetchPages(store, urls(1), "cache", net)).rejects.toThrow(
      /requests\.jsonl.*unreadable/,
    );
    expect(net.sent).toEqual([]);
  });

  it("[AON-002] refuses while the log holds times later than the clock's, then counts them", async () => {
    const later = START + 1000;
    const store = newStore({
      "requests.jsonl":
        sentAt(later, 100) + sentAt(START - 5 * LIMITS.dayMs, 1),
    });
    const net = new FakeNet();
    await expect(fetchPages(store, urls(1), "cache", net)).rejects.toThrow(
      /later than the clock/,
    );
    for (const time of [later, later + LIMITS.dayMs - 1]) {
      net.time = time;
      await expect(fetchPages(store, urls(1), "cache", net)).rejects.toThrow(
        /24 hours/,
      );
    }
    expect(net.sent).toEqual([]);
    net.time = later + LIMITS.dayMs;
    await fetchPages(store, urls(1), "cache", net);
    expect(net.sent).toHaveLength(1);
  });

  it("[AON-002] refuses on a later time in an answer's line too", async () => {
    const key = "feats/9-example";
    const store = newStore({
      "requests.jsonl": lines(
        { at: START, key },
        { at: START + 1, key, status: 200 },
      ),
    });
    const net = new FakeNet();
    await expect(fetchPages(store, urls(1), "cache", net)).rejects.toThrow(
      /later than the clock/,
    );
    expect(net.sent).toEqual([]);
  });

  it("[AON-002] stops when the clock goes back during a run, and logs no answer as earlier than its request", async () => {
    const store = newStore();
    const net = new FakeNet(() => {
      net.time -= 3_600_000;
      return html();
    });
    const { pages, stopped } = await fetchPages(store, urls(2), "cache", net);
    expect(stopped).toMatch(/later than the clock/);
    expect(net.sent).toHaveLength(1);
    expect(reasonOf(pages, url(1))).toBeUndefined();
    expect(readLog(store).map((e) => e["at"])).toEqual([START, START]);
  });

  it("[AON-002] sends nothing when the request can't be logged", async () => {
    const store = newStore();
    const net = new FakeNet();
    net.sleep = (ms) => {
      net.time += ms;
      rmSync(logFile(store));
      mkdirSync(logFile(store));
      return Promise.resolve();
    };
    const { pages, stopped } = await fetchPages(store, urls(2), "cache", net);
    expect(stopped).toBeDefined();
    expect(net.sent).toHaveLength(1);
    expect(reasonOf(pages, url(1))).toBeUndefined();
  });
});

describe("lock [AON-002]", () => {
  it("[AON-002] holds a lock that names its process while requests run, and frees it", async () => {
    const store = newStore();
    let held = "";
    const net = new FakeNet(() => {
      held = readFileSync(lockFile(store), "utf8");
      return html();
    });
    await fetchPages(store, urls(1), "cache", net);
    expect(held.trim()).toBe(String(PID));
    expect(existsSync(lockFile(store))).toBe(false);
  });

  it("[AON-002] refuses a second run at once", async () => {
    const store = newStore();
    const net = new FakeNet();
    const first = fetchPages(store, urls(2), "cache", net);
    await expect(fetchPages(store, urls(1, 9), "cache", net)).rejects.toThrow(
      /process 4242/,
    );
    await first;
    expect(net.sent).toHaveLength(2);
  });

  it("[AON-002] refuses the lock of a live process and leaves it", async () => {
    const store = newStore({ lock: "77\n" });
    const net = new FakeNet();
    net.living.add(77);
    await expect(fetchPages(store, urls(1), "cache", net)).rejects.toThrow(
      /process 77/,
    );
    expect(net.sent).toEqual([]);
    expect(readFileSync(lockFile(store), "utf8")).toBe("77\n");
  });

  it("[AON-002] takes over the lock of a killed run, whose page is absent and whose request counts", async () => {
    const { key } = url(1);
    const store = newStore({
      lock: "77\n",
      "requests.jsonl": sentAt(START, 98) + lines({ at: START, key }),
      "pages/feats__1-example.json.tmp-77-1": '{"href":"',
    });
    const net = new FakeNet();
    await fetchPages(store, urls(1), "cache", net);
    expect(net.sent.map((s) => s.at)).toEqual([START + LIMITS.gapMs]);
    expect(readPage(store, url(1))).toBeDefined();
    expect(existsSync(lockFile(store))).toBe(false);
    await expect(fetchPages(store, urls(1, 2), "cache", net)).rejects.toThrow(
      /24 hours/,
    );
  });

  it.each(["", "abc\n", "0\n", "-1\n", "77 78\n"])(
    "[AON-002] refuses a lock that names no process: %j",
    async (content) => {
      const store = newStore({ lock: content });
      const net = new FakeNet();
      await expect(fetchPages(store, urls(1), "cache", net)).rejects.toThrow(
        /names no process/,
      );
      expect(net.sent).toEqual([]);
      expect(readFileSync(lockFile(store), "utf8")).toBe(content);
    },
  );

  it("[AON-002] leaves a dead process's lock that another run just took over", async () => {
    const store = newStore({ lock: "77\n" });
    const net = new FakeNet();
    net.alive = (pid) => {
      if (pid !== 77) return true;
      writeFileSync(lockFile(store), "78\n");
      return false;
    };
    await expect(fetchPages(store, urls(1), "cache", net)).rejects.toThrow(
      /process 78/,
    );
    expect(net.sent).toEqual([]);
    expect(readFileSync(lockFile(store), "utf8")).toBe("78\n");
  });

  it("[AON-002] refuses when the lock is gone at the first look", async () => {
    const store = newStore();
    // A link to nothing: creating the lock finds it there, and reading it finds no file.
    symlinkSync("nothing", lockFile(store));
    const net = new FakeNet();
    await expect(fetchPages(store, urls(1), "cache", net)).rejects.toThrow(
      /changed hands/,
    );
    expect(net.sent).toEqual([]);
    expect(readdirSync(store.root)).toEqual(["lock"]);
    expect(readlinkSync(lockFile(store))).toBe("nothing");
  });

  it("[AON-002] refuses when the dead process's lock is gone at the second look", async () => {
    const store = newStore({ lock: "77\n" });
    const net = new FakeNet();
    net.alive = () => {
      rmSync(lockFile(store));
      return false;
    };
    await expect(fetchPages(store, urls(1), "cache", net)).rejects.toThrow(
      /changed hands/,
    );
    expect(net.sent).toEqual([]);
    expect(readdirSync(store.root)).toEqual([]);
  });

  it("[AON-002] refuses when the lock names another dead process at the second look", async () => {
    const store = newStore({ lock: "77\n" });
    const net = new FakeNet();
    net.alive = () => {
      writeFileSync(lockFile(store), "78\n");
      return false;
    };
    await expect(fetchPages(store, urls(1), "cache", net)).rejects.toThrow(
      /changed hands/,
    );
    expect(net.sent).toEqual([]);
    expect(readdirSync(store.root)).toEqual(["lock"]);
    expect(readFileSync(lockFile(store), "utf8")).toBe("78\n");
  });

  it("[AON-002] doesn't free a lock that names another process", async () => {
    const store = newStore();
    const net = new FakeNet(() => {
      writeFileSync(lockFile(store), "78\n");
      return html();
    });
    await fetchPages(store, urls(1), "cache", net);
    expect(readFileSync(lockFile(store), "utf8")).toBe("78\n");
  });

  it("[AON-002] keeps its results when its lock was deleted during the run", async () => {
    const store = newStore();
    const net = new FakeNet(() => {
      rmSync(lockFile(store));
      return html();
    });
    const { pages, stopped } = await fetchPages(store, urls(1), "cache", net);
    expect(stopped).toBeUndefined();
    expect(reasonOf(pages, url(1))).toBeUndefined();
  });

  it("[AON-002] refuses while another run is taking the lock over", async () => {
    const store = newStore({ lock: "77\n", "lock.takeover": "78\n" });
    const net = new FakeNet();
    await expect(fetchPages(store, urls(1), "cache", net)).rejects.toThrow(
      /lock\.takeover/,
    );
    expect(net.sent).toEqual([]);
    expect(existsSync(join(store.root, "lock.takeover"))).toBe(true);
  });

  it("[AON-002] frees the lock after a refusal and leaves no takeover file", async () => {
    const store = newStore({ lock: "77\n" });
    const net = new FakeNet();
    await expect(fetchPages(store, urls(26), "cache", net)).rejects.toThrow(
      /26 pages/,
    );
    await fetchPages(store, urls(1), "cache", net);
    expect(readdirSync(store.root).sort()).toEqual(["pages", "requests.jsonl"]);
  });

  it("[AON-002] uses a page that another run fetched before the lock was free", async () => {
    const store = newStore({ lock: "77\n" });
    const net = new FakeNet();
    net.alive = () => {
      writePage(store, { url: url(1), fetchedOn: "2026-01-09", html: "kept" });
      return false;
    };
    const { pages } = await fetchPages(store, urls(1), "cache", net);
    expect(net.sent).toEqual([]);
    expect(pages.get(url(1).key)).toMatchObject({ page: { html: "kept" } });
  });
});

describe("network access [AON-010]", () => {
  const DIR = join(import.meta.dirname, "..", "..", "aon-check");
  const MODULES =
    /(?:\bfrom|\bimport|\brequire)\s*\(?\s*["'`](?:node:)?(?:https?|http2|net|tls|dgram|bun|undici|ws)["'`/]/;
  const GLOBALS = /\b(?:WebSocket|XMLHttpRequest|EventSource|Bun)\b/;
  const files = readdirSync(DIR, { recursive: true, encoding: "utf8" }).filter(
    (f) => f.endsWith(".ts"),
  );

  it("[AON-010] only fetch.ts and cli.ts name the request function", () => {
    const naming = files.filter((f) =>
      /\bfetch\b/.test(lex(readFileSync(join(DIR, f), "utf8")).masked),
    );
    expect(naming).toContain("fetch.ts");
    expect(naming.filter((f) => f !== "fetch.ts" && f !== "cli.ts")).toEqual(
      [],
    );
  });

  it("[AON-010] no file imports a network module or uses another network global", () => {
    for (const f of files) {
      const { stripped, masked } = lex(readFileSync(join(DIR, f), "utf8"));
      expect(MODULES.test(stripped), f).toBe(false);
      expect(GLOBALS.test(masked), f).toBe(false);
    }
  });

  it.each([
    'import { get } from "node:https";',
    "import http from 'http';",
    'import "node:net";',
    'const b = await import("bun");',
    'const n = require("node:http");',
  ])("[AON-010] the scan finds %s", (source) => {
    expect(MODULES.test(lex(source).stripped)).toBe(true);
  });
});
