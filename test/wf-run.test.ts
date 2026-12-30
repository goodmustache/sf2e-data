// SPDX-License-Identifier: Apache-2.0
// wf/run.mjs: the child environment, child processes, the test lock, scratch directories (GUARD-036), the shell check (GUARD-039) and Vitest's output (GUARD-047).
import {
  execFileSync,
  spawn,
  spawnSync,
  type ChildProcess,
} from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import {
  checkShell,
  childEnv,
  failures,
  gh,
  git,
  onlyNamed,
  run,
  tryGit,
} from "../wf/run.mjs";
import { testEnv } from "./helpers/env.ts";
import { root } from "./helpers/repo.ts";
import { removeTempDirs, tempDir } from "./helpers/temp.ts";

vi.setConfig({ testTimeout: 30_000 });

const RUN = pathToFileURL(join(root, "wf", "run.mjs")).href;
const children: ChildProcess[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  for (const c of children.splice(0)) c.kill("SIGKILL");
});
afterAll(removeTempDirs);

/** An executable file that runs `body` in the `sh` on `PATH`. */
function shell(body: string): string {
  const file = join(tempDir("wf-sh-"), "x");
  writeFileSync(file, `#!/usr/bin/env sh\n${body}\n`, { mode: 0o755 });
  return file;
}

describe("childEnv [GUARD-036]", () => {
  it("[GUARD-036] copies only the named variables that are set", () => {
    vi.stubEnv("LC_ALL", "C");
    vi.stubEnv("GH_TOKEN", "t");
    vi.stubEnv("SSH_AUTH_SOCK", "/s");
    vi.stubEnv("GITHUB_TOKEN", undefined);
    vi.stubEnv("GIT_DIR", "/nowhere");
    vi.stubEnv("GIT_WORK_TREE", "/nowhere");
    vi.stubEnv("GIT_INDEX_FILE", "/nowhere");
    vi.stubEnv("BUN_OPTIONS", "--x");
    vi.stubEnv("BUN_INSPECT", "1");
    vi.stubEnv("SOMETHING_ELSE", "1");
    const env = childEnv();
    expect(env).toMatchObject({
      LC_ALL: "C",
      GH_TOKEN: "t",
      SSH_AUTH_SOCK: "/s",
    });
    for (const name of [
      "GITHUB_TOKEN",
      "GIT_DIR",
      "GIT_WORK_TREE",
      "GIT_INDEX_FILE",
      "BUN_OPTIONS",
      "BUN_INSPECT",
      "SOMETHING_ELSE",
    ])
      expect(name in env, name).toBe(false);
  });

  it("[GUARD-036] sets DO_NOT_TRACK to 1 whatever is inherited or added", () => {
    vi.stubEnv("DO_NOT_TRACK", undefined);
    expect(childEnv()["DO_NOT_TRACK"]).toBe("1");
    expect(childEnv({ DO_NOT_TRACK: "0" })["DO_NOT_TRACK"]).toBe("1");
  });

  it("[GUARD-036] adds and removes through extra", () => {
    vi.stubEnv("CI", "true");
    const env = childEnv({ GIT_EDITOR: "true", CI: undefined });
    expect(env["GIT_EDITOR"]).toBe("true");
    expect("CI" in env).toBe(false);
  });

  it("[GUARD-036] passes the numbered git configuration pairs below the count", () => {
    vi.stubEnv("GIT_CONFIG_COUNT", "1");
    vi.stubEnv("GIT_CONFIG_KEY_0", "user.name");
    vi.stubEnv("GIT_CONFIG_VALUE_0", "n");
    vi.stubEnv("GIT_CONFIG_KEY_1", "user.email");
    const env = childEnv();
    expect(env).toMatchObject({
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "user.name",
      GIT_CONFIG_VALUE_0: "n",
    });
    expect("GIT_CONFIG_KEY_1" in env).toBe(false);
  });

  it.each(["core.hooksPath", "core.hookspath", "CORE.HOOKSPATH"])(
    "[GUARD-036] throws on a git configuration key %s",
    (key) => {
      vi.stubEnv("GIT_CONFIG_COUNT", "1");
      vi.stubEnv("GIT_CONFIG_KEY_0", key);
      vi.stubEnv("GIT_CONFIG_VALUE_0", "/dev/null");
      expect(() => childEnv()).toThrow("core.hooksPath");
      vi.unstubAllEnvs();
      expect(() => childEnv({ GIT_CONFIG_KEY_3: key })).toThrow(
        "core.hooksPath",
      );
    },
  );

  it.each([
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_CONFIG_PARAMETERS",
    "BUN_OPTIONS",
    "BUN_INSPECT_PRELOAD",
  ])("[GUARD-036] throws on %s in extra", (name) => {
    expect(() => childEnv({ [name]: "x" })).toThrow(name);
  });
});

describe("checkShell [GUARD-039]", () => {
  it("[GUARD-039] says whether the shell can read the text, without running it", () => {
    const made = join(tempDir("wf-run-"), "made");
    expect(checkShell("sh", `echo >'${made}'\n`)).toEqual({
      code: 0,
      stderr: "",
    });
    expect(existsSync(made)).toBe(false);
    const broken = checkShell("sh", "echo '\n");
    expect(broken.code).toBeGreaterThan(0);
    expect(broken.stderr).not.toBe("");
  });

  it("[GUARD-039] builds the shell's env by name", () => {
    const bin = tempDir("wf-run-");
    writeFileSync(join(bin, "bash"), "#!/usr/bin/env sh\nenv >&2\n", {
      mode: 0o755,
    });
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
    vi.stubEnv("SOMETHING_ELSE", "1");
    const { stderr } = checkShell("bash", "");
    expect(stderr).toContain("DO_NOT_TRACK=1\n");
    expect(stderr).not.toContain("SOMETHING_ELSE");
  });

  it("[GUARD-039] gives the code of a shell that quotes a very long line", () => {
    const { code } = checkShell("bash", `echo ) ${"a".repeat(8_000_000)}\n`);
    expect(code).toBeGreaterThan(0);
  });

  it("[GUARD-039] gives a null code when the shell can't be started", () => {
    vi.stubEnv("PATH", tempDir("wf-run-"));
    expect(checkShell("bash", "").code).toBeNull();
  });
});

describe("run, git and gh [GUARD-036]", () => {
  it("[GUARD-036] resolves the code and the output of a failing command", async () => {
    const r = await run(shell("echo out; echo err >&2; exit 3"));
    expect(r).toEqual({
      code: 3,
      signal: null,
      stdout: "out\n",
      stderr: "err\n",
    });
  });

  it("[GUARD-036] uses no shell, passes input and cwd, and builds env by name", async () => {
    const cwd = tempDir("wf-run-");
    vi.stubEnv("SOMETHING_ELSE", "1");
    expect((await run("echo", ["$HOME;"], { cwd })).stdout).toBe("$HOME;\n");
    expect((await run("cat", [], { input: "in" })).stdout).toBe("in");
    const env = (await run("env", [], { env: { ADDED: "a" } })).stdout;
    expect(env).toContain("ADDED=a\n");
    expect(env).toContain("DO_NOT_TRACK=1\n");
    expect(env).not.toContain("SOMETHING_ELSE");
    writeFileSync(join(cwd, "here"), "");
    expect((await run("ls", [], { cwd })).stdout).toBe("here\n");
  });

  it("[GUARD-036] writes the full output to the log file", async () => {
    const log = join(tempDir("wf-run-"), "log");
    await run(shell("echo out; sleep 0.1; echo err >&2"), [], { log });
    expect(readFileSync(log, "utf8")).toBe("out\nerr\n");
  });

  it("[GUARD-036] kills a command at its timeout, even with a child holding the pipes", async () => {
    const r = await run(shell("sleep 20; true"), [], { timeout: 200 });
    expect(r.code).toBeNull();
    expect(r.signal).toBe("SIGKILL");
  }, 10_000);

  it("[GUARD-036] rejects when the command can't be started", async () => {
    await expect(run("no-such-command-wf", [])).rejects.toThrow(
      "no-such-command-wf",
    );
  });

  it("[GUARD-036] git returns trimmed stdout, tryGit the result", async () => {
    const cwd = tempDir("wf-git-");
    await git(["init", "-q"], { cwd });
    expect(await git(["rev-parse", "--is-inside-work-tree"], { cwd })).toBe(
      "true",
    );
    expect(
      (await tryGit(["rev-parse", "--verify", "nope"], { cwd })).code,
    ).not.toBe(0);
  });

  it("[GUARD-036] git and gh throw a one-line Error naming the command, not the environment", async () => {
    const cwd = tempDir("wf-git-");
    vi.stubEnv("GH_TOKEN", "secret-token");
    const error = await git(["no-such", "a b"], { cwd }).catch(
      (e: unknown) => e as Error,
    );
    expect((error as Error).message).toContain('git no-such "a b"');
    expect((error as Error).message).not.toContain("\n");
    expect((error as Error).message).not.toContain("secret-token");
    const bin = tempDir("wf-bin-");
    writeFileSync(join(bin, "gh"), "#!/bin/sh\necho ' x '; exit ${1:-0}\n");
    chmodSync(join(bin, "gh"), 0o755);
    vi.stubEnv("PATH", `${bin}:/usr/bin:/bin`);
    expect(await gh(["0"])).toBe("x");
    await expect(gh(["2"])).rejects.toThrow("gh 2 failed (exit 2)");
  });
});

/** Starts a Bun process running `body` with `run.mjs` imported, its temporary directory `tmp` and its arguments `args`. */
function script(
  tmp: string,
  body: string,
  detached = false,
  extra: Record<string, string> = {},
  args: string[] = [],
): {
  child: ChildProcess;
  output: () => string;
  errors: () => string;
  done: Promise<number | null>;
} {
  const file = join(tempDir("wf-script-"), "s.mjs");
  writeFileSync(
    file,
    `import { childEnv, scratchDir, withTestLock, run } from ${JSON.stringify(RUN)};\n${body}\n`,
  );
  const child = spawn(process.execPath, ["--no-env-file", file, ...args], {
    env: testEnv({ TMPDIR: tmp, ...extra }),
    stdio: ["ignore", "pipe", "pipe"],
    detached,
  });
  children.push(child);
  let out = "";
  let err = "";
  child.stdout.on("data", (d) => (out += String(d)));
  child.stderr.on("data", (d) => (err += String(d)));
  const done = new Promise<number | null>((r) => child.on("close", r));
  return { child, output: () => out, errors: () => err, done };
}

/** Waits until `check` is true. */
async function until(check: () => boolean): Promise<void> {
  await vi.waitUntil(check, { timeout: 15_000, interval: 20 });
}

const pause = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

/** A script holding the lock until it is killed. */
const HOLD = (options = ""): string =>
  `await withTestLock(async () => { console.log("got"); await new Promise((r) => setTimeout(r, 60_000)); }${options});`;
/** A script that takes the lock, and exits. */
const TAKE = (options = ""): string =>
  `await withTestLock(() => console.log("got")${options});`;

describe("withTestLock [GUARD-036]", () => {
  it("[GUARD-036] lets two processes hold it, and a third wait with one line naming a holder", async () => {
    const tmp = tempDir("wf-lock-");
    const a = script(tmp, HOLD());
    const b = script(tmp, HOLD());
    await until(() => a.output() !== "" && b.output() !== "");
    const c = script(tmp, TAKE());
    await until(() => c.errors() !== "");
    await pause(600);
    expect(c.output()).toBe("");
    expect(c.errors().trim().split("\n")).toHaveLength(1);
    expect([a, b].some((h) => c.errors().includes(`pid ${h.child.pid}`))).toBe(
      true,
    );
    a.child.kill("SIGKILL");
    expect(await c.done).toBe(0);
    expect(c.output()).toBe("got\n");
  });

  it("[GUARD-036] frees the slot of a killed holder whose own child lives on", async () => {
    const tmp = tempDir("wf-lock-");
    const pidFile = join(tmp, "pid");
    const hold = `await withTestLock(async () => { await run("sh", ["-c", "echo $$ > ${pidFile}; exec sleep 25"]); }, { need: 2 });`;
    const a = script(tmp, hold);
    await until(
      () => existsSync(pidFile) && readFileSync(pidFile, "utf8").endsWith("\n"),
    );
    const orphan = Number(readFileSync(pidFile, "utf8"));
    try {
      a.child.kill("SIGKILL");
      const b = script(tmp, TAKE(", { need: 2 }"));
      expect(await b.done).toBe(0);
      expect(b.output()).toBe("got\n");
      expect(process.kill(orphan, 0)).toBe(true);
    } finally {
      process.kill(orphan, "SIGKILL");
    }
  });

  it("[GUARD-036] releases when fn returns or throws, and returns its value", async () => {
    const tmp = tempDir("wf-lock-");
    const a = script(
      tmp,
      `console.log(await withTestLock(() => 7, { need: 2 }));
await withTestLock(() => { throw new Error("x"); }, { need: 2 }).catch((e) => console.log(e.message));
await withTestLock(() => console.log("again"), { need: 2 });`,
    );
    expect(await a.done).toBe(0);
    expect(a.output()).toBe("7\nx\nagain\n");
    expect(a.errors()).toBe("");
  });

  it("[GUARD-036] a caller of both slots waits for one holder, and later callers wait behind it", async () => {
    const tmp = tempDir("wf-lock-");
    const one = script(tmp, HOLD());
    await until(() => one.output() !== "");
    const both = script(tmp, HOLD(", { need: 2 }"));
    await until(() => both.errors() !== "");
    const late = script(tmp, TAKE());
    await until(() => late.errors() !== "");
    await pause(600);
    expect(both.output()).toBe("");
    expect(late.output()).toBe("");
    one.child.kill("SIGKILL");
    await until(() => both.output() !== "");
    expect(late.output()).toBe("");
    both.child.kill("SIGKILL");
    expect(await late.done).toBe(0);
  });

  it("[GUARD-036] two callers of both slots both get them", async () => {
    const tmp = tempDir("wf-lock-");
    const body = `await withTestLock(async () => { console.log("got"); await new Promise((r) => setTimeout(r, 300)); }, { need: 2 });`;
    const callers = [script(tmp, body), script(tmp, body), script(tmp, body)];
    expect(await Promise.all(callers.map((c) => c.done))).toEqual([0, 0, 0]);
    expect(callers.map((c) => c.output())).toEqual(["got\n", "got\n", "got\n"]);
  });

  it("[GUARD-036] keeps the lock of a holder that handles Ctrl-C until fn has finished", async () => {
    const tmp = tempDir("wf-lock-");
    const a = script(
      tmp,
      `let interrupted = false;
process.on("SIGINT", () => { interrupted = true; });
await withTestLock(async () => {
  console.log("got");
  while (!interrupted) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 1500));
  console.log("done");
}, { need: 2 });`,
      true,
    );
    await until(() => a.output() !== "");
    process.kill(-a.child.pid!, "SIGINT");
    const b = script(
      tmp,
      `await withTestLock(() => console.log("got"), { need: 2 });`,
    );
    await until(() => b.output() !== "");
    expect(a.output()).toBe("got\ndone\n");
    expect(await a.done).toBe(0);
  });

  it("[GUARD-036] refuses a nested call in the same process", async () => {
    const a = script(
      tempDir("wf-lock-"),
      `await withTestLock(() => withTestLock(() => console.log("inner"))).catch((e) => console.log(e.message));
await Promise.all([1, 2].map(() => withTestLock(() => console.log("side by side"))));
let later;
await withTestLock(() => { later = new Promise((r) => setTimeout(r, 100)).then(() => withTestLock(() => console.log("after"))); });
await later;`,
    );
    expect(await a.done).toBe(0);
    expect(a.output()).toContain("can't nest");
    expect(a.output()).not.toContain("inner");
    expect(a.output()).toContain("side by side\nside by side\nafter\n");
  });

  it("[GUARD-036] refuses a call in a child of the holder, at any depth", async () => {
    const tmp = tempDir("wf-lock-");
    const inner = join(tmp, "inner.mjs");
    writeFileSync(
      inner,
      `import { withTestLock } from ${JSON.stringify(RUN)};
await withTestLock(() => console.log("inner"), { need: 2 }).catch((e) => console.log(e.message));`,
    );
    const a = script(
      tmp,
      `console.log("WF_TEST_LOCK" in childEnv());
await withTestLock(async () => {
  const r = await run("sh", ["-c", 'exec "$0" --no-env-file "$1"', process.execPath, ${JSON.stringify(inner)}]);
  console.log(r.stdout.trim());
}, { need: 2 });`,
    );
    expect(await a.done).toBe(0);
    expect(a.output()).toContain("false\n");
    expect(a.output()).toContain("holds the test lock");
    expect(a.output()).not.toContain("inner\n");
  });

  it("[GUARD-036] lets a child of the holder take the lock of another directory", async () => {
    const tmp = tempDir("wf-lock-");
    const other = tempDir("wf-lock-");
    const inner = join(tmp, "inner.mjs");
    writeFileSync(
      inner,
      `import { withTestLock } from ${JSON.stringify(RUN)};
await withTestLock(() => console.log("inner"), { need: 2 });`,
    );
    const a = script(
      tmp,
      `await withTestLock(async () => {
  const r = await run(process.execPath, ["--no-env-file", ${JSON.stringify(inner)}], { env: { TMPDIR: ${JSON.stringify(other)} } });
  console.log(r.stdout.trim());
}, { need: 2 });`,
    );
    expect(await a.done).toBe(0);
    expect(a.output()).toBe("inner\n");
  });

  it("[GUARD-036] keeps the lock of a child that handles a signal its parent passes on", async () => {
    const tmp = tempDir("wf-lock-");
    const inner = join(tmp, "inner.mjs");
    const ready = join(tmp, "ready");
    const finished = join(tmp, "finished");
    writeFileSync(
      inner,
      `import { writeFileSync } from "node:fs";
import { withTestLock } from ${JSON.stringify(RUN)};
let interrupted = false;
process.on("SIGINT", () => { interrupted = true; });
await withTestLock(async () => {
  writeFileSync(${JSON.stringify(ready)}, "");
  while (!interrupted) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 1500));
  writeFileSync(${JSON.stringify(finished)}, "");
}, { need: 2 });`,
    );
    const a = script(
      tmp,
      `process.on("SIGINT", () => {});
await run(process.execPath, ["--no-env-file", ${JSON.stringify(inner)}]);`,
      true,
    );
    await until(() => existsSync(ready));
    process.kill(-a.child.pid!, "SIGINT");
    await pause(300);
    const b = script(
      tmp,
      `await withTestLock(() => console.log("got"), { need: 2 });`,
    );
    await until(() => b.output() !== "");
    expect(existsSync(finished)).toBe(true);
    expect(await a.done).toBe(0);
  });

  it("[GUARD-036] doesn't name the waiter as a holder", async () => {
    const tmp = tempDir("wf-lock-");
    const a = script(tmp, HOLD());
    await until(() => a.output() !== "");
    const b = script(tmp, TAKE(", { need: 2 }"));
    await until(() => b.errors() !== "");
    expect(b.errors()).toContain(`pid ${a.child.pid}`);
    expect(b.errors()).not.toContain(`pid ${b.child.pid}`);
  });

  it("[GUARD-036] gives its slot up when it can't write its holder file", async () => {
    const tmp = tempDir("wf-lock-");
    const dir = join(tmp, `wf-lock-${process.getuid!()}`);
    mkdirSync(dir, { mode: 0o700 });
    mkdirSync(join(dir, "slot0.holder"));
    const a = script(
      tmp,
      `await withTestLock(() => console.log("got")).catch(() => console.log("caught"));`,
    );
    expect(await a.done).toBe(0);
    expect(a.output()).toBe("caught\n");
  });

  it("[GUARD-036] refuses a lock directory that others can use", async () => {
    const tmp = tempDir("wf-lock-");
    const dir = join(tmp, `wf-lock-${process.getuid!()}`);
    mkdirSync(dir);
    chmodSync(dir, 0o777);
    const a = script(
      tmp,
      `await withTestLock(() => console.log("got")).catch((e) => console.log(e.message));`,
    );
    expect(await a.done).toBe(0);
    expect(a.output()).toContain("not a directory private to this user");
  });

  it("[GUARD-036] refuses a need above the slots", async () => {
    const a = script(
      tempDir("wf-lock-"),
      `await withTestLock(() => {}, { need: 3 }).catch((e) => console.log(e.message));`,
    );
    expect(await a.done).toBe(0);
    expect(a.output()).toContain("3");
  });
});

/** Whether the process `pid` runs: a zombie doesn't. */
function running(pid: number): boolean {
  const r = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], {
    env: testEnv(),
    encoding: "utf8",
  });
  return r.stdout.trim() !== "" && !r.stdout.trim().startsWith("Z");
}

const read = (file: string): string =>
  existsSync(file) ? readFileSync(file, "utf8") : "";

describe("run ends the process tree [GUARD-036]", () => {
  /** Shell scripts that append the pid of each `sleep` they leave running to the file `$1`. */
  const TREES = [
    ["a grandchild", 'sleep 25 & echo $! >>"$1"; wait'],
    [
      "a grandchild holding no pipe",
      'sleep 25 >/dev/null 2>&1 & echo $! >>"$1"; wait',
    ],
    ["a grandchild whose parent has exited", 'sleep 25 & echo $! >>"$1"'],
  ] as const;

  it.each(TREES)(
    "[GUARD-036] ends %s at the timeout, before it resolves",
    async (_, tree) => {
      const pids = join(tempDir("wf-tree-"), "pids");
      const r = await run(shell(tree), [pids], { timeout: 1000 });
      expect([r.code, r.signal]).toEqual([null, "SIGKILL"]);
      const pid = Number(read(pids));
      expect(pid).toBeGreaterThan(0);
      expect(running(pid)).toBe(false);
    },
  );

  it("[GUARD-036] ends at the timeout what a child started in a group of its own", async () => {
    const pids = join(tempDir("wf-tree-"), "pids");
    const own = `const c = require("node:child_process").spawn("sleep", ["25"], { detached: true, stdio: "ignore" });
require("node:fs").writeFileSync(${JSON.stringify(pids)}, String(c.pid));
setTimeout(() => {}, 25_000);`;
    await run(process.execPath, ["--no-env-file", "-e", own], {
      timeout: 2000,
    });
    const pid = Number(read(pids));
    expect(pid).toBeGreaterThan(0);
    expect(running(pid)).toBe(false);
  });

  /** Reads a script's arguments: a program, and the directory it is run on. */
  const ARGS = "const [program, dir] = process.argv.slice(2);";
  /** Runs that program. */
  const CALL = "run(program, [dir])";

  /** A child that takes a second to leave after a signal, then writes `$1/end`. */
  const SLOW = `trap 'sleep 1; echo >"$1/end"; exit 0' INT TERM; echo $$ >"$1/pid"; while :; do sleep 0.1; done`;
  /** A script running its program, under the lock when `locked`. */
  const slow = (locked: boolean, handler = ""): string => `${ARGS}
${handler}
const r = await ${locked ? `withTestLock(() => ${CALL}, { need: 2 })` : CALL};
console.log("resolved", r.code);`;

  it.each([
    ["SIGINT", true],
    ["SIGTERM", true],
    ["SIGINT", false],
    ["SIGTERM", false],
  ] as const)(
    "[GUARD-036] on %s, dies only once the child is gone (locked: %s)",
    async (signal, locked) => {
      const tmp = tempDir("wf-tree-");
      const a = script(tmp, slow(locked), false, {}, [shell(SLOW), tmp]);
      await until(() => read(join(tmp, "pid")).endsWith("\n"));
      a.child.kill(signal);
      await a.done;
      expect(a.child.signalCode).toBe(signal);
      expect(a.output()).toBe("");
      expect(existsSync(join(tmp, "end"))).toBe(true);
      expect(running(Number(read(join(tmp, "pid"))))).toBe(false);
    },
  );

  it.each([true, false])(
    "[GUARD-036] passes Ctrl-C on to the child of a command that handles it (locked: %s)",
    async (locked) => {
      const tmp = tempDir("wf-tree-");
      const a = script(
        tmp,
        slow(locked, `process.on("SIGINT", () => {});`),
        true,
        {},
        [shell(SLOW), tmp],
      );
      await until(() => read(join(tmp, "pid")).endsWith("\n"));
      process.kill(-a.child.pid!, "SIGINT");
      expect(await a.done).toBe(0);
      expect(a.output()).toBe("resolved 0\n");
      expect(existsSync(join(tmp, "end"))).toBe(true);
    },
  );

  it("[GUARD-036] resolves no run of a process that is dying, while another child leaves", async () => {
    const tmp = tempDir("wf-tree-");
    const pid = join(tmp, "pid");
    const a = script(
      tmp,
      `const slow = run("sh", ["-c", "trap 'sleep 1; exit' TERM; echo >>\\"$0\\"; while :; do sleep 0.1; done", ${JSON.stringify(pid)}]);
const fast = run("sh", ["-c", 'echo >>"$0"; exec sleep 25', ${JSON.stringify(pid)}]);
void fast.then(() => console.log("resolved"));
await slow;`,
    );
    await until(() => read(pid) === "\n\n");
    a.child.kill("SIGTERM");
    await a.done;
    expect(a.child.signalCode).toBe("SIGTERM");
    expect(a.output()).toBe("");
  });

  it("[GUARD-036] kills a child that ignores the signal", async () => {
    const tmp = tempDir("wf-tree-");
    const a = script(
      tmp,
      `await run("sh", ["-c", 'trap "" INT TERM; echo $$ >"$0"; exec sleep 25', ${JSON.stringify(join(tmp, "pid"))}]);`,
    );
    await until(() => read(join(tmp, "pid")).endsWith("\n"));
    a.child.kill("SIGTERM");
    await a.done;
    expect(a.child.signalCode).toBe("SIGTERM");
    expect(running(Number(read(join(tmp, "pid"))))).toBe(false);
  });

  /** A child that counts its signals into `$1/signals` and takes `seconds` to leave after the first, then writes `$1/end`. */
  const cleanup = (seconds: number): string =>
    shell(
      `trap 'echo >>"$1/signals"; n=0; while [ $n -lt ${seconds * 10} ]; do sleep 0.1; n=$((n+1)); done; echo >"$1/end"; exit' INT; echo $PPID >"$1/pid"; while :; do sleep 0.1; done`,
    );

  const ready = (tmp: string): Promise<void> =>
    until(() => read(join(tmp, "pid")).endsWith("\n"));

  /** Sends Ctrl-C to the group of `a`, and waits until the process that called `run` is gone. */
  async function ctrlC(a: { child: ChildProcess }, tmp: string): Promise<void> {
    await ready(tmp);
    const caller = Number(read(join(tmp, "pid")));
    process.kill(-a.child.pid!, "SIGINT");
    await until(() => !running(caller));
  }

  it.each([false, true])(
    "[GUARD-036] takes the copies of one Ctrl-C through `bun run` as one (locked: %s)",
    async (locked) => {
      const tmp = tempDir("wf-tree-");
      writeFileSync(
        join(tmp, "x.mjs"),
        `import { run, withTestLock } from ${JSON.stringify(RUN)};
${ARGS}
await ${locked ? `withTestLock(() => ${CALL})` : CALL};`,
      );
      writeFileSync(
        join(tmp, "package.json"),
        JSON.stringify({ scripts: { wf: "bun --no-env-file x.mjs" } }),
      );
      const child = spawn(
        process.execPath,
        ["--no-env-file", "run", "wf", cleanup(2), tmp],
        {
          cwd: tmp,
          env: testEnv({ TMPDIR: tmp }),
          stdio: "ignore",
          detached: true,
        },
      );
      children.push(child);
      await ctrlC({ child }, tmp);
      expect(existsSync(join(tmp, "end"))).toBe(true);
    },
  );

  it("[GUARD-036] takes the copies of one Ctrl-C through run() inside run() as one", async () => {
    const tmp = tempDir("wf-tree-");
    const inner = join(tmp, "inner.mjs");
    writeFileSync(
      inner,
      `import { run } from ${JSON.stringify(RUN)};
${ARGS}
await ${CALL};`,
    );
    const a = script(
      tmp,
      `await run(process.execPath, ["--no-env-file", ...process.argv.slice(2)]);`,
      true,
      {},
      [inner, cleanup(2), tmp],
    );
    await ctrlC(a, tmp);
    expect(existsSync(join(tmp, "end"))).toBe(true);
  });

  it("[GUARD-036] kills at a second Ctrl-C, more than a second after the first", async () => {
    const tmp = tempDir("wf-tree-");
    const a = script(tmp, `${ARGS}\nawait ${CALL};`, true, {}, [
      cleanup(4),
      tmp,
    ]);
    await ready(tmp);
    process.kill(-a.child.pid!, "SIGINT");
    await pause(1300);
    const second = Date.now();
    process.kill(-a.child.pid!, "SIGINT");
    await a.done;
    expect(Date.now() - second).toBeLessThan(2000);
    expect(existsSync(join(tmp, "end"))).toBe(false);
  });

  it("[GUARD-036] kills at another signal, however soon", async () => {
    const tmp = tempDir("wf-tree-");
    const a = script(tmp, `${ARGS}\nawait ${CALL};`, true, {}, [
      cleanup(4),
      tmp,
    ]);
    await ready(tmp);
    process.kill(-a.child.pid!, "SIGINT");
    await until(() => read(join(tmp, "signals")) !== "");
    a.child.kill("SIGTERM");
    await a.done;
    expect(existsSync(join(tmp, "end"))).toBe(false);
  });

  /** An environment whose `ps` runs `body`. */
  const badPs = (body: string): Record<string, string> => {
    const bin = tempDir("wf-ps-");
    writeFileSync(join(bin, "ps"), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, "ps"), 0o755);
    return { PATH: `${bin}:${testEnv()["PATH"]}` };
  };

  it.each([
    ["fails", "exit 1", 'sleep 25 & echo $! >>"$1"; wait'],
    ["hangs", "exec sleep 25", 'sleep 25 & echo $! >>"$1"; wait'],
    ["fails, after the child", "exit 1", 'sleep 25 & echo $! >>"$1"'],
  ])(
    "[GUARD-036] ends the child and its group at the timeout when ps %s",
    async (_, ps, tree) => {
      const pids = join(tempDir("wf-tree-"), "pids");
      vi.stubEnv("PATH", badPs(ps)["PATH"]);
      const started = Date.now();
      const r = await run(shell(tree), [pids], { timeout: 1000 });
      vi.unstubAllEnvs();
      expect([r.code, r.signal]).toEqual([null, "SIGKILL"]);
      expect(Date.now() - started).toBeLessThan(10_000);
      await until(() => !running(Number(read(pids))));
    },
  );

  it.each([false, true])(
    "[GUARD-036] ends the child on a signal when ps fails (locked: %s)",
    async (locked) => {
      const tmp = tempDir("wf-tree-");
      const tree = 'echo $$ >"$1/pid"; exec sleep 25';
      const a = script(
        tmp,
        `${ARGS}
await ${locked ? `withTestLock(() => ${CALL})` : CALL};`,
        false,
        badPs("exit 1"),
        [shell(tree), tmp],
      );
      await ready(tmp);
      a.child.kill("SIGTERM");
      await a.done;
      expect(a.child.signalCode).toBe("SIGTERM");
      expect(a.errors()).toBe("");
      await until(() => !running(Number(read(join(tmp, "pid")))));
    },
  );

  it.each([false, true])(
    "[GUARD-036] passes a signal on and waits for the child when ps fails (locked: %s)",
    async (locked) => {
      const tmp = tempDir("wf-tree-");
      const tree = `trap 'sleep 0.5; echo >"$1/end"; exit' TERM; echo >"$1/pid"; while :; do sleep 0.1; done`;
      const a = script(
        tmp,
        `${ARGS}
await ${locked ? `withTestLock(() => ${CALL})` : CALL};`,
        false,
        badPs("exit 1"),
        [shell(tree), tmp],
      );
      await ready(tmp);
      a.child.kill("SIGTERM");
      await a.done;
      expect(existsSync(join(tmp, "end"))).toBe(true);
    },
  );

  /** Runs a script's program with a `log` that is a FIFO and loses its reader, so every write to it fails. */
  const unwritable = (options: string): string => `(() => {
  const log = dir + "/log";
  const reader = openSync(log, constants.O_RDONLY | constants.O_NONBLOCK);
  const running = run(program, [dir], { log, ${options} });
  closeSync(reader);
  return running;
})()`;

  it.each([
    [false, ""],
    [false, "timeout: 60_000"],
    [true, ""],
    [true, "timeout: 60_000"],
  ])(
    "[GUARD-036] ends the tree and rejects when log can't be written (locked: %s, %s)",
    async (locked, options) => {
      const tmp = tempDir("wf-log-");
      execFileSync("mkfifo", [join(tmp, "log")], { env: testEnv() });
      const call = unwritable(options);
      const a = script(
        tmp,
        `import { closeSync, constants, openSync } from "node:fs";
${ARGS}
try {
  await ${locked ? `withTestLock(() => ${call}, { need: 2 })` : call};
} catch (e) {
  console.log(e.message);
}
await withTestLock(async () => console.log("again"), { need: 2 });`,
        false,
        {},
        [
          shell(
            'sleep 25 & echo $! >"$1/pid"; head -c 1000000 /dev/zero; wait',
          ),
          tmp,
        ],
      );
      const started = Date.now();
      await a.done;
      // The command would take far longer on its own.
      expect(Date.now() - started).toBeLessThan(12_000);
      expect(a.output()).toMatch(/^cannot write .*log: .*EPIPE.*\nagain\n$/);
      expect(a.errors()).toBe("");
      await until(() => !running(Number(read(join(tmp, "pid")))));
    },
  );

  it("[GUARD-036] rejects when log takes only part of the output", async () => {
    const tmp = tempDir("wf-log-");
    const file = join(tmp, "x.mjs");
    writeFileSync(
      file,
      `import { run } from ${JSON.stringify(RUN)};
await run("head", ["-c", "1500", "/dev/zero"], { log: ${JSON.stringify(join(tmp, "log"))} })
  .then(() => console.log("resolved"), (e) => console.log(e.message));`,
    );
    // A file may take one block, of 512 or 1024 bytes by the shell.
    const output = execFileSync(
      shell('trap "" XFSZ; ulimit -f 1; exec "$1" --no-env-file "$2"'),
      [process.execPath, file],
      { env: testEnv({ TMPDIR: tmp }), encoding: "utf8", timeout: 20_000 },
    );
    expect(output).toMatch(/^cannot write .*log: .*EFBIG/);
  });

  it("[GUARD-036] rejects when the result can't be put together", async () => {
    const concat = vi.spyOn(Buffer, "concat").mockImplementation(() => {
      throw new RangeError("too long");
    });
    try {
      await expect(run("true")).rejects.toThrow("too long");
    } finally {
      concat.mockRestore();
    }
  });

  it("[GUARD-036] ends the child of a command that exits", async () => {
    const tmp = tempDir("wf-tree-");
    const pid = JSON.stringify(join(tmp, "pid"));
    const a = script(
      tmp,
      `import { readFileSync } from "node:fs";
void withTestLock(() => run("sh", ["-c", 'echo $$ >"$0"; exec sleep 25', ${pid}]));
setInterval(() => { try { if (readFileSync(${pid}, "utf8").endsWith("\\n")) process.exit(3); } catch {} }, 20);`,
    );
    expect(await a.done).toBe(3);
    expect(running(Number(read(join(tmp, "pid"))))).toBe(false);
  });
});

describe("scratchDir [GUARD-036]", () => {
  const left = (tmp: string): string[] =>
    readdirSync(tmp).filter((f) => f.startsWith("s-"));

  it("[GUARD-036] removes the directory on exit, unless kept", async () => {
    const tmp = tempDir("wf-scratch-");
    const a = script(
      tmp,
      `const d = scratchDir("s-gone-"); const k = scratchDir("s-kept-"); k.keep(); console.log(d.path);`,
    );
    expect(await a.done).toBe(0);
    expect(a.output()).toContain(join(tmp, "s-gone-"));
    expect(left(tmp)).toEqual([expect.stringContaining("s-kept-")]);
  });

  it.each(["SIGINT", "SIGTERM"] as const)(
    "[GUARD-036] removes the directory on %s, and still dies of it",
    async (signal) => {
      const tmp = tempDir("wf-scratch-");
      const a = script(
        tmp,
        `scratchDir("s-"); scratchDir("s-"); console.log("got"); setTimeout(() => {}, 60_000);`,
      );
      await until(() => a.output() !== "");
      expect(left(tmp)).toHaveLength(2);
      a.child.kill(signal);
      await a.done;
      expect(a.child.signalCode).toBe(signal);
      expect(left(tmp)).toEqual([]);
    },
  );
});

describe("scratchDir that can't be removed [GUARD-036]", () => {
  it.each(["exit", "signal"])(
    "[GUARD-036] removes the others and still ends by %s",
    async (how) => {
      const tmp = tempDir("wf-scratch-");
      const a = script(
        tmp,
        `import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
const stuck = scratchDir("s-stuck-").path + "/d";
mkdirSync(stuck); writeFileSync(stuck + "/f", ""); chmodSync(stuck, 0o500);
scratchDir("s-gone-");
console.log(stuck);
${how === "exit" ? "" : "setTimeout(() => {}, 60_000);"}`,
      );
      await until(() => a.output().endsWith("\n"));
      if (how === "signal") a.child.kill("SIGTERM");
      await a.done;
      chmodSync(a.output().trim(), 0o700);
      expect(a.errors()).toBe("");
      expect([a.child.exitCode, a.child.signalCode]).toEqual(
        how === "exit" ? [0, null] : [null, "SIGTERM"],
      );
      expect(readdirSync(tmp).filter((f) => f.startsWith("s-gone-"))).toEqual(
        [],
      );
    },
  );
});

describe("failures [GUARD-047]", () => {
  const OUTPUT = [
    " \u001b[31m❯\u001b[39m a.test.ts (3 tests | 2 failed) 5ms",
    "     × fails 4ms",
    "",
    "\u001b[41m FAIL \u001b[49m a.test.ts > grp > fails",
    "\u001b[31mAssertionError: expected 1 to be 2\u001b[39m",
    "- Expected",
    " ❯ a.test.ts:2:45",
    "      2|   it('fails', () => {});",
    " FAIL  b.test.ts [ b.test.ts ]",
    "Error: No test suite found",
    "",
    " Test Files  2 failed (2)",
    "      Tests  2 failed | 1 passed (3)",
    "     Errors  1 error",
    "   Start at  14:44:17",
  ].join("\n");

  it("[GUARD-047] gives the failing lines and the counts, without ANSI", () => {
    expect(failures(OUTPUT)).toEqual({
      lines: [
        " FAIL  a.test.ts > grp > fails",
        "AssertionError: expected 1 to be 2",
        " ❯ a.test.ts:2:45",
        " FAIL  b.test.ts [ b.test.ts ]",
        "Error: No test suite found",
      ],
      counts: [
        "Test Files  2 failed (2)",
        "Tests  2 failed | 1 passed (3)",
        "Errors  1 error",
      ],
    });
  });

  it("[GUARD-047] gives the error of any name that follows a FAIL line", () => {
    const output = [
      " FAIL  a.test.ts > s",
      "Unknown Error: plain string",
      "⎯⎯⎯[1/3]⎯",
      "",
      " FAIL  a.test.ts > n",
      " FAIL  a.test.ts > m",
      "ParseFailure: custom",
      " ❯ a.test.ts:3:27",
      "Unknown Error: unhandled",
    ].join("\n");
    expect(failures(output).lines).toEqual(
      output.split("\n").filter((l) => l !== "" && !l.startsWith("⎯")),
    );
  });

  it("[GUARD-047] reports a run that found no test files", () => {
    const line = "No test files found, exiting with code 1";
    expect(failures(`\n${line}\n\nfilter: x\n`).lines).toEqual([line]);
    expect(
      failures("No test files found, exiting with code 0\n").lines,
    ).toEqual([]);
  });

  it("[GUARD-047] has no lines for a passing run", () => {
    expect(failures(" Test Files  1 passed (1)\n").lines).toEqual([]);
  });
});

describe("onlyNamed [GUARD-047]", () => {
  it("[GUARD-047] leaves out the files that only hold a named path in theirs", () => {
    const dir = tempDir("only-named-");
    const at = (name: string) => join(dir, name);
    mkdirSync(at("unit"));
    mkdirSync(at("empty"));
    const files = ["a.test.ts", "{x,}a.test.ts", "unit/b.test.ts"].map(at);
    for (const file of files) writeFileSync(file, "");
    const listed = JSON.stringify(files.map((file) => ({ file })));
    expect(
      onlyNamed(listed, [at("a.test.ts"), at("unit"), at("empty")]),
    ).toEqual({
      wanted: [at("a.test.ts"), at("unit/b.test.ts")],
      missing: [at("empty")],
      exclude: ["--exclude", at("\\{x,\\}a.test.ts")],
    });
  });
});
